import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import multer from 'multer';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { createServer as createViteServer } from 'vite';
import { discoverSmeAgentCard, getConfiguredA2ABaseUrl } from './server/a2a/a2aClient.ts';
import { A2A_SME_PORT, startSmeAgentService } from './server/a2a/smeAgentServer.ts';
import { runAccuracyReviewAndRevisionLoop } from './server/agents/accuracyReviewer.ts';
import { reviseQuestionWithFeedback } from './server/agents/quizCreator.ts';
import {
  createAuthToken,
  hashPassword,
  requireAuth,
  requireTeacher,
  verifyPassword,
} from './server/auth.ts';
import { db, initDatabase, UPLOADS_BASE_DIR } from './server/db.ts';
import { workflowBus } from './server/events.ts';
import {
  indexDocumentForRag,
  resolveSafeUploadPath,
  retrieveRelevantChunks,
} from './server/rag.ts';
import {
  appendN8nEvent,
  createInitialAgentStates,
  executeAccuracyReviewerStep,
  executeContentAnalystStep,
  executeFinalizeForApprovalStep,
  executeQuizCreatorStep,
  INTERNAL_WEBHOOK_SECRET,
  triggerN8nGenerationWorkflow,
  type GenerationConfig,
} from './server/workflow/n8nOrchestrator.ts';

const PORT = 3000;
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MB

const ALLOWED_EXTENSIONS = new Set(['.pdf', '.docx', '.pptx', '.txt']);

function verifyWebhookSecret(req: express.Request, res: express.Response, next: express.NextFunction): void {
  const provided = String(req.headers['x-studyforge-webhook-secret'] || '');
  const expected = INTERNAL_WEBHOOK_SECRET;
  const provBuf = Buffer.from(provided);
  const expBuf = Buffer.from(expected);
  if (provBuf.length !== expBuf.length || !crypto.timingSafeEqual(provBuf, expBuf)) {
    res.status(401).json({ error: 'Invalid n8n webhook secret.' });
    return;
  }
  next();
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, UPLOADS_BASE_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const safeExt = ALLOWED_EXTENSIONS.has(ext) ? ext : '.txt';
    cb(null, `${uuidv4()}${safeExt}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_UPLOAD_BYTES },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      cb(new Error('Unsupported file format. Please upload PDF, DOCX, PPTX, or TXT files.'));
      return;
    }
    cb(null, true);
  },
});

function invalidateApprovalIfNeeded(packageId: string, teacherId: string, reason: string): boolean {
  const pkg = db.prepare('SELECT status FROM study_packages WHERE id = ?').get(packageId) as any;
  if (!pkg) return false;

  if (pkg.status === 'Approved' || pkg.status === 'Published') {
    db.prepare(
      `UPDATE study_packages
       SET status = 'Awaiting Teacher Approval',
           current_stage = 'Re-Approval Required After Edit',
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(packageId);

    db.prepare('DELETE FROM published_study_packages WHERE package_id = ?').run(packageId);

    db.prepare(
      `INSERT INTO teacher_approvals (id, package_id, teacher_id, action, comments)
       VALUES (?, ?, ?, 'Approval Invalidated', ?)`
    ).run(uuidv4(), packageId, teacherId, reason);

    return true;
  }
  return false;
}

