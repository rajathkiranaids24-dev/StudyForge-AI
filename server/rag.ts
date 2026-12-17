import fs from 'fs';
import path from 'path';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import { PDFParse } from 'pdf-parse';
import { v4 as uuidv4 } from 'uuid';
import { db } from './db.ts';
import {
  embedWithModelFallback,
  generateWithModelFallback,
  getActiveEmbeddingModel,
  isGeminiConfigured,
} from './gemini.ts';

export const INSUFFICIENT_INFO_MESSAGE =
  'Insufficient information in the uploaded study material to generate a reliable answer.';

export interface PageText {
  pageNumber: number;
  sectionTitle: string;
  text: string;
}

export interface RetrievedChunk {
  id: string;
  documentId: string;
  documentTitle?: string;
  originalFilename?: string;
  chunkIndex: number;
  pageNumber: number;
  sectionTitle: string;
  content: string;
  similarity: number;
}

/**
 * Clean extracted document text while preserving paragraph structure and formulas.
 */
export function cleanExtractedText(raw: string): string {
  return raw
    .replace(/\u0000/g, '') // Strip NUL bytes from PDFs
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/([A-Za-z])-\n([a-z])/g, '$1$2') // Rejoin hyphenated line wraps
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/**
 * Detect a meaningful section or heading title from a block of text.
 */
