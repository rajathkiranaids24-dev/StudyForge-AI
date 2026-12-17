import { Type } from '@google/genai';
import { v4 as uuidv4 } from 'uuid';
import { consultSubjectMatterExpert, getConfiguredA2ABaseUrl } from '../a2a/a2aClient.ts';
import { db } from '../db.ts';
import { workflowBus } from '../events.ts';
import { extractJson, generateWithModelFallback, getGeminiClient } from '../gemini.ts';
import {
  retrieveChunksForQueries,
  retrieveRelevantChunks,
  type RetrievedChunk,
} from '../rag.ts';
import type { ContentAnalystOutput } from './contentAnalyst.ts';
import { reviseQuestionWithFeedback, type GeneratedQuizQuestion } from './quizCreator.ts';

export type VerificationStatus = 'Verified' | 'Needs Revision' | 'Unsupported' | 'Rejected';

interface SingleReviewVerdict {
  status: VerificationStatus;
  confidenceScore: number;
  isFactuallySupported: boolean;
  isAmbiguous: boolean;
  isDuplicate: boolean;
  requiresSpecialistCheck: boolean;
  reviewerFeedback: string;
}

function normalizeConfidence(raw: unknown): number {
  const num = Number(raw) || 0;
  const scaled = num > 0 && num <= 1 ? Math.round(num * 100) : Math.round(num);
  return Math.max(0, Math.min(100, scaled));
}

/**
 * Evaluate study notes against retrieved course evidence.
 */
export async function reviewStudyNotesAccuracy(params: {
  packageId: string;
  documentId: string;
  notes: ContentAnalystOutput;
}): Promise<{ status: VerificationStatus; confidenceScore: number; feedback: string }> {
  getGeminiClient();
  const sampleEvidence = await retrieveRelevantChunks(
    params.documentId,
    `${params.notes.overview} ${params.notes.definitions.map((d) => d.term).join(' ')}`,
    8
  );

  const evidenceBlock = sampleEvidence
    .map(
      (c) =>
        `[Doc: ${c.documentId} | Chunk ID: ${c.id} | Page ${c.pageNumber} | Section: ${c.sectionTitle} | Sim ${c.similarity}]\n${c.content}`
    )
    .join('\n\n');

  const prompt = `Review these generated study notes for factual grounding against the retrieved course passages.

Study Notes Overview:
${params.notes.overview}

Sections:
${params.notes.sections.map((s) => `- ${s.title} (p.${s.sourcePages.join(',')}): ${s.summary}`).join('\n')}

Definitions:
${params.notes.definitions.map((d) => `- ${d.term} (p.${d.pageNumber}): ${d.definition}`).join('\n')}

Retrieved Course Passages:
${evidenceBlock}

Verify whether the study notes stay faithful to the uploaded course material without hallucinated facts. Return confidenceScore as an integer from 0 to 100.`;

  const response = await generateWithModelFallback((model) => ({
    model,
    contents: prompt,
    config: {
      systemInstruction:
        'You are Agent 3 (Accuracy Reviewer). Audit generated study notes strictly against retrieved course passages.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          status: {
            type: Type.STRING,
            description: 'Verified, Needs Revision, Unsupported, or Rejected',
          },
          confidenceScore: { type: Type.INTEGER, description: 'Integer from 0 to 100' },
          isFactuallySupported: { type: Type.BOOLEAN },
          reviewerFeedback: { type: Type.STRING },
        },
        required: ['status', 'confidenceScore', 'isFactuallySupported', 'reviewerFeedback'],
      },
    },
  }));

  const verdict = extractJson<{
    status: VerificationStatus;
    confidenceScore: number;
    isFactuallySupported: boolean;
    reviewerFeedback: string;
  }>(response.text, 'Agent 3: Study Notes Review');

  const normalizedStatus: VerificationStatus = [
    'Verified',
    'Needs Revision',
    'Unsupported',
    'Rejected',
  ].includes(verdict.status)
    ? verdict.status
    : 'Verified';

  const normalizedScore = normalizeConfidence(verdict.confidenceScore);

  db.prepare(
    `INSERT INTO accuracy_reviews
     (id, package_id, question_id, review_target, status, confidence_score, is_factually_supported, is_ambiguous, is_duplicate, reviewer_feedback, retrieved_evidence_json, a2a_consulted, iteration)
     VALUES (?, ?, NULL, 'notes', ?, ?, ?, 0, 0, ?, ?, 0, 1)`
  ).run(
    uuidv4(),
    params.packageId,
    normalizedStatus,
    normalizedScore,
    verdict.isFactuallySupported ? 1 : 0,
    verdict.reviewerFeedback,
    JSON.stringify(
      sampleEvidence.slice(0, 4).map((e) => ({
        documentId: e.documentId,
        chunkId: e.id,
        pageNumber: e.pageNumber,
        sectionTitle: e.sectionTitle,
        similarity: e.similarity,
        excerpt: e.content.slice(0, 260),
      }))
    )
  );

  db.prepare(`UPDATE generated_notes SET verification_notes = ? WHERE package_id = ?`).run(
    `${normalizedStatus} (${normalizedScore}% confidence): ${verdict.reviewerFeedback}`,
    params.packageId
  );

  return {
    status: normalizedStatus,
    confidenceScore: normalizedScore,
    feedback: verdict.reviewerFeedback,
  };
}