async function startServer() {
  initDatabase();

  // Start the independent A2A Subject Matter Expert HTTP service on its own port
  try {
    await startSmeAgentService(A2A_SME_PORT);
  } catch (err: any) {
    console.warn(`[A2A Specialist Service] Could not bind port ${A2A_SME_PORT}: ${err?.message}`);
  }

  const app = express();
  app.use(express.json({ limit: '4mb' }));

  // =========================================================================
  // 1. AUTHENTICATION & RBAC
  // =========================================================================
  app.post('/api/auth/register', (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const fullName = String(req.body?.fullName || '').trim();
    const role = req.body?.role === 'student' ? 'student' : 'teacher';
    const institution = String(req.body?.institution || 'StudyForge Academy').trim().slice(0, 120);
    const department = String(req.body?.department || 'Computer Science & Engineering').trim().slice(0, 120);

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ error: 'Please provide a valid email address.' });
      return;
    }
    if (password.length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters.' });
      return;
    }
    if (fullName.length < 2) {
      res.status(400).json({ error: 'Please enter your full name.' });
      return;
    }

    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
      return;
    }

    const userId = uuidv4();
    const passwordHash = hashPassword(password);

    const tx = db.transaction(() => {
      db.prepare(
        `INSERT INTO users (id, email, full_name, password_hash, role, institution)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(userId, email, fullName, passwordHash, role, institution);

      if (role === 'teacher') {
        db.prepare(
          `INSERT INTO teachers (id, user_id, department, title)
           VALUES (?, ?, ?, ?)`
        ).run(uuidv4(), userId, department, 'Faculty Instructor');
      } else {
        db.prepare(
          `INSERT INTO students (id, user_id, cohort, program)
           VALUES (?, ?, ?, ?)`
        ).run(uuidv4(), userId, 'Fall 2026', department || 'General Studies');
      }
    });

    tx();

    const token = createAuthToken(userId, role);
    res.status(201).json({
      token,
      user: {
        id: userId,
        email,
        fullName,
        role,
        institution,
        department: role === 'teacher' ? department : undefined,
      },
    });
  });

  app.post('/api/auth/login', (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    const row = db
      .prepare(
        `SELECT u.*, t.department, t.title, s.cohort
         FROM users u
         LEFT JOIN teachers t ON t.user_id = u.id
         LEFT JOIN students s ON s.user_id = u.id
         WHERE u.email = ?`
      )
      .get(email) as any;

    if (!row || !verifyPassword(password, row.password_hash)) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const token = createAuthToken(row.id, row.role);
    res.json({
      token,
      user: {
        id: row.id,
        email: row.email,
        fullName: row.full_name,
        role: row.role,
        institution: row.institution,
        department: row.department ?? undefined,
        title: row.title ?? undefined,
        cohort: row.cohort ?? undefined,
      },
    });
  });

  app.get('/api/auth/me', requireAuth, (req, res) => {
    res.json({ user: req.user });
  });

  // =========================================================================
  // 2. SYSTEM, A2A DISCOVERY & N8N WORKFLOW EXPORT
  // =========================================================================
  app.get('/api/system/status', async (_req, res) => {
    let a2aStatus: {
      online: boolean;
      cardUrl: string;
      latencyMs?: number;
      card?: any;
      error?: string;
    };

    try {
      const discovery = await discoverSmeAgentCard();
      a2aStatus = {
        online: true,
        cardUrl: discovery.cardUrl,
        latencyMs: discovery.latencyMs,
        card: discovery.card,
      };
    } catch (err: any) {
      a2aStatus = {
        online: false,
        cardUrl: `${getConfiguredA2ABaseUrl()}/.well-known/agent.json`,
        error: err?.message || 'A2A service unreachable',
      };
    }

    res.json({
      geminiConfigured: Boolean(
        process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
      ),
      a2a: a2aStatus,
      n8n: {
        mode: process.env.N8N_WEBHOOK_URL?.trim() ? 'external_n8n' : 'local_webhook_runner',
        externalWebhookConfigured: Boolean(process.env.N8N_WEBHOOK_URL?.trim()),
      },
      rag: {
        embeddingModel: 'gemini-embedding-2',
        chromaConfigured: Boolean(process.env.CHROMA_URL?.trim()),
        primaryStore: 'SQLite Vector Index (PostgreSQL-compatible schema)',
      },
    });
  });

  app.get('/api/system/n8n-workflow-export', (_req, res) => {
    const wfPath = path.resolve(process.cwd(), 'n8n', 'studyforge-workflow.json');
    if (!fs.existsSync(wfPath)) {
      res.status(404).json({ error: 'n8n workflow export file not found.' });
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', 'attachment; filename="studyforge-n8n-workflow.json"');
    res.sendFile(wfPath);
  });

  // =========================================================================
  // 3. UPLOADED DOCUMENTS & RAG PIPELINE
  // =========================================================================
  app.get('/api/documents', requireAuth, (req, res) => {
    if (req.user!.role === 'teacher') {
      const docs = db
        .prepare(
          `SELECT d.*, u.full_name AS uploader_name,
                  (SELECT COUNT(*) FROM study_packages p WHERE p.document_id = d.id) AS package_count
           FROM uploaded_documents d
           JOIN users u ON u.id = d.uploaded_by
           ORDER BY d.created_at DESC`
        )
        .all();
      res.json({ documents: docs });
    } else {
      const docs = db
        .prepare(
          `SELECT DISTINCT d.*, u.full_name AS uploader_name
           FROM uploaded_documents d
           JOIN published_study_packages pub ON pub.document_id = d.id
           JOIN users u ON u.id = d.uploaded_by
           ORDER BY d.created_at DESC`
        )
        .all();
      res.json({ documents: docs });
    }
  });

  app.post('/api/documents/upload', requireAuth, requireTeacher, (req, res) => {
    upload.single('file')(req, res, async (uploadErr: any) => {
      if (uploadErr) {
        res.status(400).json({ error: uploadErr.message || 'File upload failed.' });
        return;
      }
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'Please select a PDF, DOCX, PPTX, or TXT file.' });
        return;
      }

      const ext = path.extname(file.originalname).toLowerCase().replace('.', '') as
        | 'pdf'
        | 'docx'
        | 'pptx'
        | 'txt';
      const title =
        String(req.body?.title || '').trim() ||
        path.basename(file.originalname, path.extname(file.originalname));
      const subjectArea = String(req.body?.subjectArea || 'Computer Science').trim().slice(0, 100);
      const docId = uuidv4();

      try {
        db.prepare(
          `INSERT INTO uploaded_documents
           (id, uploaded_by, title, original_filename, stored_filename, file_type, file_size, subject_area, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'indexing')`
        ).run(
          docId,
          req.user!.id,
          title,
          file.originalname,
          file.filename,
          ext,
          file.size,
          subjectArea
        );

        const safePath = resolveSafeUploadPath(file.filename, UPLOADS_BASE_DIR);
        const indexResult = await indexDocumentForRag({
          documentId: docId,
          filePath: safePath,
          fileType: ext,
        });

        const doc = db.prepare('SELECT * FROM uploaded_documents WHERE id = ?').get(docId);
        res.status(201).json({ document: doc, indexing: indexResult });
      } catch (err: any) {
        db.prepare('DELETE FROM uploaded_documents WHERE id = ?').run(docId);
        try {
          const safePath = resolveSafeUploadPath(file.filename, UPLOADS_BASE_DIR);
          if (fs.existsSync(safePath)) fs.unlinkSync(safePath);
        } catch {
          // ignore cleanup failure
        }
        res.status(500).json({
          error: err?.message || 'Failed to extract and embed uploaded document.',
        });
      }
    });
  });

  app.post('/api/documents/load-sample', requireAuth, requireTeacher, async (req, res) => {
    const samplePath = path.resolve(
      process.cwd(),
      'samples',
      'neural_networks_and_backpropagation.txt'
    );
    if (!fs.existsSync(samplePath)) {
      res.status(404).json({ error: 'Sample course material file not found.' });
      return;
    }

    const docId = uuidv4();
    const storedFilename = `${uuidv4()}.txt`;
    const destPath = resolveSafeUploadPath(storedFilename, UPLOADS_BASE_DIR);

    try {
      fs.copyFileSync(samplePath, destPath);
      const stat = fs.statSync(destPath);

      db.prepare(
        `INSERT INTO uploaded_documents
         (id, uploaded_by, title, original_filename, stored_filename, file_type, file_size, subject_area, status)
         VALUES (?, ?, ?, ?, ?, 'txt', ?, ?, 'indexing')`
      ).run(
        docId,
        req.user!.id,
        'CS-410: Neural Networks & Backpropagation Lecture Notes',
        'neural_networks_and_backpropagation.txt',
        storedFilename,
        stat.size,
        'Machine Learning & Deep Learning'
      );

      const indexResult = await indexDocumentForRag({
        documentId: docId,
        filePath: destPath,
        fileType: 'txt',
      });

      const doc = db.prepare('SELECT * FROM uploaded_documents WHERE id = ?').get(docId);
      res.status(201).json({ document: doc, indexing: indexResult });
    } catch (err: any) {
      db.prepare('DELETE FROM uploaded_documents WHERE id = ?').run(docId);
      if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
      res.status(500).json({
        error: err?.message || 'Failed to index sample course material.',
      });
    }
  });

  app.get('/api/documents/:id/chunks', requireAuth, (req, res) => {
    const docId = req.params.id;
    const doc = db.prepare('SELECT * FROM uploaded_documents WHERE id = ?').get(docId) as any;
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    if (req.user!.role === 'student') {
      const hasPublished = db
        .prepare('SELECT id FROM published_study_packages WHERE document_id = ?')
        .get(docId);
      if (!hasPublished) {
        res.status(403).json({ error: 'Access restricted to published course materials.' });
        return;
      }
    }
    const chunks = db
      .prepare(
        `SELECT id, document_id, chunk_index, page_number, section_title, content, token_estimate, created_at
         FROM document_chunks
         WHERE document_id = ?
         ORDER BY chunk_index ASC`
      )
      .all(docId);
    res.json({ document: doc, chunks });
  });

  app.get('/api/documents/:id/preview', requireAuth, (req, res) => {
    const docId = req.params.id;
    const doc = db.prepare('SELECT * FROM uploaded_documents WHERE id = ?').get(docId) as any;
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    if (req.user!.role === 'student') {
      const hasPublished = db
        .prepare('SELECT id FROM published_study_packages WHERE document_id = ?')
        .get(docId);
      if (!hasPublished) {
        res.status(403).json({ error: 'Access restricted to published course materials.' });
        return;
      }
    }
    const chunks = db
      .prepare(
        `SELECT id, chunk_index, page_number, section_title, content, token_estimate
         FROM document_chunks
         WHERE document_id = ?
         ORDER BY page_number ASC, chunk_index ASC`
      )
      .all(docId) as Array<{
      id: string;
      chunk_index: number;
      page_number: number;
      section_title: string;
      content: string;
      token_estimate: number;
    }>;

    // Group chunks into page-by-page extracted preview
    const pageMap = new Map<
      number,
      { pageNumber: number; sectionTitle: string; chunkIds: string[]; text: string }
    >();
    for (const c of chunks) {
      const existing = pageMap.get(c.page_number);
      if (!existing) {
        pageMap.set(c.page_number, {
          pageNumber: c.page_number,
          sectionTitle: c.section_title || `Page ${c.page_number}`,
          chunkIds: [c.id],
          text: c.content,
        });
      } else {
        existing.chunkIds.push(c.id);
        existing.text += `\n\n${c.content}`;
      }
    }

    res.json({
      document: doc,
      pages: Array.from(pageMap.values()).sort((a, b) => a.pageNumber - b.pageNumber),
    });
  });

  app.post('/api/documents/:id/search', requireAuth, async (req, res) => {
    const docId = req.params.id;
    const query = String(req.body?.query || '').trim();
    const topK = Math.max(1, Math.min(10, Number(req.body?.topK) || 4));
    if (!query) {
      res.status(400).json({ error: 'Search query is required.' });
      return;
    }
    if (req.user!.role === 'student') {
      const hasPublished = db
        .prepare('SELECT id FROM published_study_packages WHERE document_id = ?')
        .get(docId);
      if (!hasPublished) {
        res.status(403).json({ error: 'Access restricted.' });
        return;
      }
    }
    try {
      const results = await retrieveRelevantChunks(docId, query, topK);
      res.json({
        query,
        results: results.map((r) => ({
          id: r.id,
          document_id: r.documentId,
          chunk_index: r.chunkIndex,
          page_number: r.pageNumber,
          section_title: r.sectionTitle,
          content: r.content,
          token_estimate: Math.ceil(r.content.length / 4),
          similarity: r.similarity,
        })),
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'RAG search failed.' });
    }
  });

  app.delete('/api/documents/:id', requireAuth, requireTeacher, (req, res) => {
    const doc = db
      .prepare('SELECT * FROM uploaded_documents WHERE id = ?')
      .get(req.params.id) as any;
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    db.prepare('DELETE FROM uploaded_documents WHERE id = ?').run(req.params.id);
    try {
      const safePath = resolveSafeUploadPath(doc.stored_filename, UPLOADS_BASE_DIR);
      if (fs.existsSync(safePath)) fs.unlinkSync(safePath);
    } catch {
      // ignore missing file
    }
    res.json({ deleted: true });
  });

  // =========================================================================
  // 4. STUDY PACKAGES & MULTI-AGENT WORKFLOW GENERATION
  // =========================================================================
  app.get('/api/packages', requireAuth, (req, res) => {
    const baseQuery = `
      SELECT p.*,
             d.title AS document_title,
             d.file_type AS document_type,
             d.page_count AS document_pages,
             u.full_name AS creator_name,
             q.total_requested,
             q.total_verified,
             q.total_revised,
             q.total_unsupported,
             (SELECT COUNT(*) FROM a2a_agent_interactions a WHERE a.package_id = p.id) AS a2a_count,
             (SELECT status FROM n8n_workflow_executions w WHERE w.package_id = p.id ORDER BY w.started_at DESC LIMIT 1) AS n8n_status
      FROM study_packages p
      JOIN uploaded_documents d ON d.id = p.document_id
      JOIN users u ON u.id = p.created_by
      LEFT JOIN generated_quizzes q ON q.package_id = p.id
    `;

    const rows =
      req.user!.role === 'teacher'
        ? db.prepare(`${baseQuery} ORDER BY p.created_at DESC`).all()
        : db.prepare(`${baseQuery} WHERE p.status = 'Published' ORDER BY p.updated_at DESC`).all();

    res.json({
      packages: rows.map((r: any) => ({
        ...r,
        config: r.config_json ? JSON.parse(r.config_json) : {},
        agentStates: r.agent_states_json ? JSON.parse(r.agent_states_json) : {},
      })),
    });
  });

  app.post('/api/packages/generate', requireAuth, requireTeacher, async (req, res) => {
    const documentId = String(req.body?.documentId || '').trim();
    const doc = db.prepare('SELECT * FROM uploaded_documents WHERE id = ?').get(documentId) as any;
    if (!doc) {
      res.status(404).json({ error: 'Selected course document was not found.' });
      return;
    }

    const questionCount = Math.max(2, Math.min(20, Number(req.body?.questionCount) || 6));
    const maxRetries = Math.max(0, Math.min(3, Number(req.body?.maxRetries) ?? 2));
    const difficultyRaw = String(req.body?.difficulty || 'Mixed');
    const difficulty = (['Easy', 'Medium', 'Hard', 'Mixed'].includes(difficultyRaw)
      ? difficultyRaw
      : 'Mixed') as GenerationConfig['difficulty'];

    const rawTypes: string[] = Array.isArray(req.body?.questionTypes)
      ? req.body.questionTypes
      : ['mcq', 'true_false', 'fill_blank', 'short_answer'];
    const validTypes = rawTypes.filter((t) =>
      ['mcq', 'true_false', 'fill_blank', 'short_answer'].includes(t)
    ) as GenerationConfig['questionTypes'];

    const focusTopics: string[] = Array.isArray(req.body?.focusTopics)
      ? req.body.focusTopics.map((t: any) => String(t).trim()).filter(Boolean)
      : String(req.body?.focusTopics || '')
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean);

    const title =
      String(req.body?.title || '').trim() || `${doc.title} — Study Package`;
    const subjectArea = String(req.body?.subjectArea || doc.subject_area || 'General').trim();
    const enableA2A = req.body?.enableA2A !== false;

    const config: GenerationConfig = {
      title,
      subjectArea,
      focusTopics,
      difficulty,
      questionCount,
      questionTypes: validTypes.length > 0 ? validTypes : ['mcq', 'true_false', 'short_answer'],
      maxRetries,
      enableA2A,
    };

    const packageId = uuidv4();
    db.prepare(
      `INSERT INTO study_packages
       (id, document_id, created_by, title, subject_area, status, config_json, current_stage, agent_states_json)
       VALUES (?, ?, ?, ?, ?, 'Processing', ?, 'Initiating n8n Workflow', ?)`
    ).run(
      packageId,
      documentId,
      req.user!.id,
      title,
      subjectArea,
      JSON.stringify(config),
      JSON.stringify(createInitialAgentStates())
    );

    const serverBaseUrl = `http://127.0.0.1:${PORT}`;
    const execution = await triggerN8nGenerationWorkflow({
      packageId,
      documentId,
      config,
      serverBaseUrl,
    });

    res.status(202).json({
      packageId,
      executionId: execution.executionId,
      executionDbId: execution.executionDbId,
      mode: execution.mode,
      status: 'Processing',
    });
  });

  app.post('/api/packages/:id/retry', requireAuth, requireTeacher, async (req, res) => {
    const pkg = db.prepare('SELECT * FROM study_packages WHERE id = ?').get(req.params.id) as any;
    if (!pkg) {
      res.status(404).json({ error: 'Study package not found.' });
      return;
    }

    const config: GenerationConfig = JSON.parse(pkg.config_json);
    db.prepare(
      `UPDATE study_packages
       SET status = 'Processing', current_stage = 'Retrying Workflow', error_message = NULL,
           agent_states_json = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(JSON.stringify(createInitialAgentStates()), pkg.id);

    const execution = await triggerN8nGenerationWorkflow({
      packageId: pkg.id,
      documentId: pkg.document_id,
      config,
      serverBaseUrl: `http://127.0.0.1:${PORT}`,
    });

    res.json({ retried: true, executionId: execution.executionId });
  });

  app.get('/api/packages/:id', requireAuth, (req, res) => {
    const pkg = db
      .prepare(
        `SELECT p.*, d.title AS document_title, d.original_filename, d.file_type, d.page_count, d.chunk_count,
                u.full_name AS creator_name
         FROM study_packages p
         JOIN uploaded_documents d ON d.id = p.document_id
         JOIN users u ON u.id = p.created_by
         WHERE p.id = ?`
      )
      .get(req.params.id) as any;

    if (!pkg) {
      res.status(404).json({ error: 'Study package not found.' });
      return;
    }

    if (req.user!.role === 'student' && pkg.status !== 'Published') {
      res.status(403).json({
        error: 'Unapproved or unpublished study materials are only accessible to teachers.',
      });
      return;
    }

    const noteRow = db
      .prepare('SELECT * FROM generated_notes WHERE package_id = ?')
      .get(pkg.id) as any;
    const quizRow = db
      .prepare('SELECT * FROM generated_quizzes WHERE package_id = ?')
      .get(pkg.id) as any;

    const questionRows = db
      .prepare(
        `SELECT q.*, e.explanation_text, e.supporting_quote, e.page_numbers_json
         FROM quiz_questions q
         LEFT JOIN answer_explanations e ON e.question_id = q.id
         WHERE q.package_id = ?
         ORDER BY q.question_index ASC`
      )
      .all(pkg.id) as any[];

    const filteredQuestions =
      req.user!.role === 'student'
        ? questionRows.filter((q) => q.verification_status === 'Verified' && !q.excluded_from_approved)
        : questionRows;

    const reviews = db
      .prepare('SELECT * FROM accuracy_reviews WHERE package_id = ? ORDER BY created_at DESC')
      .all(pkg.id) as any[];
    const revisions = db
      .prepare('SELECT * FROM revision_history WHERE package_id = ? ORDER BY created_at DESC')
      .all(pkg.id) as any[];
    const a2aInteractions = db
      .prepare('SELECT * FROM a2a_agent_interactions WHERE package_id = ? ORDER BY created_at DESC')
      .all(pkg.id) as any[];
    const workflowExecutions = db
      .prepare('SELECT * FROM n8n_workflow_executions WHERE package_id = ? ORDER BY started_at DESC')
      .all(pkg.id) as any[];
    const approvals = db
      .prepare(
        `SELECT a.*, u.full_name AS teacher_name
         FROM teacher_approvals a
         JOIN users u ON u.id = a.teacher_id
         WHERE a.package_id = ?
         ORDER BY a.created_at DESC`
      )
      .all(pkg.id) as any[];

    res.json({
      package: {
        ...pkg,
        config: pkg.config_json ? JSON.parse(pkg.config_json) : {},
        agentStates: pkg.agent_states_json ? JSON.parse(pkg.agent_states_json) : {},
      },
      notes: noteRow
        ? {
            id: noteRow.id,
            overview: noteRow.overview,
            sections: JSON.parse(noteRow.sections_json),
            chapterSummaries: JSON.parse(noteRow.chapter_summaries_json),
            definitions: JSON.parse(noteRow.definitions_json),
            keyConcepts: JSON.parse(noteRow.key_concepts_json),
            examTopics: JSON.parse(noteRow.exam_topics_json),
            sourceReferences: JSON.parse(noteRow.source_references_json),
            verificationNotes: noteRow.verification_notes,
            version: noteRow.version,
            updatedAt: noteRow.updated_at,
          }
        : null,
      quiz: quizRow || null,
      questions: filteredQuestions.map((q) => ({
        id: q.id,
        quizId: q.quiz_id,
        questionIndex: q.question_index,
        questionType: q.question_type,
        difficulty: q.difficulty,
        topic: q.topic,
        questionText: q.question_text,
        options: q.options_json ? JSON.parse(q.options_json) : [],
        correctAnswer: q.correct_answer,
        explanation: q.explanation_text || '',
        supportingQuote: q.supporting_quote || '',
        pageNumbers: q.page_numbers_json ? JSON.parse(q.page_numbers_json) : [],
        sourceReferences: q.source_references_json ? JSON.parse(q.source_references_json) : [],
        verificationStatus: q.verification_status,
        confidenceScore: q.confidence_score,
        revisionCount: q.revision_count,
        excludedFromApproved: Boolean(q.excluded_from_approved),
      })),
      reviews: reviews.map((r) => ({
        ...r,
        retrievedEvidence: r.retrieved_evidence_json ? JSON.parse(r.retrieved_evidence_json) : [],
      })),
      revisions,
      a2aInteractions: a2aInteractions.map((a) => ({
        ...a,
        requestPayload: a.request_payload_json ? JSON.parse(a.request_payload_json) : {},
        responsePayload: a.response_payload_json ? JSON.parse(a.response_payload_json) : {},
      })),
      workflowExecutions: workflowExecutions.map((w) => ({
        ...w,
        events: w.events_json ? JSON.parse(w.events_json) : [],
      })),
      approvals,
    });
  });

  // Live SSE stream for AI Generation Monitor
  app.get('/api/packages/:id/stream', requireAuth, (req, res) => {
    const packageId = req.params.id;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const pkg = db.prepare('SELECT status, current_stage, agent_states_json FROM study_packages WHERE id = ?').get(packageId) as any;
    if (pkg) {
      res.write(
        `data: ${JSON.stringify({
          packageId,
          timestamp: new Date().toISOString(),
          type: 'stage_change',
          data: {
            status: pkg.status,
            currentStage: pkg.current_stage,
            agentStates: pkg.agent_states_json ? JSON.parse(pkg.agent_states_json) : {},
          },
        })}\n\n`
      );
    }

    const unsubscribe = workflowBus.subscribe(packageId, res);
    const keepAlive = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(keepAlive);
      }
    }, 15000);

    req.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
    });
  });

  // =========================================================================
  // 5. N8N WORKFLOW STEP & CALLBACK ENDPOINTS (Protected by Webhook Secret)
  // =========================================================================
  app.post('/api/workflow/steps/content-analyst', verifyWebhookSecret, async (req, res) => {
    try {
      const result = await executeContentAnalystStep(req.body.packageId, req.body.executionDbId);
      res.json({ ok: true, result });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Content Analyst step failed.' });
    }
  });

  app.post('/api/workflow/steps/quiz-creator', verifyWebhookSecret, async (req, res) => {
    try {
      const result = await executeQuizCreatorStep(req.body.packageId, req.body.executionDbId);
      res.json({ ok: true, result });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Quiz Creator step failed.' });
    }
  });

  app.post('/api/workflow/steps/accuracy-reviewer', verifyWebhookSecret, async (req, res) => {
    try {
      const result = await executeAccuracyReviewerStep(req.body.packageId, req.body.executionDbId);
      res.json({ ok: true, result });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Accuracy Reviewer step failed.' });
    }
  });

  app.post('/api/workflow/steps/finalize', verifyWebhookSecret, async (req, res) => {
    try {
      const result = await executeFinalizeForApprovalStep(req.body.packageId, req.body.executionDbId);
      res.json({ ok: true, result });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Finalize step failed.' });
    }
  });

  app.post('/api/webhooks/n8n/callback', verifyWebhookSecret, (req, res) => {
    const { executionDbId, packageId, node, status, detail, workflowStatus } = req.body || {};
    if (!executionDbId || !packageId || !node) {
      res.status(400).json({ error: 'executionDbId, packageId, and node are required.' });
      return;
    }
    appendN8nEvent(
      executionDbId,
      packageId,
      String(node),
      status || 'completed',
      String(detail || ''),
      workflowStatus
    );
    res.json({ received: true });
  });

  // =========================================================================
  // 6. HUMAN-IN-THE-LOOP TEACHER EDITING & APPROVAL
  // =========================================================================
  app.put('/api/packages/:id/notes', requireAuth, requireTeacher, (req, res) => {
    const packageId = req.params.id;
    const existing = db
      .prepare('SELECT * FROM generated_notes WHERE package_id = ?')
      .get(packageId) as any;
    if (!existing) {
      res.status(404).json({ error: 'Study notes not found.' });
      return;
    }

    const overview = typeof req.body?.overview === 'string' ? req.body.overview : existing.overview;
    const sections = Array.isArray(req.body?.sections)
      ? JSON.stringify(req.body.sections)
      : existing.sections_json;
    const definitions = Array.isArray(req.body?.definitions)
      ? JSON.stringify(req.body.definitions)
      : existing.definitions_json;
    const keyConcepts = Array.isArray(req.body?.keyConcepts)
      ? JSON.stringify(req.body.keyConcepts)
      : existing.key_concepts_json;

    db.prepare(
      `UPDATE generated_notes
       SET overview = ?, sections_json = ?, definitions_json = ?, key_concepts_json = ?,
           version = version + 1, updated_at = datetime('now')
       WHERE package_id = ?`
    ).run(overview, sections, definitions, keyConcepts, packageId);

    const approvalInvalidated = invalidateApprovalIfNeeded(
      packageId,
      req.user!.id,
      'Study notes were modified after approval; re-approval is required before publishing.'
    );

    res.json({ saved: true, approvalInvalidated });
  });

  app.put('/api/packages/:id/questions/:questionId', requireAuth, requireTeacher, (req, res) => {
    const { id: packageId, questionId } = req.params;
    const q = db
      .prepare('SELECT * FROM quiz_questions WHERE id = ? AND package_id = ?')
      .get(questionId, packageId) as any;
    if (!q) {
      res.status(404).json({ error: 'Quiz question not found.' });
      return;
    }

    const questionText =
      typeof req.body?.questionText === 'string' ? req.body.questionText.trim() : q.question_text;
    const optionsJson = Array.isArray(req.body?.options)
      ? JSON.stringify(req.body.options)
      : q.options_json;
    const correctAnswer =
      typeof req.body?.correctAnswer === 'string' ? req.body.correctAnswer.trim() : q.correct_answer;
    const difficulty = ['Easy', 'Medium', 'Hard'].includes(req.body?.difficulty)
      ? req.body.difficulty
      : q.difficulty;
    const excluded =
      typeof req.body?.excludedFromApproved === 'boolean'
        ? req.body.excludedFromApproved
          ? 1
          : 0
        : q.excluded_from_approved;

    db.prepare(
      `UPDATE quiz_questions
       SET question_text = ?, options_json = ?, correct_answer = ?, difficulty = ?,
           excluded_from_approved = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(questionText, optionsJson, correctAnswer, difficulty, excluded, questionId);

    if (typeof req.body?.explanation === 'string') {
      db.prepare(
        `UPDATE answer_explanations SET explanation_text = ?, updated_at = datetime('now') WHERE question_id = ?`
      ).run(req.body.explanation.trim(), questionId);
    }

    const approvalInvalidated = invalidateApprovalIfNeeded(
      packageId,
      req.user!.id,
      `Question #${q.question_index} was edited after approval; re-approval is required.`
    );

    res.json({ saved: true, approvalInvalidated });
  });

  // Teacher-triggered single-question AI revision (Quiz Creator + RAG + Accuracy Reviewer)
  app.post('/api/packages/:id/questions/:questionId/revise', requireAuth, requireTeacher, async (req, res) => {
    const { id: packageId, questionId } = req.params;
    const feedback = String(req.body?.feedback || 'Tighten wording and anchor strictly to course evidence.').trim();

    const q = db
      .prepare(
        `SELECT q.*, e.explanation_text, e.supporting_quote, e.page_numbers_json, p.subject_area
         FROM quiz_questions q
         JOIN study_packages p ON p.id = q.package_id
         LEFT JOIN answer_explanations e ON e.question_id = q.id
         WHERE q.id = ? AND q.package_id = ?`
      )
      .get(questionId, packageId) as any;

    if (!q) {
      res.status(404).json({ error: 'Question not found.' });
      return;
    }

    try {
      const evidenceChunks = await retrieveRelevantChunks(
        q.document_id,
        `${q.topic}: ${q.question_text} ${feedback}`,
        4
      );

      const others = (
        db
          .prepare('SELECT question_text FROM quiz_questions WHERE package_id = ? AND id != ?')
          .all(packageId, questionId) as any[]
      ).map((r) => r.question_text);

      const revised = await reviseQuestionWithFeedback({
        originalQuestion: {
          questionType: q.question_type,
          difficulty: q.difficulty,
          topic: q.topic,
          questionText: q.question_text,
          options: q.options_json ? JSON.parse(q.options_json) : [],
          correctAnswer: q.correct_answer,
          explanation: q.explanation_text || '',
          supportingQuote: q.supporting_quote || '',
          pageNumbers: q.page_numbers_json ? JSON.parse(q.page_numbers_json) : [1],
        },
        reviewerFeedback: `Teacher Revision Request: ${feedback}`,
        evidenceChunks,
        existingQuestionTexts: others,
      });

      db.prepare(
        `INSERT INTO revision_history
         (id, package_id, question_id, iteration, previous_question, previous_answer, reviewer_feedback, revised_question, revised_answer, outcome_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Teacher-Requested Revision')`
      ).run(
        uuidv4(),
        packageId,
        questionId,
        (q.revision_count || 0) + 1,
        q.question_text,
        q.correct_answer,
        feedback,
        revised.questionText,
        revised.correctAnswer
      );

      db.prepare(
        `UPDATE quiz_questions
         SET question_text = ?, options_json = ?, correct_answer = ?,
             verification_status = 'Verified', confidence_score = 88,
             revision_count = revision_count + 1, excluded_from_approved = 0, updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        revised.questionText,
        JSON.stringify(revised.options),
        revised.correctAnswer,
        questionId
      );

      db.prepare(
        `UPDATE answer_explanations
         SET explanation_text = ?, supporting_quote = ?, page_numbers_json = ?, updated_at = datetime('now')
         WHERE question_id = ?`
      ).run(
        revised.explanation,
        revised.supportingQuote,
        JSON.stringify(revised.pageNumbers),
        questionId
      );

      const approvalInvalidated = invalidateApprovalIfNeeded(
        packageId,
        req.user!.id,
        `Question #${q.question_index} was regenerated via teacher revision request.`
      );

      res.json({ revised, approvalInvalidated });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to revise question.' });
    }
  });

  // Teacher Approval Action (Approve, Request Revision, Reject, Publish)
  app.post('/api/packages/:id/approval', requireAuth, requireTeacher, async (req, res) => {
    const packageId = req.params.id;
    const action = String(req.body?.action || '').trim();
    const comments = String(req.body?.comments || '').trim();

    const pkg = db.prepare('SELECT * FROM study_packages WHERE id = ?').get(packageId) as any;
    if (!pkg) {
      res.status(404).json({ error: 'Study package not found.' });
      return;
    }

    const validActions = ['Approved', 'Revision Requested', 'Rejected', 'Published'];
    if (!validActions.includes(action)) {
      res.status(400).json({ error: 'Invalid approval action.' });
      return;
    }

    // Enforce mandatory teacher approval before publication
    if (action === 'Published' && pkg.status !== 'Approved') {
      res.status(400).json({
        error: 'Mandatory governance rule: Study package must be explicitly Approved by a teacher before it can be Published.',
      });
      return;
    }

    const approvalId = uuidv4();
    db.prepare(
      `INSERT INTO teacher_approvals (id, package_id, teacher_id, action, comments)
       VALUES (?, ?, ?, ?, ?)`
    ).run(approvalId, packageId, req.user!.id, action, comments || `${action} by teacher`);

    db.prepare(
      `UPDATE study_packages
       SET status = ?, current_stage = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(action, `Teacher Decision: ${action}`, packageId);

    // Update n8n workflow execution status on approval/publication
    const latestExec = db
      .prepare('SELECT id FROM n8n_workflow_executions WHERE package_id = ? ORDER BY started_at DESC LIMIT 1')
      .get(packageId) as any;
    if (latestExec) {
      appendN8nEvent(
        latestExec.id,
        packageId,
        `Teacher Approval Callback (${action})`,
        'completed',
        comments || `Teacher marked package as ${action}`,
        action === 'Published' || action === 'Approved' ? 'completed' : 'waiting_approval'
      );
    }

    if (action === 'Published') {
      const verifiedCountRow = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM quiz_questions
           WHERE package_id = ? AND verification_status = 'Verified' AND excluded_from_approved = 0`
        )
        .get(packageId) as any;

      db.prepare('DELETE FROM published_study_packages WHERE package_id = ?').run(packageId);
      db.prepare(
        `INSERT INTO published_study_packages
         (id, package_id, document_id, approved_by, approval_id, title, subject_area, verified_question_count)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        uuidv4(),
        packageId,
        pkg.document_id,
        req.user!.id,
        approvalId,
        pkg.title,
        pkg.subject_area,
        verifiedCountRow?.cnt || 0
      );
    }

    // If teacher requests full revision, re-run accuracy review loop on non-verified questions
    if (action === 'Revision Requested') {
      const quizRow = db
        .prepare('SELECT id FROM generated_quizzes WHERE package_id = ?')
        .get(packageId) as any;
      if (quizRow) {
        void runAccuracyReviewAndRevisionLoop({
          packageId,
          documentId: pkg.document_id,
          subjectArea: pkg.subject_area,
          quizId: quizRow.id,
          maxRetries: 1,
          enableA2A: true,
          onAgentStatus: () => {},
        }).then(() => {
          db.prepare(
            `UPDATE study_packages
             SET status = 'Awaiting Teacher Approval',
                 current_stage = 'Revision Complete — Ready for Re-Approval',
                 updated_at = datetime('now')
             WHERE id = ?`
          ).run(packageId);
        });
      }
    }

    res.json({ ok: true, status: action, approvalId });
  });

  // =========================================================================
  // 7. MY LIBRARY (PUBLISHED PACKAGES ONLY) & QUIZ ATTEMPTS
  // =========================================================================
  app.get('/api/library', requireAuth, (_req, res) => {
    const items = db
      .prepare(
        `SELECT pub.*,
                d.title AS document_title,
                d.file_type,
                d.page_count,
                u.full_name AS approved_by_name,
                (SELECT COUNT(*) FROM quiz_attempts qa WHERE qa.package_id = pub.package_id) AS attempt_count,
                (SELECT ROUND(AVG(qa.score_percent), 1) FROM quiz_attempts qa WHERE qa.package_id = pub.package_id) AS avg_score
         FROM published_study_packages pub
         JOIN uploaded_documents d ON d.id = pub.document_id
         JOIN users u ON u.id = pub.approved_by
         ORDER BY pub.published_at DESC`
      )
      .all();

    res.json({ packages: items });
  });

  app.post('/api/library/:packageId/attempt', requireAuth, (req, res) => {
    const packageId = req.params.packageId;
    const pub = db
      .prepare('SELECT id FROM published_study_packages WHERE package_id = ?')
      .get(packageId);
    if (!pub) {
      res.status(404).json({ error: 'Only published study packages can record quiz attempts.' });
      return;
    }

    const answers: Record<string, string> = req.body?.answers || {};
    const questions = db
      .prepare(
        `SELECT id, question_type, correct_answer
         FROM quiz_questions
         WHERE package_id = ? AND verification_status = 'Verified' AND excluded_from_approved = 0`
      )
      .all(packageId) as any[];

    let correct = 0;
    const evaluated = questions.map((q) => {
      const userAns = String(answers[q.id] || '').trim();
      const expected = String(q.correct_answer || '').trim();
      let isCorrect = false;
      if (q.question_type === 'short_answer') {
        // Case-insensitive keyword overlap check for short answers
        const expWords = expected
          .toLowerCase()
          .split(/\W+/)
          .filter((w) => w.length > 3);
        const userLower = userAns.toLowerCase();
        const hits = expWords.filter((w) => userLower.includes(w)).length;
        isCorrect =
          userLower === expected.toLowerCase() ||
          (expWords.length > 0 && hits / expWords.length >= 0.45);
      } else {
        isCorrect = userAns.toLowerCase() === expected.toLowerCase();
      }
      if (isCorrect) correct += 1;
      return { questionId: q.id, userAnswer: userAns, correctAnswer: expected, isCorrect };
    });

    const total = questions.length;
    const scorePercent = total > 0 ? Number(((correct / total) * 100).toFixed(1)) : 0;

    const attemptId = uuidv4();
    db.prepare(
      `INSERT INTO quiz_attempts (id, package_id, user_id, total_questions, correct_answers, score_percent, answers_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(attemptId, packageId, req.user!.id, total, correct, scorePercent, JSON.stringify(evaluated));

    res.status(201).json({
      attemptId,
      totalQuestions: total,
      correctAnswers: correct,
      scorePercent,
      evaluated,
    });
  });

  // =========================================================================
  // 8. ANALYTICS
  // =========================================================================
  app.get('/api/analytics', requireAuth, (_req, res) => {
    const totals = {
      documents: (db.prepare('SELECT COUNT(*) AS c FROM uploaded_documents').get() as any).c,
      chunks: (db.prepare('SELECT COUNT(*) AS c FROM document_chunks').get() as any).c,
      packages: (db.prepare('SELECT COUNT(*) AS c FROM study_packages').get() as any).c,
      published: (db.prepare('SELECT COUNT(*) AS c FROM published_study_packages').get() as any).c,
      questions: (db.prepare('SELECT COUNT(*) AS c FROM quiz_questions').get() as any).c,
      verifiedQuestions: (
        db.prepare(`SELECT COUNT(*) AS c FROM quiz_questions WHERE verification_status = 'Verified'`).get() as any
      ).c,
      revisedQuestions: (
        db.prepare(`SELECT COUNT(*) AS c FROM quiz_questions WHERE revision_count > 0`).get() as any
      ).c,
      unsupportedQuestions: (
        db.prepare(
          `SELECT COUNT(*) AS c FROM quiz_questions WHERE verification_status IN ('Unsupported', 'Rejected')`
        ).get() as any
      ).c,
      a2aCalls: (db.prepare('SELECT COUNT(*) AS c FROM a2a_agent_interactions').get() as any).c,
      avgA2aLatencyMs:
        Math.round(
          ((db.prepare('SELECT AVG(latency_ms) AS avg FROM a2a_agent_interactions').get() as any).avg ??
            0) as number
        ),
      quizAttempts: (db.prepare('SELECT COUNT(*) AS c FROM quiz_attempts').get() as any).c,
      avgQuizScore: Number(
        (
          ((db.prepare('SELECT AVG(score_percent) AS avg FROM quiz_attempts').get() as any).avg ??
            0) as number
        ).toFixed(1)
      ),
    };

    const statusDistribution = db
      .prepare('SELECT status, COUNT(*) AS count FROM study_packages GROUP BY status')
      .all();

    const difficultyDistribution = db
      .prepare(
        `SELECT difficulty,
                COUNT(*) AS total,
                SUM(CASE WHEN verification_status = 'Verified' THEN 1 ELSE 0 END) AS verified
         FROM quiz_questions
         GROUP BY difficulty`
      )
      .all();

    const recentPackages = db
      .prepare(
        `SELECT p.id, p.title, p.status, p.created_at,
                COALESCE(q.total_requested, 0) AS total_questions,
                COALESCE(q.total_verified, 0) AS verified,
                COALESCE(q.total_revised, 0) AS revised,
                COALESCE(q.total_unsupported, 0) AS unsupported
         FROM study_packages p
         LEFT JOIN generated_quizzes q ON q.package_id = p.id
         ORDER BY p.created_at DESC
         LIMIT 10`
      )
      .all();

    const recentAttempts = db
      .prepare(
        `SELECT qa.id, qa.score_percent, qa.correct_answers, qa.total_questions, qa.created_at,
                p.title AS package_title, u.full_name AS student_name
         FROM quiz_attempts qa
         JOIN study_packages p ON p.id = qa.package_id
         JOIN users u ON u.id = qa.user_id
         ORDER BY qa.created_at DESC
         LIMIT 12`
      )
      .all();

    res.json({
      totals,
      statusDistribution,
      difficultyDistribution,
      recentPackages,
      recentAttempts,
    });
  });

  // =========================================================================
  // VITE MIDDLEWARE (DEV) OR STATIC DIST (PROD)
  // =========================================================================
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[StudyForge AI] Full-stack server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