export function detectSectionTitle(text: string, fallback: string): string {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  for (const line of lines.slice(0, 6)) {
    if (
      /^(#{1,4}\s+|(Chapter|Section|Unit|Module|Lecture|Part|Slide)\s+\d+|(\d+\.)+\s+[A-Z])/i.test(
        line
      ) &&
      line.length <= 110
    ) {
      return line.replace(/^#{1,4}\s+/, '').trim();
    }
    if (
      line.length >= 6 &&
      line.length <= 85 &&
      !/[.!?]$/.test(line) &&
      /^[A-Z0-9]/.test(line) &&
      line.split(' ').length <= 12
    ) {
      return line;
    }
  }
  return fallback;
}

/**
 * Attempt OCR extraction on scanned/image-only PDFs using Gemini Vision/PDF support.
 */
async function attemptPdfOcrWithGemini(buffer: Buffer): Promise<PageText[]> {
  if (!isGeminiConfigured()) {
    throw new Error(
      'No selectable text found in this PDF (appears to be a scanned/image-only PDF). Configure GEMINI_API_KEY in .env to enable Vision OCR, or upload a text-based PDF.'
    );
  }
  const base64Pdf = buffer.toString('base64');
  const response = await generateWithModelFallback((model) => ({
    model,
    contents: [
      {
        role: 'user',
        parts: [
          {
            inlineData: {
              mimeType: 'application/pdf',
              data: base64Pdf,
            },
          },
          {
            text: 'Perform verbatim OCR on every page of this PDF. Preserve headings, formulas, tables, and lists. Prefix each page strictly with [Page N] where N is the 1-based page number. Do not summarize or add commentary.',
          },
        ],
      },
    ],
  }));

  const ocrRaw = response.text || '';
  const pageRegex = /\[Page\s+(\d+)\]/gi;
  const matches = [...ocrRaw.matchAll(pageRegex)];
  const pages: PageText[] = [];

  if (matches.length > 0) {
    let lastSection = 'Page 1';
    for (let i = 0; i < matches.length; i++) {
      const pageNum = parseInt(matches[i][1], 10) || i + 1;
      const startIdx = (matches[i].index ?? 0) + matches[i][0].length;
      const endIdx = i + 1 < matches.length ? matches[i + 1].index : ocrRaw.length;
      const cleaned = cleanExtractedText(ocrRaw.slice(startIdx, endIdx));
      if (cleaned.length > 0) {
        lastSection = detectSectionTitle(cleaned, `Page ${pageNum}`);
        pages.push({ pageNumber: pageNum, sectionTitle: lastSection, text: cleaned });
      }
    }
  } else {
    const cleaned = cleanExtractedText(ocrRaw);
    if (cleaned) {
      pages.push({
        pageNumber: 1,
        sectionTitle: detectSectionTitle(cleaned, 'Page 1'),
        text: cleaned,
      });
    }
  }

  return pages;
}

/**
 * Extract structured text with exact page/slide numbers and section titles from PDF, DOCX, PPTX, or TXT.
 */
export async function extractDocumentPages(
  filePath: string,
  fileType: 'pdf' | 'docx' | 'pptx' | 'txt'
): Promise<{ pages: PageText[]; extractionMethod: 'text' | 'ocr' }> {
  const buffer = fs.readFileSync(filePath);
  if (!buffer || buffer.length === 0) {
    throw new Error('The uploaded file is empty (0 bytes).');
  }

  if (fileType === 'txt') {
    const raw = buffer.toString('utf8');
    const pageRegex = /\[Page\s+(\d+)\]/gi;
    const matches = [...raw.matchAll(pageRegex)];
    if (matches.length > 0) {
      const pages: PageText[] = [];
      let lastSection = 'Introduction';
      for (let i = 0; i < matches.length; i++) {
        const pageNum = parseInt(matches[i][1], 10) || i + 1;
        const startIdx = (matches[i].index ?? 0) + matches[i][0].length;
        const endIdx = i + 1 < matches.length ? matches[i + 1].index : raw.length;
        const cleaned = cleanExtractedText(raw.slice(startIdx, endIdx));
        if (cleaned.length > 0) {
          lastSection = detectSectionTitle(cleaned, lastSection);
          pages.push({ pageNumber: pageNum, sectionTitle: lastSection, text: cleaned });
        }
      }
      if (pages.length > 0) return { pages, extractionMethod: 'text' };
    }

    const cleanedAll = cleanExtractedText(raw);
    if (!cleanedAll) {
      throw new Error('The uploaded TXT file contains no readable text.');
    }
    const pages: PageText[] = [];
    const approxPageChars = 2400;
    let lastSection = 'Document Overview';
    for (let i = 0; i < cleanedAll.length; i += approxPageChars) {
      const slice = cleanedAll.slice(i, i + approxPageChars).trim();
      if (slice) {
        const pageNum = pages.length + 1;
        lastSection = detectSectionTitle(slice, `Page ${pageNum}`);
        pages.push({ pageNumber: pageNum, sectionTitle: lastSection, text: slice });
      }
    }
    return {
      pages:
        pages.length > 0
          ? pages
          : [{ pageNumber: 1, sectionTitle: 'Document Overview', text: cleanedAll }],
      extractionMethod: 'text',
    };
  }

  if (fileType === 'pdf') {
    const parser = new PDFParse({ data: new Uint8Array(buffer) });
    try {
      const textResult = await parser.getText();
      const pages: PageText[] = [];
      let lastSection = 'Page 1';

      if (Array.isArray(textResult.pages) && textResult.pages.length > 0) {
        for (const page of textResult.pages) {
          const cleaned = cleanExtractedText(page.text || '');
          if (cleaned.length > 0) {
            lastSection = detectSectionTitle(cleaned, `Page ${page.num}`);
            pages.push({
              pageNumber: page.num,
              sectionTitle: lastSection,
              text: cleaned,
            });
          }
        }
      }

      if (pages.length === 0 && textResult.text) {
        const fallback = cleanExtractedText(textResult.text);
        if (fallback) {
          pages.push({
            pageNumber: 1,
            sectionTitle: detectSectionTitle(fallback, 'Page 1'),
            text: fallback,
          });
        }
      }

      const wordTotal = pages
        .map((p) => p.text)
        .join(' ')
        .split(/\s+/)
        .filter(Boolean).length;

      if (pages.length === 0 || wordTotal < 10) {
        // Attempt OCR fallback for scanned PDFs
        const ocrPages = await attemptPdfOcrWithGemini(buffer);
        const ocrWords = ocrPages
          .map((p) => p.text)
          .join(' ')
          .split(/\s+/)
          .filter(Boolean).length;
        if (ocrPages.length === 0 || ocrWords < 10) {
          throw new Error(
            'OCR could not extract sufficient readable text from this scanned PDF. Please upload a clearer scan or a text-based PDF.'
          );
        }
        return { pages: ocrPages.sort((a, b) => a.pageNumber - b.pageNumber), extractionMethod: 'ocr' };
      }

      return { pages: pages.sort((a, b) => a.pageNumber - b.pageNumber), extractionMethod: 'text' };
    } catch (err: any) {
      throw new Error(
        err?.message || 'Failed to parse PDF document. The PDF may be corrupted or password-protected.'
      );
    } finally {
      await parser.destroy().catch(() => {});
    }
  }

  if (fileType === 'docx') {
    try {
      const result = await mammoth.extractRawText({ buffer });
      const raw = cleanExtractedText(result.value || '');
      if (!raw) {
        throw new Error('The uploaded DOCX file contains no extractable text.');
      }

      const pages: PageText[] = [];
      const paragraphs = raw.split(/\n{2,}/).filter((p) => p.trim().length > 0);
      let currentText = '';
      let pageNum = 1;
      let lastSection = 'Document Overview';

      for (const para of paragraphs) {
        if ((currentText + '\n\n' + para).length > 2400 && currentText.length > 0) {
          const trimmed = currentText.trim();
          lastSection = detectSectionTitle(trimmed, `Section ${pageNum}`);
          pages.push({ pageNumber: pageNum++, sectionTitle: lastSection, text: trimmed });
          currentText = para;
        } else {
          currentText = currentText ? `${currentText}\n\n${para}` : para;
        }
      }
      if (currentText.trim()) {
        const trimmed = currentText.trim();
        lastSection = detectSectionTitle(trimmed, `Section ${pageNum}`);
        pages.push({ pageNumber: pageNum, sectionTitle: lastSection, text: trimmed });
      }
      return { pages, extractionMethod: 'text' };
    } catch (err: any) {
      throw new Error(`Failed to extract DOCX content: ${err?.message || 'Invalid DOCX archive.'}`);
    }
  }

  if (fileType === 'pptx') {
    try {
      const zip = await JSZip.loadAsync(buffer);
      const slideFiles = Object.keys(zip.files)
        .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
        .sort((a, b) => {
          const numA = parseInt(a.match(/slide(\d+)\.xml/i)?.[1] ?? '0', 10);
          const numB = parseInt(b.match(/slide(\d+)\.xml/i)?.[1] ?? '0', 10);
          return numA - numB;
        });

      if (slideFiles.length === 0) {
        throw new Error('No slides found inside the uploaded PPTX file.');
      }

      const pages: PageText[] = [];
      for (const slidePath of slideFiles) {
        const slideNum = parseInt(slidePath.match(/slide(\d+)\.xml/i)?.[1] ?? '1', 10);
        const xml = await zip.files[slidePath].async('string');

        const paragraphs = [...xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)]
          .map((pMatch) => {
            const runs = [...pMatch[1].matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)]
              .map((m) =>
                m[1]
                  .replace(/&amp;/g, '&')
                  .replace(/&lt;/g, '<')
                  .replace(/&gt;/g, '>')
                  .replace(/&quot;/g, '"')
                  .replace(/&apos;/g, "'")
              )
              .join('');
            return runs.trim();
          })
          .filter(Boolean);

        const slideText = cleanExtractedText(paragraphs.join('\n'));
        if (slideText) {
          const sectionTitle = detectSectionTitle(slideText, `Slide ${slideNum}`);
          pages.push({ pageNumber: slideNum, sectionTitle, text: slideText });
        }
      }

      if (pages.length === 0) {
        throw new Error('No text content found in the PPTX slides.');
      }
      return { pages, extractionMethod: 'text' };
    } catch (err: any) {
      throw new Error(`Failed to extract PPTX slides: ${err?.message || 'Invalid PPTX file.'}`);
    }
  }

  throw new Error(`Unsupported document type: ${fileType}`);
}