async function evaluateSingleQuestion(params: {
  question: GeneratedQuizQuestion;
  evidenceChunks: RetrievedChunk[];
  otherQuestions: string[];
}): Promise<SingleReviewVerdict> {
  getGeminiClient();

  const evidenceBlock = params.evidenceChunks
    .map(
      (c, i) =>
        `[Evidence ${i + 1} | Doc: ${c.documentId} | Chunk ID: ${c.id} | Page ${c.pageNumber} | Section: ${c.sectionTitle} | Similarity: ${c.similarity}]\n${c.content}`
    )
    .join('\n\n');

  const prompt = `Evaluate this quiz question strictly against the retrieved course evidence.

Question (${params.question.questionType}, ${params.question.difficulty}, Topic: ${params.question.topic}):
${params.question.questionText}
Options: ${JSON.stringify(params.question.options)}
Proposed Correct Answer: ${params.question.correctAnswer}
Proposed Explanation: ${params.question.explanation}
Claimed Source Pages: ${JSON.stringify(params.question.pageNumbers)}

Other Questions in This Quiz (check for duplicates):
${params.otherQuestions.length > 0 ? params.otherQuestions.map((q, i) => `${i + 1}. ${q}`).join('\n') : 'None.'}

Retrieved Course Passages (PRIMARY SOURCE OF TRUTH):
${evidenceBlock}

Check:
1. Is the question and correct answer directly and factually supported by the retrieved passages?
2. Is the explanation accurate and grounded in the retrieved passages?
3. For MCQ, is there exactly one unambiguous correct option?
4. Is the wording unambiguous and free of misleading distractors?
5. Is it a duplicate of another question in the quiz?
6. Is the claimed page number / source reference accurate?
7. Would an external Subject Matter Expert check help resolve complex technical concepts or terminology?

Status definitions:
- "Verified": Fully supported by retrieved passages, clear, accurate, non-duplicate, confidence 80-100.
- "Needs Revision": Partially supported or slightly ambiguous/fixable with tighter grounding.
- "Unsupported": Claims cannot be substantiated from the uploaded passages.
- "Rejected": Factually contradictory to the course material or a clear duplicate.
Return confidenceScore as an integer from 0 to 100.`;

  const response = await generateWithModelFallback((model) => ({
    model,
    contents: prompt,
    config: {
      systemInstruction:
        'You are Agent 3 (Accuracy Reviewer) in StudyForge AI. Be rigorous and evidence-driven. Never allow unsupported or ungrounded questions to silently pass as Verified.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          status: {
            type: Type.STRING,
            description: 'Verified, Needs Revision, Unsupported, or Rejected',
          },
          confidenceScore: { type: Type.INTEGER, description: 'Integer from 0 to 100' },
          isFactuallySupported: { type: Type.BOOLEAN },
          isAmbiguous: { type: Type.BOOLEAN },
          isDuplicate: { type: Type.BOOLEAN },
          requiresSpecialistCheck: { type: Type.BOOLEAN },
          reviewerFeedback: { type: Type.STRING },
        },
        required: [
          'status',
          'confidenceScore',
          'isFactuallySupported',
          'isAmbiguous',
          'isDuplicate',
          'requiresSpecialistCheck',
          'reviewerFeedback',
        ],
      },
    },
  }));

  const verdict = extractJson<SingleReviewVerdict>(response.text, 'Agent 3: Question Verification');
  const validStatuses: VerificationStatus[] = ['Verified', 'Needs Revision', 'Unsupported', 'Rejected'];
  let status: VerificationStatus = validStatuses.includes(verdict.status)
    ? verdict.status
    : 'Needs Revision';

  // Deterministic structural guard for MCQs
  if (params.question.questionType === 'mcq') {
    const matches = params.question.options.filter(
      (o) => o.trim().toLowerCase() === params.question.correctAnswer.trim().toLowerCase()
    );
    if (params.question.options.length !== 4 || matches.length !== 1) {
      status = 'Needs Revision';
      verdict.isAmbiguous = true;
      verdict.reviewerFeedback = `${verdict.reviewerFeedback} | Structural check: MCQ must have 4 options with exactly 1 matching correctAnswer.`;
    }
  }

  return {
    ...verdict,
    status,
    confidenceScore: normalizeConfidence(verdict.confidenceScore),
  };
}

