import {
  BadGatewayException,
  GatewayTimeoutException,
  HttpException,
  HttpStatus,
  ServiceUnavailableException,
} from '@nestjs/common';
import { GateAbortedError, GateFullError } from './concurrency-gate';
import { aiAssistantConfig } from './ai-assistant.config';

// Failures talking to the model runtime. Messages here are fixed, safe strings: they never contain
// document text, model output, the runtime URL/key, or upstream error bodies (those go to the
// server log only, and only as status codes / error names).

export type LlmErrorCode = 'unavailable' | 'busy' | 'timeout' | 'bad_response' | 'too_long' | 'aborted';

export class LlmError extends Error {
  constructor(
    readonly code: LlmErrorCode,
    readonly detail?: string,
    /** Seconds the provider asked us to wait before retrying (Retry-After), when it said so. */
    readonly retryAfterSec?: number,
  ) {
    super(code);
    this.name = 'LlmError';
  }
}

const SAFE_MESSAGES: Record<LlmErrorCode, string> = {
  unavailable: 'The AI assistant is not available right now. Please try again later or contact your administrator.',
  busy: 'The AI assistant is busy with other requests. Please try again in a moment.',
  timeout: 'The AI assistant took too long to respond. Try a shorter document or question.',
  bad_response: 'The AI assistant returned an invalid response. Please try again.',
  too_long: 'The result was longer than the AI assistant is allowed to write, so it was not completed. Try fewer fields or a shorter document.',
  aborted: 'The request was cancelled.',
};

export const safeLlmMessage = (code: LlmErrorCode) => SAFE_MESSAGES[code];

/** Normalises any error from the model path into an LlmError (unknown errors become "unavailable"). */
export function toLlmError(e: unknown): LlmError {
  if (e instanceof LlmError) return e;
  if (e instanceof GateFullError) return new LlmError('busy');
  if (e instanceof GateAbortedError) return new LlmError('aborted');
  return new LlmError('unavailable', e instanceof Error ? e.name : undefined);
}

/**
 * Actionable diagnosis for developers, appended to the user-facing message ONLY outside production
 * (NODE_ENV !== 'production'). Built from fixed reason codes set by LlmClientService — never from
 * upstream response bodies, prompts or the API key. Production users only ever see SAFE_MESSAGES.
 */