/**
 * Split extracted pages into meaningful overlapping chunks while maintaining exact page numbers and section titles.
 */
export function chunkPages(
  pages: PageText[],
  targetChars = 950,
  overlapChars = 150
): Array<{
  pageNumber: number;
  sectionTitle: string;
  chunkIndex: number;
  content: string;
  tokenEstimate: number;
}> {
  const chunks: Array<{
    pageNumber: number;
    sectionTitle: string;
    chunkIndex: number;
    content: string;
    tokenEstimate: number;
  }> = [];
  let idx = 0;

  for (const page of pages) {
    const cleaned = cleanExtractedText(page.text);
    if (!cleaned) continue;

    if (cleaned.length <= targetChars) {
      chunks.push({
        pageNumber: page.pageNumber,
        sectionTitle: page.sectionTitle,
        chunkIndex: idx++,
        content: cleaned,
        tokenEstimate: Math.ceil(cleaned.length / 4),
      });
      continue;
    }

    const sentences = cleaned.split(/(?<=[.!?])\s+|\n+/);
    let buffer = '';
    for (const sentence of sentences) {
      if ((buffer + ' ' + sentence).length > targetChars && buffer.length > 100) {
        const chunkText = buffer.trim();
        chunks.push({
          pageNumber: page.pageNumber,
          sectionTitle: detectSectionTitle(chunkText, page.sectionTitle),
          chunkIndex: idx++,
          content: chunkText,
          tokenEstimate: Math.ceil(chunkText.length / 4),
        });
        const overlap = chunkText.slice(-overlapChars).trim();
        buffer = overlap ? `${overlap} ${sentence}` : sentence;
      } else {
        buffer = buffer ? `${buffer} ${sentence}` : sentence;
      }
    }
    if (buffer.trim()) {
      const chunkText = buffer.trim();
      chunks.push({
        pageNumber: page.pageNumber,
        sectionTitle: detectSectionTitle(chunkText, page.sectionTitle),
        chunkIndex: idx++,
        content: chunkText,
        tokenEstimate: Math.ceil(chunkText.length / 4),
      });
    }
  }

  return chunks;
}

