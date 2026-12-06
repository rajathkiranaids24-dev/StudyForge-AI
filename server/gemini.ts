import { GoogleGenAI } from '@google/genai';

let cachedClient: GoogleGenAI | null = null;

export const GEMINI_AGENT_MODEL = 'gemini-3.1-flash-lite';
export const GEMINI_EMBEDDING_MODEL = 'gemini-embedding-2';

export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Add a valid Gemini API key in Settings > Secrets to run multi-agent generation.'
    );
  }
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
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

export function extractJson<T>(rawText: string | undefined, fallbackLabel: string): T {
  if (!rawText || !rawText.trim()) {
    throw new Error(`Empty JSON response received from ${fallbackLabel}`);
  }
  const trimmed = rawText.trim();
  const fencedMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : trimmed;
  try {
    return JSON.parse(candidate) as T;
  } catch (err) {
    throw new Error(`Failed to parse structured JSON from ${fallbackLabel}: ${(err as Error).message}`);
  }
}
