"""Database service supporting both SQLite (local) and PostgreSQL (Streamlit Cloud)."""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import create_engine, event, inspect, text
from sqlalchemy.engine import Engine

from utils.config import UPLOADS_DIR, get_active_embedding_model, get_database_url
from utils.helpers import hash_password, parse_json_safe, resolve_safe_upload_path, verify_password

_ENGINE_CACHE: dict[str, Engine] = {}
_INITIALIZED_URLS: set[str] = set()


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def get_engine() -> Engine:
    url = get_database_url()
    if url not in _ENGINE_CACHE:
        connect_args = {"check_same_thread": False} if url.startswith("sqlite") else {}
        engine = create_engine(url, pool_pre_ping=True, future=True, connect_args=connect_args)
        if url.startswith("sqlite"):

            @event.listens_for(engine, "connect")
            def _set_sqlite_pragma(dbapi_conn, _conn_record):
                cur = dbapi_conn.cursor()
                cur.execute("PRAGMA journal_mode=WAL;")
                cur.execute("PRAGMA foreign_keys=ON;")
                cur.close()

        _ENGINE_CACHE[url] = engine
    if url not in _INITIALIZED_URLS:
        init_database(_ENGINE_CACHE[url])
        _INITIALIZED_URLS.add(url)
    return _ENGINE_CACHE[url]


def is_postgres() -> bool:
    return get_database_url().startswith("postgresql")


def init_database(engine: Engine | None = None) -> None:
    eng = engine or get_engine()
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    is_pg = str(eng.url).startswith("postgresql")
    float_type = "DOUBLE PRECISION" if is_pg else "REAL"

    ddl_statements = [
        """
        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            email TEXT UNIQUE NOT NULL,
            full_name TEXT NOT NULL,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL CHECK (role IN ('teacher', 'student')),
            institution TEXT DEFAULT 'StudyForge Academy',
            created_at TEXT NOT NULL
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS teachers (
            id TEXT PRIMARY KEY,
            user_id TEXT UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            department TEXT DEFAULT 'Computer Science & Engineering',
            title TEXT DEFAULT 'Faculty Instructor',
            verified INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS students (
            id TEXT PRIMARY KEY,
            user_id TEXT UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            cohort TEXT DEFAULT 'Fall 2026',
            program TEXT DEFAULT 'Undergraduate Studies',
            created_at TEXT NOT NULL
        )
        """,
        """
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
            created_at TEXT NOT NULL
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS document_pages (
            id TEXT PRIMARY KEY,
            document_id TEXT NOT NULL REFERENCES uploaded_documents(id) ON DELETE CASCADE,
            page_number INTEGER NOT NULL,
            section_title TEXT NOT NULL DEFAULT 'General',
            content TEXT NOT NULL,
            created_at TEXT NOT NULL
        )
        """,
        "CREATE INDEX IF NOT EXISTS idx_pages_doc ON document_pages(document_id)",
        """
        CREATE TABLE IF NOT EXISTS document_chunks (
            id TEXT PRIMARY KEY,
            document_id TEXT NOT NULL REFERENCES uploaded_documents(id) ON DELETE CASCADE,
            chunk_index INTEGER NOT NULL,
            page_number INTEGER NOT NULL DEFAULT 1,
            section_title TEXT NOT NULL DEFAULT 'General',
            content TEXT NOT NULL,
            token_estimate INTEGER NOT NULL DEFAULT 0,
            embedding_json TEXT,
            created_at TEXT NOT NULL
        )
        """,
        "CREATE INDEX IF NOT EXISTS idx_chunks_doc ON document_chunks(document_id)",
        """
        CREATE TABLE IF NOT EXISTS study_packages (
            id TEXT PRIMARY KEY,
            document_id TEXT NOT NULL REFERENCES uploaded_documents(id) ON DELETE CASCADE,
            created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            title TEXT NOT NULL,
            subject_area TEXT NOT NULL DEFAULT 'General',
            status TEXT NOT NULL DEFAULT 'Processing',
            config_json TEXT NOT NULL,
            current_stage TEXT NOT NULL DEFAULT 'Queued',
            agent_states_json TEXT NOT NULL DEFAULT '{}',
            error_message TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """,
        "CREATE INDEX IF NOT EXISTS idx_packages_doc ON study_packages(document_id)",
        """
        CREATE TABLE IF NOT EXISTS generated_notes (
            id TEXT PRIMARY KEY,
            package_id TEXT NOT NULL REFERENCES study_packages(id) ON DELETE CASCADE,
            document_id TEXT NOT NULL REFERENCES uploaded_documents(id) ON DELETE CASCADE,
            overview TEXT NOT NULL,
            summary TEXT NOT NULL DEFAULT '',
            sections_json TEXT NOT NULL,
            chapter_summaries_json TEXT NOT NULL,
            definitions_json TEXT NOT NULL,
            key_concepts_json TEXT NOT NULL,
            examples_json TEXT NOT NULL DEFAULT '[]',
            comparisons_json TEXT NOT NULL DEFAULT '[]',
            tables_json TEXT NOT NULL DEFAULT '[]',
            revision_notes_json TEXT NOT NULL DEFAULT '[]',
            exam_topics_json TEXT NOT NULL,
            source_references_json TEXT NOT NULL,
            verification_notes TEXT,
            version INTEGER NOT NULL DEFAULT 1,
            updated_at TEXT NOT NULL
        )
        """,
        """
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
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """,
        f"""
        CREATE TABLE IF NOT EXISTS quiz_questions (
            id TEXT PRIMARY KEY,
            quiz_id TEXT NOT NULL REFERENCES generated_quizzes(id) ON DELETE CASCADE,
            package_id TEXT NOT NULL REFERENCES study_packages(id) ON DELETE CASCADE,
            document_id TEXT NOT NULL REFERENCES uploaded_documents(id) ON DELETE CASCADE,
            question_index INTEGER NOT NULL,
            question_type TEXT NOT NULL,
            difficulty TEXT NOT NULL,
            topic TEXT NOT NULL DEFAULT 'Core Concept',
            question_text TEXT NOT NULL,
            options_json TEXT,
            correct_answer TEXT NOT NULL,
            source_references_json TEXT NOT NULL DEFAULT '[]',
            verification_status TEXT NOT NULL DEFAULT 'Pending',
            confidence_score {float_type} NOT NULL DEFAULT 0,
            revision_count INTEGER NOT NULL DEFAULT 0,
            excluded_from_approved INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """,
        "CREATE INDEX IF NOT EXISTS idx_questions_quiz ON quiz_questions(quiz_id)",
        """
        CREATE TABLE IF NOT EXISTS answer_explanations (
            id TEXT PRIMARY KEY,
            question_id TEXT UNIQUE NOT NULL REFERENCES quiz_questions(id) ON DELETE CASCADE,
            explanation_text TEXT NOT NULL,
            supporting_quote TEXT,
            page_numbers_json TEXT NOT NULL DEFAULT '[]',
            updated_at TEXT NOT NULL
        )
        """,
        f"""
        CREATE TABLE IF NOT EXISTS accuracy_reviews (
            id TEXT PRIMARY KEY,
            package_id TEXT NOT NULL REFERENCES study_packages(id) ON DELETE CASCADE,
            question_id TEXT REFERENCES quiz_questions(id) ON DELETE CASCADE,
            review_target TEXT NOT NULL,
            status TEXT NOT NULL,
            confidence_score {float_type} NOT NULL DEFAULT 0,
            is_factually_supported INTEGER NOT NULL DEFAULT 0,
            is_ambiguous INTEGER NOT NULL DEFAULT 0,
            is_duplicate INTEGER NOT NULL DEFAULT 0,
            reviewer_feedback TEXT NOT NULL,
            retrieved_evidence_json TEXT NOT NULL DEFAULT '[]',
            a2a_consulted INTEGER NOT NULL DEFAULT 0,
            iteration INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL
        )
        """,
        """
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
            created_at TEXT NOT NULL
        )
        """,
        """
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
            created_at TEXT NOT NULL
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS n8n_workflow_executions (
            id TEXT PRIMARY KEY,
            package_id TEXT NOT NULL REFERENCES study_packages(id) ON DELETE CASCADE,
            execution_id TEXT NOT NULL,
            mode TEXT NOT NULL,
            webhook_url TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'running',
            current_node TEXT NOT NULL DEFAULT 'Webhook Trigger',
            retry_count INTEGER NOT NULL DEFAULT 0,
            events_json TEXT NOT NULL DEFAULT '[]',
            error_message TEXT,
            resume_url TEXT,
            completed_steps_json TEXT NOT NULL DEFAULT '[]',
            started_at TEXT NOT NULL,
            completed_at TEXT
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS teacher_approvals (
            id TEXT PRIMARY KEY,
            package_id TEXT NOT NULL REFERENCES study_packages(id) ON DELETE CASCADE,
            teacher_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            action TEXT NOT NULL,
            comments TEXT,
            created_at TEXT NOT NULL
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS published_study_packages (
            id TEXT PRIMARY KEY,
            package_id TEXT UNIQUE NOT NULL REFERENCES study_packages(id) ON DELETE CASCADE,
            document_id TEXT NOT NULL REFERENCES uploaded_documents(id) ON DELETE CASCADE,
            approved_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            approval_id TEXT NOT NULL REFERENCES teacher_approvals(id) ON DELETE CASCADE,
            title TEXT NOT NULL,
            subject_area TEXT NOT NULL,
            verified_question_count INTEGER NOT NULL DEFAULT 0,
            published_at TEXT NOT NULL
        )
        """,
        f"""
        CREATE TABLE IF NOT EXISTS quiz_attempts (
            id TEXT PRIMARY KEY,
            package_id TEXT NOT NULL REFERENCES study_packages(id) ON DELETE CASCADE,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            total_questions INTEGER NOT NULL,
            correct_answers INTEGER NOT NULL,
            score_percent {float_type} NOT NULL,
            answers_json TEXT NOT NULL,
            created_at TEXT NOT NULL
        )
        """,
    ]

    with eng.begin() as conn:
        for stmt in ddl_statements:
            conn.execute(text(stmt))

        insp = inspect(conn)

        def ensure_col(table: str, col: str, ddl: str) -> None:
            cols = {c["name"] for c in insp.get_columns(table)}
            if col not in cols:
                conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {ddl}"))

        ensure_col("document_chunks", "section_title", "section_title TEXT NOT NULL DEFAULT 'General'")
        ensure_col("uploaded_documents", "upload_status", "upload_status TEXT NOT NULL DEFAULT 'uploaded'")
        ensure_col("uploaded_documents", "extraction_status", "extraction_status TEXT NOT NULL DEFAULT 'extracted'")
        ensure_col("uploaded_documents", "extraction_error", "extraction_error TEXT")
        ensure_col("uploaded_documents", "extracted_text", "extracted_text TEXT")
        ensure_col("generated_notes", "summary", "summary TEXT NOT NULL DEFAULT ''")
        ensure_col("generated_notes", "examples_json", "examples_json TEXT NOT NULL DEFAULT '[]'")
        ensure_col("generated_notes", "comparisons_json", "comparisons_json TEXT NOT NULL DEFAULT '[]'")
        ensure_col("generated_notes", "tables_json", "tables_json TEXT NOT NULL DEFAULT '[]'")
        ensure_col("generated_notes", "revision_notes_json", "revision_notes_json TEXT NOT NULL DEFAULT '[]'")
        ensure_col("n8n_workflow_executions", "resume_url", "resume_url TEXT")
        ensure_col("n8n_workflow_executions", "completed_steps_json", "completed_steps_json TEXT NOT NULL DEFAULT '[]'")


