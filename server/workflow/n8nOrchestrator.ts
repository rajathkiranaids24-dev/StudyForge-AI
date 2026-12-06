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
  return {
    contentAnalyst: { status: 'idle', detail: 'Waiting for workflow trigger', updatedAt: now },
    quizCreator: { status: 'idle', detail: 'Waiting for Content Analyst output', updatedAt: now },
    accuracyReviewer: { status: 'idle', detail: 'Waiting for generated quiz', updatedAt: now },
    smeAgent: { status: 'standby', detail: 'A2A service listening for specialist requests', updatedAt: now },
    n8nWorkflow: { status: 'running', detail: 'Webhook triggered', updatedAt: now },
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

/**
 * Step 1 (called via HTTP /api/workflow/steps/content-analyst)
 */
export async function executeContentAnalystStep(packageId: string, executionDbId?: string) {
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
    documentTitle: pkg.doc_title,
    subjectArea: config.subjectArea,
    focusTopics: config.focusTopics,
  });

  const noteId = uuidv4();
  db.prepare('DELETE FROM generated_notes WHERE package_id = ?').run(packageId);
  db.prepare(
    `INSERT INTO generated_notes
     (id, package_id, document_id, overview, sections_json, chapter_summaries_json, definitions_json, key_concepts_json, exam_topics_json, source_references_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    noteId,
    packageId,
    pkg.document_id,
    notes.overview,
    JSON.stringify(notes.sections),
    JSON.stringify(notes.chapterSummaries),
    JSON.stringify(notes.definitions),
    JSON.stringify(notes.keyConcepts),
    JSON.stringify(notes.examTopics),
    JSON.stringify(notes.sourceReferences)
  );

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
  const notes: ContentAnalystOutput = {
    overview: noteRow.overview,
    sections: JSON.parse(noteRow.sections_json),
    chapterSummaries: JSON.parse(noteRow.chapter_summaries_json),
    definitions: JSON.parse(noteRow.definitions_json),
    keyConcepts: JSON.parse(noteRow.key_concepts_json),
    examTopics: JSON.parse(noteRow.exam_topics_json),
    sourceReferences: JSON.parse(noteRow.source_references_json),
  };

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
    agentDetail: `Generated ${questions.length} draft questions with answers and source quotes`,
  });

  if (executionDbId) {
    appendN8nEvent(
      executionDbId,
      packageId,
      'HTTP Request: Quiz Creator',
      'completed',
      `Created ${questions.length} draft quiz questions pending accuracy review`
    );
  }

  return { quizId, generatedCount: questions.length };
}

/**
 * Step 3 (called via HTTP /api/workflow/steps/accuracy-reviewer)
 */
export async function executeAccuracyReviewerStep(packageId: string, executionDbId?: string) {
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
  const notes: ContentAnalystOutput = {
    overview: noteRow.overview,
    sections: JSON.parse(noteRow.sections_json),
    chapterSummaries: JSON.parse(noteRow.chapter_summaries_json),
    definitions: JSON.parse(noteRow.definitions_json),
    keyConcepts: JSON.parse(noteRow.key_concepts_json),
    examTopics: JSON.parse(noteRow.exam_topics_json),
    sourceReferences: JSON.parse(noteRow.source_references_json),
  };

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

  // Review study notes first
  await reviewStudyNotesAccuracy({
    packageId,
    documentId: pkg.document_id,
    notes,
  });

  // Review every quiz question with RAG + A2A SME + iterative revision loop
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
 * Trigger the n8n workflow webhook (real external n8n if N8N_WEBHOOK_URL is configured,
 * otherwise runs the real HTTP step webhook runner against our own /api/workflow/steps/* endpoints).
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
  const webhookTarget = configuredWebhook || `${params.serverBaseUrl}/api/workflow/steps/*`;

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
            : 'Initiated local n8n-compatible HTTP step workflow (set N8N_WEBHOOK_URL to delegate to external n8n)',
      },
    ])
  );

  // Fire asynchronously so HTTP response returns immediately with packageId + executionId
  void (async () => {
    try {
      if (mode === 'external_n8n' && configuredWebhook) {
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
        return;
      }

      // Local Webhook Runner: genuinely invokes each REST workflow step over HTTP with webhook secret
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
