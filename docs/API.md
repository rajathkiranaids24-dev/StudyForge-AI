# StudyForge AI — API Reference

All protected routes require `Authorization: Bearer <token>`.

## Authentication
- `POST /api/auth/register` — Register a `teacher` or `student` account.
- `POST /api/auth/login` — Authenticate and receive a signed Bearer token.
- `GET /api/auth/me` — Fetch the current authenticated user profile.

## System & Integrations
- `GET /api/system/status` — Live status check including Gemini API configuration, real HTTP A2A Agent Card discovery, n8n configuration state, ChromaDB connectivity, and RAG vector store info.
- `GET /api/system/n8n-workflow-export` — Download `n8n/studyforge-workflow.json`.

## Documents & RAG
- `GET /api/documents` — List accessible documents (teachers see all; students see their own uploads plus published course materials).
- `POST /api/documents/upload` — Multipart upload (`file`, `title`, `subjectArea`) supporting `.pdf`, `.docx`, `.pptx`, `.txt` (max 15 MB). Extracts pages (with Gemini Vision OCR fallback for scanned PDFs), chunks, and embeds when `GEMINI_API_KEY` is configured.
- `POST /api/documents/:id/reindex` — Generate vector embeddings for an extracted document (`embedding_pending`).
- `POST /api/documents/load-sample` — Ingest the bundled sample course material.
- `GET /api/documents/:id/topics` — List detected chapter/section headings and page numbers.
- `GET /api/documents/:id/preview` — Page-by-page extracted text preview.
- `GET /api/documents/:id/chunks` — Inspect indexed document chunks and page numbers.
- `POST /api/documents/:id/search` — Run semantic cosine-similarity retrieval (`{ query, topK, documentIds? }`).
- `DELETE /api/documents/:id` — Remove uploaded document (uploader or teacher only).

## Multi-Agent Study Packages & Notes
- `GET /api/packages` — List study packages (teachers see all; students see `Published` packages and their own personal packages).
- `POST /api/packages/generate` — Trigger multi-agent generation (`documentId`, `documentIds?`, `title`, `subjectArea`, `focusTopics`, `difficulty`, `questionCount` 1–20, `questionTypes`, `maxRetries` 0–3, `enableA2A`).
- `POST /api/packages/:id/notes/regenerate` — Regenerate study notes for a selected chapter/topic.
- `POST /api/packages/:id/review` *(Teacher)* — Re-run Accuracy Reviewer & A2A verification on demand.
- `GET /api/packages/:id` — Retrieve full study package (`?mode=take` strips answers and explanations before quiz submission).
- `GET /api/packages/:id/stream` — Server-Sent Events (SSE) live monitor stream.
- `POST /api/packages/:id/retry` — Retry a failed generation workflow.

## Human-in-the-Loop Teacher Approval
- `PUT /api/packages/:id/notes` *(Teacher)* — Edit generated study notes (invalidates prior approval if already Approved/Published).
- `PUT /api/packages/:id/questions/:questionId` *(Teacher)* — Edit a quiz question/answer/explanation/exclusion (invalidates prior approval).
- `POST /api/packages/:id/questions/:questionId/revise` *(Teacher)* — Trigger targeted AI revision using RAG evidence.
- `POST /api/packages/:id/approval` *(Teacher)* — Record `Approved`, `Revision Requested`, `Rejected`, or `Published` (requires prior `Approved` status and at least 1 verified question; resumes external n8n if `resumeUrl` is registered).

## Library & Analytics
- `GET /api/library` — List published, teacher-approved study packages.
- `POST /api/library/:packageId/attempt` — Submit and grade a quiz attempt (`{ answers }`), returning score, percentage, evaluated answers, explanations, and source citations.
- `GET /api/analytics` — Retrieve aggregated verification, A2A latency, workflow status, and quiz performance analytics.

## n8n Step & Webhook Callbacks (`X-StudyForge-Webhook-Secret`)
- `POST /api/workflow/steps/content-analyst`
- `POST /api/workflow/steps/quiz-creator`
- `POST /api/workflow/steps/accuracy-reviewer`
- `POST /api/workflow/steps/finalize`
- `POST /api/webhooks/n8n/callback` (supports `resumeUrl` registration)

## Independent A2A Subject Matter Expert Service (`http://127.0.0.1:4100`)
- `GET /.well-known/agent.json` — Standard A2A Agent Card discovery.
- `POST /a2a` — JSON-RPC 2.0 endpoint supporting `agent/card` and `tasks/send`.
- `GET /health` — Service health probe.