# =============================================================================
# AUTHENTICATION & USERS
# =============================================================================


def register_user(
    email: str,
    password: str,
    full_name: str,
    role: str = "teacher",
    institution: str = "StudyForge Academy",
    department: str = "Computer Science & Engineering",
) -> dict[str, Any]:
    email_clean = email.strip().lower()
    if not email_clean or "@" not in email_clean:
        raise ValueError("Please provide a valid email address.")
    if len(password) < 6:
        raise ValueError("Password must be at least 6 characters.")
    if len(full_name.strip()) < 2:
        raise ValueError("Please enter your full name.")

    role_clean = "student" if role == "student" else "teacher"
    user_id = str(uuid.uuid4())
    pw_hash = hash_password(password)
    now = _utc_now()
    eng = get_engine()

    with eng.begin() as conn:
        existing = conn.execute(
            text("SELECT id FROM users WHERE email = :email"),
            {"email": email_clean},
        ).fetchone()
        if existing:
            raise ValueError("An account with this email already exists. Please sign in.")

        conn.execute(
            text(
                """INSERT INTO users (id, email, full_name, password_hash, role, institution, created_at)
                   VALUES (:id, :email, :full_name, :pw, :role, :inst, :created_at)"""
            ),
            {
                "id": user_id,
                "email": email_clean,
                "full_name": full_name.strip(),
                "pw": pw_hash,
                "role": role_clean,
                "inst": institution.strip()[:120] or "StudyForge Academy",
                "created_at": now,
            },
        )
        if role_clean == "teacher":
            conn.execute(
                text(
                    """INSERT INTO teachers (id, user_id, department, title, verified, created_at)
                       VALUES (:id, :uid, :dept, 'Faculty Instructor', 1, :created_at)"""
                ),
                {"id": str(uuid.uuid4()), "uid": user_id, "dept": department[:120], "created_at": now},
            )
        else:
            conn.execute(
                text(
                    """INSERT INTO students (id, user_id, cohort, program, created_at)
                       VALUES (:id, :uid, 'Fall 2026', :prog, :created_at)"""
                ),
                {"id": str(uuid.uuid4()), "uid": user_id, "prog": department[:120], "created_at": now},
            )

    return get_user_by_id(user_id)  # type: ignore[return-value]


