import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { runAccuracyReviewAndRevisionLoop, reviewStudyNotesAccuracy } from '../agents/accuracyReviewer.ts';
import { runContentAnalystAgent, type ContentAnalystOutput } from '../agents/contentAnalyst.ts';
import {
  runQuizCreatorAgent,
  type DifficultyLevel,
  type QuestionType,
} from '../agents/quizCreator.ts';
import { db } from '../db.ts';
import { workflowBus } from '../events.ts';

export interface GenerationConfig {
  title: string;
  subjectArea: string;
  documentIds?: string[];
  focusTopics: string[];
  difficulty: DifficultyLevel | 'Mixed';
  questionCount: number;
  questionTypes: QuestionType[];
  maxRetries: number;
  enableA2A: boolean;
}

export interface AgentStates {
  contentAnalyst: { status: string; detail: string; updatedAt: string };
  quizCreator: { status: string; detail: string; updatedAt: string };
  accuracyReviewer: { status: string; detail: string; updatedAt: string };
  smeAgent: { status: string; detail: string; updatedAt: string };
  n8nWorkflow: { status: string; detail: string; updatedAt: string };
}

export const INTERNAL_WEBHOOK_SECRET =
  process.env.N8N_WEBHOOK_SECRET && process.env.N8N_WEBHOOK_SECRET.trim().length > 0
    ? process.env.N8N_WEBHOOK_SECRET.trim()
    : crypto.randomBytes(24).toString('hex');

export function createInitialAgentStates(): AgentStates {
  const now = new Date().toISOString();
  const hasExternalN8n = Boolean(process.env.N8N_WEBHOOK_URL?.trim());
  return {
    contentAnalyst: { status: 'idle', detail: 'Waiting for workflow trigger', updatedAt: now },
    quizCreator: { status: 'idle', detail: 'Waiting for Content Analyst output', updatedAt: now },
    accuracyReviewer: { status: 'idle', detail: 'Waiting for generated quiz', updatedAt: now },
    smeAgent: { status: 'standby', detail: 'A2A service listening for specialist requests', updatedAt: now },
    n8nWorkflow: {
      status: 'running',
      detail: hasExternalN8n
        ? 'Triggering external n8n webhook'
        : 'External n8n not configured (running local step orchestrator)',
      updatedAt: now,
    },
  };
}

