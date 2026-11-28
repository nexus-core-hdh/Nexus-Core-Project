// What an external AI provider's error actually means — read from the provider's own error code /
// type and response headers, never guessed from the HTTP status alone. HTTP 429 in particular has
// different causes that need different actions:
//  - a temporary request/token rate limit  -> wait (Retry-After) and try again;
//  - exhausted credits / quota             -> nothing to retry; billing must be fixed;
//  - an organization/project spending limit -> nothing to retry; the limit must be raised;
//  - a 429 that does not say which          -> a generic message that does not claim a cause.
// Diagnostics for the server log are sanitised: status, provider code/type, request id, Retry-After,
// rate-limit headers and a redacted, truncated message — never an API key, auth header or body dump.

import { LlmError } from './ai-errors';
import { ExternalProviderId } from './external-providers.config';

export interface ProviderErrorInfo {
  status: number | null;
  code: string | null;
  type: string | null;
  /** Redacted, single-line, at most 300 characters (for the log). */
  message: string | null;
  /** Redacted, longer copy used ONLY to classify the error (never logged): quota details can come late in the body. */
  detailText: string;
  requestId: string | null;
  retryAfterSec: number | null;
  /** x-ratelimit-* / anthropic-ratelimit-* headers (limits, remaining counts, reset times — no secrets). */
  rateLimit: Record<string, string>;
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

function headerOf(headers: unknown, name: string): string | null {
  if (!headers) return null;
  if (typeof (headers as Headers).get === 'function') return str((headers as Headers).get(name));
  const rec = headers as Record<string, unknown>;
  const key = Object.keys(rec).find((k) => k.toLowerCase() === name);
  return key ? str(rec[key]) : null;
}

function headerEntries(headers: unknown): Array<[string, string]> {
  if (!headers) return [];
  if (typeof (headers as Headers).forEach === 'function' && typeof (headers as Headers).get === 'function') {
    const out: Array<[string, string]> = [];
    (headers as Headers).forEach((v, k) => out.push([k.toLowerCase(), v]));
    return out;
  }
  return Object.entries(headers as Record<string, unknown>).map(([k, v]) => [k.toLowerCase(), String(v)]);
}

/** Removes anything credential-like or account-identifying from a provider message. */
export function redact(text: string, max = 300): string {
  return text
    .replace(/\bBearer\s+\S+/gi, 'Bearer <redacted>')
    .replace(/\bsk-[A-Za-z0-9_-]{4,}/g, '<key>')
    .replace(/\bAIza[0-9A-Za-z_-]{8,}/g, '<key>')
    .replace(/\b(org|proj|user|acct)[-_][A-Za-z0-9]{4,}/gi, '<$1-id>')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/** "20s", "1.5s", "250ms", "6m0s", "1h2m3s" (OpenAI reset / "try again in" style) -> seconds. */
function durationSec(text: string): number | null {
  const m = text.trim().match(/^(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m(?!s))?(?:(\d+(?:\.\d+)?)s)?(?:(\d+(?:\.\d+)?)ms)?$/);
  if (!m || !m.slice(1).some(Boolean)) return null;
  const [h, min, s, ms] = m.slice(1).map((x) => Number(x ?? 0));
  return h * 3600 + min * 60 + s + ms / 1000;
}

function retryAfterOf(headers: unknown, message: string | null): number | null {
  const ms = Number(headerOf(headers, 'retry-after-ms'));
  if (Number.isFinite(ms) && ms > 0) return Math.ceil(ms / 1000);
  const ra = headerOf(headers, 'retry-after');
  if (ra) {
    const secs = Number(ra);
    if (Number.isFinite(secs) && secs >= 0) return Math.ceil(secs);
    const at = Date.parse(ra);
    if (Number.isFinite(at)) return Math.max(0, Math.ceil((at - Date.now()) / 1000));
  }
  if (message) {
    // OpenAI: "Please try again in 20s." Google: "retryDelay": "23s" / "Please retry in 23.4s."
    const DUR = '((?:\\d+(?:\\.\\d+)?(?:ms|h|m|s))+)';
    for (const re of [new RegExp(`(?:try again|retry) in ${DUR}`, 'i'), new RegExp(`"retryDelay"\\s*:\\s*"${DUR}"`, 'i')]) {
      const m = message.match(re);
      const d = m ? durationSec(m[1]) : null;
      if (d !== null) return Math.ceil(d);
    }
  }
  return null;
}

/** Reads the safe, useful parts of an SDK error (OpenAI / Anthropic / Google). */
export function providerErrorInfo(e: unknown): ProviderErrorInfo {
  const err = (e ?? {}) as Record<string, any>;
  const status = Number.isFinite(Number(err.status)) && Number(err.status) > 0 ? Number(err.status) : null;
  // OpenAI: err.code / err.type from body.error. Anthropic: err.error = { type: 'error', error: { type, message } }.
  // Google: err.message carries the JSON body ({ error: { code, message, status: 'RESOURCE_EXHAUSTED' } }).
  const nested = err.error && typeof err.error === 'object' ? (err.error.error ?? err.error) : null;
  const rawMessage = str(nested?.message) ?? str(err.message);
  const googleStatus = rawMessage?.match(/"status"\s*:\s*"([A-Z_]+)"/)?.[1] ?? null;
  const code = str(err.code) ?? str(nested?.code) ?? googleStatus;
  const type = str(err.type) ?? (str(nested?.type) !== 'error' ? str(nested?.type) : null);
  const headers = err.headers;
  const rateLimit: Record<string, string> = {};
  for (const [k, v] of headerEntries(headers)) {
    if (/^(x-ratelimit-|anthropic-ratelimit-)/.test(k)) rateLimit[k] = v.slice(0, 60);
  }
  return {
    status,
    code: code ? code.slice(0, 80) : null,
    type: type ? type.slice(0, 80) : null,
    message: rawMessage ? redact(rawMessage) : null,
    detailText: rawMessage ? redact(rawMessage, 4000) : '',
    requestId: headerOf(headers, 'x-request-id') ?? headerOf(headers, 'request-id'),
    retryAfterSec: retryAfterOf(headers, rawMessage),
    rateLimit,
  };
}

export type QuotaKind = 'rate_limit' | 'quota' | 'spend_limit' | 'unknown';

/** Which kind of "no" this is — only from what the provider actually said. */
export function quotaKind(provider: ExternalProviderId, info: ProviderErrorInfo): QuotaKind | null {
  const code = (info.code ?? '').toLowerCase();
  const type = (info.type ?? '').toLowerCase();
  const msg = info.detailText.toLowerCase();
  const spendWords = /spend(ing)? limit|budget|hard limit|usage limit/;
  if (provider === 'openai') {
    if (code === 'billing_hard_limit_reached' || (code === 'insufficient_quota' && spendWords.test(msg))) return 'spend_limit';
    if (code === 'insufficient_quota' || type === 'insufficient_quota') return 'quota';
    if (info.status !== 429) return null;
    if (code === 'rate_limit_exceeded' || type === 'requests' || type === 'tokens') return 'rate_limit';
    return 'unknown';
  }
  if (provider === 'anthropic') {
    // Anthropic reports an empty credit balance as HTTP 400 (or a billing_error), not 429.
    if (type === 'billing_error' || /credit balance is too low/.test(msg)) return 'quota';
    if (info.status !== 429) return null;
    if (type === 'rate_limit_error') return spendWords.test(msg) ? 'spend_limit' : 'rate_limit';
    return 'unknown';
  }
  // google
  if (info.status !== 429) return null;
  if (/billing|prepay|credits?/.test(msg)) return 'quota';
  if (spendWords.test(msg)) return 'spend_limit';
  if (/per ?day|perday|daily/.test(msg)) return 'quota';
  if (/per ?minute|perminute|per ?second/.test(msg)) return 'rate_limit';
  return 'unknown';
}

/** The fixed LlmError for a quota-type refusal (null = not a quota/rate-limit error). */
export function quotaError(provider: ExternalProviderId, info: ProviderErrorInfo): LlmError | null {
  switch (quotaKind(provider, info)) {
    case 'rate_limit':
      return new LlmError('busy', 'provider_rate_limit', info.retryAfterSec ?? undefined);
    case 'quota':
      return new LlmError('unavailable', 'provider_quota');
    case 'spend_limit':
      return new LlmError('unavailable', 'provider_spend_limit');
    case 'unknown':
      return new LlmError('unavailable', 'provider_rate_limit_unknown', info.retryAfterSec ?? undefined);
    default:
      return null;
  }
}

/** One sanitised log line (no key, no auth header, no body dump). */
export function describeForLog(label: string, info: ProviderErrorInfo): string {
  const parts = [`${label} answered HTTP ${info.status ?? '?'}`];
  if (info.code) parts.push(`code=${info.code}`);
  if (info.type) parts.push(`type=${info.type}`);
  if (info.requestId) parts.push(`request_id=${info.requestId.slice(0, 80)}`);
  if (info.retryAfterSec !== null) parts.push(`retry_after=${info.retryAfterSec}s`);
  const rl = Object.entries(info.rateLimit).map(([k, v]) => `${k}=${v}`);
  if (rl.length) parts.push(rl.join(' '));
  if (info.message) parts.push(`message="${info.message}"`);
  return parts.join(' | ');
}

/**
 * fetch for the OpenAI / Anthropic SDKs: a 429 is never retried automatically (the SDKs would otherwise
 * resend it — even for exhausted quota, which only spends another request). Both SDKs obey the
 * `x-should-retry` response header; 5xx / connection retries are unchanged.
 */
export const noRetryOn429: typeof fetch = async (input, init) => {
  const res = await fetch(input, init);
  if (res.status !== 429) return res;
  const headers = new Headers(res.headers);
  headers.set('x-should-retry', 'false');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
};