def authenticate_user(email: str, password: str) -> dict[str, Any]:
    email_clean = email.strip().lower()
    eng = get_engine()
    with eng.connect() as conn:
        row = conn.execute(
            text(
                """SELECT u.*, t.department, t.title, s.cohort
                   FROM users u
                   LEFT JOIN teachers t ON t.user_id = u.id
                   LEFT JOIN students s ON s.user_id = u.id
                   WHERE u.email = :email"""
            ),
            {"email": email_clean},
        ).mappings().fetchone()

    if not row or not verify_password(password, row["password_hash"]):
        raise ValueError("Invalid email or password.")

    return {
        "id": row["id"],
        "email": row["email"],
        "fullName": row["full_name"],
        "role": row["role"],
        "institution": row["institution"],
        "department": row["department"],
        "title": row["title"],
        "cohort": row["cohort"],
    }


def get_user_by_id(user_id: str) -> dict[str, Any] | None:
    eng = get_engine()
    with eng.connect() as conn:
        row = conn.execute(
            text(
                """SELECT u.id, u.email, u.full_name, u.role, u.institution,
                          t.department, t.title, s.cohort
                   FROM users u
                   LEFT JOIN teachers t ON t.user_id = u.id
                   LEFT JOIN students s ON s.user_id = u.id
                   WHERE u.id = :uid"""
            ),
            {"uid": user_id},
        ).mappings().fetchone()
    if not row:
        return None
    return {
        "id": row["id"],
        "email": row["email"],
        "fullName": row["full_name"],
        "role": row["role"],
        "institution": row["institution"],
        "department": row["department"],
        "title": row["title"],
        "cohort": row["cohort"],
    }


# =============================================================================
# DOCUMENTS, PAGES & CHUNKS
# =============================================================================


def list_documents_for_user(user: dict[str, Any]) -> list[dict[str, Any]]:
    eng = get_engine()
    with eng.connect() as conn:
        if user["role"] == "teacher":
            rows = conn.execute(
                text(
                    """SELECT d.*, u.full_name AS uploader_name,
                              (SELECT COUNT(*) FROM study_packages p WHERE p.document_id = d.id) AS package_count
                       FROM uploaded_documents d
                       JOIN users u ON u.id = d.uploaded_by
                       ORDER BY d.created_at DESC"""
                )
            ).mappings().all()
        else:
            rows = conn.execute(
                text(
                    """SELECT DISTINCT d.*, u.full_name AS uploader_name,
                              (SELECT COUNT(*) FROM study_packages p
                               WHERE p.document_id = d.id AND (p.status = 'Published' OR p.created_by = :uid)) AS package_count
                       FROM uploaded_documents d
                       JOIN users u ON u.id = d.uploaded_by
                       LEFT JOIN published_study_packages pub ON pub.document_id = d.id
                       WHERE d.uploaded_by = :uid OR pub.id IS NOT NULL
                       ORDER BY d.created_at DESC"""
                ),
                {"uid": user["id"]},
            ).mappings().all()
    return [dict(r) for r in rows]


def get_document(doc_id: str) -> dict[str, Any] | None:
    eng = get_engine()
    with eng.connect() as conn:
        row = conn.execute(
            text("SELECT * FROM uploaded_documents WHERE id = :id"),
            {"id": doc_id},
        ).mappings().fetchone()
    return dict(row) if row else None


def can_access_document(user: dict[str, Any], doc: dict[str, Any] | None) -> bool:
    if not doc:
        return False
    if user["role"] == "teacher":
        return True
    if doc["uploaded_by"] == user["id"]:
        return True
    eng = get_engine()
    with eng.connect() as conn:
        pub = conn.execute(
            text("SELECT id FROM published_study_packages WHERE document_id = :doc_id"),
            {"doc_id": doc["id"]},
        ).fetchone()
    return pub is not None


def create_document_record(
    *,
    doc_id: str,
    uploaded_by: str,
    title: str,
    original_filename: str,
    stored_filename: str,
    file_type: str,
    file_size: int,
    subject_area: str,
) -> None:
    eng = get_engine()
    with eng.begin() as conn:
        conn.execute(
            text(
                """INSERT INTO uploaded_documents
                   (id, uploaded_by, title, original_filename, stored_filename, file_type, file_size,
                    subject_area, embedding_model, upload_status, extraction_status, status, created_at)
                   VALUES (:id, :uid, :title, :orig, :stored, :ftype, :fsize, :subj, :emb,
                           'uploaded', 'extracting', 'indexing', :now)"""
            ),
            {
                "id": doc_id,
                "uid": uploaded_by,
                "title": title,
                "orig": original_filename,
                "stored": stored_filename,
                "ftype": file_type,
                "fsize": file_size,
                "subj": subject_area,
                "emb": get_active_embedding_model(),
                "now": _utc_now(),
            },
        )


def save_document_pages_and_chunks(
    *,
    document_id: str,
    pages: list[dict[str, Any]],
    chunks: list[dict[str, Any]],
    word_count: int,
    extraction_status: str,
    indexing_status: str,
    vector_store: str,
    full_text: str,
) -> None:
    eng = get_engine()
    now = _utc_now()
    with eng.begin() as conn:
        conn.execute(text("DELETE FROM document_pages WHERE document_id = :id"), {"id": document_id})
        conn.execute(text("DELETE FROM document_chunks WHERE document_id = :id"), {"id": document_id})

        for p in pages:
            conn.execute(
                text(
                    """INSERT INTO document_pages (id, document_id, page_number, section_title, content, created_at)
                       VALUES (:id, :doc_id, :page_num, :sec, :content, :now)"""
                ),
                {
                    "id": str(uuid.uuid4()),
                    "doc_id": document_id,
                    "page_num": p["page_number"],
                    "sec": p["section_title"],
                    "content": p["text"],
                    "now": now,
                },
            )

        for c in chunks:
            emb = c.get("embedding") or []
            conn.execute(
                text(
                    """INSERT INTO document_chunks
                       (id, document_id, chunk_index, page_number, section_title, content, token_estimate, embedding_json, created_at)
                       VALUES (:id, :doc_id, :cidx, :pnum, :sec, :content, :tok, :emb, :now)"""
                ),
                {
                    "id": c["id"],
                    "doc_id": document_id,
                    "cidx": c["chunk_index"],
                    "pnum": c["page_number"],
                    "sec": c["section_title"],
                    "content": c["content"],
                    "tok": c["token_estimate"],
                    "emb": json.dumps(emb) if emb else None,
                    "now": now,
                },
            )

        conn.execute(
            text(
                """UPDATE uploaded_documents
                   SET page_count = :pcount, word_count = :wcount, chunk_count = :ccount,
                       embedding_model = :emodel, vector_store = :vstore,
                       upload_status = 'uploaded', extraction_status = :estatus,
                       extraction_error = NULL, extracted_text = :etext, status = :status
                   WHERE id = :doc_id"""
            ),
            {
                "pcount": len(pages),
                "wcount": word_count,
                "ccount": len(chunks),
                "emodel": get_active_embedding_model(),
                "vstore": vector_store,
                "estatus": extraction_status,
                "etext": full_text[:200000],
                "status": indexing_status,
                "doc_id": document_id,
            },
        )