/**
 * Agent 3: Accuracy Reviewer + A2A Specialist Consultation + Iterative Revision Loop
 * Uses batch RAG query embeddings and bounded parallel concurrency (3 workers) for fast,
 * reliable end-to-end verification.
 */
export async function runAccuracyReviewAndRevisionLoop(params: {
  packageId: string;
  documentId: string;
  subjectArea: string;
  quizId: string;
  maxRetries: number;
  enableA2A: boolean;
  onAgentStatus: (agent: string, status: string, detail?: string) => void;
}): Promise<{
  totalQuestions: number;
  verifiedCount: number;
  revisedCount: number;
  unsupportedCount: number;
  a2aConsultations: number;
}> {
  const questionRows = db
    .prepare(
      `SELECT q.*, e.explanation_text, e.supporting_quote, e.page_numbers_json
       FROM quiz_questions q
       LEFT JOIN answer_explanations e ON e.question_id = q.id
       WHERE q.quiz_id = ?
       ORDER BY q.question_index ASC`
    )
    .all(params.quizId) as any[];

  if (questionRows.length === 0) {
    return {
      totalQuestions: 0,
      verifiedCount: 0,
      revisedCount: 0,
      unsupportedCount: 0,
      a2aConsultations: 0,
    };
  }

  // Batch retrieve RAG evidence for all initial questions in a single Gemini Embedding API call
  params.onAgentStatus(
    'accuracyReviewer',
    'running',
    `Retrieving RAG evidence passages for ${questionRows.length} questions...`
  );
  const initialQueries = questionRows.map(
    (r) => `${r.topic}: ${r.question_text} ${r.correct_answer}`
  );
  const initialEvidenceBatches = await retrieveChunksForQueries(
    params.documentId,
    initialQueries,
    4
  );

  let verifiedCount = 0;
  let revisedCount = 0;
  let unsupportedCount = 0;
  let a2aConsultations = 0;
  let reviewedSoFar = 0;

  const allQuestionTexts = questionRows.map((r) => String(r.question_text));

  async function processOneQuestion(idx: number): Promise<void> {
    const row = questionRows[idx];
    let currentQ: GeneratedQuizQuestion = {
      questionType: row.question_type,
      difficulty: row.difficulty,
      topic: row.topic,
      questionText: row.question_text,
      options: row.options_json ? JSON.parse(row.options_json) : [],
      correctAnswer: row.correct_answer,
      explanation: row.explanation_text || '',
      supportingQuote: row.supporting_quote || '',
      pageNumbers: row.page_numbers_json ? JSON.parse(row.page_numbers_json) : [1],
    };

    const otherQuestions = allQuestionTexts.filter((_, i) => i !== idx);
    let finalStatus: VerificationStatus = 'Unsupported';
    let finalConfidence = 0;
    let wasRevised = false;
    let iterationsUsed = 0;

    const maxAttempts = Math.max(1, params.maxRetries + 1);

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      iterationsUsed = attempt;
      params.onAgentStatus(
        'accuracyReviewer',
        'running',
        `Verifying Q${idx + 1}/${questionRows.length} (Pass ${attempt}/${maxAttempts})`
      );

      // Use pre-fetched batch evidence on pass 1, re-query RAG on revision passes
      const evidenceChunks =
        (attempt === 1
          ? initialEvidenceBatches[idx]
          : await retrieveRelevantChunks(
              params.documentId,
              `${currentQ.topic}: ${currentQ.questionText} ${currentQ.correctAnswer}`,
              4
            )) ?? [];

      let verdict: SingleReviewVerdict;
      try {
        verdict = await evaluateSingleQuestion({
          question: currentQ,
          evidenceChunks,
          otherQuestions,
        });
      } catch (evalErr: any) {
        verdict = {
          status: attempt < maxAttempts ? 'Needs Revision' : 'Unsupported',
          confidenceScore: 0,
          isFactuallySupported: false,
          isAmbiguous: false,
          isDuplicate: false,
          requiresSpecialistCheck: false,
          reviewerFeedback: `Verification pass encountered an error: ${evalErr?.message || 'LLM error'}`,
        };
      }

      let a2aUsed = false;
      let smeGuidance = '';

      // Consult real external A2A Subject Matter Expert for complex/flagged questions or Q1 technical verification
      const shouldCallA2A =
        params.enableA2A &&
        (verdict.requiresSpecialistCheck ||
          verdict.status !== 'Verified' ||
          currentQ.difficulty === 'Hard' ||
          idx === 0);

      if (shouldCallA2A) {
        try {
          params.onAgentStatus(
            'smeAgent',
            'running',
            `A2A JSON-RPC consultation for Q${idx + 1} (${currentQ.topic})`
          );
          const smeCall = await consultSubjectMatterExpert({
            packageId: params.packageId,
            questionId: row.id,
            subjectArea: params.subjectArea,
            questionText: currentQ.questionText,
            correctAnswer: currentQ.correctAnswer,
            explanation: currentQ.explanation,
            evidencePassages: evidenceChunks,
          });
          a2aUsed = true;
          a2aConsultations += 1;
          smeGuidance = `[A2A SME Assessment: ${smeCall.response.subjectAssessment}] ${smeCall.response.technicalExplanation} Terminology: ${smeCall.response.terminologyClarification} Refinement: ${smeCall.response.suggestedRefinement}`;

          // Uploaded course material remains primary source of truth
          if (
            smeCall.response.subjectAssessment === 'Insufficient Course Evidence' ||
            smeCall.response.subjectAssessment === 'Conflict With Course Material'
          ) {
            verdict.status = attempt < maxAttempts ? 'Needs Revision' : 'Unsupported';
            verdict.isFactuallySupported = false;
            verdict.confidenceScore = Math.min(verdict.confidenceScore, 55);
            verdict.reviewerFeedback = `${verdict.reviewerFeedback} | A2A Specialist Notice: ${smeCall.response.courseMaterialAuthorityNote}`;
          }

          params.onAgentStatus(
            'smeAgent',
            'completed',
            `Last verdict: ${smeCall.response.subjectAssessment} (${smeCall.latencyMs}ms)`
          );
        } catch (a2aErr: any) {
          const errMsg = a2aErr?.message || 'A2A service unreachable';
          const cardUrl = `${getConfiguredA2ABaseUrl()}/.well-known/agent.json`;
          // Persist failed A2A interaction so the UI displays a meaningful, honest A2A failure notice
          db.prepare(
            `INSERT INTO a2a_agent_interactions
             (id, package_id, question_id, agent_card_url, agent_name, rpc_method, request_payload_json, response_payload_json, http_status, latency_ms, specialist_verdict)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            uuidv4(),
            params.packageId,
            row.id,
            cardUrl,
            'StudyForge Subject Matter Expert Agent',
            'tasks/send',
            JSON.stringify({ questionText: currentQ.questionText }),
            JSON.stringify({ error: errMsg }),
            0,
            0,
            'A2A Service Unavailable'
          );
          params.onAgentStatus(
            'smeAgent',
            'warning',
            `A2A service unavailable (${errMsg}). Proceeding with local RAG verification.`
          );
        }
      }

      // Enforce non-negotiable accuracy rule: unsupported or low-confidence questions never silently pass
      if (!verdict.isFactuallySupported || verdict.confidenceScore < 72 || verdict.isDuplicate) {
        if (verdict.status === 'Verified') {
          verdict.status = verdict.isDuplicate ? 'Rejected' : 'Needs Revision';
        }
      }

      // Persist review record
      db.prepare(
        `INSERT INTO accuracy_reviews
         (id, package_id, question_id, review_target, status, confidence_score, is_factually_supported, is_ambiguous, is_duplicate, reviewer_feedback, retrieved_evidence_json, a2a_consulted, iteration)
         VALUES (?, ?, ?, 'question', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        uuidv4(),
        params.packageId,
        row.id,
        verdict.status,
        verdict.confidenceScore,
        verdict.isFactuallySupported ? 1 : 0,
        verdict.isAmbiguous ? 1 : 0,
        verdict.isDuplicate ? 1 : 0,
        verdict.reviewerFeedback,
        JSON.stringify(
          evidenceChunks.map((e) => ({
            documentId: e.documentId,
            chunkId: e.id,
            pageNumber: e.pageNumber,
            sectionTitle: e.sectionTitle,
            similarity: e.similarity,
            excerpt: e.content.slice(0, 280),
          }))
        ),
        a2aUsed ? 1 : 0,
        attempt
      );

      finalStatus = verdict.status;
      finalConfidence = verdict.confidenceScore;

      if (verdict.status === 'Verified') {
        const verifiedRefs = evidenceChunks.slice(0, 2).map((c) => ({
          documentId: c.documentId,
          chunkId: c.id,
          pageNumber: c.pageNumber,
          sectionTitle: c.sectionTitle,
          similarity: c.similarity,
          excerpt: c.content.slice(0, 220),
        }));
        db.prepare(
          `UPDATE quiz_questions
           SET question_text = ?, options_json = ?, correct_answer = ?, source_references_json = ?,
               verification_status = 'Verified', confidence_score = ?, revision_count = ?, excluded_from_approved = 0, updated_at = datetime('now')
           WHERE id = ?`
        ).run(
          currentQ.questionText,
          JSON.stringify(currentQ.options),
          currentQ.correctAnswer,
          JSON.stringify(verifiedRefs),
          finalConfidence,
          wasRevised ? iterationsUsed - 1 : 0,
          row.id
        );
        db.prepare(
          `UPDATE answer_explanations
           SET explanation_text = ?, supporting_quote = ?, page_numbers_json = ?, updated_at = datetime('now')
           WHERE question_id = ?`
        ).run(
          currentQ.explanation,
          currentQ.supportingQuote,
          JSON.stringify(currentQ.pageNumbers),
          row.id
        );
        break;
      }

      if (attempt < maxAttempts) {
        params.onAgentStatus(
          'quizCreator',
          'running',
          `Revising Q${idx + 1} based on Accuracy Reviewer feedback (Attempt ${attempt})`
        );

        const prevQuestion = currentQ.questionText;
        const prevAnswer = currentQ.correctAnswer;

        try {
          const revised = await reviseQuestionWithFeedback({
            originalQuestion: currentQ,
            reviewerFeedback: verdict.reviewerFeedback,
            smeGuidance,
            evidenceChunks,
            existingQuestionTexts: otherQuestions,
          });

          wasRevised = true;
          currentQ = revised;

          db.prepare(
            `INSERT INTO revision_history
             (id, package_id, question_id, iteration, previous_question, previous_answer, reviewer_feedback, revised_question, revised_answer, outcome_status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            uuidv4(),
            params.packageId,
            row.id,
            attempt,
            prevQuestion,
            prevAnswer,
            verdict.reviewerFeedback,
            revised.questionText,
            revised.correctAnswer,
            'Revised for Re-Review'
          );

          params.onAgentStatus('quizCreator', 'completed', `Submitted revised Q${idx + 1}`);
        } catch (revErr: any) {
          params.onAgentStatus(
            'quizCreator',
            'warning',
            `Revision attempt ${attempt} for Q${idx + 1} failed: ${revErr?.message || 'Error'}`
          );
        }
      } else {
        const terminalStatus: VerificationStatus =
          verdict.status === 'Rejected' ? 'Rejected' : 'Unsupported';
        finalStatus = terminalStatus;

        db.prepare(
          `UPDATE quiz_questions
           SET question_text = ?, options_json = ?, correct_answer = ?,
               verification_status = ?, confidence_score = ?, revision_count = ?, excluded_from_approved = 1, updated_at = datetime('now')
           WHERE id = ?`
        ).run(
          currentQ.questionText,
          JSON.stringify(currentQ.options),
          currentQ.correctAnswer,
          terminalStatus,
          finalConfidence,
          wasRevised ? iterationsUsed - 1 : 0,
          row.id
        );
      }
    }

    reviewedSoFar += 1;
    if (finalStatus === 'Verified') verifiedCount += 1;
    else unsupportedCount += 1;
    if (wasRevised) revisedCount += 1;

    workflowBus.publish({
      packageId: params.packageId,
      timestamp: new Date().toISOString(),
      type: 'metrics_update',
      data: {
        totalGenerated: questionRows.length,
        verifiedCount,
        revisedCount,
        unsupportedCount,
        a2aConsultations,
        reviewedSoFar,
      },
    });
  }

  // Bounded concurrency worker pool (3 questions verified in parallel)
  const concurrency = Math.min(3, questionRows.length);
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < questionRows.length) {
      const idx = nextIndex++;
      await processOneQuestion(idx);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  db.prepare(
    `UPDATE generated_quizzes
     SET total_verified = ?, total_revised = ?, total_unsupported = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(verifiedCount, revisedCount, unsupportedCount, params.quizId);

  return {
    totalQuestions: questionRows.length,
    verifiedCount,
    revisedCount,
    unsupportedCount,
    a2aConsultations,
  };
}
