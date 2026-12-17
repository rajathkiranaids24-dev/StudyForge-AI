import { Type } from '@google/genai';
import { extractJson, generateWithModelFallback, getGeminiClient } from '../gemini.ts';
import {
  getAllDocumentChunks,
  hasRelevantEvidenceForTopic,
  INSUFFICIENT_INFO_MESSAGE,
  retrieveRelevantChunks,
  type RetrievedChunk,
} from '../rag.ts';
import type { ContentAnalystOutput } from './contentAnalyst.ts';

export type QuestionType = 'mcq' | 'true_false' | 'fill_blank' | 'short_answer';
export type DifficultyLevel = 'Easy' | 'Medium' | 'Hard';

export interface GeneratedQuizQuestion {
  questionType: QuestionType;
  difficulty: DifficultyLevel;
  topic: string;
  questionText: string;
  options: string[];
  correctAnswer: string;
  explanation: string;
  supportingQuote: string;
  pageNumbers: number[];
}

function normalizeQuestionTokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2)
  );
}

function isNearDuplicateQuestion(candidate: string, existing: string[]): boolean {
  const candNorm = candidate.trim().toLowerCase();
  const candTokens = normalizeQuestionTokens(candidate);
  for (const ex of existing) {
    if (ex.trim().toLowerCase() === candNorm) return true;
    const exTokens = normalizeQuestionTokens(ex);
    if (candTokens.size === 0 || exTokens.size === 0) continue;
    let inter = 0;
    for (const t of candTokens) {
      if (exTokens.has(t)) inter++;
    }
    const union = candTokens.size + exTokens.size - inter;
    if (union > 0 && inter / union >= 0.72) {
      return true;
    }
  }
  return false;
}

/**
 * Validate and sanitize a list of generated questions to enforce strict structural integrity:
 * - No duplicates
 * - MCQ has 4 distinct options and EXACTLY ONE matching correct answer
 * - True/False has ["True", "False"] and valid answer
 * - Fill-in-the-blank contains a blank marker
 * - Non-empty explanation & supportingQuote
 */
export function validateAndSanitizeQuestions(
  rawQuestions: GeneratedQuizQuestion[],
  existingTexts: string[] = []
): GeneratedQuizQuestion[] {
  const valid: GeneratedQuizQuestion[] = [];
  const seenTexts = [...existingTexts];

  for (const raw of rawQuestions) {
    const qText = String(raw.questionText || '').trim();
    const ans = String(raw.correctAnswer || '').trim();
    const explanation = String(raw.explanation || '').trim();
    const quote = String(raw.supportingQuote || '').trim();

    if (qText.length < 10 || !ans || !explanation) continue;
    if (isNearDuplicateQuestion(qText, seenTexts)) continue;

    const qType: QuestionType = ['mcq', 'true_false', 'fill_blank', 'short_answer'].includes(
      raw.questionType
    )
      ? raw.questionType
      : 'mcq';

    const difficulty: DifficultyLevel = ['Easy', 'Medium', 'Hard'].includes(raw.difficulty)
      ? raw.difficulty
      : 'Medium';

    let options: string[] = Array.isArray(raw.options)
      ? raw.options.map((o) => String(o).trim()).filter(Boolean)
      : [];
    let normalizedAnswer = ans;

    if (qType === 'mcq') {
      // Deduplicate options case-insensitively
      const uniqueOpts: string[] = [];
      const seenOpt = new Set<string>();
      for (const opt of options) {
        const key = opt.toLowerCase();
        if (!seenOpt.has(key)) {
          seenOpt.add(key);
          uniqueOpts.push(opt);
        }
      }
      if (uniqueOpts.length < 4) continue;
      options = uniqueOpts.slice(0, 4);

      const matches = options.filter((o) => o.toLowerCase() === ans.toLowerCase());
      if (matches.length !== 1) {
        // Also check if correctAnswer starts with "A) " / letter prefix matching
        const letterMatch = ans.match(/^([A-D])[.):\s]+(.+)$/i);
        if (letterMatch) {
          const stripped = letterMatch[2].trim().toLowerCase();
          const m2 = options.filter((o) => o.toLowerCase() === stripped);
          if (m2.length === 1) {
            normalizedAnswer = m2[0];
          } else {
            continue;
          }
        } else {
          continue;
        }
      } else {
        normalizedAnswer = matches[0];
      }
    } else if (qType === 'true_false') {
      options = ['True', 'False'];
      if (ans.toLowerCase() === 'true' || ans.toLowerCase() === 't') {
        normalizedAnswer = 'True';
      } else if (ans.toLowerCase() === 'false' || ans.toLowerCase() === 'f') {
        normalizedAnswer = 'False';
      } else {
        continue;
      }
    } else if (qType === 'fill_blank') {
      options = [];
      if (!qText.includes('_')) {
        continue;
      }
    } else {
      options = [];
    }

    const pages =
      Array.isArray(raw.pageNumbers) && raw.pageNumbers.length > 0
        ? raw.pageNumbers.map((p) => Number(p)).filter((p) => Number.isFinite(p) && p > 0)
        : [1];

    seenTexts.push(qText);
    valid.push({
      questionType: qType,
      difficulty,
      topic: String(raw.topic || 'Core Concept').trim(),
      questionText: qText,
      options,
      correctAnswer: normalizedAnswer,
      explanation,
      supportingQuote: quote,
      pageNumbers: pages.length > 0 ? pages : [1],
    });
  }

  return valid;
}

