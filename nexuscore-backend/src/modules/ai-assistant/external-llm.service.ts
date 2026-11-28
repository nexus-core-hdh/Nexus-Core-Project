import { Injectable, Logger } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { ApiError as GoogleApiError, GoogleGenAI } from '@google/genai';
import { aiAssistantConfig } from './ai-assistant.config';
import { ConcurrencyGate } from './concurrency-gate';
import { LlmError, toLlmError } from './ai-errors';
import { ChatMessage, FinishReason, RequestControl, StreamOptions } from './llm-client.service';
import { ExternalProviderId, externalProviderConfig, PROVIDER_LABELS, unavailableReason } from './external-providers.config';
import { describeForLog, noRetryOn429, providerErrorInfo, quotaError } from './provider-errors';

// External chat providers for AI Chat V2 — OpenAI, Anthropic, Google — through their OFFICIAL SDKs,
// streaming text deltas exactly like the local llama-server client (same generator contract), so the
// controller, SSE events, cancellation and error handling are shared:
//  - the caller's AbortSignal (Stop / closed tab) cancels the provider request;
//  - stall detection (no token for LLM_STALL_TIMEOUT_MS) and the per-call ceiling (LLM_TIMEOUT_MS);
//  - at most EXTERNAL_MAX_CONCURRENCY requests per provider, EXTERNAL_MAX_QUEUE waiting, then "busy";
//  - provider errors are reduced to the same fixed codes by HTTP status (401/403 key rejected, 429 rate
//    limit, 404 unknown model, 400 bad request, 5xx/network unavailable); bodies and keys are never
//    logged or passed on.
// Each provider's own request format is used — not one shape for all: Anthropic takes the system
// prompt as a top-level field and `max_tokens`; OpenAI a system message and `max_completion_tokens`;
// Google `systemInstruction`, "user"/"model" roles and `maxOutputTokens`. No sampling parameters are
// sent (several current models reject them). Used for chat and summaries only — never extraction.

const EXTERNAL_MAX_CONCURRENCY = 4;
const EXTERNAL_MAX_QUEUE = 8;
const DEFAULT_MAX_OUTPUT_TOKENS = 4096;

interface Turn {
  role: 'user' | 'assistant';
  content: string;
}

/** System text, and the conversation with consecutive same-role messages merged (every provider accepts that). */
export function toTurns(messages: ChatMessage[]): { system: string; turns: Turn[] } {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const turns: Turn[] = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    const last = turns[turns.length - 1];
    if (last && last.role === m.role) last.content += `\n\n${m.content}`;
    else turns.push({ role: m.role, content: m.content });
  }
  return { system, turns };
}

@Injectable()
export class ExternalLlmService {
  private readonly logger = new Logger('[NexusCore] ExternalLlm');
  private readonly gates = new Map<ExternalProviderId, ConcurrencyGate>();

  private gate(id: ExternalProviderId) {
    let g = this.gates.get(id);
    if (!g) this.gates.set(id, (g = new ConcurrencyGate(() => EXTERNAL_MAX_CONCURRENCY, () => EXTERNAL_MAX_QUEUE)));
    return g;
  }

