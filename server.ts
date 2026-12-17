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
import { runContentAnalystAgent } from './server/agents/contentAnalyst.ts';
import { reviseQuestionWithFeedback } from './server/agents/quizCreator.ts';
import {
  createAuthToken,
  hashPassword,
  requireAuth,
  requireTeacher,
  verifyPassword,
} from './server/auth.ts';
import { DATABASE_FILE_PATH, db, initDatabase, UPLOADS_BASE_DIR } from './server/db.ts';
import { workflowBus } from './server/events.ts';
import {
  getActiveEmbeddingModel,
  getActiveGeminiModel,
  isGeminiConfigured,
} from './server/gemini.ts';
import {
  indexDocumentForRag,
  INSUFFICIENT_INFO_MESSAGE,
  reindexDocumentEmbeddings,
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
  notifyN8nTeacherDecision,
  triggerN8nGenerationWorkflow,
  type GenerationConfig,
} from './server/workflow/n8nOrchestrator.ts';

const PORT = Number(process.env.PORT) || 3000;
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

function canAccessDocument(user: { id: string; role: 'teacher' | 'student' }, doc: any): boolean {
  if (!doc) return false;
  if (user.role === 'teacher') return true;
  if (doc.uploaded_by === user.id) return true;
  const hasPublished = db
    .prepare('SELECT id FROM published_study_packages WHERE document_id = ?')
    .get(doc.id);
  return Boolean(hasPublished);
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

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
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
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-StudyForge-Webhook-Secret');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });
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

    const n8nWebhookUrl = process.env.N8N_WEBHOOK_URL?.trim() || '';
    const chromaUrl = process.env.CHROMA_URL?.trim() || '';
    let chromaOnline = false;
    if (chromaUrl) {
      try {
        const base = chromaUrl.replace(/\/$/, '');
        const cRes = await fetch(`${base}/api/v2/heartbeat`, { signal: AbortSignal.timeout(2500) }).catch(() =>
          fetch(`${base}/api/v1/heartbeat`, { signal: AbortSignal.timeout(2500) })
        );
        chromaOnline = Boolean(cRes?.ok);
      } catch {
        chromaOnline = false;
      }
    }

    res.json({
      geminiConfigured: isGeminiConfigured(),
      geminiModel: getActiveGeminiModel(),
      a2a: a2aStatus,
      n8n: {
        mode: n8nWebhookUrl ? 'external_n8n' : 'unavailable',
        externalWebhookConfigured: Boolean(n8nWebhookUrl),
        localFallbackAvailable: true,
        statusLabel: n8nWebhookUrl
          ? 'External n8n Webhook Configured'
          : 'Unavailable (N8N_WEBHOOK_URL not configured — local step orchestrator active)',
      },
      rag: {
        embeddingModel: getActiveEmbeddingModel(),
        chromaConfigured: Boolean(chromaUrl),
        chromaOnline,
        primaryStore: chromaOnline ? 'ChromaDB + SQLite Vector Index' : 'SQLite Vector Index (PostgreSQL-compatible schema)',
      },
      database: {
        path: path.basename(DATABASE_FILE_PATH),
        engine: 'SQLite (WAL)',
      },
      port: PORT,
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
          `SELECT DISTINCT d.*, u.full_name AS uploader_name,
                  (SELECT COUNT(*) FROM study_packages p WHERE p.document_id = d.id AND (p.status = 'Published' OR p.created_by = ?)) AS package_count
           FROM uploaded_documents d
           JOIN users u ON u.id = d.uploaded_by
           LEFT JOIN published_study_packages pub ON pub.document_id = d.id
           WHERE d.uploaded_by = ? OR pub.id IS NOT NULL
           ORDER BY d.created_at DESC`
        )
        .all(req.user!.id, req.user!.id);
      res.json({ documents: docs });
    }
  });

  app.post('/api/documents/upload', requireAuth, (req, res) => {
    upload.single('file')(req, res, async (uploadErr: any) => {
      if (uploadErr) {
        const msg =
          uploadErr?.code === 'LIMIT_FILE_SIZE'
            ? 'File exceeds the 15 MB maximum upload limit.'
            : uploadErr.message || 'File upload failed.';
        res.status(400).json({ error: msg });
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
           (id, uploaded_by, title, original_filename, stored_filename, file_type, file_size, subject_area, upload_status, extraction_status, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'uploaded', 'extracting', 'indexing')`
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
        res.status(201).json({
          document: doc,
          indexing: indexResult,
          warning: indexResult.embeddingWarning,
        });
      } catch (err: any) {
        db.prepare('DELETE FROM uploaded_documents WHERE id = ?').run(docId);
        try {
          const safePath = resolveSafeUploadPath(file.filename, UPLOADS_BASE_DIR);
          if (fs.existsSync(safePath)) fs.unlinkSync(safePath);
        } catch {
          // ignore cleanup failure
        }
        res.status(422).json({
          error: err?.message || 'Failed to extract and index uploaded document.',
        });
      }
    });
  });

  app.post('/api/documents/:id/reindex', requireAuth, async (req, res) => {
    const doc = db.prepare('SELECT * FROM uploaded_documents WHERE id = ?').get(req.params.id) as any;
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    if (req.user!.role !== 'teacher' && doc.uploaded_by !== req.user!.id) {
      res.status(403).json({ error: 'You do not have permission to re-index this document.' });
      return;
    }
    if (!isGeminiConfigured()) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured in .env. Please configure GEMINI_API_KEY before generating embeddings.',
      });
      return;
    }
    try {
      const result = await reindexDocumentEmbeddings(doc.id);
      const updated = db.prepare('SELECT * FROM uploaded_documents WHERE id = ?').get(doc.id);
      res.json({ document: updated, chunkCount: result.chunkCount });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to re-index document embeddings.' });
    }
  });

  app.post('/api/documents/load-sample', requireAuth, async (req, res) => {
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
         (id, uploaded_by, title, original_filename, stored_filename, file_type, file_size, subject_area, upload_status, extraction_status, status)
         VALUES (?, ?, ?, ?, ?, 'txt', ?, ?, 'uploaded', 'extracting', 'indexing')`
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
      res.status(201).json({
        document: doc,
        indexing: indexResult,
        warning: indexResult.embeddingWarning,
      });
    } catch (err: any) {
      db.prepare('DELETE FROM uploaded_documents WHERE id = ?').run(docId);
      if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
      res.status(500).json({
        error: err?.message || 'Failed to index sample course material.',
      });
    }
  });

  app.get('/api/documents/:id/topics', requireAuth, (req, res) => {
    const doc = db.prepare('SELECT * FROM uploaded_documents WHERE id = ?').get(req.params.id) as any;
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    if (!canAccessDocument(req.user!, doc)) {
      res.status(403).json({ error: 'Access restricted.' });
      return;
    }
    const rows = db
      .prepare(
        `SELECT DISTINCT section_title, MIN(page_number) AS first_page
         FROM document_chunks
         WHERE document_id = ?
         GROUP BY section_title
         ORDER BY first_page ASC`
      )
      .all(doc.id) as Array<{ section_title: string; first_page: number }>;

    res.json({ topics: rows });
  });

  app.get('/api/documents/:id/chunks', requireAuth, (req, res) => {
    const docId = req.params.id;
    const doc = db.prepare('SELECT * FROM uploaded_documents WHERE id = ?').get(docId) as any;
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    if (!canAccessDocument(req.user!, doc)) {
      res.status(403).json({ error: 'Access restricted to your uploads or published course materials.' });
      return;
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
    if (!canAccessDocument(req.user!, doc)) {
      res.status(403).json({ error: 'Access restricted to your uploads or published course materials.' });
      return;
    }

    const storedPages = db
      .prepare(
        `SELECT page_number, section_title, content
         FROM document_pages
         WHERE document_id = ?
         ORDER BY page_number ASC`
      )
      .all(docId) as Array<{ page_number: number; section_title: string; content: string }>;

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

    const chunkIdsByPage = new Map<number, string[]>();
    for (const c of chunks) {
      const list = chunkIdsByPage.get(c.page_number) || [];
      list.push(c.id);
      chunkIdsByPage.set(c.page_number, list);
    }

    if (storedPages.length > 0) {
      res.json({
        document: doc,
        pages: storedPages.map((p) => ({
          pageNumber: p.page_number,
          sectionTitle: p.section_title || `Page ${p.page_number}`,
          chunkIds: chunkIdsByPage.get(p.page_number) || [],
          text: p.content,
        })),
      });
      return;
    }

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
    const doc = db.prepare('SELECT * FROM uploaded_documents WHERE id = ?').get(docId) as any;
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    if (!canAccessDocument(req.user!, doc)) {
      res.status(403).json({ error: 'Access restricted.' });
      return;
    }

    const query = String(req.body?.query || '').trim();
    const topK = Math.max(1, Math.min(10, Number(req.body?.topK) || 4));
    if (!query) {
      res.status(400).json({ error: 'Search query is required.' });
      return;
    }
    if (!isGeminiConfigured()) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured in .env. Semantic vector search requires Gemini embeddings.',
      });
      return;
    }

    try {
      const docIdsParam = Array.isArray(req.body?.documentIds) && req.body.documentIds.length > 0
        ? req.body.documentIds.map((x: any) => String(x))
        : docId;
      const results = await retrieveRelevantChunks(docIdsParam, query, topK);
      if (results.length === 0) {
        res.status(404).json({ error: INSUFFICIENT_INFO_MESSAGE, results: [] });
        return;
      }
      res.json({
        query,
        results: results.map((r) => ({
          id: r.id,
          document_id: r.documentId,
          document_title: r.documentTitle,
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

  app.delete('/api/documents/:id', requireAuth, (req, res) => {
    const doc = db
      .prepare('SELECT * FROM uploaded_documents WHERE id = ?')
      .get(req.params.id) as any;
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    if (req.user!.role !== 'teacher' && doc.uploaded_by !== req.user!.id) {
      res.status(403).json({ error: 'You can only remove documents you uploaded.' });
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
  // 4. STUDY PACKAGES, NOTES GENERATOR & MULTI-AGENT WORKFLOW GENERATION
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
        : db
            .prepare(`${baseQuery} WHERE p.status = 'Published' OR p.created_by = ? ORDER BY p.updated_at DESC`)
            .all(req.user!.id);

    res.json({
      packages: rows.map((r: any) => ({
        ...r,
        config: parseJsonSafe(r.config_json, {}),
        agentStates: parseJsonSafe(r.agent_states_json, {}),
      })),
    });
  });

  app.post('/api/packages/generate', requireAuth, async (req, res) => {
    if (!isGeminiConfigured()) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured in .env. Please add your Gemini API key before running AI generation.',
      });
      return;
    }

    const documentId = String(req.body?.documentId || '').trim();
    const doc = db.prepare('SELECT * FROM uploaded_documents WHERE id = ?').get(documentId) as any;
    if (!doc) {
      res.status(404).json({ error: 'Selected course document was not found.' });
      return;
    }
    if (!canAccessDocument(req.user!, doc)) {
      res.status(403).json({ error: 'You do not have permission to generate from this document.' });
      return;
    }

    const chunkCount = (
      db.prepare('SELECT COUNT(*) AS c FROM document_chunks WHERE document_id = ?').get(documentId) as any
    )?.c;
    if (!chunkCount || chunkCount === 0) {
      res.status(400).json({
        error: 'Selected document has no indexed chunks in the vector database. Upload or re-index the document first.',
      });
      return;
    }

    const requestedDocIds: string[] = Array.isArray(req.body?.documentIds)
      ? req.body.documentIds.map((x: any) => String(x).trim()).filter(Boolean)
      : [documentId];
    const uniqueDocIds = Array.from(new Set([documentId, ...requestedDocIds]));

    // Verify ownership/access on any additional selected documents
    for (const extraId of uniqueDocIds) {
      const extraDoc = db.prepare('SELECT * FROM uploaded_documents WHERE id = ?').get(extraId) as any;
      if (!extraDoc || !canAccessDocument(req.user!, extraDoc)) {
        res.status(403).json({ error: `Access denied for selected document ${extraId}.` });
        return;
      }
    }

    const questionCount = Math.max(1, Math.min(20, Number(req.body?.questionCount) || 10));
    const maxRetries = Math.max(0, Math.min(3, Number(req.body?.maxRetries) ?? 3));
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

    // Duplicate-processing guard
    const activeRun = db
      .prepare(
        `SELECT id FROM study_packages
         WHERE document_id = ? AND created_by = ? AND title = ? AND status IN ('Processing', 'Under AI Review')
         LIMIT 1`
      )
      .get(documentId, req.user!.id, title) as any;
    if (activeRun) {
      res.status(409).json({
        error: 'A generation workflow for this study package is already running.',
        packageId: activeRun.id,
      });
      return;
    }

    const config: GenerationConfig = {
      title,
      subjectArea,
      documentIds: uniqueDocIds,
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
       VALUES (?, ?, ?, ?, ?, 'Processing', ?, 'Initiating Workflow', ?)`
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

  app.post('/api/packages/:id/retry', requireAuth, async (req, res) => {
    const pkg = db.prepare('SELECT * FROM study_packages WHERE id = ?').get(req.params.id) as any;
    if (!pkg) {
      res.status(404).json({ error: 'Study package not found.' });
      return;
    }
    if (req.user!.role !== 'teacher' && pkg.created_by !== req.user!.id) {
      res.status(403).json({ error: 'Permission denied.' });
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

  // Regenerate Study Notes for a specific topic/chapter on an existing package
  app.post('/api/packages/:id/notes/regenerate', requireAuth, async (req, res) => {
    if (!isGeminiConfigured()) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured in .env. Please add your Gemini API key to regenerate study notes.',
      });
      return;
    }

    const pkg = db
      .prepare(
        `SELECT p.*, d.title AS doc_title
         FROM study_packages p
         JOIN uploaded_documents d ON d.id = p.document_id
         WHERE p.id = ?`
      )
      .get(req.params.id) as any;

    if (!pkg) {
      res.status(404).json({ error: 'Study package not found.' });
      return;
    }
    if (req.user!.role !== 'teacher' && pkg.created_by !== req.user!.id) {
      res.status(403).json({ error: 'Only the package creator or a teacher can regenerate notes.' });
      return;
    }

    const config: GenerationConfig = parseJsonSafe(pkg.config_json, {
      title: pkg.title,
      subjectArea: pkg.subject_area,
      focusTopics: [],
      difficulty: 'Mixed',
      questionCount: 10,
      questionTypes: ['mcq'],
      maxRetries: 2,
      enableA2A: true,
    });

    const requestedTopics: string[] = Array.isArray(req.body?.focusTopics)
      ? req.body.focusTopics.map((t: any) => String(t).trim()).filter(Boolean)
      : String(req.body?.focusTopics || '')
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean);

    try {
      const notes = await runContentAnalystAgent({
        documentId: pkg.document_id,
        documentIds: config.documentIds,
        documentTitle: pkg.doc_title,
        subjectArea: config.subjectArea,
        focusTopics: requestedTopics,
      });

      const existing = db.prepare('SELECT version FROM generated_notes WHERE package_id = ?').get(pkg.id) as any;
      const nextVersion = (existing?.version || 0) + 1;
      const noteId = uuidv4();
      db.prepare('DELETE FROM generated_notes WHERE package_id = ?').run(pkg.id);
      db.prepare(
        `INSERT INTO generated_notes
         (id, package_id, document_id, overview, summary, sections_json, chapter_summaries_json, definitions_json, key_concepts_json, examples_json, comparisons_json, tables_json, revision_notes_json, exam_topics_json, source_references_json, version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        noteId,
        pkg.id,
        pkg.document_id,
        notes.overview,
        notes.summary || notes.overview,
        JSON.stringify(notes.sections),
        JSON.stringify(notes.chapterSummaries),
        JSON.stringify(notes.definitions),
        JSON.stringify(notes.keyConcepts),
        JSON.stringify(notes.examples || []),
        JSON.stringify(notes.comparisons || []),
        JSON.stringify(notes.tables || []),
        JSON.stringify(notes.revisionNotes || []),
        JSON.stringify(notes.examTopics),
        JSON.stringify(notes.sourceReferences),
        nextVersion
      );

      const approvalInvalidated = invalidateApprovalIfNeeded(
        pkg.id,
        req.user!.id,
        'Study notes were regenerated; re-approval is required before publishing.'
      );

      res.json({ regenerated: true, noteId, version: nextVersion, approvalInvalidated });
    } catch (err: any) {
      const status = err?.message === INSUFFICIENT_INFO_MESSAGE ? 422 : 500;
      res.status(status).json({ error: err?.message || 'Failed to regenerate study notes.' });
    }
  });

  // Trigger or re-run Accuracy Review & A2A on demand
  app.post('/api/packages/:id/review', requireAuth, requireTeacher, async (req, res) => {
    const pkg = db.prepare('SELECT * FROM study_packages WHERE id = ?').get(req.params.id) as any;
    if (!pkg) {
      res.status(404).json({ error: 'Study package not found.' });
      return;
    }
    try {
      const summary = await executeAccuracyReviewerStep(pkg.id);
      await executeFinalizeForApprovalStep(pkg.id);
      res.json({ ok: true, summary });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Accuracy review failed.' });
    }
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

    if (req.user!.role === 'student' && pkg.status !== 'Published' && pkg.created_by !== req.user!.id) {
      res.status(403).json({
        error: 'Unapproved or unpublished study materials from other instructors are only accessible after publication.',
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

    const isTakingMode = req.query.mode === 'take';
    const isPublishedForStudent = req.user!.role === 'student' && pkg.status === 'Published';

    const filteredQuestions =
      isPublishedForStudent || isTakingMode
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
        config: parseJsonSafe(pkg.config_json, {}),
        agentStates: parseJsonSafe(pkg.agent_states_json, {}),
      },
      notes: noteRow
        ? {
            id: noteRow.id,
            overview: noteRow.overview,
            summary: noteRow.summary || noteRow.overview || '',
            sections: parseJsonSafe(noteRow.sections_json, []),
            chapterSummaries: parseJsonSafe(noteRow.chapter_summaries_json, []),
            definitions: parseJsonSafe(noteRow.definitions_json, []),
            keyConcepts: parseJsonSafe(noteRow.key_concepts_json, []),
            examples: parseJsonSafe(noteRow.examples_json, []),
            comparisons: parseJsonSafe(noteRow.comparisons_json, []),
            tables: parseJsonSafe(noteRow.tables_json, []),
            revisionNotes: parseJsonSafe(noteRow.revision_notes_json, []),
            examTopics: parseJsonSafe(noteRow.exam_topics_json, []),
            sourceReferences: parseJsonSafe(noteRow.source_references_json, []),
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
        options: parseJsonSafe(q.options_json, []),
        // Never leak correct answers or explanations during active quiz-taking mode or to students before submission
        correctAnswer: isTakingMode || req.user!.role === 'student' ? '' : q.correct_answer,
        explanation: isTakingMode || req.user!.role === 'student' ? '' : q.explanation_text || '',
        supportingQuote: isTakingMode || req.user!.role === 'student' ? '' : q.supporting_quote || '',
        pageNumbers: parseJsonSafe(q.page_numbers_json, []),
        sourceReferences: parseJsonSafe(q.source_references_json, []),
        verificationStatus: q.verification_status,
        confidenceScore: q.confidence_score,
        revisionCount: q.revision_count,
        excludedFromApproved: Boolean(q.excluded_from_approved),
      })),
      reviews: reviews.map((r) => ({
        ...r,
        retrievedEvidence: parseJsonSafe(r.retrieved_evidence_json, []),
      })),
      revisions,
      a2aInteractions: a2aInteractions.map((a) => ({
        ...a,
        requestPayload: parseJsonSafe(a.request_payload_json, {}),
        responsePayload: parseJsonSafe(a.response_payload_json, {}),
      })),
      workflowExecutions: workflowExecutions.map((w) => ({
        ...w,
        events: parseJsonSafe(w.events_json, []),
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

    const pkg = db
      .prepare('SELECT status, current_stage, agent_states_json FROM study_packages WHERE id = ?')
      .get(packageId) as any;
    if (pkg) {
      res.write(
        `data: ${JSON.stringify({
          packageId,
          timestamp: new Date().toISOString(),
          type: 'stage_change',
          data: {
            status: pkg.status,
            currentStage: pkg.current_stage,
            agentStates: parseJsonSafe(pkg.agent_states_json, {}),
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
    const { executionDbId, packageId, node, status, detail, workflowStatus, resumeUrl } = req.body || {};
    if (!executionDbId || !packageId || !node) {
      res.status(400).json({ error: 'executionDbId, packageId, and node are required.' });
      return;
    }
    if (typeof resumeUrl === 'string' && resumeUrl.trim()) {
      db.prepare('UPDATE n8n_workflow_executions SET resume_url = ? WHERE id = ?').run(
        resumeUrl.trim(),
        executionDbId
      );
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
    const summary = typeof req.body?.summary === 'string' ? req.body.summary : existing.summary;
    const sections = Array.isArray(req.body?.sections)
      ? JSON.stringify(req.body.sections)
      : existing.sections_json;
    const definitions = Array.isArray(req.body?.definitions)
      ? JSON.stringify(req.body.definitions)
      : existing.definitions_json;
    const keyConcepts = Array.isArray(req.body?.keyConcepts)
      ? JSON.stringify(req.body.keyConcepts)
      : existing.key_concepts_json;
    const examples = Array.isArray(req.body?.examples)
      ? JSON.stringify(req.body.examples)
      : existing.examples_json;
    const comparisons = Array.isArray(req.body?.comparisons)
      ? JSON.stringify(req.body.comparisons)
      : existing.comparisons_json;
    const tables = Array.isArray(req.body?.tables)
      ? JSON.stringify(req.body.tables)
      : existing.tables_json;
    const revisionNotes = Array.isArray(req.body?.revisionNotes)
      ? JSON.stringify(req.body.revisionNotes)
      : existing.revision_notes_json;

    db.prepare(
      `UPDATE generated_notes
       SET overview = ?, summary = ?, sections_json = ?, definitions_json = ?, key_concepts_json = ?,
           examples_json = ?, comparisons_json = ?, tables_json = ?, revision_notes_json = ?,
           version = version + 1, updated_at = datetime('now')
       WHERE package_id = ?`
    ).run(
      overview,
      summary || '',
      sections,
      definitions,
      keyConcepts,
      examples || '[]',
      comparisons || '[]',
      tables || '[]',
      revisionNotes || '[]',
      packageId
    );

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

    const verifiedCountRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM quiz_questions
         WHERE package_id = ? AND verification_status = 'Verified' AND excluded_from_approved = 0`
      )
      .get(packageId) as any;

    if ((action === 'Approved' || action === 'Published') && (verifiedCountRow?.cnt || 0) === 0) {
      res.status(400).json({
        error: 'Only verified questions may proceed to teacher approval. This package currently has 0 verified questions.',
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

    const latestExec = db
      .prepare('SELECT id FROM n8n_workflow_executions WHERE package_id = ? ORDER BY started_at DESC LIMIT 1')
      .get(packageId) as any;
    if (latestExec) {
      await notifyN8nTeacherDecision(latestExec.id, action, comments || '');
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
    } else if (action === 'Rejected' || action === 'Revision Requested') {
      db.prepare('DELETE FROM published_study_packages WHERE package_id = ?').run(packageId);
    }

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
          maxRetries: 2,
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
  // 7. MY LIBRARY (PUBLISHED PACKAGES) & QUIZ ATTEMPTS (Published or Own)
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
    const pkg = db.prepare('SELECT * FROM study_packages WHERE id = ?').get(packageId) as any;
    const pub = db
      .prepare('SELECT id FROM published_study_packages WHERE package_id = ?')
      .get(packageId);

    const canTake =
      Boolean(pub) ||
      (pkg && (req.user!.role === 'teacher' || pkg.created_by === req.user!.id));

    if (!canTake) {
      res.status(403).json({
        error: 'You can only take published quizzes or personal quizzes you generated.',
      });
      return;
    }

    const answers: Record<string, string> = req.body?.answers || {};
    const questions = db
      .prepare(
        `SELECT q.id, q.question_index, q.question_type, q.question_text, q.options_json, q.correct_answer, q.topic, q.difficulty,
                e.explanation_text, e.supporting_quote, e.page_numbers_json
         FROM quiz_questions q
         LEFT JOIN answer_explanations e ON e.question_id = q.id
         WHERE q.package_id = ? AND q.verification_status = 'Verified' AND q.excluded_from_approved = 0
         ORDER BY q.question_index ASC`
      )
      .all(packageId) as any[];

    if (questions.length === 0) {
      res.status(400).json({ error: 'This quiz has no verified questions available for grading.' });
      return;
    }

    let correct = 0;
    const evaluated = questions.map((q) => {
      const userAns = String(answers[q.id] || '').trim();
      const expected = String(q.correct_answer || '').trim();
      let isCorrect = false;
      if (q.question_type === 'short_answer') {
        const expWords = expected
          .toLowerCase()
          .split(/\W+/)
          .filter((w) => w.length > 3);
        const userLower = userAns.toLowerCase();
        const hits = expWords.filter((w) => userLower.includes(w)).length;
        isCorrect =
          Boolean(userLower) &&
          (userLower === expected.toLowerCase() ||
            (expWords.length > 0 && hits / expWords.length >= 0.45));
      } else {
        isCorrect = userAns.toLowerCase() === expected.toLowerCase();
      }
      if (isCorrect) correct += 1;
      return {
        questionId: q.id,
        questionIndex: q.question_index,
        questionText: q.question_text,
        questionType: q.question_type,
        topic: q.topic,
        difficulty: q.difficulty,
        userAnswer: userAns,
        correctAnswer: expected,
        isCorrect,
        explanation: q.explanation_text || '',
        supportingQuote: q.supporting_quote || '',
        pageNumbers: parseJsonSafe(q.page_numbers_json, [1]),
      };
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
  app.get('/api/analytics', requireAuth, (req, res) => {
    const isTeacher = req.user!.role === 'teacher';
    const userId = req.user!.id;

    const totals = {
      documents: (
        (isTeacher
          ? db.prepare('SELECT COUNT(*) AS c FROM uploaded_documents').get()
          : db
              .prepare(
                `SELECT COUNT(DISTINCT d.id) AS c FROM uploaded_documents d
                 LEFT JOIN published_study_packages pub ON pub.document_id = d.id
                 WHERE d.uploaded_by = ? OR pub.id IS NOT NULL`
              )
              .get(userId)) as any
      ).c,
      chunks: (db.prepare('SELECT COUNT(*) AS c FROM document_chunks').get() as any).c,
      packages: (
        (isTeacher
          ? db.prepare('SELECT COUNT(*) AS c FROM study_packages').get()
          : db
              .prepare(`SELECT COUNT(*) AS c FROM study_packages WHERE status = 'Published' OR created_by = ?`)
              .get(userId)) as any
      ).c,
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
      quizAttempts: (
        (isTeacher
          ? db.prepare('SELECT COUNT(*) AS c FROM quiz_attempts').get()
          : db.prepare('SELECT COUNT(*) AS c FROM quiz_attempts WHERE user_id = ?').get(userId)) as any
      ).c,
      avgQuizScore: Number(
        (
          (((isTeacher
            ? db.prepare('SELECT AVG(score_percent) AS avg FROM quiz_attempts').get()
            : db.prepare('SELECT AVG(score_percent) AS avg FROM quiz_attempts WHERE user_id = ?').get(userId)) as any
          )?.avg ?? 0) as number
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

    const recentAttempts = isTeacher
      ? db
          .prepare(
            `SELECT qa.id, qa.score_percent, qa.correct_answers, qa.total_questions, qa.created_at,
                    p.title AS package_title, u.full_name AS student_name
             FROM quiz_attempts qa
             JOIN study_packages p ON p.id = qa.package_id
             JOIN users u ON u.id = qa.user_id
             ORDER BY qa.created_at DESC
             LIMIT 12`
          )
          .all()
      : db
          .prepare(
            `SELECT qa.id, qa.score_percent, qa.correct_answers, qa.total_questions, qa.created_at,
                    p.title AS package_title, u.full_name AS student_name
             FROM quiz_attempts qa
             JOIN study_packages p ON p.id = qa.package_id
             JOIN users u ON u.id = qa.user_id
             WHERE qa.user_id = ?
             ORDER BY qa.created_at DESC
             LIMIT 12`
          )
          .all(userId);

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
      server: {
        middlewareMode: true,
        hmr:
          process.env.DISABLE_HMR === 'true'
            ? false
            : { port: Number(process.env.VITE_HMR_PORT) || 24679 },
      },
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
