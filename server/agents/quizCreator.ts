import { Type } from '@google/genai';
import { callWithRetry, extractJson, GEMINI_AGENT_MODEL, getGeminiClient } from '../gemini.ts';
import { getAllDocumentChunks, retrieveRelevantChunks, type RetrievedChunk } from '../rag.ts';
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

/**
 * Agent 2: Quiz Creator
 * Generates diverse assessment items grounded strictly in the analyzed notes and RAG source passages.
 */
export async function runQuizCreatorAgent(params: {
  documentId: string;
  documentTitle: string;
  subjectArea: string;
  notes: ContentAnalystOutput;
  questionCount: number;
  difficulty: DifficultyLevel | 'Mixed';
  questionTypes: QuestionType[];
  focusTopics?: string[];
}): Promise<GeneratedQuizQuestion[]> {
  const ai = getGeminiClient();

  const queryText =
    params.focusTopics && params.focusTopics.length > 0
      ? params.focusTopics.join(', ')
      : params.notes.examTopics.map((e) => e.topic).join(', ') || params.documentTitle;

  let chunks = await retrieveRelevantChunks(params.documentId, queryText, 12);
  if (chunks.length < 4) {
    chunks = getAllDocumentChunks(params.documentId).slice(0, 12);
  }

  const evidenceBlock = chunks
    .map(
      (c) =>
        `[Doc: ${c.documentId} | Chunk ID: ${c.id} | Page ${c.pageNumber} | Section: ${c.sectionTitle}]\n${c.content}`
    )
    .join('\n\n');

  const allowedTypes = params.questionTypes.length > 0 ? params.questionTypes : (['mcq', 'true_false', 'fill_blank', 'short_answer'] as QuestionType[]);

  const difficultyInstruction =
    params.difficulty === 'Mixed'
      ? 'Distribute questions across Easy, Medium, and Hard difficulty levels.'
      : `Set every question difficulty to "${params.difficulty}".`;

  const prompt = `Course Document: "${params.documentTitle}" (Document ID: ${params.documentId})
Subject Area: ${params.subjectArea}
Requested Question Count: EXACTLY ${params.questionCount} distinct, non-duplicate questions.
Allowed Question Types: ${allowedTypes.join(', ')} (distribute naturally across the allowed types).
Difficulty Requirement: ${difficultyInstruction}
${params.focusTopics?.length ? `Focus Topics: ${params.focusTopics.join(', ')}` : ''}

Analyzed Study Notes Summary:
${params.notes.overview}
Key Concepts: ${params.notes.keyConcepts.map((k) => `${k.name} (p.${k.pageNumber})`).join('; ')}
Definitions: ${params.notes.definitions.map((d) => `${d.term} (p.${d.pageNumber})`).join('; ')}

Primary Course Source Passages:
${evidenceBlock}

STRICT GROUNDING RULES:
1. Every question, correct answer, and explanation MUST be directly supported by the Primary Course Source Passages above.
2. NEVER generate questions from outside knowledge or unstated facts.
3. For "mcq", provide exactly 4 clear options and set "correctAnswer" to match one option verbatim.
4. For "true_false", set options to ["True", "False"] and "correctAnswer" to either "True" or "False".
5. For "fill_blank", include "_____" in questionText, leave options as an empty array [], and put the exact missing term(s) in "correctAnswer".
6. For "short_answer", leave options as an empty array [] and provide a concise model answer supported by the passages.
7. Include an exact verbatim "supportingQuote" from the passages and accurate "pageNumbers".`;

  const response = await callWithRetry(() =>
    ai.models.generateContent({
      model: GEMINI_AGENT_MODEL,
      contents: prompt,
      config: {
        systemInstruction:
          'You are Agent 2 (Quiz Creator) in StudyForge AI. Generate rigorous, unambiguous, strictly source-grounded quiz questions from the uploaded course material. Never fabricate facts outside the passages.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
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
          required: ['questions'],
        },
      },
    })
  );

  const parsed = extractJson<{ questions: GeneratedQuizQuestion[] }>(
    response.text,
    'Agent 2: Quiz Creator'
  );

  return (parsed.questions || []).slice(0, params.questionCount).map((q) => ({
    ...q,
    questionType: (['mcq', 'true_false', 'fill_blank', 'short_answer'].includes(q.questionType)
      ? q.questionType
      : 'mcq') as QuestionType,
    difficulty: (['Easy', 'Medium', 'Hard'].includes(q.difficulty)
      ? q.difficulty
      : 'Medium') as DifficultyLevel,
    options: Array.isArray(q.options) ? q.options : [],
    pageNumbers: Array.isArray(q.pageNumbers) && q.pageNumbers.length > 0 ? q.pageNumbers : [1],
  }));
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
  const ai = getGeminiClient();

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

Revise the question, answer, and explanation so that EVERY claim is strictly verified by the Retrieved Evidence Passages above, with zero ambiguity and zero outside assumptions. Maintain the same questionType (${params.originalQuestion.questionType}) and difficulty (${params.originalQuestion.difficulty}).`;

  const response = await callWithRetry(() =>
    ai.models.generateContent({
      model: GEMINI_AGENT_MODEL,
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
    })
  );

  const revised = extractJson<GeneratedQuizQuestion>(response.text, 'Agent 2: Quiz Revision');
  return {
    ...revised,
    questionType: params.originalQuestion.questionType,
    difficulty: params.originalQuestion.difficulty,
    options: Array.isArray(revised.options) ? revised.options : [],
    pageNumbers:
      Array.isArray(revised.pageNumbers) && revised.pageNumbers.length > 0
        ? revised.pageNumbers
        : params.evidenceChunks.map((c) => c.pageNumber).slice(0, 2),
  };
}