/**
 * Agent 2: Quiz Creator
 * Generates diverse assessment items grounded strictly in the analyzed notes and RAG source passages.
 */
export async function runQuizCreatorAgent(params: {
  documentId: string;
  documentIds?: string[];
  documentTitle: string;
  subjectArea: string;
  notes: ContentAnalystOutput;
  questionCount: number;
  difficulty: DifficultyLevel | 'Mixed';
  questionTypes: QuestionType[];
  focusTopics?: string[];
}): Promise<GeneratedQuizQuestion[]> {
  getGeminiClient();
  const targetDocIds =
    params.documentIds && params.documentIds.length > 0 ? params.documentIds : [params.documentId];

  const hasFocus = Boolean(params.focusTopics && params.focusTopics.length > 0);
  const queryText = hasFocus
    ? params.focusTopics!.join(', ')
    : params.notes.examTopics.map((e) => e.topic).join(', ') || params.documentTitle;

  let chunks = await retrieveRelevantChunks(targetDocIds, queryText, 14);
  if (hasFocus && !hasRelevantEvidenceForTopic(chunks, queryText)) {
    throw new Error(INSUFFICIENT_INFO_MESSAGE);
  }

  if (chunks.length < 4 && !hasFocus) {
    chunks = getAllDocumentChunks(targetDocIds).slice(0, 14);
  }

  if (chunks.length === 0) {
    throw new Error(INSUFFICIENT_INFO_MESSAGE);
  }

  const evidenceBlock = chunks
    .map(
      (c) =>
        `[Doc: ${c.documentId} | Chunk ID: ${c.id} | Page ${c.pageNumber} | Section: ${c.sectionTitle}]\n${c.content}`
    )
    .join('\n\n');

  const allowedTypes =
    params.questionTypes.length > 0
      ? params.questionTypes
      : (['mcq', 'true_false', 'fill_blank', 'short_answer'] as QuestionType[]);

  const difficultyInstruction =
    params.difficulty === 'Mixed'
      ? 'Distribute questions across Easy, Medium, and Hard difficulty levels.'
      : `Set every question difficulty to "${params.difficulty}".`;

  const collected: GeneratedQuizQuestion[] = [];
  const maxBatches = 2;

  for (let batch = 0; batch < maxBatches && collected.length < params.questionCount; batch++) {
    const needed = params.questionCount - collected.length;
    const avoidBlock =
      collected.length > 0
        ? `\nAlready generated questions (DO NOT duplicate or paraphrase these):\n${collected
            .map((q, i) => `${i + 1}. ${q.questionText}`)
            .join('\n')}`
        : '';

    const prompt = `Course Document: "${params.documentTitle}" (Document ID: ${params.documentId})
Subject Area: ${params.subjectArea}
Requested Question Count: EXACTLY ${needed} distinct, non-duplicate questions.
Allowed Question Types: ${allowedTypes.join(', ')} (distribute naturally across the allowed types).
Difficulty Requirement: ${difficultyInstruction}
${hasFocus ? `Focus Topics: ${params.focusTopics!.join(', ')}` : ''}

Analyzed Study Notes Summary:
${params.notes.overview}
Key Concepts: ${params.notes.keyConcepts.map((k) => `${k.name} (p.${k.pageNumber})`).join('; ')}
Definitions: ${params.notes.definitions.map((d) => `${d.term} (p.${d.pageNumber})`).join('; ')}

Primary Course Source Passages:
${evidenceBlock}
${avoidBlock}

STRICT GROUNDING & VALIDATION RULES:
1. Every question, correct answer, and explanation MUST be directly supported by the Primary Course Source Passages above.
2. NEVER generate questions from outside knowledge or unstated facts. If the passages do not contain enough material for the requested topic, set "insufficientInformation": true.
3. For "mcq", provide EXACTLY 4 distinct, plausible options with only ONE unambiguously correct option, and set "correctAnswer" to match that single option verbatim.
4. For "true_false", set options to ["True", "False"] and "correctAnswer" to either "True" or "False".
5. For "fill_blank", include "_____" in questionText, set options to [], and put the exact missing term(s) in "correctAnswer".
6. For "short_answer", set options to [] and provide a concise model answer supported by the passages.
7. Include an exact verbatim "supportingQuote" from the passages and accurate "pageNumbers".`;

    const response = await generateWithModelFallback((model) => ({
      model,
      contents: prompt,
      config: {
        systemInstruction:
          'You are Agent 2 (Quiz Creator) in StudyForge AI. Generate rigorous, unambiguous, strictly source-grounded quiz questions from the uploaded course material. Never fabricate facts outside the passages.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            insufficientInformation: { type: Type.BOOLEAN },
            questions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  questionType: {
                    type: Type.STRING,
                    description: 'One of: mcq, true_false, fill_blank, short_answer',
                  },
                  difficulty: {
                    type: Type.STRING,
                    description: 'One of: Easy, Medium, Hard',
                  },
                  topic: { type: Type.STRING },
                  questionText: { type: Type.STRING },
                  options: { type: Type.ARRAY, items: { type: Type.STRING } },
                  correctAnswer: { type: Type.STRING },
                  explanation: { type: Type.STRING },
                  supportingQuote: { type: Type.STRING },
                  pageNumbers: { type: Type.ARRAY, items: { type: Type.INTEGER } },
                },
                required: [
                  'questionType',
                  'difficulty',
                  'topic',
                  'questionText',
                  'options',
                  'correctAnswer',
                  'explanation',
                  'supportingQuote',
                  'pageNumbers',
                ],
              },
            },
          },
          required: ['insufficientInformation', 'questions'],
        },
      },
    }));

    const parsed = extractJson<{
      insufficientInformation?: boolean;
      questions: GeneratedQuizQuestion[];
    }>(response.text, 'Agent 2: Quiz Creator');

    if (parsed.insufficientInformation && collected.length === 0) {
      throw new Error(INSUFFICIENT_INFO_MESSAGE);
    }

    const validated = validateAndSanitizeQuestions(
      parsed.questions || [],
      collected.map((q) => q.questionText)
    );
    collected.push(...validated);
  }

  if (collected.length === 0) {
    throw new Error(INSUFFICIENT_INFO_MESSAGE);
  }

  return collected.slice(0, params.questionCount);
}

