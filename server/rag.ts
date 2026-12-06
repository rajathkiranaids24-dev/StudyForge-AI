import fs from 'fs';
import path from 'path';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import { PDFParse } from 'pdf-parse';
import { v4 as uuidv4 } from 'uuid';
import { db } from './db.ts';
import { callWithRetry, GEMINI_EMBEDDING_MODEL, getGeminiClient } from './gemini.ts';

export interface PageText {
  pageNumber: number;
  sectionTitle: string;
  text: string;
}

export interface RetrievedChunk {
  id: string;
  documentId: string;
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
    // Match markdown headings, numbered headings ("1. ...", "2.1 ..."), "Chapter ...", "Lecture ...", "Section ..."
    if (
      /^(#{1,4}\s+|(Chapter|Section|Unit|Module|Lecture|Part|Slide)\s+\d+|(\d+\.)+\s+[A-Z])/i.test(
        line
      ) &&
      line.length <= 110
    ) {
      return line.replace(/^#{1,4}\s+/, '').trim();
    }
    // Match short title-like first line without trailing period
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
 * Extract structured text with exact page/slide numbers and section titles from PDF, DOCX, PPTX, or TXT.
 */
export async function extractDocumentPages(
  filePath: string,
  fileType: 'pdf' | 'docx' | 'pptx' | 'txt'
): Promise<PageText[]> {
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
      if (pages.length > 0) return pages;
    }

    const cleanedAll = cleanExtractedText(raw);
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
    return pages.length > 0
      ? pages
      : [{ pageNumber: 1, sectionTitle: 'Document Overview', text: cleanedAll }];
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

      if (pages.length === 0) {
        throw new Error(
          'No selectable text could be extracted from this PDF. If it is a scanned image-only PDF, please run OCR or upload a text-based PDF.'
        );
      }

      return pages.sort((a, b) => a.pageNumber - b.pageNumber);
    } catch (err: any) {
      if (err?.message?.includes('No selectable text')) {
        throw err;
      }
      throw new Error(
        `Failed to parse PDF document: ${err?.message || 'The PDF may be corrupted or password-protected.'}`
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
      return pages;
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

        // Extract paragraphs (<a:p>) so slide titles and bullets stay cleanly separated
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
      return pages;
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
 * Generate real semantic embeddings via Gemini Embedding 2 (`gemini-embedding-2`).
 * Embeds each text individually with bounded concurrency so every chunk/query is
 * guaranteed its own distinct vector (avoiding single-content multimodal merging).
 */
export async function generateEmbeddings(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const ai = getGeminiClient();
  const vectors: number[][] = new Array(texts.length);
  const concurrency = Math.min(6, texts.length);
  let nextIdx = 0;

  async function worker() {
    while (nextIdx < texts.length) {
      const idx = nextIdx++;
      const text = texts[idx].trim() || 'empty';
      const result = await callWithRetry(() =>
        ai.models.embedContent({
          model: GEMINI_EMBEDDING_MODEL,
          contents: text,
        })
      );
      const values = result.embeddings?.[0]?.values ?? [];
      if (values.length === 0) {
        throw new Error(`Gemini embedding model returned an empty vector for item ${idx}.`);
      }
      vectors[idx] = values;
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return vectors;
}

/**
 * Optional sync to an external ChromaDB server if CHROMA_URL is configured.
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
  if (!chromaUrl) return false;
  try {
    const base = chromaUrl.replace(/\/$/, '');
    const colRes = await fetch(`${base}/api/v1/collections`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'studyforge_chunks', get_or_create: true }),
    });
    if (!colRes.ok) return false;
    const col = (await colRes.json()) as { id?: string };
    if (!col?.id) return false;

    const addRes = await fetch(`${base}/api/v1/collections/${col.id}/add`, {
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
    });
    return addRes.ok;
  } catch {
    return false;
  }
}

/**
 * Full Document Indexing Pipeline: Extract -> Clean -> Chunk -> Embed with Gemini -> Store in SQLite (+ ChromaDB if configured).
 */
export async function indexDocumentForRag(params: {
  documentId: string;
  filePath: string;
  fileType: 'pdf' | 'docx' | 'pptx' | 'txt';
}): Promise<{
  pageCount: number;
  wordCount: number;
  chunkCount: number;
  vectorStore: string;
  previewPages: Array<{ pageNumber: number; sectionTitle: string; excerpt: string; charCount: number }>;
}> {
  const pages = await extractDocumentPages(params.filePath, params.fileType);
  const fullText = pages.map((p) => p.text).join('\n\n');
  const wordCount = fullText.split(/\s+/).filter(Boolean).length;

  if (wordCount < 10) {
    throw new Error(
      'Uploaded document does not contain enough extractable text (minimum 10 words required).'
    );
  }

  const rawChunks = chunkPages(pages);
  const embeddings = await generateEmbeddings(rawChunks.map((c) => c.content));

  const storedChunks = rawChunks.map((c, idx) => ({
    id: uuidv4(),
    ...c,
    embedding: embeddings[idx] ?? [],
  }));

  const insertStmt = db.prepare(`
    INSERT INTO document_chunks (id, document_id, chunk_index, page_number, section_title, content, token_estimate, embedding_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertMany = db.transaction((items: typeof storedChunks) => {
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
        JSON.stringify(item.embedding)
      );
    }
  });

  insertMany(storedChunks);

  const syncedChroma = await syncToChromaIfConfigured(params.documentId, storedChunks);
  const vectorStore = syncedChroma ? 'chromadb+sqlite' : 'sqlite-vector-index';

  db.prepare(
    `UPDATE uploaded_documents
     SET page_count = ?, word_count = ?, chunk_count = ?, vector_store = ?, status = 'indexed'
     WHERE id = ?`
  ).run(pages.length, wordCount, storedChunks.length, vectorStore, params.documentId);

  return {
    pageCount: pages.length,
    wordCount,
    chunkCount: storedChunks.length,
    vectorStore,
    previewPages: pages.map((p) => ({
      pageNumber: p.pageNumber,
      sectionTitle: p.sectionTitle,
      excerpt: p.text.slice(0, 1200),
      charCount: p.text.length,
    })),
  };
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
  chunk_index: number;
  page_number: number;
  section_title: string;
  content: string;
  embedding_json: string | null;
}

/**
 * Load all chunks strictly for a single documentId and transparently backfill
 * any legacy chunks that have empty embedding vectors.
 */
async function loadDocumentChunksWithEmbeddings(
  documentId: string
): Promise<Array<RawChunkRow & { emb: number[] }>> {
  const rows = db
    .prepare(
      `SELECT id, document_id, chunk_index, page_number, section_title, content, embedding_json
       FROM document_chunks
       WHERE document_id = ?
       ORDER BY chunk_index ASC`
    )
    .all(documentId) as RawChunkRow[];

  if (rows.length === 0) return [];

  const parsed = rows.map((row) => ({
    ...row,
    emb: row.embedding_json ? (JSON.parse(row.embedding_json) as number[]) : [],
  }));

  const missing = parsed.filter((r) => !Array.isArray(r.emb) || r.emb.length === 0);
  if (missing.length > 0) {
    const newEmbeddings = await generateEmbeddings(missing.map((m) => m.content));
    const updateStmt = db.prepare(`UPDATE document_chunks SET embedding_json = ? WHERE id = ?`);
    const tx = db.transaction(() => {
      missing.forEach((m, i) => {
        const vec = newEmbeddings[i] ?? [];
        m.emb = vec;
        updateStmt.run(JSON.stringify(vec), m.id);
      });
    });
    tx();
  }

  return parsed;
}

/**
 * Retrieve top-K semantically similar chunks strictly scoped to a single documentId
 * (prevents unrelated documents from ever being mixed into a generation or verification request).
 */
export async function retrieveRelevantChunks(
  documentId: string,
  query: string,
  topK = 5
): Promise<RetrievedChunk[]> {
  const parsedRows = await loadDocumentChunksWithEmbeddings(documentId);
  if (parsedRows.length === 0) return [];

  const [queryEmbedding] = await generateEmbeddings([query]);

  const scored: RetrievedChunk[] = parsedRows.map((row) => ({
    id: row.id,
    documentId: row.document_id,
    chunkIndex: row.chunk_index,
    pageNumber: row.page_number,
    sectionTitle: row.section_title || `Page ${row.page_number}`,
    content: row.content,
    similarity: Number(cosineSimilarity(queryEmbedding ?? [], row.emb).toFixed(4)),
  }));

  scored.sort((a, b) => b.similarity - a.similarity);
  return scored.slice(0, Math.min(topK, scored.length));
}

/**
 * Batch retrieve top-K chunks for multiple queries in parallel,
 * strictly scoped to a single documentId.
 */
export async function retrieveChunksForQueries(
  documentId: string,
  queries: string[],
  topK = 4
): Promise<RetrievedChunk[][]> {
  if (queries.length === 0) return [];
  const parsedRows = await loadDocumentChunksWithEmbeddings(documentId);
  if (parsedRows.length === 0) return queries.map(() => []);

  const queryEmbeddings = await generateEmbeddings(queries);

  return queries.map((_, qIdx) => {
    const qEmb = queryEmbeddings[qIdx] ?? [];
    const scored: RetrievedChunk[] = parsedRows.map((row) => ({
      id: row.id,
      documentId: row.document_id,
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

export function getAllDocumentChunks(documentId: string): RetrievedChunk[] {
  const rows = db
    .prepare(
      `SELECT id, document_id, chunk_index, page_number, section_title, content
       FROM document_chunks
       WHERE document_id = ?
       ORDER BY chunk_index ASC`
    )
    .all(documentId) as any[];

  return rows.map((row) => ({
    id: row.id,
    documentId: row.document_id,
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
