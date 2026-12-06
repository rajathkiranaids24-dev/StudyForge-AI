# StudyForge AI — Multi-Agent Study Material & Quiz Generator

StudyForge AI is a full-stack multi-agent educational platform that transforms uploaded course materials (`PDF`, `DOCX`, `PPTX`, `TXT`) into structured study notes and verified multi-format quizzes using Retrieval-Augmented Generation (RAG), Agent-to-Agent (A2A) specialist communication, n8n workflow orchestration, and mandatory Human-in-the-Loop teacher approval.

## Architecture Overview

1. **RAG Pipeline (`server/rag.ts`)**:
   - Extracts document text with preserved page/slide numbers (`pdf-parse`, `mammoth`, `jszip` for PPTX, UTF-8 TXT).
   - Chunks content with overlap while preserving `document_id` and `page_number`.
   - Embeds chunks using Google Gemini `gemini-embedding-2` and indexes them in SQLite (with optional ChromaDB sync when `CHROMA_URL` is set).
2. **Three Independent Specialized Agents (`server/agents/`)**:
   - **Agent 1 — Content Analyst (`contentAnalyst.ts`)**: Synthesizes structured study notes, chapter summaries, definitions, formulas, exam topics, and verbatim source citations.
   - **Agent 2 — Quiz Creator (`quizCreator.ts`)**: Generates MCQ, True/False, Fill-in-the-Blank, and Short Answer items (Easy / Medium / Hard / Mixed) strictly anchored to retrieved passages, plus handles reviewer-directed revisions.
   - **Agent 3 — Accuracy Reviewer (`accuracyReviewer.ts`)**: Independently retrieves RAG evidence per question, evaluates factual support/ambiguity/duplication, invokes the external A2A Specialist service, runs an iterative revision loop up to `maxRetries`, and excludes unsupported questions from approved quizzes.
3. **Independent A2A Subject Matter Expert Service (`server/a2a/smeAgentServer.ts`)**:
   - Runs as a separate HTTP server on `A2A_SME_PORT` (default `4100`).
   - Exposes `GET /.well-known/agent.json` (A2A Agent Card) and `POST /a2a` (JSON-RPC 2.0 `tasks/send`, `agent/card`).
   - Clarifies complex domain concepts without ever overriding the uploaded course material.
4. **n8n Workflow Automation (`server/workflow/n8nOrchestrator.ts` & `n8n/studyforge-workflow.json`)**:
   - Triggers an external n8n webhook when `N8N_WEBHOOK_URL` is configured, or runs an equivalent local HTTP step webhook runner calling `/api/workflow/steps/*` when running standalone.
   - Ready-to-import workflow export available at `n8n/studyforge-workflow.json` or via `GET /api/system/n8n-workflow-export`.
5. **Human-in-the-Loop Teacher Governance**:
   - Enforces mandatory teacher approval (`Processing` → `Under AI Review` → `Awaiting Teacher Approval` → `Approved` → `Published`).
   - Editing notes or questions after approval automatically invalidates approval and requires re-approval.
6. **Relational Database (`server/db.ts`)**:
   - SQLite (PostgreSQL-compatible DDL) implementing all 15 domain tables: `users`, `teachers`, `students`, `uploaded_documents`, `document_chunks`, `generated_notes`, `generated_quizzes`, `quiz_questions`, `answer_explanations`, `accuracy_reviews`, `revision_history`, `a2a_agent_interactions`, `n8n_workflow_executions`, `teacher_approvals`, `published_study_packages` (+ `study_packages` and `quiz_attempts`).

## Quick Start

```bash
npm install
# Configure GEMINI_API_KEY in .env (or AI Studio Settings > Secrets)
npm run dev
```

The main application and API listen on `http://localhost:3000`, and the independent A2A Subject Matter Expert Agent listens on `http://127.0.0.1:4100`.

### Optional External Services

- **External n8n**: Import `n8n/studyforge-workflow.json` into n8n, set `N8N_WEBHOOK_URL` and `N8N_WEBHOOK_SECRET` in your environment.
- **External ChromaDB**: Set `CHROMA_URL=http://localhost:8000` to mirror chunk embeddings into ChromaDB alongside SQLite.
- **Standalone A2A SME Service**: Run independently via `npx tsx server/a2a/smeAgentServer.ts`.

## Sample Course Material

Test the complete pipeline in one click via **Upload Materials → Load Sample Course Material**, which ingests `samples/neural_networks_and_backpropagation.txt`.

See `docs/API.md` for full REST, SSE, A2A, and n8n webhook API documentation.
