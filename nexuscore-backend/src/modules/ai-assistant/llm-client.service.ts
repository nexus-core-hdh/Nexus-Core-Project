import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { aiAssistantConfig, apiKeySource } from './ai-assistant.config';
import { ConcurrencyGate } from './concurrency-gate';
import { LlmError, toLlmError } from './ai-errors';

// Client for a llama.cpp `llama-server` process (OpenAI-compatible /v1/chat/completions), which runs
// separately from this API and listens on localhost only. Uses Node's built-in fetch — no SDK.
//
//  - At most LLM_MAX_CONCURRENCY generations at once, LLM_MAX_QUEUE waiting; more -> "busy". A
//    waiting caller is told its real queue position (onQueued).
//  - Every request is streamed with `return_progress`: llama-server reports prompt-processing
//    progress (tokens processed / total / reused from its prompt cache), passed on via onProgress.
//  - Stall detection: no progress event and no token for LLM_STALL_TIMEOUT_MS -> "timeout"; a slow
//    but progressing request is never cut by it. A per-call ceiling still applies -> "timeout".
//  - The caller's AbortSignal (Stop button / closed tab) aborts the upstream HTTP request, which
//    makes llama-server stop generating for that request.
//  - Errors are reduced to fixed codes (ai-errors.ts); upstream bodies are never passed on.

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/**
 * Progress reported by llama-server itself — never estimated here:
 *  - prompt:     prompt processing; `processed` of `total` prompt tokens, `cached` of them reused
 *                from the server's prompt cache (all three exactly as llama-server sends them);
 *  - generating: `tokens` = content chunks received so far (llama-server streams one token per chunk).
 */
export type LlmProgress =
  | { stage: 'prompt'; processed: number; total: number; cached: number }
  | { stage: 'generating'; tokens: number };

export interface StreamOptions {
  maxTokens: number;
  temperature?: number;
  signal?: AbortSignal;
  /** Ceiling for this call (default LLM_TIMEOUT_MS). */
  timeoutMs?: number;
  onProgress?: (p: LlmProgress) => void;
  /** Real queue position (1 = next) while waiting for a free generation slot. */
  onQueued?: (position: number) => void;
}

export interface JsonOptions extends StreamOptions {
  schema: Record<string, unknown>;
  schemaName: string;
}

export type FinishReason = 'stop' | 'length' | 'unknown';

@Injectable()
export class LlmClientService implements OnModuleInit {
  private readonly logger = new Logger('[NexusCore] LlmClient');
  private readonly gate = new ConcurrencyGate(
    () => aiAssistantConfig().maxConcurrency,
    () => aiAssistantConfig().maxQueue,
  );

  /** One startup line so a missing runtime / key is visible in the API log (key value never logged). */
  onModuleInit() {
    const cfg = aiAssistantConfig();
    const source = apiKeySource();
    const keyInfo = source === 'none' ? 'API key NOT set' : `API key from ${source}`;
    this.logger.log(`AI assistant runtime: ${cfg.baseUrl} (${keyInfo}, model "${cfg.model}")`);
    if (!process.env.LLM_BASE_URL) this.logger.warn('LLM_BASE_URL is not set; using the default http://127.0.0.1:8081 (see .env.example).');
    if (!cfg.apiKey) {
      this.logger.warn('Neither LLM_API_KEY nor a readable LLM_API_KEY_FILE is set: if llama-server was started with --api-key/--api-key-file, every AI request will be rejected (401).');
    }
  }

  /** Liveness of the runtime (llama-server GET /health: 200 when a model is loaded and ready). */
  async health(): Promise<{ available: boolean; model: string; busy: boolean }> {
    const cfg = aiAssistantConfig();
    let available = false;
    try {
      const res = await fetch(`${cfg.baseUrl}/health`, { headers: this.headers(), signal: AbortSignal.timeout(3000) });
      available = res.ok;
      await res.body?.cancel().catch(() => undefined);
    } catch {
      available = false;
    }
    return { available, model: cfg.model, busy: this.gate.active >= cfg.maxConcurrency };
  }

  /**
   * Streams the assistant reply as text deltas. Resolves the generator's return value with the
   * finish reason. Throws LlmError (before or during streaming).
   */
  async *streamChat(messages: ChatMessage[], opts: StreamOptions): AsyncGenerator<string, FinishReason> {
    const cfg = aiAssistantConfig();
    const release = await this.acquire(opts.signal, opts.onQueued);
    const ctl = this.controller(opts.signal, cfg.stallTimeoutMs, opts.timeoutMs ?? cfg.totalTimeoutMs);
    try {
      const res = await this.post('/v1/chat/completions', { ...this.basePayload(messages, opts), stream: true, return_progress: true }, ctl);
      let finish: FinishReason = 'unknown';
      for await (const event of this.events(res, ctl, opts)) {
        if (event.done) return finish;
        if (event.delta) yield event.delta;
        if (event.finish) finish = event.finish;
      }
      return finish;
    } catch (e) {
      throw ctl.reason() ?? toLlmError(e);
    } finally {
      ctl.dispose();
      release();
    }
  }