def delete_document(doc_id: str) -> None:
    doc = get_document(doc_id)
    if not doc:
        return
    eng = get_engine()
    with eng.begin() as conn:
        conn.execute(text("DELETE FROM uploaded_documents WHERE id = :id"), {"id": doc_id})
    try:
        safe = resolve_safe_upload_path(doc["stored_filename"], UPLOADS_DIR)
        if safe.exists():
            safe.unlink()
    except Exception:
        pass


def get_document_pages(doc_id: str) -> list[dict[str, Any]]:
    eng = get_engine()
    with eng.connect() as conn:
        rows = conn.execute(
            text(
                """SELECT page_number, section_title, content
                   FROM document_pages
                   WHERE document_id = :doc_id
                   ORDER BY page_number ASC"""
            ),
            {"doc_id": doc_id},
        ).mappings().all()
        if rows:
            return [dict(r) for r in rows]

        chunks = conn.execute(
            text(
                """SELECT page_number, section_title, content
                   FROM document_chunks
                   WHERE document_id = :doc_id
                   ORDER BY page_number ASC, chunk_index ASC"""
            ),
            {"doc_id": doc_id},
        ).mappings().all()

    page_map: dict[int, dict[str, Any]] = {}
    for c in chunks:
        pn = int(c["page_number"])
        if pn not in page_map:
            page_map[pn] = {
                "page_number": pn,
                "section_title": c["section_title"] or f"Page {pn}",
                "content": c["content"],
            }
        else:
            page_map[pn]["content"] += f"\n\n{c['content']}"
    return [page_map[k] for k in sorted(page_map.keys())]


def get_document_chunks(doc_ids: list[str] | str) -> list[dict[str, Any]]:
    ids = [doc_ids] if isinstance(doc_ids, str) else [d for d in doc_ids if d]
    if not ids:
        return []
    placeholders = ", ".join(f":id_{i}" for i in range(len(ids)))
    params = {f"id_{i}": d for i, d in enumerate(ids)}
    eng = get_engine()
    with eng.connect() as conn:
        rows = conn.execute(
            text(
                f"""SELECT c.id, c.document_id, d.title AS document_title, d.original_filename,
                           c.chunk_index, c.page_number, c.section_title, c.content,
                           c.token_estimate, c.embedding_json
                    FROM document_chunks c
                    JOIN uploaded_documents d ON d.id = c.document_id
                    WHERE c.document_id IN ({placeholders})
                    ORDER BY c.document_id ASC, c.chunk_index ASC"""
            ),
            params,
        ).mappings().all()
    return [dict(r) for r in rows]


def update_chunk_embeddings(updates: list[tuple[str, list[float]]], doc_ids: list[str], vector_store: str) -> None:
    eng = get_engine()
    with eng.begin() as conn:
        for chunk_id, vec in updates:
            conn.execute(
                text("UPDATE document_chunks SET embedding_json = :emb WHERE id = :cid"),
                {"emb": json.dumps(vec), "cid": chunk_id},
            )
        for did in doc_ids:
            conn.execute(
                text(
                    """UPDATE uploaded_documents
                       SET status = 'indexed', vector_store = :vstore, embedding_model = :emodel
                       WHERE id = :did"""
                ),
                {"vstore": vector_store, "emodel": get_active_embedding_model(), "did": did},
            )


def get_document_topics(doc_id: str) -> list[dict[str, Any]]:
    eng = get_engine()
    with eng.connect() as conn:
        rows = conn.execute(
            text(
                """SELECT section_title, MIN(page_number) AS first_page
                   FROM document_chunks
                   WHERE document_id = :doc_id
                   GROUP BY section_title
                   ORDER BY first_page ASC"""
            ),
            {"doc_id": doc_id},
        ).mappings().all()
    return [dict(r) for r in rows]


# =============================================================================
# STUDY PACKAGES, NOTES, QUIZZES & APPROVALS
# =============================================================================


def create_study_package(
    *,
    document_id: str,
    created_by: str,
    title: str,
    subject_area: str,
    config: dict[str, Any],
    agent_states: dict[str, Any],
) -> str:
    pkg_id = str(uuid.uuid4())
    now = _utc_now()
    eng = get_engine()
    with eng.begin() as conn:
        conn.execute(
            text(
                """INSERT INTO study_packages
                   (id, document_id, created_by, title, subject_area, status, config_json,
                    current_stage, agent_states_json, created_at, updated_at)
                   VALUES (:id, :doc_id, :uid, :title, :subj, 'Processing', :cfg,
                           'Initiating Workflow', :states, :now, :now)"""
            ),
            {
                "id": pkg_id,
                "doc_id": document_id,
                "uid": created_by,
                "title": title,
                "subj": subject_area,
                "cfg": json.dumps(config),
                "states": json.dumps(agent_states),
                "now": now,
            },
        )
    return pkg_id


def update_package_state(
    package_id: str,
    *,
    status: str | None = None,
    current_stage: str | None = None,
    agent_states: dict[str, Any] | None = None,
    error_message: str | None = None,
) -> None:
    eng = get_engine()
    with eng.begin() as conn:
        row = conn.execute(
            text("SELECT status, current_stage, agent_states_json FROM study_packages WHERE id = :id"),
            {"id": package_id},
        ).mappings().fetchone()
        if not row:
            return
        conn.execute(
            text(
                """UPDATE study_packages
                   SET status = :status,
                       current_stage = :stage,
                       agent_states_json = :states,
                       error_message = COALESCE(:err, error_message),
                       updated_at = :now
                   WHERE id = :id"""
            ),
            {
                "status": status or row["status"],
                "stage": current_stage or row["current_stage"],
                "states": json.dumps(agent_states) if agent_states is not None else row["agent_states_json"],
                "err": error_message,
                "now": _utc_now(),
                "id": package_id,
            },
        )


