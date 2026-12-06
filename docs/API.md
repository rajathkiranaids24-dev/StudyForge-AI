# StudyForge AI — API Reference

All protected routes require `Authorization: Bearer <token>`.

## Authentication
- `POST /api/auth/register` — Register a `teacher` or `student` account.
- `POST /api/auth/login` — Authenticate and receive a signed Bearer token.
- `GET /api/auth/me` — Fetch the current authenticated user profile.

## System & Integrations
- `GET /api/system/status` — Live status check including real HTTP A2A Agent Card discovery, n8n mode, and RAG vector store status.
- `GET /api/system/n8n-workflow-export` — Download `n8n/studyforge-workflow.json`.

## Documents & RAG
- `GET /api/documents` — List indexed documents (RBAC-filtered).
- `POST /api/documents/upload` *(Teacher)* — Multipart upload (`file`, `title`, `subjectArea`) supporting `.pdf`, `.docx`, `.pptx`, `.txt` (max 15 MB). Extracts pages, chunks, and embeds with `gemini-embedding-2`.
- `POST /api/documents/load-sample` *(Teacher)* — Ingest and embed the bundled sample course material.
- `GET /api/documents/:id/chunks` — Inspect indexed document chunks and page numbers.
- `POST /api/documents/:id/search` — Run live semantic cosine-similarity retrieval (`{ query, topK }`).
- `DELETE /api/documents/:id` *(Teacher)* — Remove document and stored upload.

## Multi-Agent Study Packages
- `GET /api/packages` — List study packages (students see only `Published` packages).
- `POST /api/packages/generate` *(Teacher)* — Trigger the n8n multi-agent workflow (`documentId`, `title`, `subjectArea`, `focusTopics`, `difficulty`, `questionCount`, `questionTypes`, `maxRetries`, `enableA2A`).
- `GET /api/packages/:id` — Retrieve full study package (notes, quiz, questions, explanations, accuracy reviews, revision history, A2A logs, n8n executions, approvals).
- `GET /api/packages/:id/stream` — Server-Sent Events (SSE) live monitor stream.
- `POST /api/packages/:id/retry` *(Teacher)* — Retry a failed generation workflow.

## Human-in-the-Loop Teacher Approval
- `PUT /api/packages/:id/notes` *(Teacher)* — Edit generated study notes (invalidates prior approval if already Approved/Published).
- `PUT /api/packages/:id/questions/:questionId` *(Teacher)* — Edit a quiz question/answer/explanation/exclusion (invalidates prior approval).
- `POST /api/packages/:id/questions/:questionId/revise` *(Teacher)* — Trigger targeted AI revision using RAG evidence.
- `POST /api/packages/:id/approval` *(Teacher)* — Record `Approved`, `Revision Requested`, `Rejected`, or `Published` (requires prior `Approved` status).

## Library & Analytics
- `GET /api/library` — List published, teacher-approved study packages.
- `POST /api/library/:packageId/attempt` — Submit and grade a quiz attempt (`{ answers }`).
- `GET /api/analytics` — Retrieve aggregated verification, A2A latency, workflow status, and quiz performance analytics.

## n8n Step & Webhook Callbacks (`X-StudyForge-Webhook-Secret`)
- `POST /api/workflow/steps/content-analyst`
- `POST /api/workflow/steps/quiz-creator`
- `POST /api/workflow/steps/accuracy-reviewer`
- `POST /api/workflow/steps/finalize`
- `POST /api/webhooks/n8n/callback`

## Independent A2A Subject Matter Expert Service (`http://127.0.0.1:4100`)
- `GET /.well-known/agent.json` — Standard A2A Agent Card discovery.
- `POST /a2a` — JSON-RPC 2.0 endpoint supporting `agent/card` and `tasks/send`.
- `GET /health` — Service health probe.