  /**
   * Completion constrained to a JSON schema; returns the raw content string once the model has
   * finished. Streamed from llama-server (progress, stall detection, prompt cache), but nothing
   * partial is ever returned: output cut by the token limit -> "too_long".
   */
  async completeJson(messages: ChatMessage[], opts: JsonOptions): Promise<{ content: string; finish: FinishReason }> {
    const cfg = aiAssistantConfig();
    const release = await this.acquire(opts.signal, opts.onQueued);
    const ctl = this.controller(opts.signal, cfg.stallTimeoutMs, opts.timeoutMs ?? cfg.totalTimeoutMs);
    try {
      const res = await this.post(
        '/v1/chat/completions',
        {
          ...this.basePayload(messages, opts),
          stream: true,
          return_progress: true,
          response_format: { type: 'json_schema', json_schema: { name: opts.schemaName, strict: true, schema: opts.schema } },
        },
        ctl,
      );
      let content = '';
      let tokens = 0;
      let finish: FinishReason = 'unknown';
      let completed = false;
      for await (const event of this.events(res, ctl, opts)) {
        if (event.done) {
          completed = true;
          break;
        }
        if (event.delta) {
          content += event.delta;
          tokens++;
          opts.onProgress?.({ stage: 'generating', tokens });
        }
        if (event.finish) finish = event.finish;
      }
      // The stream must end properly ([DONE] or a finish reason); a cut-off stream is never a result.
      if (!completed && finish === 'unknown') throw new LlmError('bad_response', 'stream ended early');
      if (finish === 'length') throw new LlmError('too_long', 'output_length');
      if (!content.trim()) throw new LlmError('bad_response', 'no content');
      return { content, finish };
    } catch (e) {
      throw ctl.reason() ?? toLlmError(e);
    } finally {
      ctl.dispose();
      release();
    }
  }

  // ── internals ──────────────────────────────────────────────────────────────────────────────

