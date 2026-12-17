import { GoogleGenAI } from '@google/genai';

let cachedClient: GoogleGenAI | null = null;
let cachedApiKey: string | undefined;

export function getActiveGeminiModel(): string {
  const configured = process.env.GEMINI_MODEL?.trim();
  if (!configured || configured.includes('2.5-flash-lite')) {
    return 'gemini-3.5-flash-lite';
  }
  return configured;
}

export function getActiveEmbeddingModel(): string {
  return process.env.GEMINI_EMBEDDING_MODEL?.trim() || 'gemini-embedding-001';
}

// Legacy exports kept for compatibility
export const GEMINI_AGENT_MODEL = getActiveGeminiModel();
export const GEMINI_EMBEDDING_MODEL = getActiveEmbeddingModel();

export function isGeminiConfigured(): boolean {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  return Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY' && apiKey.length > 10);
}

export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Add a valid Gemini API key to the .env file (GEMINI_API_KEY=...) and restart the server, or configure it in Settings.'
    );
  }
  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedApiKey = apiKey;
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'studyforge-ai',
        },
        timeout: 45000,
      },
    });
  }
  return cachedClient;
}

export async function callWithRetry<T>(
  fn: () => Promise<T>,
  maxRetries = 2,
  baseDelayMs = 1000
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const started = Date.now();
      const result = await fn();
      const elapsed = Date.now() - started;
      if (elapsed > 15000) {
        console.log(`[Gemini] Call completed in ${elapsed}ms (attempt ${attempt + 1})`);
      }
      return result;
    } catch (err: any) {
      lastError = err;
      const status = err?.status ?? err?.code;
      const msg = typeof err?.message === 'string' ? err.message : '';
      const isRetryable =
        status === 429 ||
        status === 500 ||
        status === 503 ||
        status === 504 ||
        msg.includes('UNAVAILABLE') ||
        msg.includes('timeout') ||
        msg.includes('Timeout') ||
        msg.includes('aborted') ||
        msg.includes('fetch failed');
      console.warn(
        `[Gemini] Attempt ${attempt + 1} failed (status=${status ?? 'unknown'}): ${msg.slice(0, 180)}`
      );
      if (!isRetryable || attempt === maxRetries) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, baseDelayMs * Math.pow(2, attempt)));
    }
  }
  throw lastError;
}

function isModelNotFoundError(err: any): boolean {
  const status = err?.status ?? err?.code;
  const msg = String(err?.message || '').toLowerCase();
  return status === 404 || msg.includes('not found') || msg.includes('is not supported');
}

export async function generateWithModelFallback(
  paramsFactory: (model: string) => Parameters<GoogleGenAI['models']['generateContent']>[0]
) {
  const ai = getGeminiClient();
  const primary = getActiveGeminiModel();
  const candidates = Array.from(
    new Set([primary, 'gemini-3.5-flash-lite', 'gemini-2.5-flash', 'gemini-2.0-flash'])
  );

  let lastErr: unknown;
  for (const model of candidates) {
    try {
      return await callWithRetry(() => ai.models.generateContent(paramsFactory(model)));
    } catch (err: any) {
      lastErr = err;
      if (!isModelNotFoundError(err)) {
        throw err;
      }
      console.warn(`[Gemini] Model "${model}" unavailable, trying next candidate...`);
    }
  }
  throw lastErr;
}

export async function embedWithModelFallback(text: string): Promise<number[]> {
  const ai = getGeminiClient();
  const primary = getActiveEmbeddingModel();
  const candidates = Array.from(
    new Set([primary, 'gemini-embedding-001', 'text-embedding-004', 'gemini-embedding-2'])
  );

  let lastErr: unknown;
  for (const model of candidates) {
    try {
      const result = await callWithRetry(() =>
        ai.models.embedContent({
          model,
          contents: text,
        })
      );
      const values = result.embeddings?.[0]?.values ?? [];
      if (values.length > 0) return values;
    } catch (err: any) {
      lastErr = err;
      if (!isModelNotFoundError(err)) {
        throw err;
      }
      console.warn(`[Gemini] Embedding model "${model}" unavailable, trying next candidate...`);
    }
  }
  if (lastErr) throw lastErr;
  throw new Error('Gemini embedding model returned an empty vector.');
}

export function extractJson<T>(rawText: string | undefined, fallbackLabel: string): T {
  if (!rawText || !rawText.trim()) {
    throw new Error(`Empty JSON response received from ${fallbackLabel}`);
  }
  const trimmed = rawText.trim();
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : trimmed;
  try {
    return JSON.parse(candidate) as T;
  } catch {
    // Attempt extracting outermost JSON object or array if commentary leaked around JSON
    const firstObj = candidate.indexOf('{');
    const lastObj = candidate.lastIndexOf('}');
    if (firstObj !== -1 && lastObj > firstObj) {
      try {
        return JSON.parse(candidate.slice(firstObj, lastObj + 1)) as T;
      } catch {
        // fall through
      }
    }
    throw new Error(`Failed to parse structured JSON from ${fallbackLabel}`);
  }
}