def list_packages_for_user(user: dict[str, Any]) -> list[dict[str, Any]]:
    eng = get_engine()
    base = """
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
    """
    with eng.connect() as conn:
        if user["role"] == "teacher":
            rows = conn.execute(text(f"{base} ORDER BY p.created_at DESC")).mappings().all()
        else:
            rows = conn.execute(
                text(f"{base} WHERE p.status = 'Published' OR p.created_by = :uid ORDER BY p.updated_at DESC"),
                {"uid": user["id"]},
            ).mappings().all()

    out: list[dict[str, Any]] = []
    for r in rows:
        item = dict(r)
        item["config"] = parse_json_safe(item.get("config_json"), {})
        item["agentStates"] = parse_json_safe(item.get("agent_states_json"), {})
        out.append(item)
    return out


def save_generated_notes(package_id: str, document_id: str, notes: dict[str, Any], version: int = 1) -> str:
    note_id = str(uuid.uuid4())
    eng = get_engine()
    with eng.begin() as conn:
        conn.execute(text("DELETE FROM generated_notes WHERE package_id = :pid"), {"pid": package_id})
        conn.execute(
            text(
                """INSERT INTO generated_notes
                   (id, package_id, document_id, overview, summary, sections_json, chapter_summaries_json,
                    definitions_json, key_concepts_json, examples_json, comparisons_json, tables_json,
                    revision_notes_json, exam_topics_json, source_references_json, version, updated_at)
                   VALUES (:id, :pid, :did, :ov, :sum, :sec, :csum, :defs, :kc, :ex, :cmp, :tbl,
                           :rev, :exam, :refs, :ver, :now)"""
            ),
            {
                "id": note_id,
                "pid": package_id,
                "did": document_id,
                "ov": notes.get("overview", ""),
                "sum": notes.get("summary") or notes.get("overview", ""),
                "sec": json.dumps(notes.get("sections", [])),
                "csum": json.dumps(notes.get("chapterSummaries", [])),
                "defs": json.dumps(notes.get("definitions", [])),
                "kc": json.dumps(notes.get("keyConcepts", [])),
                "ex": json.dumps(notes.get("examples", [])),
                "cmp": json.dumps(notes.get("comparisons", [])),
                "tbl": json.dumps(notes.get("tables", [])),
                "rev": json.dumps(notes.get("revisionNotes", [])),
                "exam": json.dumps(notes.get("examTopics", [])),
                "refs": json.dumps(notes.get("sourceReferences", [])),
                "ver": version,
                "now": _utc_now(),
            },
        )
    return note_id


def save_generated_quiz(
    *,
    package_id: str,
    document_id: str,
    title: str,
    difficulty: str,
    questions: list[dict[str, Any]],
) -> tuple[str, list[dict[str, Any]]]:
    quiz_id = str(uuid.uuid4())
    now = _utc_now()
    eng = get_engine()
    saved_questions: list[dict[str, Any]] = []

    with eng.begin() as conn:
        conn.execute(text("DELETE FROM generated_quizzes WHERE package_id = :pid"), {"pid": package_id})
        conn.execute(
            text(
                """INSERT INTO generated_quizzes
                   (id, package_id, document_id, title, difficulty, total_requested, created_at, updated_at)
                   VALUES (:id, :pid, :did, :title, :diff, :req, :now, :now)"""
            ),
            {
                "id": quiz_id,
                "pid": package_id,
                "did": document_id,
                "title": title,
                "diff": difficulty,
                "req": len(questions),
                "now": now,
            },
        )

        for idx, q in enumerate(questions, start=1):
            qid = str(uuid.uuid4())
            refs = [
                {
                    "documentId": document_id,
                    "pageNumber": p,
                    "excerpt": q.get("supportingQuote", ""),
                }
                for p in (q.get("pageNumbers") or [1])
            ]
            conn.execute(
                text(
                    """INSERT INTO quiz_questions
                       (id, quiz_id, package_id, document_id, question_index, question_type, difficulty,
                        topic, question_text, options_json, correct_answer, source_references_json,
                        verification_status, created_at, updated_at)
                       VALUES (:id, :quiz_id, :pid, :did, :qidx, :qtype, :diff, :topic, :qtext, :opts,
                               :ans, :refs, 'Pending', :now, :now)"""
                ),
                {
                    "id": qid,
                    "quiz_id": quiz_id,
                    "pid": package_id,
                    "did": document_id,
                    "qidx": idx,
                    "qtype": q["questionType"],
                    "diff": q["difficulty"],
                    "topic": q.get("topic", "Core Concept"),
                    "qtext": q["questionText"],
                    "opts": json.dumps(q.get("options", [])),
                    "ans": q["correctAnswer"],
                    "refs": json.dumps(refs),
                    "now": now,
                },
            )
            conn.execute(
                text(
                    """INSERT INTO answer_explanations
                       (id, question_id, explanation_text, supporting_quote, page_numbers_json, updated_at)
                       VALUES (:id, :qid, :exp, :quote, :pages, :now)"""
                ),
                {
                    "id": str(uuid.uuid4()),
                    "qid": qid,
                    "exp": q.get("explanation", ""),
                    "quote": q.get("supportingQuote", ""),
                    "pages": json.dumps(q.get("pageNumbers") or [1]),
                    "now": now,
                },
            )
            saved_questions.append({**q, "id": qid, "questionIndex": idx})

    return quiz_id, saved_questions


