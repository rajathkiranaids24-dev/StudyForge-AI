# StudyForge AI — Streamlit Multi-Agent Study Material & Quiz Platform

StudyForge AI is a production-ready **Streamlit** EdTech SaaS application that transforms uploaded course materials (`PDF`, `DOCX`, `PPTX`, `TXT`) into RAG-grounded study notes and verified multi-format quizzes using three specialized Gemini agents, A2A specialist verification, optional n8n webhooks, and mandatory Human-in-the-Loop teacher approval.
https://studyforge-ai-3mtfmgp2uwwusufj39p9xs.streamlit.app/
## Features & Architecture

- **11 Complete Streamlit Pages (`pages/`)**:
  1. `dashboard.py` — Workspace KPIs, study packages overview, and live service diagnostics.
  2. `upload_materials.py` — Drag-and-drop ingestion (`PDF` via PyMuPDF/pypdf + Gemini Vision OCR fallback, `DOCX` via python-docx, `PPTX` via python-pptx, `TXT`), page-by-page preview, chunk inspector, and live semantic RAG search.
  3. `study_notes.py` — Structured notes, chapter summaries, definitions, formulas, worked examples, comparisons, summary tables, short revision bullets, exam focus topics, topic regeneration, and Markdown download.
  4. `quiz_generator.py` — Single or multi-document RAG context, chapter/topic chips, difficulty (`Easy`, `Medium`, `Hard`, `Mixed`), question counts (`3`–`20`), 4 question formats (`mcq`, `true_false`, `fill_blank`, `short_answer`), and automated accuracy review loop.
  5. `quiz_preview.py` — Teacher answer-key inspector with verification and difficulty filters.
  6. `take_quiz.py` — One-question-at-a-time student assessment interface with progress bar, question jump strip, Previous/Next navigation, hidden answers prior to submission, instant grading, and source-cited results review.
  7. `accuracy_report.py` — Question-by-question RAG evidence verification, revision loop diffs, excluded unsupported items, and A2A specialist logs.
  8. `teacher_approval.py` — Mandatory Human-in-the-Loop approval gate (`Approved`, `Published`, `Revision Requested`, `Rejected`), inline editing with automatic post-approval invalidation, single-question AI revision, and immutable audit trail.
  9. `analytics.py` — Interactive Plotly dark-themed charts for difficulty verification, approval distribution, reviewer scores, and learner quiz attempts.
  10. `my_library.py` — Published, teacher-approved study packages catalog.
  11. `settings.py` — Account profile, masked secrets diagnostics, database/vector store health, A2A Agent Card inspector, and downloadable n8n workflow JSON.
- **3 AI Agents (`agents/`)**: `content_analyst.py`, `quiz_creator.py`, `accuracy_reviewer.py`.
- **Services (`services/`)**: `document_processor.py`, `embedding_service.py`, `rag_service.py`, `database_service.py` (SQLAlchemy supporting both PostgreSQL via `DATABASE_URL` and local SQLite), `a2a_service.py`, `workflow_service.py`.

## Run Locally (Windows / macOS / Linux)

```powershell
# 1. Install Python dependencies
pip install -r requirements.txt

# 2. Configure secrets (choose either .streamlit/secrets.toml OR .env)
Copy-Item .streamlit\secrets.toml.example .streamlit\secrets.toml
# Edit .streamlit/secrets.toml and add your GEMINI_API_KEY

# 3. Launch Streamlit
streamlit run app.py
```
*(On Windows if `streamlit` is not on your PATH, run `python -m streamlit run app.py`.)*

## Deploy on Streamlit Community Cloud

1. Push this repository to GitHub (`.env`, `.streamlit/secrets.toml`, `*.db`, and runtime uploads are excluded via `.gitignore`).
2. Go to [share.streamlit.io](https://share.streamlit.io/) and click **New app**.
3. Select your GitHub repository, branch, and set **Main file path** to `app.py`.
4. Open **Advanced settings → Secrets** and paste the contents of `.streamlit/secrets.toml.example` with your real keys:
   ```toml
   GEMINI_API_KEY = "YOUR_GEMINI_API_KEY"
   GEMINI_MODEL = "gemini-3.5-flash-lite"
   GEMINI_EMBEDDING_MODEL = "gemini-embedding-001"
   # Recommended for persistent cloud storage (e.g., Neon, Supabase, or Render Postgres):
   DATABASE_URL = "postgresql://user:password@host:5432/studyforge"
   ```
5. Click **Deploy**.
