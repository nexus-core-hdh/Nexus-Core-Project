// AI Chat V2 runtime configuration (documented in .env.example). Read on each use, like
// uploadMaxBytes(), so tests can set process.env without rebuilding the Nest module.
//
// The model runs in a separate llama.cpp `llama-server` process reachable only on this host; the
// backend is its only client. Defaults suit a CPU-only development PC (measured on an i5-1135G7:
// prompt processing ~21–31 tokens/s, generation ~1.5–6 tokens/s, both slower for longer prompts):
// stall detection instead of a fixed first-token timeout (llama-server reports prompt-processing
// progress), per-call ceilings that fit those speeds, and one generation at a time.

import { readFileSync } from 'fs';

// LLM_API_KEY_FILE: the same key file llama-server reads (--api-key-file), used when LLM_API_KEY is
// not set — so the key does not have to be copied into .env. Re-read at most every 10 s (rotation).
let keyFileCache: { path: string; value: string | undefined; at: number } | null = null;
function apiKeyFromFile(): string | undefined {
  const file = process.env.LLM_API_KEY_FILE;
  if (!file) return undefined;
  if (keyFileCache && keyFileCache.path === file && Date.now() - keyFileCache.at < 10_000) return keyFileCache.value;
  let value: string | undefined;
  try {
    value = readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#')) || undefined;
  } catch {
    value = undefined;
  }
  keyFileCache = { path: file, value, at: Date.now() };
  return value;
}

/** Where the API key comes from (for diagnostics; never the value). */
export const apiKeySource = (): 'LLM_API_KEY' | 'LLM_API_KEY_FILE' | 'none' =>
  process.env.LLM_API_KEY ? 'LLM_API_KEY' : apiKeyFromFile() ? 'LLM_API_KEY_FILE' : 'none';

const num = (name: string, fallback: number, min = 1): number => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v >= min ? Math.floor(v) : fallback;
};

export interface AiAssistantConfig {
  baseUrl: string;
  apiKey: string | undefined;
  model: string;
  /**
   * Stall detection: the request is cancelled (504) when llama-server reports NO progress — no
   * prompt-processing progress event (return_progress) and no generated token — for this long. A slow
   * but progressing request is never cut by it. (Replaces the fixed first-token timeout; the old
   * LLM_FIRST_TOKEN_TIMEOUT_MS name is still read when LLM_STALL_TIMEOUT_MS is not set.)
   */
  stallTimeoutMs: number;
  /** Hard ceiling for one chat/summary model call (504). */
  totalTimeoutMs: number;
  /** Hard ceiling for one extraction model call (504): 50 line items are thousands of output tokens. */
  llmExtractTimeoutMs: number;
  /** Document characters given to the model per request; the rest is cut and reported as truncated. */
  maxInputChars: number;
  summaryMaxTokens: number;
  /** Output budget of a follow-up chat answer (summaries keep summaryMaxTokens). */
  chatMaxTokens: number;
  extractMaxTokens: number;
  /** Summaries of documents longer than this (characters) are made in parts, then combined. */
  summarySinglePassChars: number;
  /** Characters per part of a split summary. */
  summaryChunkChars: number;
  /** Most parts per split summary (bounds the model calls: parts + 1). */
  summaryMaxChunks: number;
  /** Output budget of one part's notes. */
  summaryChunkMaxTokens: number;
  /** Generations sent to llama-server at once (match llama-server --parallel). */
  maxConcurrency: number;
  /** Requests allowed to wait for a free slot; beyond this the API answers 503 "busy". */
  maxQueue: number;
  /** Text extraction (worker thread) limits. */
  extractTimeoutMs: number;
  extractMaxPages: number;
  extractMaxConcurrency: number;
  extractWorkerMemoryMb: number;
}

export function aiAssistantConfig(): AiAssistantConfig {
  return {
    baseUrl: (process.env.LLM_BASE_URL || 'http://127.0.0.1:8081').replace(/\/+$/, ''),
    apiKey: process.env.LLM_API_KEY || apiKeyFromFile(),
    model: process.env.LLM_MODEL || 'qwen3-4b-instruct-2507',
    stallTimeoutMs: num('LLM_STALL_TIMEOUT_MS', num('LLM_FIRST_TOKEN_TIMEOUT_MS', 300_000)),
    totalTimeoutMs: num('LLM_TIMEOUT_MS', 900_000),
    llmExtractTimeoutMs: num('LLM_EXTRACT_TIMEOUT_MS', 2_700_000),
    maxInputChars: num('LLM_MAX_INPUT_CHARS', 24_000, 1000),
    summaryMaxTokens: num('LLM_SUMMARY_MAX_TOKENS', 1024, 64),
    chatMaxTokens: num('LLM_CHAT_MAX_TOKENS', 512, 64),
    extractMaxTokens: num('LLM_EXTRACT_MAX_TOKENS', 6144, 256),
    summarySinglePassChars: num('LLM_SUMMARY_SINGLE_PASS_CHARS', 12_000, 1000),
    summaryChunkChars: num('LLM_SUMMARY_CHUNK_CHARS', 8_000, 1000),
    summaryMaxChunks: Math.min(num('LLM_SUMMARY_MAX_CHUNKS', 4), 8),
    summaryChunkMaxTokens: num('LLM_SUMMARY_CHUNK_MAX_TOKENS', 1024, 64),
    maxConcurrency: num('LLM_MAX_CONCURRENCY', 1),
    maxQueue: num('LLM_MAX_QUEUE', 4, 0),
    extractTimeoutMs: num('AI_EXTRACT_TIMEOUT_MS', 30_000),
    extractMaxPages: num('AI_EXTRACT_MAX_PAGES', 50),
    extractMaxConcurrency: num('AI_EXTRACT_MAX_CONCURRENCY', 2),
    extractWorkerMemoryMb: num('AI_EXTRACT_WORKER_MEMORY_MB', 512, 64),
  };
}