  /**
   * Reads llama-server's SSE stream. Progress events and tokens count as liveness for the stall
   * timer; progress is passed to opts.onProgress exactly as the server reports it.
   */
  private async *events(
    res: Response,
    ctl: RequestControl,
    opts: Pick<StreamOptions, 'onProgress'>,
  ): AsyncGenerator<{ delta?: string; finish?: FinishReason; done?: true }> {
    if (!res.body) throw new LlmError('bad_response', 'empty body');
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffered = '';
    try {
      for (;;) {
        let chunk: ReadableStreamReadResult<Uint8Array>;
        try {
          chunk = await reader.read();
        } catch (e) {
          throw ctl.reason() ?? new LlmError('unavailable', (e as Error)?.name);
        }
        if (chunk.done) return;
        buffered += decoder.decode(chunk.value, { stream: true });
        let nl: number;
        while ((nl = buffered.indexOf('\n')) >= 0) {
          const line = buffered.slice(0, nl).trim();
          buffered = buffered.slice(nl + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') {
            yield { done: true };
            return;
          }
          let event: any;
          try {
            event = JSON.parse(data);
          } catch {
            throw new LlmError('bad_response', 'unparseable stream event');
          }
          if (event?.error) throw new LlmError('bad_response', 'stream error event');
          const progress = progressOf(event?.prompt_progress);
          if (progress) {
            ctl.touch();
            this.report(opts, progress);
          }
          const choice = event?.choices?.[0];
          const delta = choice?.delta?.content;
          const finish: FinishReason | undefined = choice?.finish_reason ? (choice.finish_reason === 'length' ? 'length' : 'stop') : undefined;
          if (typeof delta === 'string' && delta.length) {
            ctl.touch();
            yield { delta, finish };
          } else if (finish) {
            yield { finish };
          }
        }
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  }

  private report(opts: Pick<StreamOptions, 'onProgress'>, p: LlmProgress) {
    try {
      opts.onProgress?.(p);
    } catch {
      /* a progress listener must never break the generation */
    }
  }

  private async acquire(signal?: AbortSignal, onQueued?: (position: number) => void) {
    try {
      return await this.gate.acquire(signal, onQueued);
    } catch (e) {
      throw toLlmError(e);
    }
  }

  private basePayload(messages: ChatMessage[], opts: StreamOptions) {
    return {
      model: aiAssistantConfig().model,
      messages,
      max_tokens: opts.maxTokens,
      temperature: opts.temperature ?? 0.3,
      top_p: 0.9,
      // llama-server: reuse the KV cache for a shared prompt prefix (e.g. summary then extraction
      // of the same document), which saves minutes of CPU prompt processing.
      cache_prompt: true,
    };
  }

  private headers(): Record<string, string> {
    const key = aiAssistantConfig().apiKey;
    return key ? { Authorization: `Bearer ${key}` } : {};
  }

  private async post(path: string, payload: unknown, ctl: RequestControl): Promise<Response> {
    const cfg = aiAssistantConfig();
    let res: Response;
    try {
      res = await fetch(`${cfg.baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...this.headers() },
        body: JSON.stringify(payload),
        signal: ctl.signal,
      });
    } catch (e) {
      const aborted = ctl.reason();
      if (aborted) throw aborted;
      // Network-level failure: name it in the server log (URL and error code only).
      const code = (e as any)?.cause?.code ?? (e as any)?.code;
      const reason = code === 'ECONNREFUSED' ? 'connection_refused' : 'connection_failed';
      this.logger.warn(`llama-server unreachable at ${cfg.baseUrl} (${code ?? (e as Error)?.name ?? 'error'}) — is it running? See docs/ai-assistant-runtime.md`);
      throw new LlmError('unavailable', reason);
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      // Status only — the upstream body may echo prompt content.
      this.logger.warn(`llama-server answered HTTP ${res.status} for ${path}`);
      if (res.status === 429) throw new LlmError('busy');
      if (res.status === 401 || res.status === 403) {
        this.logger.warn(`llama-server rejected the API key — check LLM_API_KEY (currently ${cfg.apiKey ? 'set' : 'NOT set'})`);
        throw new LlmError('unavailable', 'auth_rejected');
      }
      if (res.status === 503 || res.status === 502) throw new LlmError('unavailable', 'loading');
      throw new LlmError('bad_response', `HTTP ${res.status}`);
    }
    return res;
  }

  private controller(outer: AbortSignal | undefined, stallMs: number, totalMs: number): RequestControl {
    return new RequestControl(outer, stallMs, totalMs);
  }
}

/** llama-server's `prompt_progress` object -> LlmProgress, only when every number is really there. */
function progressOf(p: any): LlmProgress | null {
  if (!p || typeof p !== 'object') return null;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
  const total = n(p.total);
  const processed = n(p.processed);
  const cached = n(p.cache);
  if (total === null || processed === null || cached === null) return null;
  return { stage: 'prompt', processed, total, cached };
}

/**
 * Combines the caller's signal with stall detection and a per-call ceiling; remembers why it aborted.
 * The stall timer restarts on every sign of progress (touch): a progress event or a generated token.
 */
export class RequestControl {
  private readonly ctl = new AbortController();
  private why: LlmError | null = null;
  private stallTimer: NodeJS.Timeout | null = null;
  private readonly totalTimer: NodeJS.Timeout;
  private readonly onOuterAbort = () => this.abort(new LlmError('aborted'));

  constructor(
    private readonly outer: AbortSignal | undefined,
    private readonly stallMs: number,
    totalMs: number,
  ) {
    this.touch();
    this.totalTimer = setTimeout(() => this.abort(new LlmError('timeout', 'total')), totalMs);
    if (outer?.aborted) this.abort(new LlmError('aborted'));
    else outer?.addEventListener('abort', this.onOuterAbort, { once: true });
  }

  get signal() {
    return this.ctl.signal;
  }

  reason(): LlmError | null {
    return this.why;
  }

  /** Progress seen: restart the stall window. */
  touch() {
    if (this.ctl.signal.aborted) return;
    if (this.stallTimer) clearTimeout(this.stallTimer);
    this.stallTimer = setTimeout(() => this.abort(new LlmError('timeout', 'stall')), this.stallMs);
  }

  dispose() {
    if (this.stallTimer) clearTimeout(this.stallTimer);
    clearTimeout(this.totalTimer);
    this.outer?.removeEventListener('abort', this.onOuterAbort);
    // Ensure the upstream request is closed if the consumer stopped early.
    if (!this.ctl.signal.aborted) this.ctl.abort();
  }

  private abort(err: LlmError) {
    if (this.ctl.signal.aborted) return;
    this.why = err;
    this.ctl.abort();
  }
}