export function devHint(err: LlmError): string | null {
  if (process.env.NODE_ENV === 'production') return null;
  const cfg = aiAssistantConfig();
  const runtime = `llama-server at ${cfg.baseUrl}`;
  switch (err.detail) {
    case 'connection_refused':
      return `${runtime} is not running (connection refused). Start it as described in docs/ai-assistant-runtime.md, or fix LLM_BASE_URL in nexuscore-backend/.env.`;
    case 'connection_failed':
      return `${runtime} could not be reached. Check that it is running and that LLM_BASE_URL in nexuscore-backend/.env is correct.`;
    case 'auth_rejected':
      return cfg.apiKey
        ? `${runtime} rejected the API key (HTTP 401/403). LLM_API_KEY in nexuscore-backend/.env must equal the key llama-server was started with (--api-key / --api-key-file); restart the backend after changing it.`
        : `${runtime} requires an API key (HTTP 401) but neither LLM_API_KEY nor LLM_API_KEY_FILE is set in nexuscore-backend/.env. Set LLM_API_KEY_FILE to llama-server's --api-key-file (npm run dev does this automatically) and restart the backend.`;
    case 'loading':
      return `${runtime} is still loading the model or is unhealthy (HTTP 503). Wait until ${cfg.baseUrl}/health returns {"status":"ok"}.`;
    case 'stall':
      return `${runtime} reported no progress (no prompt-processing progress and no new token) for LLM_STALL_TIMEOUT_MS (${cfg.stallTimeoutMs} ms). Check that it is still running and that the PC did not go to sleep.`;
    case 'total':
      return `The model call exceeded its ceiling (LLM_TIMEOUT_MS ${cfg.totalTimeoutMs} ms for chat/summary, LLM_EXTRACT_TIMEOUT_MS ${cfg.llmExtractTimeoutMs} ms for extraction).`;
    case 'provider_auth':
      return 'The external AI provider rejected the server\'s API key (HTTP 401/403). Check AI_<PROVIDER>_API_KEY in nexuscore-backend/.env and restart the backend.';
    case 'provider_rate_limit':
      return `The external AI provider is temporarily rate-limiting this API account's requests or tokens (HTTP 429, rate limit). ${
        err.retryAfterSec !== undefined ? `It asked to wait ${err.retryAfterSec} s before retrying.` : 'Wait a minute before retrying.'
      } If this keeps happening, raise the account's rate limits with the provider.`;
    case 'provider_quota':
      return 'The external AI provider refused the request because this API account has no quota left (HTTP 429, insufficient quota): its credits are used up or its usage limit has been reached. Retrying will not help — check billing / credits in the provider\'s console. See the backend log for the provider\'s error code.';
    case 'provider_spend_limit':
      return 'The external AI provider refused the request because the organization/project spending limit has been reached. Retrying will not help — raise the limit in the provider\'s console. See the backend log for the provider\'s error code.';
    case 'provider_rate_limit_unknown':
      return `The external AI provider refused the request with HTTP 429 but did not say whether it is a temporary rate limit or an exhausted quota${
        err.retryAfterSec !== undefined ? ` (it asked to wait ${err.retryAfterSec} s)` : ''
      }. See the backend log line "… answered HTTP 429" for the provider's code and message.`;
    case 'provider_model':
      return 'The external AI provider does not know this model (HTTP 404). Check AI_<PROVIDER>_MODELS.';
    case 'provider_bad_request':
      return 'The external AI provider refused the request (HTTP 400). See the backend log for the status.';
    case 'provider_error':
    case 'provider_unreachable':
      return 'The external AI provider failed or could not be reached. See the backend log for the status.';
    case 'provider_not_configured':
    case 'provider_model_not_approved':
      return 'This provider / model is not configured on the server (AI_<PROVIDER>_API_KEY, AI_<PROVIDER>_MODELS).';
    case 'output_length':
      return `The output reached its token limit (LLM_EXTRACT_MAX_TOKENS ${cfg.extractMaxTokens}) before it was complete; nothing partial was returned.`;
    default:
      break;
  }
  if (err.code === 'busy') return `All generation slots are in use (LLM_MAX_CONCURRENCY=${cfg.maxConcurrency}, LLM_MAX_QUEUE=${cfg.maxQueue}).`;
  if (err.code === 'bad_response') return `${runtime} answered unexpectedly${err.detail ? ` (${err.detail})` : ''}; see the llama-server console output.`;
  return null;
}

/** The message shown to the user: the fixed safe text, plus the developer hint outside production. */
export function userMessage(e: unknown): string {
  const err = toLlmError(e);
  const hint = devHint(err);
  // A provider's Retry-After is safe to show everyone and tells the user exactly how long to wait.
  const base =
    err.code === 'busy' && err.retryAfterSec !== undefined
      ? `The AI assistant is busy with other requests. Please try again in about ${Math.max(1, err.retryAfterSec)} seconds.`
      : SAFE_MESSAGES[err.code];
  return hint ? `${base} (Development: ${hint})` : base;
}

/** HTTP exception for a model-path failure that happens before a response has started. */
export function llmHttpException(e: unknown): HttpException {
  if (e instanceof HttpException) return e;
  const err = toLlmError(e);
  const message = userMessage(err);
  switch (err.code) {
    case 'timeout':
      return new GatewayTimeoutException(message);
    case 'bad_response':
    case 'too_long':
      return new BadGatewayException(message);
    case 'aborted':
      // 499-style: the client went away; nobody reads this response.
      return new HttpException(message, 499 as HttpStatus);
    case 'busy':
    case 'unavailable':
    default:
      return new ServiceUnavailableException(message);
  }
}