def get_package_detail(package_id: str, mask_answers_for_take: bool = False) -> dict[str, Any] | None:
    eng = get_engine()
    with eng.connect() as conn:
        pkg = conn.execute(
            text(
                """SELECT p.*, d.title AS document_title, d.original_filename, d.file_type,
                          d.page_count, d.chunk_count, u.full_name AS creator_name
                   FROM study_packages p
                   JOIN uploaded_documents d ON d.id = p.document_id
                   JOIN users u ON u.id = p.created_by
                   WHERE p.id = :pid"""
            ),
            {"pid": package_id},
        ).mappings().fetchone()
        if not pkg:
            return None

        note_row = conn.execute(
            text("SELECT * FROM generated_notes WHERE package_id = :pid"),
            {"pid": package_id},
        ).mappings().fetchone()
        quiz_row = conn.execute(
            text("SELECT * FROM generated_quizzes WHERE package_id = :pid"),
            {"pid": package_id},
        ).mappings().fetchone()
        q_rows = conn.execute(
            text(
                """SELECT q.*, e.explanation_text, e.supporting_quote, e.page_numbers_json
                   FROM quiz_questions q
                   LEFT JOIN answer_explanations e ON e.question_id = q.id
                   WHERE q.package_id = :pid
                   ORDER BY q.question_index ASC"""
            ),
            {"pid": package_id},
        ).mappings().all()
        reviews = conn.execute(
            text("SELECT * FROM accuracy_reviews WHERE package_id = :pid ORDER BY created_at DESC"),
            {"pid": package_id},
        ).mappings().all()
        revisions = conn.execute(
            text("SELECT * FROM revision_history WHERE package_id = :pid ORDER BY created_at DESC"),
            {"pid": package_id},
        ).mappings().all()
        a2a_rows = conn.execute(
            text("SELECT * FROM a2a_agent_interactions WHERE package_id = :pid ORDER BY created_at DESC"),
            {"pid": package_id},
        ).mappings().all()
        wf_rows = conn.execute(
            text("SELECT * FROM n8n_workflow_executions WHERE package_id = :pid ORDER BY started_at DESC"),
            {"pid": package_id},
        ).mappings().all()
        approvals = conn.execute(
            text(
                """SELECT a.*, u.full_name AS teacher_name
                   FROM teacher_approvals a
                   JOIN users u ON u.id = a.teacher_id
                   WHERE a.package_id = :pid
                   ORDER BY a.created_at DESC"""
            ),
            {"pid": package_id},
        ).mappings().all()

    pkg_dict = dict(pkg)
    pkg_dict["config"] = parse_json_safe(pkg_dict.get("config_json"), {})
    pkg_dict["agentStates"] = parse_json_safe(pkg_dict.get("agent_states_json"), {})

    notes_dict = None
    if note_row:
        notes_dict = {
            "id": note_row["id"],
            "overview": note_row["overview"],
            "summary": note_row["summary"] or note_row["overview"],
            "sections": parse_json_safe(note_row["sections_json"], []),
            "chapterSummaries": parse_json_safe(note_row["chapter_summaries_json"], []),
            "definitions": parse_json_safe(note_row["definitions_json"], []),
            "keyConcepts": parse_json_safe(note_row["key_concepts_json"], []),
            "examples": parse_json_safe(note_row["examples_json"], []),
            "comparisons": parse_json_safe(note_row["comparisons_json"], []),
            "tables": parse_json_safe(note_row["tables_json"], []),
            "revisionNotes": parse_json_safe(note_row["revision_notes_json"], []),
            "examTopics": parse_json_safe(note_row["exam_topics_json"], []),
            "sourceReferences": parse_json_safe(note_row["source_references_json"], []),
            "verificationNotes": note_row["verification_notes"],
            "version": note_row["version"],
            "updatedAt": note_row["updated_at"],
        }

    questions_list: list[dict[str, Any]] = []
    for q in q_rows:
        if mask_answers_for_take and (q["verification_status"] != "Verified" or q["excluded_from_approved"]):
            continue
        questions_list.append(
            {
                "id": q["id"],
                "quizId": q["quiz_id"],
                "questionIndex": q["question_index"],
                "questionType": q["question_type"],
                "difficulty": q["difficulty"],
                "topic": q["topic"],
                "questionText": q["question_text"],
                "options": parse_json_safe(q["options_json"], []),
                "correctAnswer": "" if mask_answers_for_take else q["correct_answer"],
                "explanation": "" if mask_answers_for_take else (q["explanation_text"] or ""),
                "supportingQuote": "" if mask_answers_for_take else (q["supporting_quote"] or ""),
                "pageNumbers": parse_json_safe(q["page_numbers_json"], [1]),
                "sourceReferences": parse_json_safe(q["source_references_json"], []),
                "verificationStatus": q["verification_status"],
                "confidenceScore": float(q["confidence_score"] or 0),
                "revisionCount": int(q["revision_count"] or 0),
                "excludedFromApproved": bool(q["excluded_from_approved"]),
            }
        )

    return {
        "package": pkg_dict,
        "notes": notes_dict,
        "quiz": dict(quiz_row) if quiz_row else None,
        "questions": questions_list,
        "reviews": [
            {**dict(r), "retrievedEvidence": parse_json_safe(r["retrieved_evidence_json"], [])}
            for r in reviews
        ],
        "revisions": [dict(r) for r in revisions],
        "a2aInteractions": [
            {
                **dict(a),
                "requestPayload": parse_json_safe(a["request_payload_json"], {}),
                "responsePayload": parse_json_safe(a["response_payload_json"], {}),
            }
            for a in a2a_rows
        ],
        "workflowExecutions": [
            {**dict(w), "events": parse_json_safe(w["events_json"], [])} for w in wf_rows
        ],
        "approvals": [dict(ap) for ap in approvals],
    }


def invalidate_approval_if_needed(package_id: str, teacher_id: str, reason: str) -> bool:
    eng = get_engine()
    with eng.begin() as conn:
        pkg = conn.execute(
            text("SELECT status FROM study_packages WHERE id = :pid"),
            {"pid": package_id},
        ).mappings().fetchone()
        if not pkg or pkg["status"] not in ("Approved", "Published"):
            return False

        conn.execute(
            text(
                """UPDATE study_packages
                   SET status = 'Awaiting Teacher Approval',
                       current_stage = 'Re-Approval Required After Edit',
                       updated_at = :now
                   WHERE id = :pid"""
            ),
            {"now": _utc_now(), "pid": package_id},
        )
        conn.execute(
            text("DELETE FROM published_study_packages WHERE package_id = :pid"),
            {"pid": package_id},
        )
        conn.execute(
            text(
                """INSERT INTO teacher_approvals (id, package_id, teacher_id, action, comments, created_at)
                   VALUES (:id, :pid, :tid, 'Approval Invalidated', :reason, :now)"""
            ),
            {"id": str(uuid.uuid4()), "pid": package_id, "tid": teacher_id, "reason": reason, "now": _utc_now()},
        )
    return True


def update_notes_overview(package_id: str, teacher_id: str, overview: str, summary: str | None = None) -> bool:
    eng = get_engine()
    with eng.begin() as conn:
        conn.execute(
            text(
                """UPDATE generated_notes
                   SET overview = :ov,
                       summary = COALESCE(:sum, summary),
                       version = version + 1,
                       updated_at = :now
                   WHERE package_id = :pid"""
            ),
            {"ov": overview, "sum": summary, "now": _utc_now(), "pid": package_id},
        )
    return invalidate_approval_if_needed(
        package_id,
        teacher_id,
        "Study notes were modified after approval; re-approval is required before publishing.",
    )


