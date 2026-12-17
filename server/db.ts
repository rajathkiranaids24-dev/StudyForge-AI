import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const UPLOADS_DIR = path.resolve(DATA_DIR, 'uploads');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

const DB_PATH = process.env.DATABASE_PATH
  ? path.resolve(process.cwd(), process.env.DATABASE_PATH)
  : path.resolve(DATA_DIR, 'studyforge.db');

// Clean up orphaned WAL/SHM files if the main DB file is absent (prevents stale WAL corruption)
if (!fs.existsSync(DB_PATH)) {
  for (const suffix of ['-wal', '-shm']) {
    const stalePath = `${DB_PATH}${suffix}`;
    if (fs.existsSync(stalePath)) {
      try {
        fs.unlinkSync(stalePath);
      } catch {
        // ignore
      }
    }
  }
}

export const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

export const UPLOADS_BASE_DIR = UPLOADS_DIR;
export const DATABASE_FILE_PATH = DB_PATH;

export function initDatabase(): void {
  db.exec(`
    -- 1. Users
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      full_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('teacher', 'student')),
      institution TEXT DEFAULT 'StudyForge Academy',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 2. Teachers
    CREATE TABLE IF NOT EXISTS teachers (
      id TEXT PRIMARY KEY,
      user_id TEXT UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      department TEXT DEFAULT 'Computer Science & Engineering',
      title TEXT DEFAULT 'Faculty Instructor',
      verified INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 3. Students
    CREATE TABLE IF NOT EXISTS students (
      id TEXT PRIMARY KEY,
      user_id TEXT UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      cohort TEXT DEFAULT 'Fall 2026',
      program TEXT DEFAULT 'Undergraduate Studies',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 4. Uploaded Documents
    CREATE TABLE IF NOT EXISTS uploaded_documents (
      id TEXT PRIMARY KEY,
      uploaded_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      original_filename TEXT NOT NULL,
      stored_filename TEXT NOT NULL,
      file_type TEXT NOT NULL CHECK (file_type IN ('pdf', 'docx', 'pptx', 'txt')),
      file_size INTEGER NOT NULL,
      page_count INTEGER NOT NULL DEFAULT 1,
      word_count INTEGER NOT NULL DEFAULT 0,
      chunk_count INTEGER NOT NULL DEFAULT 0,
      subject_area TEXT DEFAULT 'General',
      embedding_model TEXT DEFAULT 'gemini-embedding-001',
      vector_store TEXT DEFAULT 'sqlite-cosine',
      upload_status TEXT NOT NULL DEFAULT 'uploaded',
      extraction_status TEXT NOT NULL DEFAULT 'pending',
      extraction_error TEXT,
      extracted_text TEXT,
      status TEXT NOT NULL DEFAULT 'indexed',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 4b. Extracted Document Content (Page-by-Page)
    CREATE TABLE IF NOT EXISTS document_pages (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL REFERENCES uploaded_documents(id) ON DELETE CASCADE,
      page_number INTEGER NOT NULL,
      section_title TEXT NOT NULL DEFAULT 'General',
      content TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_pages_doc ON document_pages(document_id);

    -- 5. Document Chunks (with embeddings for semantic RAG retrieval)
    CREATE TABLE IF NOT EXISTS document_chunks (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL REFERENCES uploaded_documents(id) ON DELETE CASCADE,
      chunk_index INTEGER NOT NULL,
      page_number INTEGER NOT NULL DEFAULT 1,
      section_title TEXT NOT NULL DEFAULT 'General',
      content TEXT NOT NULL,
      token_estimate INTEGER NOT NULL DEFAULT 0,
      embedding_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_chunks_doc ON document_chunks(document_id);

    -- Study Packages (Orchestration Unit linking Document -> Notes -> Quiz -> Review -> Approval)
    CREATE TABLE IF NOT EXISTS study_packages (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL REFERENCES uploaded_documents(id) ON DELETE CASCADE,
      created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      subject_area TEXT NOT NULL DEFAULT 'General',
      status TEXT NOT NULL DEFAULT 'Processing' CHECK (
        status IN (
          'Processing',
          'Under AI Review',
          'Awaiting Teacher Approval',
          'Revision Requested',
          'Approved',
          'Rejected',
          'Published'
        )
      ),
      config_json TEXT NOT NULL,
      current_stage TEXT NOT NULL DEFAULT 'Queued',
      agent_states_json TEXT NOT NULL DEFAULT '{}',
      error_message TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_packages_doc ON study_packages(document_id);

    -- 6. Generated Notes
    CREATE TABLE IF NOT EXISTS generated_notes (
      id TEXT PRIMARY KEY,
      package_id TEXT NOT NULL REFERENCES study_packages(id) ON DELETE CASCADE,
      document_id TEXT NOT NULL REFERENCES uploaded_documents(id) ON DELETE CASCADE,
      overview TEXT NOT NULL,
      sections_json TEXT NOT NULL,
      chapter_summaries_json TEXT NOT NULL,
      definitions_json TEXT NOT NULL,
      key_concepts_json TEXT NOT NULL,
      exam_topics_json TEXT NOT NULL,
      source_references_json TEXT NOT NULL,
      verification_notes TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 7. Generated Quizzes
    CREATE TABLE IF NOT EXISTS generated_quizzes (
      id TEXT PRIMARY KEY,
      package_id TEXT NOT NULL REFERENCES study_packages(id) ON DELETE CASCADE,
      document_id TEXT NOT NULL REFERENCES uploaded_documents(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      difficulty TEXT NOT NULL,
      total_requested INTEGER NOT NULL,
      total_verified INTEGER NOT NULL DEFAULT 0,
      total_revised INTEGER NOT NULL DEFAULT 0,
      total_unsupported INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 8. Quiz Questions
    CREATE TABLE IF NOT EXISTS quiz_questions (
      id TEXT PRIMARY KEY,
      quiz_id TEXT NOT NULL REFERENCES generated_quizzes(id) ON DELETE CASCADE,
      package_id TEXT NOT NULL REFERENCES study_packages(id) ON DELETE CASCADE,
      document_id TEXT NOT NULL REFERENCES uploaded_documents(id) ON DELETE CASCADE,
      question_index INTEGER NOT NULL,
      question_type TEXT NOT NULL CHECK (question_type IN ('mcq', 'true_false', 'fill_blank', 'short_answer')),
      difficulty TEXT NOT NULL CHECK (difficulty IN ('Easy', 'Medium', 'Hard')),
      topic TEXT NOT NULL DEFAULT 'Core Concept',
      question_text TEXT NOT NULL,
      options_json TEXT,
      correct_answer TEXT NOT NULL,
      source_references_json TEXT NOT NULL DEFAULT '[]',
      verification_status TEXT NOT NULL DEFAULT 'Pending' CHECK (
        verification_status IN ('Pending', 'Verified', 'Needs Revision', 'Unsupported', 'Rejected')
      ),
      confidence_score REAL NOT NULL DEFAULT 0,
      revision_count INTEGER NOT NULL DEFAULT 0,
      excluded_from_approved INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_questions_quiz ON quiz_questions(quiz_id);

    -- 9. Answer Explanations
    CREATE TABLE IF NOT EXISTS answer_explanations (
      id TEXT PRIMARY KEY,
      question_id TEXT UNIQUE NOT NULL REFERENCES quiz_questions(id) ON DELETE CASCADE,
      explanation_text TEXT NOT NULL,
      supporting_quote TEXT,
      page_numbers_json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 10. Accuracy Reviews
    CREATE TABLE IF NOT EXISTS accuracy_reviews (
      id TEXT PRIMARY KEY,
      package_id TEXT NOT NULL REFERENCES study_packages(id) ON DELETE CASCADE,
      question_id TEXT REFERENCES quiz_questions(id) ON DELETE CASCADE,
      review_target TEXT NOT NULL CHECK (review_target IN ('notes', 'question')),
      status TEXT NOT NULL CHECK (status IN ('Verified', 'Needs Revision', 'Unsupported', 'Rejected')),
      confidence_score REAL NOT NULL DEFAULT 0,
      is_factually_supported INTEGER NOT NULL DEFAULT 0,
      is_ambiguous INTEGER NOT NULL DEFAULT 0,
      is_duplicate INTEGER NOT NULL DEFAULT 0,
      reviewer_feedback TEXT NOT NULL,
      retrieved_evidence_json TEXT NOT NULL DEFAULT '[]',
      a2a_consulted INTEGER NOT NULL DEFAULT 0,
      iteration INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 11. Revision History
    CREATE TABLE IF NOT EXISTS revision_history (
      id TEXT PRIMARY KEY,
      package_id TEXT NOT NULL REFERENCES study_packages(id) ON DELETE CASCADE,
      question_id TEXT REFERENCES quiz_questions(id) ON DELETE CASCADE,
      iteration INTEGER NOT NULL,
      previous_question TEXT NOT NULL,
      previous_answer TEXT NOT NULL,
      reviewer_feedback TEXT NOT NULL,
      revised_question TEXT NOT NULL,
      revised_answer TEXT NOT NULL,
      outcome_status TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 12. A2A Agent Interactions
    CREATE TABLE IF NOT EXISTS a2a_agent_interactions (
      id TEXT PRIMARY KEY,
      package_id TEXT NOT NULL REFERENCES study_packages(id) ON DELETE CASCADE,
      question_id TEXT REFERENCES quiz_questions(id) ON DELETE CASCADE,
      agent_card_url TEXT NOT NULL,
      agent_name TEXT NOT NULL,
      rpc_method TEXT NOT NULL,
      request_payload_json TEXT NOT NULL,
      response_payload_json TEXT NOT NULL,
      http_status INTEGER NOT NULL,
      latency_ms INTEGER NOT NULL,
      specialist_verdict TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 13. n8n Workflow Executions
    CREATE TABLE IF NOT EXISTS n8n_workflow_executions (
      id TEXT PRIMARY KEY,
      package_id TEXT NOT NULL REFERENCES study_packages(id) ON DELETE CASCADE,
      execution_id TEXT NOT NULL,
      mode TEXT NOT NULL CHECK (mode IN ('external_n8n', 'local_webhook_runner')),
      webhook_url TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'waiting_approval', 'completed', 'failed', 'retrying')),
      current_node TEXT NOT NULL DEFAULT 'Webhook Trigger',
      retry_count INTEGER NOT NULL DEFAULT 0,
      events_json TEXT NOT NULL DEFAULT '[]',
      error_message TEXT,
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      completed_at TEXT
    );

    -- 14. Teacher Approvals
    CREATE TABLE IF NOT EXISTS teacher_approvals (
      id TEXT PRIMARY KEY,
      package_id TEXT NOT NULL REFERENCES study_packages(id) ON DELETE CASCADE,
      teacher_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      action TEXT NOT NULL CHECK (action IN ('Approved', 'Revision Requested', 'Rejected', 'Published', 'Approval Invalidated')),
      comments TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 15. Published Study Packages
    CREATE TABLE IF NOT EXISTS published_study_packages (
      id TEXT PRIMARY KEY,
      package_id TEXT UNIQUE NOT NULL REFERENCES study_packages(id) ON DELETE CASCADE,
      document_id TEXT NOT NULL REFERENCES uploaded_documents(id) ON DELETE CASCADE,
      approved_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      approval_id TEXT NOT NULL REFERENCES teacher_approvals(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      subject_area TEXT NOT NULL,
      verified_question_count INTEGER NOT NULL DEFAULT 0,
      published_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Student / User Quiz Attempts (powers Analytics page with real performance metrics)
    CREATE TABLE IF NOT EXISTS quiz_attempts (
      id TEXT PRIMARY KEY,
      package_id TEXT NOT NULL REFERENCES study_packages(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      total_questions INTEGER NOT NULL,
      correct_answers INTEGER NOT NULL,
      score_percent REAL NOT NULL,
      answers_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // Safe schema migrations for existing databases
  const ensureColumn = (table: string, col: string, ddl: string) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === col)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    }
  };

  ensureColumn('document_chunks', 'section_title', `section_title TEXT NOT NULL DEFAULT 'General'`);
  ensureColumn('uploaded_documents', 'upload_status', `upload_status TEXT NOT NULL DEFAULT 'uploaded'`);
  ensureColumn('uploaded_documents', 'extraction_status', `extraction_status TEXT NOT NULL DEFAULT 'extracted'`);
  ensureColumn('uploaded_documents', 'extraction_error', `extraction_error TEXT`);
  ensureColumn('uploaded_documents', 'extracted_text', `extracted_text TEXT`);
  ensureColumn('generated_notes', 'examples_json', `examples_json TEXT NOT NULL DEFAULT '[]'`);
  ensureColumn('generated_notes', 'comparisons_json', `comparisons_json TEXT NOT NULL DEFAULT '[]'`);
  ensureColumn('generated_notes', 'tables_json', `tables_json TEXT NOT NULL DEFAULT '[]'`);
  ensureColumn('generated_notes', 'revision_notes_json', `revision_notes_json TEXT NOT NULL DEFAULT '[]'`);
  ensureColumn('generated_notes', 'summary', `summary TEXT NOT NULL DEFAULT ''`);
  ensureColumn('n8n_workflow_executions', 'resume_url', `resume_url TEXT`);
  ensureColumn('n8n_workflow_executions', 'completed_steps_json', `completed_steps_json TEXT NOT NULL DEFAULT '[]'`);
}
