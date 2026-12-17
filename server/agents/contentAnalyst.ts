import { Type } from '@google/genai';
import { extractJson, generateWithModelFallback, getGeminiClient } from '../gemini.ts';
import {
  getAllDocumentChunks,
  hasRelevantEvidenceForTopic,
  INSUFFICIENT_INFO_MESSAGE,
  retrieveRelevantChunks,
  type RetrievedChunk,
} from '../rag.ts';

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

export interface StudyExample {
  title: string;
  example: string;
  pageNumber: number;
}

export interface StudyComparison {
  title: string;
  itemA: string;
  itemB: string;
  differences: string[];
  pageNumber: number;
}

export interface StudyTable {
  title: string;
  headers: string[];
  rows: string[][];
  pageNumber: number;
}

export interface StudySourceRef {
  documentId: string;
  pageNumber: number;
  excerpt: string;
}

export interface ContentAnalystOutput {
  insufficientInformation?: boolean;
  overview: string;
  summary: string;
  sections: StudyNoteSection[];
  chapterSummaries: Array<{ chapter: string; summary: string; pageNumbers: number[] }>;
  definitions: StudyDefinition[];
  keyConcepts: StudyConceptFormula[];
  examples: StudyExample[];
  comparisons: StudyComparison[];
  tables: StudyTable[];
  revisionNotes: string[];
  examTopics: Array<{ topic: string; rationale: string; priority: 'High' | 'Medium'; pageNumbers: number[] }>;
  sourceReferences: StudySourceRef[];
}

/**
 * Agent 1: Content Analyst
 * Uses RAG retrieval over uploaded document chunks to generate comprehensive, structured study notes,
 * definitions, formulas, examples, comparisons, tables, revision bullets, exam topics, and citations.
 */