def update_question_manual(
    *,
    package_id: str,
    question_id: str,
    teacher_id: str,
    question_text: str,
    correct_answer: str,
    explanation: str,
    difficulty: str,
    excluded: bool,
) -> bool:
    eng = get_engine()
    with eng.begin() as conn:
        q = conn.execute(
            text("SELECT question_index FROM quiz_questions WHERE id = :qid AND package_id = :pid"),
            {"qid": question_id, "pid": package_id},
        ).mappings().fetchone()
        if not q:
            raise ValueError("Quiz question not found.")
        conn.execute(
            text(
                """UPDATE quiz_questions
                   SET question_text = :qtext, correct_answer = :ans, difficulty = :diff,
                       excluded_from_approved = :excl, updated_at = :now
                   WHERE id = :qid"""
            ),
            {
                "qtext": question_text.strip(),
                "ans": correct_answer.strip(),
                "diff": difficulty if difficulty in ("Easy", "Medium", "Hard") else "Medium",
                "excl": 1 if excluded else 0,
                "now": _utc_now(),
                "qid": question_id,
            },
        )
        conn.execute(
            text("UPDATE answer_explanations SET explanation_text = :exp, updated_at = :now WHERE question_id = :qid"),
            {"exp": explanation.strip(), "now": _utc_now(), "qid": question_id},
        )
    return invalidate_approval_if_needed(
        package_id,
        teacher_id,
        f"Question #{q['question_index']} was edited after approval; re-approval is required.",
    )


def record_teacher_approval(package_id: str, teacher_id: str, action: str, comments: str) -> str:
    valid = {"Approved", "Revision Requested", "Rejected", "Published"}
    if action not in valid:
        raise ValueError("Invalid approval action.")

    eng = get_engine()
    now = _utc_now()
    with eng.begin() as conn:
        pkg = conn.execute(
            text("SELECT * FROM study_packages WHERE id = :pid"),
            {"pid": package_id},
        ).mappings().fetchone()
        if not pkg:
            raise ValueError("Study package not found.")

        if action == "Published" and pkg["status"] != "Approved":
            raise ValueError(
                "Mandatory governance rule: Study package must be explicitly Approved before it can be Published."
            )

        vcnt_row = conn.execute(
            text(
                """SELECT COUNT(*) AS cnt FROM quiz_questions
                   WHERE package_id = :pid AND verification_status = 'Verified' AND excluded_from_approved = 0"""
            ),
            {"pid": package_id},
        ).mappings().fetchone()
        vcnt = int(vcnt_row["cnt"] if vcnt_row else 0)
        if action in ("Approved", "Published") and vcnt == 0:
            raise ValueError(
                "Only verified questions may proceed to teacher approval. This package has 0 verified questions."
            )

        approval_id = str(uuid.uuid4())
        conn.execute(
            text(
                """INSERT INTO teacher_approvals (id, package_id, teacher_id, action, comments, created_at)
                   VALUES (:id, :pid, :tid, :action, :comments, :now)"""
            ),
            {
                "id": approval_id,
                "pid": package_id,
                "tid": teacher_id,
                "action": action,
                "comments": comments.strip() or f"{action} by teacher",
                "now": now,
            },
        )
        conn.execute(
            text(
                """UPDATE study_packages
                   SET status = :status, current_stage = :stage, updated_at = :now
                   WHERE id = :pid"""
            ),
            {"status": action, "stage": f"Teacher Decision: {action}", "now": now, "pid": package_id},
        )

        if action == "Published":
            conn.execute(text("DELETE FROM published_study_packages WHERE package_id = :pid"), {"pid": package_id})
            conn.execute(
                text(
                    """INSERT INTO published_study_packages
                       (id, package_id, document_id, approved_by, approval_id, title, subject_area,
                        verified_question_count, published_at)
                       VALUES (:id, :pid, :did, :uid, :aid, :title, :subj, :vcnt, :now)"""
                ),
                {
                    "id": str(uuid.uuid4()),
                    "pid": package_id,
                    "did": pkg["document_id"],
                    "uid": teacher_id,
                    "aid": approval_id,
                    "title": pkg["title"],
                    "subj": pkg["subject_area"],
                    "vcnt": vcnt,
                    "now": now,
                },
            )
        elif action in ("Rejected", "Revision Requested"):
            conn.execute(text("DELETE FROM published_study_packages WHERE package_id = :pid"), {"pid": package_id})

    return approval_id


def list_published_library() -> list[dict[str, Any]]:
    eng = get_engine()
    with eng.connect() as conn:
        rows = conn.execute(
            text(
                """SELECT pub.*,
                          d.title AS document_title,
                          d.file_type,
                          d.page_count,
                          u.full_name AS approved_by_name,
                          (SELECT COUNT(*) FROM quiz_attempts qa WHERE qa.package_id = pub.package_id) AS attempt_count,
                          (SELECT ROUND(AVG(qa.score_percent), 1) FROM quiz_attempts qa WHERE qa.package_id = pub.package_id) AS avg_score
                   FROM published_study_packages pub
                   JOIN uploaded_documents d ON d.id = pub.document_id
                   JOIN users u ON u.id = pub.approved_by
                   ORDER BY pub.published_at DESC"""
            )
        ).mappings().all()
    return [dict(r) for r in rows]