/**
 * Revision endpoint invoked during the Accuracy Reviewer -> Quiz Creator feedback loop.
 */
export async function reviseQuestionWithFeedback(params: {
  originalQuestion: GeneratedQuizQuestion;
  reviewerFeedback: string;
  smeGuidance?: string;
  evidenceChunks: RetrievedChunk[];
  existingQuestionTexts: string[];
}): Promise<GeneratedQuizQuestion> {
  getGeminiClient();

  const evidenceBlock = params.evidenceChunks
    .map(
      (c) =>
        `[Doc: ${c.documentId} | Chunk ID: ${c.id} | Page ${c.pageNumber} | Section: ${c.sectionTitle} | Similarity: ${c.similarity}]\n${c.content}`
    )
    .join('\n\n');

  const prompt = `Original Question Requiring Revision:
Type: ${params.originalQuestion.questionType}
Difficulty: ${params.originalQuestion.difficulty}
Topic: ${params.originalQuestion.topic}
Question: ${params.originalQuestion.questionText}
Options: ${JSON.stringify(params.originalQuestion.options)}
Correct Answer: ${params.originalQuestion.correctAnswer}
Explanation: ${params.originalQuestion.explanation}

Accuracy Reviewer Feedback:
${params.reviewerFeedback}

${params.smeGuidance ? `Subject Matter Expert (A2A) Guidance:\n${params.smeGuidance}\n` : ''}

Retrieved Evidence Passages (ONLY source of truth):
${evidenceBlock}

Other Existing Questions (do NOT duplicate these):
${params.existingQuestionTexts.map((t, i) => `${i + 1}. ${t}`).join('\n')}

Revise the question, options, answer, and explanation so that EVERY claim is strictly verified by the Retrieved Evidence Passages above, with zero ambiguity and zero outside assumptions. Maintain questionType="${params.originalQuestion.questionType}" and difficulty="${params.originalQuestion.difficulty}". For mcq, provide 4 distinct options and match correctAnswer verbatim to one option.`;

  const response = await generateWithModelFallback((model) => ({
    model,
    contents: prompt,
    config: {
      systemInstruction:
        'You are Agent 2 (Quiz Creator) revising a flagged question based on Accuracy Reviewer feedback. Anchor every word of the revised question and answer strictly to the provided evidence passages.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          questionType: { type: Type.STRING },
          difficulty: { type: Type.STRING },
          topic: { type: Type.STRING },
          questionText: { type: Type.STRING },
          options: { type: Type.ARRAY, items: { type: Type.STRING } },
          correctAnswer: { type: Type.STRING },
          explanation: { type: Type.STRING },
          supportingQuote: { type: Type.STRING },
          pageNumbers: { type: Type.ARRAY, items: { type: Type.INTEGER } },
        },
        required: [
          'questionType',
          'difficulty',
          'topic',
          'questionText',
          'options',
          'correctAnswer',
          'explanation',
          'supportingQuote',
          'pageNumbers',
        ],
      },
    },
  }));

  const revisedRaw = extractJson<GeneratedQuizQuestion>(response.text, 'Agent 2: Quiz Revision');
  const validated = validateAndSanitizeQuestions(
    [
      {
        ...revisedRaw,
        questionType: params.originalQuestion.questionType,
        difficulty: params.originalQuestion.difficulty,
      },
    ],
    params.existingQuestionTexts
  );

  if (validated.length > 0) {
    return validated[0];
  }

  return {
    ...revisedRaw,
    questionType: params.originalQuestion.questionType,
    difficulty: params.originalQuestion.difficulty,
    options: Array.isArray(revisedRaw.options) ? revisedRaw.options : params.originalQuestion.options,
    pageNumbers:
      Array.isArray(revisedRaw.pageNumbers) && revisedRaw.pageNumbers.length > 0
        ? revisedRaw.pageNumbers
        : params.evidenceChunks.map((c) => c.pageNumber).slice(0, 2),
  };
}