export async function runContentAnalystAgent(params: {
  documentId: string;
  documentIds?: string[];
  documentTitle: string;
  subjectArea: string;
  focusTopics?: string[];
}): Promise<ContentAnalystOutput> {
  // Ensure Gemini API key is configured early
  getGeminiClient();

  const targetDocIds =
    params.documentIds && params.documentIds.length > 0 ? params.documentIds : [params.documentId];

  let chunks: RetrievedChunk[] = [];
  if (params.focusTopics && params.focusTopics.length > 0) {
    const topicStr = params.focusTopics.join(', ');
    const query = `${params.subjectArea}: ${topicStr}`;
    const topRetrieved = await retrieveRelevantChunks(targetDocIds, query, 14);
    if (!hasRelevantEvidenceForTopic(topRetrieved, topicStr)) {
      throw new Error(INSUFFICIENT_INFO_MESSAGE);
    }
    chunks = [...topRetrieved].sort((a, b) => a.chunkIndex - b.chunkIndex);
  } else {
    const allChunks = getAllDocumentChunks(targetDocIds);
    if (allChunks.length <= 18) {
      chunks = allChunks;
    } else {
      const topRetrieved = await retrieveRelevantChunks(
        targetDocIds,
        `Core concepts, definitions, formulas, examples, comparisons, and chapter summaries of ${params.documentTitle}`,
        18
      );
      chunks = [...topRetrieved].sort((a, b) => a.chunkIndex - b.chunkIndex);
    }
  }

  if (chunks.length === 0) {
    throw new Error(INSUFFICIENT_INFO_MESSAGE);
  }

  const contextBlock = chunks
    .map(
      (c) =>
        `--- [Document: ${c.documentTitle || params.documentTitle} | Document ID: ${c.documentId} | Chunk ID: ${c.id} | Chunk #${c.chunkIndex} | Page ${c.pageNumber} | Section: ${c.sectionTitle}] ---\n${c.content}`
    )
    .join('\n\n');

  const focusDirective =
    params.focusTopics && params.focusTopics.length > 0
      ? `Focus ONLY on these selected topics/chapters: ${params.focusTopics.join(', ')}. If the retrieved passages do NOT contain meaningful information about these requested topics, set "insufficientInformation": true.`
      : 'Cover all major topics present in the uploaded course material.';

  const prompt = `Course Document: "${params.documentTitle}" (Document ID: ${params.documentId})
Subject Area: ${params.subjectArea}
${focusDirective}

Retrieved Course Material Context:
${contextBlock}

Produce comprehensive, exam-ready study notes grounded STRICTLY in the passages above.
Requirements:
1. Include topic introduction (overview), detailed explanations, important points (subtopics), definitions, key concepts, formulas/rules (only if present in source), worked examples (only if present in source), differences/comparisons (where two concepts/protocols/methods are contrasted), helpful summary tables, short revision bullet notes, high-priority exam points, and a concise final summary.
2. Cite exact page numbers from the chunk headers for every section, definition, concept, example, comparison, table, exam topic, and source reference.
3. NEVER invent definitions, formulas, examples, or facts outside the provided text. If the retrieved text lacks coverage for the requested topic, set "insufficientInformation": true.`;

  const response = await generateWithModelFallback((model) => ({
    model,
    contents: prompt,
    config: {
      systemInstruction:
        'You are Agent 1 (Content Analyst) in StudyForge AI. Extract structured study notes exclusively from retrieved course chunks. Preserve exact technical meaning and cite page numbers. Never hallucinate outside knowledge; if the retrieved passages do not address the requested topic, set insufficientInformation to true.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          insufficientInformation: {
            type: Type.BOOLEAN,
            description:
              'True ONLY if the retrieved passages do not contain enough relevant information on the requested topic.',
          },
          overview: { type: Type.STRING, description: 'Topic introduction and academic overview.' },
          summary: { type: Type.STRING, description: 'Concise end-of-notes summary.' },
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
          examples: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                example: { type: Type.STRING },
                pageNumber: { type: Type.INTEGER },
              },
              required: ['title', 'example', 'pageNumber'],
            },
          },
          comparisons: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                itemA: { type: Type.STRING },
                itemB: { type: Type.STRING },
                differences: { type: Type.ARRAY, items: { type: Type.STRING } },
                pageNumber: { type: Type.INTEGER },
              },
              required: ['title', 'itemA', 'itemB', 'differences', 'pageNumber'],
            },
          },
          tables: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                headers: { type: Type.ARRAY, items: { type: Type.STRING } },
                rows: {
                  type: Type.ARRAY,
                  items: { type: Type.ARRAY, items: { type: Type.STRING } },
                },
                pageNumber: { type: Type.INTEGER },
              },
              required: ['title', 'headers', 'rows', 'pageNumber'],
            },
          },
          revisionNotes: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Short high-yield revision bullet points.',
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
          'insufficientInformation',
          'overview',
          'summary',
          'sections',
          'chapterSummaries',
          'definitions',
          'keyConcepts',
          'examples',
          'comparisons',
          'tables',
          'revisionNotes',
          'examTopics',
          'sourceReferences',
        ],
      },
    },
  }));

  const parsed = extractJson<ContentAnalystOutput>(response.text, 'Agent 1: Content Analyst');
  if (parsed.insufficientInformation) {
    throw new Error(INSUFFICIENT_INFO_MESSAGE);
  }

  parsed.sourceReferences = (parsed.sourceReferences || []).map((ref) => ({
    ...ref,
    documentId: ref.documentId || params.documentId,
  }));
  parsed.examples = Array.isArray(parsed.examples) ? parsed.examples : [];
  parsed.comparisons = Array.isArray(parsed.comparisons) ? parsed.comparisons : [];
  parsed.tables = Array.isArray(parsed.tables) ? parsed.tables : [];
  parsed.revisionNotes = Array.isArray(parsed.revisionNotes) ? parsed.revisionNotes : [];
  parsed.summary = parsed.summary || parsed.overview || '';
  return parsed;
}
