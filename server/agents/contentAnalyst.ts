import { Type } from '@google/genai';
import { callWithRetry, extractJson, GEMINI_AGENT_MODEL, getGeminiClient } from '../gemini.ts';
import { getAllDocumentChunks, retrieveRelevantChunks, type RetrievedChunk } from '../rag.ts';

export interface StudyNoteSection {
  title: string;
  subtopics: string[];
  summary: string;
  detailedNotes: string;
  sourcePages: number[];
}

export interface StudyDefinition {
  term: string;
  definition: string;
  pageNumber: number;
}

export interface StudyConceptFormula {
  name: string;
  explanation: string;
  formulaOrRule: string;
  pageNumber: number;
}

export interface StudySourceRef {
  documentId: string;
  pageNumber: number;
  excerpt: string;
}

export interface ContentAnalystOutput {
  overview: string;
  sections: StudyNoteSection[];
  chapterSummaries: Array<{ chapter: string; summary: string; pageNumbers: number[] }>;
  definitions: StudyDefinition[];
  keyConcepts: StudyConceptFormula[];
  examTopics: Array<{ topic: string; rationale: string; priority: 'High' | 'Medium'; pageNumbers: number[] }>;
  sourceReferences: StudySourceRef[];
}

/**
 * Agent 1: Content Analyst
 * Uses RAG retrieval over uploaded document chunks to generate structured study notes,
 * chapter summaries, definitions, key concepts/formulas, exam topics, and explicit citations.
 */
export async function runContentAnalystAgent(params: {
  documentId: string;
  documentTitle: string;
  subjectArea: string;
  focusTopics?: string[];
}): Promise<ContentAnalystOutput> {
  const ai = getGeminiClient();

  let chunks: RetrievedChunk[] = [];
  if (params.focusTopics && params.focusTopics.length > 0) {
    const query = `${params.subjectArea}: ${params.focusTopics.join(', ')}`;
    const topRetrieved = await retrieveRelevantChunks(params.documentId, query, 12);
    // Ensure chronological page order for coherent chapter synthesis
    chunks = [...topRetrieved].sort((a, b) => a.chunkIndex - b.chunkIndex);
  } else {
    const allChunks = getAllDocumentChunks(params.documentId);
    if (allChunks.length <= 16) {
      chunks = allChunks;
    } else {
      const topRetrieved = await retrieveRelevantChunks(
        params.documentId,
        `Core concepts, definitions, formulas, and chapter summaries of ${params.documentTitle}`,
        16
      );
      chunks = [...topRetrieved].sort((a, b) => a.chunkIndex - b.chunkIndex);
    }
  }

  if (chunks.length === 0) {
    throw new Error('No indexed document chunks found for Content Analyst.');
  }

  const contextBlock = chunks
    .map(
      (c) =>
        `--- [Document ID: ${c.documentId} | Chunk ID: ${c.id} | Chunk #${c.chunkIndex} | Page ${c.pageNumber} | Section: ${c.sectionTitle}] ---\n${c.content}`
    )
    .join('\n\n');

  const focusDirective =
    params.focusTopics && params.focusTopics.length > 0
      ? `Prioritize these teacher-selected topics: ${params.focusTopics.join(', ')}.`
      : 'Cover all major topics present in the uploaded course material.';

  const prompt = `Course Document: "${params.documentTitle}" (Document ID: ${params.documentId})
Subject Area: ${params.subjectArea}
${focusDirective}

Retrieved Course Material Context:
${contextBlock}

Produce comprehensive, exam-ready study notes grounded STRICTLY in the passages above. Cite exact page numbers from the headers for every section, definition, concept, exam topic, and source reference. Never invent facts outside the provided text; if information is missing, explicitly state that the uploaded material does not cover it.`;

  const response = await callWithRetry(() =>
    ai.models.generateContent({
      model: GEMINI_AGENT_MODEL,
      contents: prompt,
      config: {
        systemInstruction:
          'You are Agent 1 (Content Analyst) in StudyForge AI. Extract structured study notes, chapter-wise summaries, definitions, key concepts/formulas, exam-important topics, and verbatim source references exclusively from the retrieved course chunks. Do not hallucinate outside knowledge.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            overview: { type: Type.STRING, description: 'Executive academic overview of the material.' },
            sections: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  subtopics: { type: Type.ARRAY, items: { type: Type.STRING } },
                  summary: { type: Type.STRING },
                  detailedNotes: { type: Type.STRING },
                  sourcePages: { type: Type.ARRAY, items: { type: Type.INTEGER } },
                },
                required: ['title', 'subtopics', 'summary', 'detailedNotes', 'sourcePages'],
              },
            },
            chapterSummaries: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  chapter: { type: Type.STRING },
                  summary: { type: Type.STRING },
                  pageNumbers: { type: Type.ARRAY, items: { type: Type.INTEGER } },
                },
                required: ['chapter', 'summary', 'pageNumbers'],
              },
            },
            definitions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  term: { type: Type.STRING },
                  definition: { type: Type.STRING },
                  pageNumber: { type: Type.INTEGER },
                },
                required: ['term', 'definition', 'pageNumber'],
              },
            },
            keyConcepts: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  name: { type: Type.STRING },
                  explanation: { type: Type.STRING },
                  formulaOrRule: { type: Type.STRING },
                  pageNumber: { type: Type.INTEGER },
                },
                required: ['name', 'explanation', 'formulaOrRule', 'pageNumber'],
              },
            },
            examTopics: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  topic: { type: Type.STRING },
                  rationale: { type: Type.STRING },
                  priority: { type: Type.STRING, description: 'High or Medium' },
                  pageNumbers: { type: Type.ARRAY, items: { type: Type.INTEGER } },
                },
                required: ['topic', 'rationale', 'priority', 'pageNumbers'],
              },
            },
            sourceReferences: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  documentId: { type: Type.STRING },
                  pageNumber: { type: Type.INTEGER },
                  excerpt: { type: Type.STRING },
                },
                required: ['documentId', 'pageNumber', 'excerpt'],
              },
            },
          },
          required: [
            'overview',
            'sections',
            'chapterSummaries',
            'definitions',
            'keyConcepts',
            'examTopics',
            'sourceReferences',
          ],
        },
      },
    })
  );

  const parsed = extractJson<ContentAnalystOutput>(response.text, 'Agent 1: Content Analyst');
  // Ensure documentId is accurately stamped on all source references
  parsed.sourceReferences = (parsed.sourceReferences || []).map((ref) => ({
    ...ref,
    documentId: params.documentId,
  }));
  return parsed;
}