/**
 * Generate real semantic embeddings via Gemini Embedding model with bounded concurrency.
 */
export async function generateEmbeddings(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const vectors: number[][] = new Array(texts.length);
  const concurrency = Math.min(6, texts.length);
  let nextIdx = 0;

  async function worker() {
    while (nextIdx < texts.length) {
      const idx = nextIdx++;
      const text = texts[idx].trim() || 'empty';
      vectors[idx] = await embedWithModelFallback(text);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return vectors;
}

/**
 * Optional sync to an external ChromaDB server (supports both v1 and v2 Chroma HTTP APIs).
 */
async function syncToChromaIfConfigured(
  documentId: string,
  chunks: Array<{
    id: string;
    pageNumber: number;
    sectionTitle: string;
    chunkIndex: number;
    content: string;
    embedding: number[];
  }>
): Promise<boolean> {
  const chromaUrl = process.env.CHROMA_URL?.trim();
  if (!chromaUrl || chunks.length === 0 || chunks[0].embedding.length === 0) return false;
  const base = chromaUrl.replace(/\/$/, '');

  const prefixes = [
    `${base}/api/v2/tenants/default_tenant/databases/default_database`,
    `${base}/api/v1`,
  ];

  for (const apiBase of prefixes) {
    try {
      const colRes = await fetch(`${apiBase}/collections`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'studyforge_chunks', get_or_create: true }),
        signal: AbortSignal.timeout(5000),
      });
      if (!colRes.ok) continue;
      const col = (await colRes.json()) as { id?: string };
      if (!col?.id) continue;

      const addRes = await fetch(`${apiBase}/collections/${col.id}/add`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ids: chunks.map((c) => c.id),
          embeddings: chunks.map((c) => c.embedding),
          documents: chunks.map((c) => c.content),
          metadatas: chunks.map((c) => ({
            document_id: documentId,
            chunk_id: c.id,
            page_number: c.pageNumber,
            section_title: c.sectionTitle,
            chunk_index: c.chunkIndex,
          })),
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (addRes.ok) return true;
    } catch {
      // try next Chroma API prefix
    }
  }
  return false;
}

/**
 * Full Document Indexing Pipeline: Extract -> Clean -> Chunk -> Embed with Gemini -> Store in SQLite (+ ChromaDB if configured).
 * If GEMINI_API_KEY is not configured yet, preserves extracted pages/chunks with `status = 'embedding_pending'`
 * and reports the missing key warning clearly instead of discarding extracted text or faking RAG indexing.
 */