  async *streamChat(provider: ExternalProviderId, model: string, messages: ChatMessage[], opts: StreamOptions): AsyncGenerator<string, FinishReason> {
    const cfg = aiAssistantConfig();
    const pc = externalProviderConfig(provider);
    if (unavailableReason(pc)) throw new LlmError('unavailable', 'provider_not_configured');
    if (!pc.models.includes(model)) throw new LlmError('bad_response', 'provider_model_not_approved');
    let release: () => void;
    try {
      release = await this.gate(provider).acquire(opts.signal, opts.onQueued);
    } catch (e) {
      throw toLlmError(e);
    }
    const ctl = new RequestControl(opts.signal, cfg.stallTimeoutMs, opts.timeoutMs ?? cfg.totalTimeoutMs);
    const maxTokens = pc.maxOutputTokens ?? Math.max(opts.maxTokens, DEFAULT_MAX_OUTPUT_TOKENS);
    const { system, turns } = toTurns(messages);
    try {
      if (provider === 'anthropic') {
        // One retry for 5xx / connection errors; never for 429 (see noRetryOn429).
        const client = new Anthropic({ apiKey: pc.apiKey, baseURL: pc.baseUrl, maxRetries: 1, fetch: noRetryOn429 });
        const stream = client.messages.stream({ model, max_tokens: maxTokens, ...(system ? { system } : {}), messages: turns }, { signal: ctl.signal });
        for await (const event of stream) {
          if (event.type === 'content_block_delta' && event.delta.type === 'text_delta' && event.delta.text) {
            ctl.touch();
            yield event.delta.text;
          }
        }
        // Some SDK streams end quietly when aborted: a stopped / stalled request must not look complete.
        const stoppedA = ctl.reason();
        if (stoppedA) throw stoppedA;
        const final = await stream.finalMessage();
        return final.stop_reason === 'max_tokens' ? 'length' : 'stop';
      }
      if (provider === 'openai') {
        const client = new OpenAI({ apiKey: pc.apiKey, baseURL: pc.baseUrl, maxRetries: 1, fetch: noRetryOn429 });
        const stream = await client.chat.completions.create(
          { model, stream: true, max_completion_tokens: maxTokens, messages: [...(system ? [{ role: 'system' as const, content: system }] : []), ...turns] },
          { signal: ctl.signal },
        );
        let finish: FinishReason = 'unknown';
        for await (const chunk of stream) {
          const choice = chunk.choices?.[0];
          const delta = choice?.delta?.content;
          if (delta) {
            ctl.touch();
            yield delta;
          }
          if (choice?.finish_reason) finish = choice.finish_reason === 'length' ? 'length' : 'stop';
        }
        const stoppedO = ctl.reason();
        if (stoppedO) throw stoppedO;
        return finish;
      }
      // google
      const ai = new GoogleGenAI({ apiKey: pc.apiKey, ...(pc.baseUrl ? { httpOptions: { baseUrl: pc.baseUrl } } : {}) });
      const stream = await ai.models.generateContentStream({
        model,
        contents: turns.map((t) => ({ role: t.role === 'assistant' ? 'model' : 'user', parts: [{ text: t.content }] })),
        config: { ...(system ? { systemInstruction: system } : {}), maxOutputTokens: maxTokens, abortSignal: ctl.signal },
      });
      let finish: FinishReason = 'unknown';
      for await (const res of stream) {
        const text = res.text;
        if (text) {
          ctl.touch();
          yield text;
        }
        const fr = res.candidates?.[0]?.finishReason;
        if (fr) finish = String(fr) === 'MAX_TOKENS' ? 'length' : 'stop';
      }
      const stoppedG = ctl.reason();
      if (stoppedG) throw stoppedG;
      return finish;
    } catch (e) {
      throw ctl.reason() ?? this.mapError(provider, e);
    } finally {
      ctl.dispose();
      release();
    }
  }

  /** SDK error -> fixed LlmError by the provider's error code / HTTP status (sanitised log line — never a body dump or key). */
  private mapError(provider: ExternalProviderId, e: unknown): LlmError {
    if (e instanceof LlmError) return e;
    if (e instanceof Anthropic.APIUserAbortError || e instanceof OpenAI.APIUserAbortError || (e as any)?.name === 'AbortError') {
      return new LlmError('aborted');
    }
    const isApiError = e instanceof Anthropic.APIError || e instanceof OpenAI.APIError || e instanceof GoogleApiError;
    const info = isApiError ? providerErrorInfo(e) : null;
    const status = info?.status ?? NaN;
    // Sanitised diagnostics: status, provider code/type, request id, Retry-After, rate-limit headers,
    // redacted message — never a key, auth header or body dump.
    if (info && info.status) this.logger.warn(describeForLog(PROVIDER_LABELS[provider], info));
    else this.logger.warn(`${PROVIDER_LABELS[provider]} could not be reached (${(e as Error)?.name ?? 'error'})`);
    // 429s (and Anthropic's "credit balance too low" 400) by the provider's own code: rate limit vs quota vs spend limit.
    const quota = info ? quotaError(provider, info) : null;
    if (quota) return quota;
    if (status === 401 || status === 403) return new LlmError('unavailable', 'provider_auth');
    if (status === 404) return new LlmError('unavailable', 'provider_model');
    if (status === 400 || status === 422) return new LlmError('bad_response', 'provider_bad_request');
    return new LlmError('unavailable', Number.isFinite(status) && status > 0 ? 'provider_error' : 'provider_unreachable');
  }
}