export function updatePackageState(
  packageId: string,
  updates: {
    status?: string;
    currentStage?: string;
    agentKey?: keyof AgentStates;
    agentStatus?: string;
    agentDetail?: string;
    errorMessage?: string | null;
  }
): void {
  const row = db
    .prepare('SELECT status, current_stage, agent_states_json FROM study_packages WHERE id = ?')
    .get(packageId) as any;
  if (!row) return;

  const states: AgentStates = row.agent_states_json
    ? JSON.parse(row.agent_states_json)
    : createInitialAgentStates();

  if (updates.agentKey && updates.agentStatus) {
    states[updates.agentKey] = {
      status: updates.agentStatus,
      detail: updates.agentDetail ?? states[updates.agentKey]?.detail ?? '',
      updatedAt: new Date().toISOString(),
    };
  }

  const nextStatus = updates.status ?? row.status;
  const nextStage = updates.currentStage ?? row.current_stage;

  db.prepare(
    `UPDATE study_packages
     SET status = ?, current_stage = ?, agent_states_json = ?, error_message = COALESCE(?, error_message), updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    nextStatus,
    nextStage,
    JSON.stringify(states),
    updates.errorMessage === undefined ? null : updates.errorMessage,
    packageId
  );

  if (updates.agentKey && updates.agentStatus) {
    workflowBus.publish({
      packageId,
      timestamp: new Date().toISOString(),
      type: 'agent_status',
      data: {
        agentKey: updates.agentKey,
        status: updates.agentStatus,
        detail: updates.agentDetail ?? '',
        agentStates: states,
      },
    });
  }

  if (updates.status || updates.currentStage) {
    workflowBus.publish({
      packageId,
      timestamp: new Date().toISOString(),
      type: 'stage_change',
      data: {
        status: nextStatus,
        currentStage: nextStage,
        agentStates: states,
      },
    });
  }
}

export function appendN8nEvent(
  executionDbId: string,
  packageId: string,
  nodeName: string,
  nodeStatus: 'started' | 'completed' | 'failed' | 'waiting',
  detail: string,
  workflowStatus?: 'running' | 'waiting_approval' | 'completed' | 'failed' | 'retrying'
): void {
  const row = db
    .prepare('SELECT events_json, status FROM n8n_workflow_executions WHERE id = ?')
    .get(executionDbId) as any;
  if (!row) return;

  const events = row.events_json ? (JSON.parse(row.events_json) as any[]) : [];
  const entry = {
    timestamp: new Date().toISOString(),
    node: nodeName,
    status: nodeStatus,
    detail,
  };
  events.push(entry);

  const nextWfStatus = workflowStatus ?? row.status;
  const completedAt =
    nextWfStatus === 'completed' || nextWfStatus === 'failed' ? new Date().toISOString() : null;

  db.prepare(
    `UPDATE n8n_workflow_executions
     SET current_node = ?, status = ?, events_json = ?, completed_at = COALESCE(?, completed_at)
     WHERE id = ?`
  ).run(nodeName, nextWfStatus, JSON.stringify(events), completedAt, executionDbId);

  workflowBus.publish({
    packageId,
    timestamp: entry.timestamp,
    type: 'n8n_node',
    data: {
      executionDbId,
      node: nodeName,
      nodeStatus,
      workflowStatus: nextWfStatus,
      detail,
    },
  });
}

function isStepAlreadyCompleted(executionDbId: string | undefined, stepName: string): boolean {
  if (!executionDbId) return false;
  const row = db
    .prepare('SELECT completed_steps_json FROM n8n_workflow_executions WHERE id = ?')
    .get(executionDbId) as any;
  if (!row?.completed_steps_json) return false;
  try {
    const steps = JSON.parse(row.completed_steps_json) as string[];
    return Array.isArray(steps) && steps.includes(stepName);
  } catch {
    return false;
  }
}

function markStepCompleted(executionDbId: string | undefined, stepName: string): void {
  if (!executionDbId) return;
  const row = db
    .prepare('SELECT completed_steps_json FROM n8n_workflow_executions WHERE id = ?')
    .get(executionDbId) as any;
  let steps: string[] = [];
  try {
    steps = row?.completed_steps_json ? JSON.parse(row.completed_steps_json) : [];
  } catch {
    steps = [];
  }
  if (!steps.includes(stepName)) {
    steps.push(stepName);
    db.prepare('UPDATE n8n_workflow_executions SET completed_steps_json = ? WHERE id = ?').run(
      JSON.stringify(steps),
      executionDbId
    );
  }
}

function parseNotesRow(noteRow: any): ContentAnalystOutput {
  return {
    overview: noteRow.overview,
    summary: noteRow.summary || noteRow.overview || '',
    sections: JSON.parse(noteRow.sections_json),
    chapterSummaries: JSON.parse(noteRow.chapter_summaries_json),
    definitions: JSON.parse(noteRow.definitions_json),
    keyConcepts: JSON.parse(noteRow.key_concepts_json),
    examples: noteRow.examples_json ? JSON.parse(noteRow.examples_json) : [],
    comparisons: noteRow.comparisons_json ? JSON.parse(noteRow.comparisons_json) : [],
    tables: noteRow.tables_json ? JSON.parse(noteRow.tables_json) : [],
    revisionNotes: noteRow.revision_notes_json ? JSON.parse(noteRow.revision_notes_json) : [],
    examTopics: JSON.parse(noteRow.exam_topics_json),
    sourceReferences: JSON.parse(noteRow.source_references_json),
  };
}

/**
 * Step 1 (called via HTTP /api/workflow/steps/content-analyst)
 */
export async function executeContentAnalystStep(packageId: string, executionDbId?: string) {
  if (isStepAlreadyCompleted(executionDbId, 'content-analyst')) {
    const existing = db.prepare('SELECT id FROM generated_notes WHERE package_id = ?').get(packageId) as any;
    return { noteId: existing?.id, duplicateSkipped: true };
  }

  const pkg = db
    .prepare(
      `SELECT p.*, d.title AS doc_title
       FROM study_packages p
       JOIN uploaded_documents d ON d.id = p.document_id
       WHERE p.id = ?`
    )
    .get(packageId) as any;
  if (!pkg) throw new Error('Study package not found.');

  const config: GenerationConfig = JSON.parse(pkg.config_json);

  updatePackageState(packageId, {
    status: 'Processing',
    currentStage: 'Agent 1: Content Analyst (RAG Extraction)',
    agentKey: 'contentAnalyst',
    agentStatus: 'running',
    agentDetail: 'Retrieving indexed chunks and extracting structured notes, definitions & exam topics...',
  });

  if (executionDbId) {
    appendN8nEvent(
      executionDbId,
      packageId,
      'HTTP Request: Content Analyst',
      'started',
      'Invoking Agent 1 (Content Analyst) with RAG vector retrieval'
    );
  }

  const notes = await runContentAnalystAgent({
    documentId: pkg.document_id,
    documentIds: config.documentIds,
    documentTitle: pkg.doc_title,
    subjectArea: config.subjectArea,
    focusTopics: config.focusTopics,
  });

  const noteId = uuidv4();
  db.prepare('DELETE FROM generated_notes WHERE package_id = ?').run(packageId);
  db.prepare(
    `INSERT INTO generated_notes
     (id, package_id, document_id, overview, summary, sections_json, chapter_summaries_json, definitions_json, key_concepts_json, examples_json, comparisons_json, tables_json, revision_notes_json, exam_topics_json, source_references_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    noteId,
    packageId,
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
    JSON.stringify(notes.sourceReferences)
  );

  markStepCompleted(executionDbId, 'content-analyst');

  updatePackageState(packageId, {
    agentKey: 'contentAnalyst',
    agentStatus: 'completed',
    agentDetail: `Generated ${notes.sections.length} sections, ${notes.definitions.length} definitions, ${notes.examTopics.length} exam topics`,
  });

  if (executionDbId) {
    appendN8nEvent(
      executionDbId,
      packageId,
      'HTTP Request: Content Analyst',
      'completed',
      `Stored structured study notes (${notes.sections.length} sections, ${notes.sourceReferences.length} citations)`
    );
  }

  return { noteId, sectionCount: notes.sections.length };
}

/**
 * Step 2 (called via HTTP /api/workflow/steps/quiz-creator)
 */
export async function executeQuizCreatorStep(packageId: string, executionDbId?: string) {
  if (isStepAlreadyCompleted(executionDbId, 'quiz-creator')) {
    const existing = db.prepare('SELECT id FROM generated_quizzes WHERE package_id = ?').get(packageId) as any;
    return { quizId: existing?.id, duplicateSkipped: true };
  }

  const pkg = db
    .prepare(
      `SELECT p.*, d.title AS doc_title
       FROM study_packages p
       JOIN uploaded_documents d ON d.id = p.document_id
       WHERE p.id = ?`
    )
    .get(packageId) as any;
  if (!pkg) throw new Error('Study package not found.');

  const noteRow = db
    .prepare('SELECT * FROM generated_notes WHERE package_id = ?')
    .get(packageId) as any;
  if (!noteRow) throw new Error('Study notes must be generated before Quiz Creator runs.');

  const config: GenerationConfig = JSON.parse(pkg.config_json);
  const notes = parseNotesRow(noteRow);

  updatePackageState(packageId, {
    status: 'Processing',
    currentStage: 'Agent 2: Quiz Creator (Grounded Generation)',
    agentKey: 'quizCreator',
    agentStatus: 'running',
    agentDetail: `Creating ${config.questionCount} ${config.difficulty} questions across ${config.questionTypes.join(', ')}...`,
  });

  if (executionDbId) {
    appendN8nEvent(
      executionDbId,
      packageId,
      'HTTP Request: Quiz Creator',
      'started',
      `Requesting ${config.questionCount} grounded questions from Agent 2`
    );
  }

  const questions = await runQuizCreatorAgent({
    documentId: pkg.document_id,
    documentIds: config.documentIds,
    documentTitle: pkg.doc_title,
    subjectArea: config.subjectArea,
    notes,
    questionCount: config.questionCount,
    difficulty: config.difficulty,
    questionTypes: config.questionTypes,
    focusTopics: config.focusTopics,
  });

  const quizId = uuidv4();
  db.prepare('DELETE FROM generated_quizzes WHERE package_id = ?').run(packageId);
  db.prepare(
    `INSERT INTO generated_quizzes (id, package_id, document_id, title, difficulty, total_requested)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(quizId, packageId, pkg.document_id, `${pkg.title} — Assessment`, config.difficulty, questions.length);

  const insertQ = db.prepare(
    `INSERT INTO quiz_questions
     (id, quiz_id, package_id, document_id, question_index, question_type, difficulty, topic, question_text, options_json, correct_answer, source_references_json, verification_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending')`
  );
  const insertExp = db.prepare(
    `INSERT INTO answer_explanations (id, question_id, explanation_text, supporting_quote, page_numbers_json)
     VALUES (?, ?, ?, ?, ?)`
  );

  const saveTx = db.transaction(() => {
    questions.forEach((q, idx) => {
      const qId = uuidv4();
      insertQ.run(
        qId,
        quizId,
        packageId,
        pkg.document_id,
        idx + 1,
        q.questionType,
        q.difficulty,
        q.topic,
        q.questionText,
        JSON.stringify(q.options),
        q.correctAnswer,
        JSON.stringify(
          q.pageNumbers.map((p) => ({
            documentId: pkg.document_id,
            pageNumber: p,
            excerpt: q.supportingQuote,
          }))
        )
      );
      insertExp.run(uuidv4(), qId, q.explanation, q.supportingQuote, JSON.stringify(q.pageNumbers));
    });
  });
  saveTx();

  markStepCompleted(executionDbId, 'quiz-creator');

  workflowBus.publish({
    packageId,
    timestamp: new Date().toISOString(),
    type: 'metrics_update',
    data: {
      totalGenerated: questions.length,
      verifiedCount: 0,
      revisedCount: 0,
      unsupportedCount: 0,
      a2aConsultations: 0,
      reviewedSoFar: 0,
    },
  });

  updatePackageState(packageId, {
    agentKey: 'quizCreator',
    agentStatus: 'completed',
    agentDetail: `Generated ${questions.length} validated draft questions with answers and citations`,
  });

  if (executionDbId) {
    appendN8nEvent(
      executionDbId,
      packageId,
      'HTTP Request: Quiz Creator',
      'completed',
      `Created ${questions.length} validated draft quiz questions pending accuracy review`
    );
  }

  return { quizId, generatedCount: questions.length };
}

/**
 * Step 3 (called via HTTP /api/workflow/steps/accuracy-reviewer)
 */
export async function executeAccuracyReviewerStep(packageId: string, executionDbId?: string) {
  if (isStepAlreadyCompleted(executionDbId, 'accuracy-reviewer')) {
    const q = db.prepare('SELECT total_verified, total_revised, total_unsupported FROM generated_quizzes WHERE package_id = ?').get(packageId) as any;
    return {
      verifiedCount: q?.total_verified ?? 0,
      revisedCount: q?.total_revised ?? 0,
      unsupportedCount: q?.total_unsupported ?? 0,
      duplicateSkipped: true,
    };
  }

  const pkg = db.prepare('SELECT * FROM study_packages WHERE id = ?').get(packageId) as any;
  if (!pkg) throw new Error('Study package not found.');

  const noteRow = db
    .prepare('SELECT * FROM generated_notes WHERE package_id = ?')
    .get(packageId) as any;
  const quizRow = db
    .prepare('SELECT * FROM generated_quizzes WHERE package_id = ?')
    .get(packageId) as any;
  if (!noteRow || !quizRow) {
    throw new Error('Both study notes and quiz must exist before Accuracy Reviewer runs.');
  }

  const config: GenerationConfig = JSON.parse(pkg.config_json);
  const notes = parseNotesRow(noteRow);

  updatePackageState(packageId, {
    status: 'Under AI Review',
    currentStage: 'Agent 3: Accuracy Reviewer + A2A Specialist Verification',
    agentKey: 'accuracyReviewer',
    agentStatus: 'running',
    agentDetail: 'Auditing study notes and retrieving RAG evidence for every quiz question...',
  });

  if (executionDbId) {
    appendN8nEvent(
      executionDbId,
      packageId,
      'HTTP Request: Accuracy Reviewer',
      'started',
      'Running RAG verification, A2A SME consultation, and automated revision loop'
    );
  }

  await reviewStudyNotesAccuracy({
    packageId,
    documentId: pkg.document_id,
    notes,
  });

  const summary = await runAccuracyReviewAndRevisionLoop({
    packageId,
    documentId: pkg.document_id,
    subjectArea: config.subjectArea,
    quizId: quizRow.id,
    maxRetries: config.maxRetries,
    enableA2A: config.enableA2A,
    onAgentStatus: (agent, status, detail) => {
      updatePackageState(packageId, {
        agentKey: agent as keyof AgentStates,
        agentStatus: status,
        agentDetail: detail,
      });
    },
  });

  markStepCompleted(executionDbId, 'accuracy-reviewer');

  updatePackageState(packageId, {
    agentKey: 'accuracyReviewer',
    agentStatus: 'completed',
    agentDetail: `Verified ${summary.verifiedCount}/${summary.totalQuestions} (${summary.revisedCount} revised, ${summary.unsupportedCount} excluded)`,
  });

  if (executionDbId) {
    appendN8nEvent(
      executionDbId,
      packageId,
      'IF / Switch: Revision & Quality Gate',
      'completed',
      `Verified: ${summary.verifiedCount}, Revised: ${summary.revisedCount}, Unsupported/Excluded: ${summary.unsupportedCount}, A2A calls: ${summary.a2aConsultations}`
    );
  }

  return summary;
}

/**
 * Step 4 (called via HTTP /api/workflow/steps/finalize)
 * Places package into mandatory Human-in-the-Loop Teacher Approval queue.
 */
export async function executeFinalizeForApprovalStep(packageId: string, executionDbId?: string) {
  if (isStepAlreadyCompleted(executionDbId, 'finalize')) {
    return { status: 'Awaiting Teacher Approval', duplicateSkipped: true };
  }

  markStepCompleted(executionDbId, 'finalize');

  updatePackageState(packageId, {
    status: 'Awaiting Teacher Approval',
    currentStage: 'Human-in-the-Loop: Awaiting Teacher Approval',
    agentKey: 'n8nWorkflow',
    agentStatus: 'waiting_approval',
    agentDetail: 'Study package assembled and paused at Teacher Approval gate',
  });

  if (executionDbId) {
    appendN8nEvent(
      executionDbId,
      packageId,
      'Wait: Teacher Approval Callback',
      'waiting',
      'Package queued in Teacher Approval Dashboard. Unreviewed content cannot be published.',
      'waiting_approval'
    );
  }

  workflowBus.publish({
    packageId,
    timestamp: new Date().toISOString(),
    type: 'completed',
    data: {
      status: 'Awaiting Teacher Approval',
      message: 'Multi-agent pipeline completed. Ready for teacher review and approval.',
    },
  });

  return { status: 'Awaiting Teacher Approval' };
}

/**
 * Resume an external n8n Wait node if a resumeUrl was supplied by n8n.
 */
export async function notifyN8nTeacherDecision(
  executionDbId: string,
  action: string,
  comments: string
): Promise<{ notified: boolean; error?: string }> {
  const execRow = db
    .prepare('SELECT resume_url, mode FROM n8n_workflow_executions WHERE id = ?')
    .get(executionDbId) as any;

  if (!execRow?.resume_url) {
    return { notified: false };
  }

  try {
    const res = await fetch(execRow.resume_url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-StudyForge-Webhook-Secret': INTERNAL_WEBHOOK_SECRET,
      },
      body: JSON.stringify({ action, comments }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      return { notified: false, error: `n8n resume webhook returned HTTP ${res.status}` };
    }
    return { notified: true };
  } catch (err: any) {
    return { notified: false, error: err?.message || 'Failed to call n8n resume webhook' };
  }
}

/**
 * Trigger the n8n workflow webhook (real external n8n if N8N_WEBHOOK_URL is configured,
 * otherwise executes the local HTTP step orchestrator and clearly records that external n8n is not configured).
 */
export async function triggerN8nGenerationWorkflow(params: {
  packageId: string;
  documentId: string;
  config: GenerationConfig;
  serverBaseUrl: string;
}): Promise<{ executionDbId: string; executionId: string; mode: 'external_n8n' | 'local_webhook_runner' }> {
  const configuredWebhook = process.env.N8N_WEBHOOK_URL?.trim();
  const executionDbId = uuidv4();
  const executionId = `n8n_${Date.now()}_${executionDbId.slice(0, 6)}`;
  const mode: 'external_n8n' | 'local_webhook_runner' = configuredWebhook
    ? 'external_n8n'
    : 'local_webhook_runner';
  const webhookTarget = configuredWebhook || 'Not configured (Local HTTP Step Orchestrator)';

  db.prepare(
    `INSERT INTO n8n_workflow_executions
     (id, package_id, execution_id, mode, webhook_url, status, current_node, events_json)
     VALUES (?, ?, ?, ?, ?, 'running', 'Webhook Trigger', ?)`
  ).run(
    executionDbId,
    params.packageId,
    executionId,
    mode,
    webhookTarget,
    JSON.stringify([
      {
        timestamp: new Date().toISOString(),
        node: 'Webhook Trigger',
        status: 'completed',
        detail:
          mode === 'external_n8n'
            ? `Dispatched webhook to external n8n instance (${configuredWebhook})`
            : 'External n8n webhook is not configured (unavailable). Running built-in local HTTP step orchestrator.',
      },
    ])
  );

  void (async () => {
    try {
      if (mode === 'external_n8n' && configuredWebhook) {
        let lastErr: Error | null = null;
        let triggered = false;

        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            if (attempt > 0) {
              db.prepare(
                `UPDATE n8n_workflow_executions SET retry_count = ?, status = 'retrying' WHERE id = ?`
              ).run(attempt, executionDbId);
              await new Promise((r) => setTimeout(r, 1200 * attempt));
            }
            const res = await fetch(configuredWebhook, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-StudyForge-Webhook-Secret': INTERNAL_WEBHOOK_SECRET,
              },
              body: JSON.stringify({
                executionId,
                executionDbId,
                packageId: params.packageId,
                documentId: params.documentId,
                config: params.config,
                callbacks: {
                  contentAnalyst: `${params.serverBaseUrl}/api/workflow/steps/content-analyst`,
                  quizCreator: `${params.serverBaseUrl}/api/workflow/steps/quiz-creator`,
                  accuracyReviewer: `${params.serverBaseUrl}/api/workflow/steps/accuracy-reviewer`,
                  finalize: `${params.serverBaseUrl}/api/workflow/steps/finalize`,
                  statusCallback: `${params.serverBaseUrl}/api/webhooks/n8n/callback`,
                },
              }),
              signal: AbortSignal.timeout(15000),
            });

            if (!res.ok) {
              throw new Error(`External n8n webhook returned HTTP ${res.status}`);
            }

            appendN8nEvent(
              executionDbId,
              params.packageId,
              'External n8n Orchestrator',
              'started',
              `n8n accepted trigger (HTTP ${res.status}) and is coordinating agent step callbacks`
            );
            triggered = true;
            break;
          } catch (err: any) {
            lastErr = err instanceof Error ? err : new Error(String(err));
          }
        }

        if (!triggered) {
          throw lastErr || new Error('Failed to reach external n8n webhook.');
        }
        return;
      }

      // Local Step Orchestrator (invokes REST step endpoints over HTTP when external n8n is not configured)
      const headers = {
        'Content-Type': 'application/json',
        'X-StudyForge-Webhook-Secret': INTERNAL_WEBHOOK_SECRET,
      };
      const stepBody = JSON.stringify({
        packageId: params.packageId,
        executionDbId,
      });

      const steps = [
        { name: 'Content Analyst', path: '/api/workflow/steps/content-analyst' },
        { name: 'Quiz Creator', path: '/api/workflow/steps/quiz-creator' },
        { name: 'Accuracy Reviewer', path: '/api/workflow/steps/accuracy-reviewer' },
        { name: 'Teacher Approval Gate', path: '/api/workflow/steps/finalize' },
      ];

      for (const step of steps) {
        const res = await fetch(`${params.serverBaseUrl}${step.path}`, {
          method: 'POST',
          headers,
          body: stepBody,
        });
        if (!res.ok) {
          const errPayload = (await res.json().catch(() => ({}))) as any;
          throw new Error(errPayload?.error || `Step "${step.name}" failed with HTTP ${res.status}`);
        }
      }
    } catch (err: any) {
      const msg = err?.message || 'Workflow execution failed.';
      db.prepare(
        `UPDATE n8n_workflow_executions
         SET status = 'failed', error_message = ?, completed_at = datetime('now')
         WHERE id = ?`
      ).run(msg, executionDbId);

      appendN8nEvent(executionDbId, params.packageId, 'Error Handler', 'failed', msg, 'failed');

      updatePackageState(params.packageId, {
        currentStage: 'Workflow Error',
        agentKey: 'n8nWorkflow',
        agentStatus: 'failed',
        agentDetail: msg,
        errorMessage: msg,
      });

      workflowBus.publish({
        packageId: params.packageId,
        timestamp: new Date().toISOString(),
        type: 'error',
        data: { error: msg },
      });
    }
  })();

  return { executionDbId, executionId, mode };
}