export async function indexDocumentForRag(params: {
  documentId: string;
  filePath: string;
  fileType: 'pdf' | 'docx' | 'pptx' | 'txt';
}): Promise<{
  pageCount: number;
  wordCount: number;
  chunkCount: number;
  extractionMethod: 'text' | 'ocr';
  extractionStatus: 'extracted' | 'ocr_extracted';
  indexingStatus: 'indexed' | 'embedding_pending';
  embeddingWarning?: string;
  vectorStore: string;
  previewPages: Array<{ pageNumber: number; sectionTitle: string; excerpt: string; charCount: number }>;
}> {
  const { pages, extractionMethod } = await extractDocumentPages(params.filePath, params.fileType);
  const fullText = pages.map((p) => p.text).join('\n\n');
  const wordCount = fullText.split(/\s+/).filter(Boolean).length;

  if (wordCount < 10) {
    throw new Error(
      'Uploaded document does not contain enough extractable text (minimum 10 words required).'
    );
  }

  const rawChunks = chunkPages(pages);
  const extractionStatus = extractionMethod === 'ocr' ? 'ocr_extracted' : 'extracted';

  // Persist extracted pages immediately
  const insertPage = db.prepare(`
    INSERT INTO document_pages (id, document_id, page_number, section_title, content)
    VALUES (?, ?, ?, ?, ?)
  `);
  db.transaction(() => {
    db.prepare('DELETE FROM document_pages WHERE document_id = ?').run(params.documentId);
    for (const p of pages) {
      insertPage.run(uuidv4(), params.documentId, p.pageNumber, p.sectionTitle, p.text);
    }
  })();

  let embeddings: number[][] = rawChunks.map(() => []);
  let indexingStatus: 'indexed' | 'embedding_pending' = 'indexed';
  let embeddingWarning: string | undefined;

  if (isGeminiConfigured()) {
    embeddings = await generateEmbeddings(rawChunks.map((c) => c.content));
  } else {
    indexingStatus = 'embedding_pending';
    embeddingWarning =
      'Text was extracted and saved, but GEMINI_API_KEY is not configured in .env so vector embeddings were not generated yet. Configure GEMINI_API_KEY and click Re-index Embeddings before running RAG or AI generation.';
  }

  const storedChunks = rawChunks.map((c, idx) => ({
    id: uuidv4(),
    ...c,
    embedding: embeddings[idx] ?? [],
  }));

  const insertStmt = db.prepare(`
    INSERT INTO document_chunks (id, document_id, chunk_index, page_number, section_title, content, token_estimate, embedding_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  db.transaction((items: typeof storedChunks) => {
    db.prepare('DELETE FROM document_chunks WHERE document_id = ?').run(params.documentId);
    for (const item of items) {
      insertStmt.run(
        item.id,
        params.documentId,
        item.chunkIndex,
        item.pageNumber,
        item.sectionTitle,
        item.content,
        item.tokenEstimate,
        item.embedding.length > 0 ? JSON.stringify(item.embedding) : null
      );
    }
  })(storedChunks);

  const syncedChroma = await syncToChromaIfConfigured(params.documentId, storedChunks);
  const vectorStore =
    indexingStatus === 'embedding_pending'
      ? 'pending-api-key'
      : syncedChroma
        ? 'chromadb+sqlite'
        : 'sqlite-vector-index';

  db.prepare(
    `UPDATE uploaded_documents
     SET page_count = ?, word_count = ?, chunk_count = ?, embedding_model = ?, vector_store = ?,
         upload_status = 'uploaded', extraction_status = ?, extraction_error = NULL,
         extracted_text = ?, status = ?
     WHERE id = ?`
  ).run(
    pages.length,
    wordCount,
    storedChunks.length,
    getActiveEmbeddingModel(),
    vectorStore,
    extractionStatus,
    fullText.slice(0, 200000),
    indexingStatus,
    params.documentId
  );

  return {
    pageCount: pages.length,
    wordCount,
    chunkCount: storedChunks.length,
    extractionMethod,
    extractionStatus,
    indexingStatus,
    embeddingWarning,
    vectorStore,
    previewPages: pages.map((p) => ({
      pageNumber: p.pageNumber,
      sectionTitle: p.sectionTitle,
      excerpt: p.text.slice(0, 1200),
      charCount: p.text.length,
    })),
  };
}

/**
 * Re-index embeddings for a document whose chunks exist with missing embeddings.
 */
export async function reindexDocumentEmbeddings(documentId: string): Promise<{ chunkCount: number }> {
  const rows = await loadDocumentChunksWithEmbeddings(documentId);
  if (rows.length === 0) {
    throw new Error('No extracted chunks exist for this document to embed.');
  }
  const syncedChroma = await syncToChromaIfConfigured(
    documentId,
    rows.map((r) => ({
      id: r.id,
      pageNumber: r.page_number,
      sectionTitle: r.section_title,
      chunkIndex: r.chunk_index,
      content: r.content,
      embedding: r.emb,
    }))
  );
  const vectorStore = syncedChroma ? 'chromadb+sqlite' : 'sqlite-vector-index';
  db.prepare(
    `UPDATE uploaded_documents SET status = 'indexed', vector_store = ?, embedding_model = ? WHERE id = ?`
  ).run(vectorStore, getActiveEmbeddingModel(), documentId);
  return { chunkCount: rows.length };
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (!a.length || !b.length || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

interface RawChunkRow {
  id: string;
  document_id: string;
  document_title: string;
  original_filename: string;
  chunk_index: number;
  page_number: number;
  section_title: string;
  content: string;
  embedding_json: string | null;
}

/**
 * Load all chunks for one or more documentIds and transparently backfill
 * any chunks that have missing embedding vectors.
 */
async function loadDocumentChunksWithEmbeddings(
  documentIds: string | string[]
): Promise<Array<RawChunkRow & { emb: number[] }>> {
  const ids = (Array.isArray(documentIds) ? documentIds : [documentIds]).filter(Boolean);
  if (ids.length === 0) return [];

  const placeholders = ids.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT c.id, c.document_id, d.title AS document_title, d.original_filename,
              c.chunk_index, c.page_number, c.section_title, c.content, c.embedding_json
       FROM document_chunks c
       JOIN uploaded_documents d ON d.id = c.document_id
       WHERE c.document_id IN (${placeholders})
       ORDER BY c.document_id ASC, c.chunk_index ASC`
    )
    .all(...ids) as RawChunkRow[];

  if (rows.length === 0) return [];

  const parsed = rows.map((row) => ({
    ...row,
    emb: row.embedding_json ? (JSON.parse(row.embedding_json) as number[]) : [],
  }));

  const missing = parsed.filter((r) => !Array.isArray(r.emb) || r.emb.length === 0);
  if (missing.length > 0) {
    const newEmbeddings = await generateEmbeddings(missing.map((m) => m.content));
    const updateStmt = db.prepare(`UPDATE document_chunks SET embedding_json = ? WHERE id = ?`);
    db.transaction(() => {
      missing.forEach((m, i) => {
        const vec = newEmbeddings[i] ?? [];
        m.emb = vec;
        updateStmt.run(JSON.stringify(vec), m.id);
      });
    })();
    for (const docId of ids) {
      db.prepare(`UPDATE uploaded_documents SET status = 'indexed', vector_store = 'sqlite-vector-index' WHERE id = ? AND status = 'embedding_pending'`).run(docId);
    }
  }

  return parsed;
}