def record_quiz_attempt(package_id: str, user_id: str, answers: dict[str, str]) -> dict[str, Any]:
    eng = get_engine()
    with eng.connect() as conn:
        q_rows = conn.execute(
            text(
                """SELECT q.id, q.question_index, q.question_type, q.question_text, q.correct_answer,
                          q.topic, q.difficulty, e.explanation_text, e.supporting_quote, e.page_numbers_json
                   FROM quiz_questions q
                   LEFT JOIN answer_explanations e ON e.question_id = q.id
                   WHERE q.package_id = :pid AND q.verification_status = 'Verified' AND q.excluded_from_approved = 0
                   ORDER BY q.question_index ASC"""
            ),
            {"pid": package_id},
        ).mappings().all()

    if not q_rows:
        raise ValueError("This quiz has no verified questions available for grading.")

    correct = 0
    evaluated: list[dict[str, Any]] = []
    for q in q_rows:
        user_ans = str(answers.get(q["id"], "")).strip()
        expected = str(q["correct_answer"] or "").strip()
        if q["question_type"] == "short_answer":
            exp_words = [w for w in expected.lower().split() if len(w) > 3]
            user_lower = user_ans.lower()
            hits = sum(1 for w in exp_words if w in user_lower)
            is_correct = bool(user_lower) and (
                user_lower == expected.lower() or (len(exp_words) > 0 and hits / len(exp_words) >= 0.45)
            )
        else:
            is_correct = user_ans.lower() == expected.lower()

        if is_correct:
            correct += 1

        evaluated.append(
            {
                "questionId": q["id"],
                "questionIndex": q["question_index"],
                "questionText": q["question_text"],
                "questionType": q["question_type"],
                "topic": q["topic"],
                "difficulty": q["difficulty"],
                "userAnswer": user_ans,
                "correctAnswer": expected,
                "isCorrect": is_correct,
                "explanation": q["explanation_text"] or "",
                "supportingQuote": q["supporting_quote"] or "",
                "pageNumbers": parse_json_safe(q["page_numbers_json"], [1]),
            }
        )

    total = len(q_rows)
    score_pct = round((correct / total) * 100, 1) if total > 0 else 0.0
    attempt_id = str(uuid.uuid4())
    with eng.begin() as conn:
        conn.execute(
            text(
                """INSERT INTO quiz_attempts
                   (id, package_id, user_id, total_questions, correct_answers, score_percent, answers_json, created_at)
                   VALUES (:id, :pid, :uid, :tot, :cor, :pct, :ans, :now)"""
            ),
            {
                "id": attempt_id,
                "pid": package_id,
                "uid": user_id,
                "tot": total,
                "cor": correct,
                "pct": score_pct,
                "ans": json.dumps(evaluated),
                "now": _utc_now(),
            },
        )

    return {
        "attemptId": attempt_id,
        "totalQuestions": total,
        "correctAnswers": correct,
        "scorePercent": score_pct,
        "evaluated": evaluated,
    }


def get_analytics_summary(user: dict[str, Any]) -> dict[str, Any]:
    eng = get_engine()
    is_teacher = user["role"] == "teacher"
    uid = user["id"]

    with eng.connect() as conn:
        docs_count = (
            conn.execute(text("SELECT COUNT(*) FROM uploaded_documents")).scalar()
            if is_teacher
            else conn.execute(
                text(
                    """SELECT COUNT(DISTINCT d.id) FROM uploaded_documents d
                       LEFT JOIN published_study_packages pub ON pub.document_id = d.id
                       WHERE d.uploaded_by = :uid OR pub.id IS NOT NULL"""
                ),
                {"uid": uid},
            ).scalar()
        )
        chunks_count = conn.execute(text("SELECT COUNT(*) FROM document_chunks")).scalar()
        notes_count = conn.execute(text("SELECT COUNT(*) FROM generated_notes")).scalar()
        quizzes_count = conn.execute(text("SELECT COUNT(*) FROM generated_quizzes")).scalar()
        pkgs_count = (
            conn.execute(text("SELECT COUNT(*) FROM study_packages")).scalar()
            if is_teacher
            else conn.execute(
                text("SELECT COUNT(*) FROM study_packages WHERE status = 'Published' OR created_by = :uid"),
                {"uid": uid},
            ).scalar()
        )
        pub_count = conn.execute(text("SELECT COUNT(*) FROM published_study_packages")).scalar()
        q_total = conn.execute(text("SELECT COUNT(*) FROM quiz_questions")).scalar()
        q_ver = conn.execute(
            text("SELECT COUNT(*) FROM quiz_questions WHERE verification_status = 'Verified'")
        ).scalar()
        q_rev = conn.execute(text("SELECT COUNT(*) FROM quiz_questions WHERE revision_count > 0")).scalar()
        q_unsup = conn.execute(
            text("SELECT COUNT(*) FROM quiz_questions WHERE verification_status IN ('Unsupported', 'Rejected')")
        ).scalar()
        avg_rev_conf = conn.execute(
            text("SELECT AVG(confidence_score) FROM accuracy_reviews WHERE review_target = 'question'")
        ).scalar()
        a2a_calls = conn.execute(text("SELECT COUNT(*) FROM a2a_agent_interactions")).scalar()
        avg_a2a_ms = conn.execute(text("SELECT AVG(latency_ms) FROM a2a_agent_interactions")).scalar()

        attempts_count = (
            conn.execute(text("SELECT COUNT(*) FROM quiz_attempts")).scalar()
            if is_teacher
            else conn.execute(text("SELECT COUNT(*) FROM quiz_attempts WHERE user_id = :uid"), {"uid": uid}).scalar()
        )
        avg_score = (
            conn.execute(text("SELECT AVG(score_percent) FROM quiz_attempts")).scalar()
            if is_teacher
            else conn.execute(
                text("SELECT AVG(score_percent) FROM quiz_attempts WHERE user_id = :uid"), {"uid": uid}
            ).scalar()
        )

        status_dist = [
            dict(r)
            for r in conn.execute(
                text("SELECT status, COUNT(*) AS count FROM study_packages GROUP BY status")
            ).mappings().all()
        ]
        diff_dist = [
            dict(r)
            for r in conn.execute(
                text(
                    """SELECT difficulty,
                              COUNT(*) AS total,
                              SUM(CASE WHEN verification_status = 'Verified' THEN 1 ELSE 0 END) AS verified
                       FROM quiz_questions
                       GROUP BY difficulty"""
                )
            ).mappings().all()
        ]
        recent_attempts = [
            dict(r)
            for r in conn.execute(
                text(
                    """SELECT qa.id, qa.score_percent, qa.correct_answers, qa.total_questions, qa.created_at,
                              p.title AS package_title, u.full_name AS student_name
                       FROM quiz_attempts qa
                       JOIN study_packages p ON p.id = qa.package_id
                       JOIN users u ON u.id = qa.user_id
                       """
                    + ("" if is_teacher else "WHERE qa.user_id = :uid ")
                    + "ORDER BY qa.created_at DESC LIMIT 15"
                ),
                {} if is_teacher else {"uid": uid},
            ).mappings().all()
        ]

    return {
        "totals": {
            "documents": int(docs_count or 0),
            "chunks": int(chunks_count or 0),
            "notes": int(notes_count or 0),
            "quizzes": int(quizzes_count or 0),
            "packages": int(pkgs_count or 0),
            "published": int(pub_count or 0),
            "questions": int(q_total or 0),
            "verifiedQuestions": int(q_ver or 0),
            "revisedQuestions": int(q_rev or 0),
            "unsupportedQuestions": int(q_unsup or 0),
            "avgReviewerScore": round(float(avg_rev_conf or 0), 1),
            "a2aCalls": int(a2a_calls or 0),
            "avgA2aLatencyMs": round(float(avg_a2a_ms or 0)),
            "quizAttempts": int(attempts_count or 0),
            "avgQuizScore": round(float(avg_score or 0), 1),
        },
        "statusDistribution": status_dist,
        "difficultyDistribution": diff_dist,
        "recentAttempts": recent_attempts,
    }