/**
 * Compute lightweight lexical relevance boost/check so exact technical terms (e.g. OSPF, LSA, TCP)
 * reinforce semantic similarity.
 */
function keywordOverlapScore(query: string, text: string): number {
  const tokens = query
    .toLowerCase()
    .split(/[^a-z0-9_+-]+/)
    .filter((w) => w.length >= 3);
  if (tokens.length === 0) return 0;
  const lower = text.toLowerCase();
  let hits = 0;
  for (const tok of tokens) {
    if (lower.includes(tok)) hits++;
  }
  return hits / tokens.length;
}

/**
 * Retrieve top-K semantically similar chunks scoped strictly to one documentId or an array of documentIds.
 */
export async function retrieveRelevantChunks(
  documentIds: string | string[],
  query: string,
  topK = 5
): Promise<RetrievedChunk[]> {
  const parsedRows = await loadDocumentChunksWithEmbeddings(documentIds);
  if (parsedRows.length === 0) return [];

  const [queryEmbedding] = await generateEmbeddings([query]);

  const scored: RetrievedChunk[] = parsedRows.map((row) => {
    const cos = cosineSimilarity(queryEmbedding ?? [], row.emb);
    return {
      id: row.id,
      documentId: row.document_id,
      documentTitle: row.document_title,
      originalFilename: row.original_filename,
      chunkIndex: row.chunk_index,
      pageNumber: row.page_number,
      sectionTitle: row.section_title || `Page ${row.page_number}`,
      content: row.content,
      similarity: Number(cos.toFixed(4)),
    };
  });

  scored.sort((a, b) => b.similarity - a.similarity);
  return scored.slice(0, Math.min(topK, scored.length));
}

/**
 * Evaluate whether retrieved chunks have enough relevance to the user's explicit topic/query.
 */
export function hasRelevantEvidenceForTopic(
  chunks: RetrievedChunk[],
  topicQuery: string
): boolean {
  if (chunks.length === 0) return false;
  const topSim = chunks[0]?.similarity ?? 0;
  const maxLexical = Math.max(...chunks.map((c) => keywordOverlapScore(topicQuery, `${c.sectionTitle} ${c.content}`)));
  // If both semantic similarity is weak (<0.42) AND zero keyword overlap, or semantic similarity is very low (<0.30)
  if (topSim < 0.30) return false;
  if (topSim < 0.42 && maxLexical === 0) return false;
  return true;
}

/**
 * Batch retrieve top-K chunks for multiple queries in parallel,
 * strictly scoped to the provided documentId(s).
 */
export async function retrieveChunksForQueries(
  documentIds: string | string[],
  queries: string[],
  topK = 4
): Promise<RetrievedChunk[][]> {
  if (queries.length === 0) return [];
  const parsedRows = await loadDocumentChunksWithEmbeddings(documentIds);
  if (parsedRows.length === 0) return queries.map(() => []);

  const queryEmbeddings = await generateEmbeddings(queries);

  return queries.map((_, qIdx) => {
    const qEmb = queryEmbeddings[qIdx] ?? [];
    const scored: RetrievedChunk[] = parsedRows.map((row) => ({
      id: row.id,
      documentId: row.document_id,
      documentTitle: row.document_title,
      originalFilename: row.original_filename,
      chunkIndex: row.chunk_index,
      pageNumber: row.page_number,
      sectionTitle: row.section_title || `Page ${row.page_number}`,
      content: row.content,
      similarity: Number(cosineSimilarity(qEmb, row.emb).toFixed(4)),
    }));
    scored.sort((a, b) => b.similarity - a.similarity);
    return scored.slice(0, Math.min(topK, scored.length));
  });
}

export function getAllDocumentChunks(documentIds: string | string[]): RetrievedChunk[] {
  const ids = (Array.isArray(documentIds) ? documentIds : [documentIds]).filter(Boolean);
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT c.id, c.document_id, d.title AS document_title, d.original_filename,
              c.chunk_index, c.page_number, c.section_title, c.content
       FROM document_chunks c
       JOIN uploaded_documents d ON d.id = c.document_id
       WHERE c.document_id IN (${placeholders})
       ORDER BY c.document_id ASC, c.chunk_index ASC`
    )
    .all(...ids) as any[];

  return rows.map((row) => ({
    id: row.id,
    documentId: row.document_id,
    documentTitle: row.document_title,
    originalFilename: row.original_filename,
    chunkIndex: row.chunk_index,
    pageNumber: row.page_number,
    sectionTitle: row.section_title || `Page ${row.page_number}`,
    content: row.content,
    similarity: 1,
  }));
}

export function resolveSafeUploadPath(storedFilename: string, baseDir: string): string {
  const cleanName = path.basename(storedFilename);
  const resolved = path.resolve(baseDir, cleanName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Invalid upload path.');
  }
  return resolved;
}
