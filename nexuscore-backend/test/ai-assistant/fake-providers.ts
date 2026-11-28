// A fake OpenAI / Anthropic / Google endpoint for tests: answers each provider's REAL streaming wire
// format, so the official SDKs (pointed here via AI_<PROVIDER>_BASE_URL) parse it exactly as they
// would the real service. Records every request (path, headers, JSON body). Per-test behaviour:
// "ok" (stream the reply), an HTTP error status, or "hang" (headers, then silence).
import * as http from 'http';
import type { AddressInfo } from 'net';

export type ProviderBehaviour = { kind: 'ok'; text: string[]; finish?: 'stop' | 'length' } | { kind: 'status'; status: number; body?: unknown; headers?: Record<string, string> } | { kind: 'hang' };

export interface FakeProviderRequest {
  provider: 'openai' | 'anthropic' | 'google';
  path: string;
  headers: http.IncomingHttpHeaders;
  body: any;
  closed: Promise<void>;
}

export interface FakeProviders {
  url: string;
  requests: FakeProviderRequest[];
  behave(b: ProviderBehaviour): void;
  close(): Promise<void>;
}

const sse = (res: http.ServerResponse, event: string | null, data: unknown) =>
  res.write(`${event ? `event: ${event}\n` : ''}data: ${JSON.stringify(data)}\n\n`);

export async function startFakeProviders(): Promise<FakeProviders> {
  let behaviour: ProviderBehaviour = { kind: 'ok', text: ['Hello'] };
  const requests: FakeProviderRequest[] = [];
  const sockets = new Set<import('net').Socket>();
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const path = req.url ?? '';
    const provider = path.includes('/chat/completions') ? 'openai' : path.includes('/messages') ? 'anthropic' : 'google';
    let closedResolve!: () => void;
    const closed = new Promise<void>((r) => (closedResolve = r));
    res.on('close', () => {
      if (!res.writableFinished) closedResolve();
    });
    requests.push({ provider, path, headers: req.headers, body: raw ? JSON.parse(raw) : null, closed });
    const b = behaviour;
    if (b.kind === 'status') {
      res.writeHead(b.status, { 'Content-Type': 'application/json', ...(b.headers ?? {}) });
      res.end(JSON.stringify(b.body ?? { error: { message: 'secret-upstream-detail', type: 'error', code: b.status } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    res.flushHeaders();
    if (b.kind === 'hang') return;
    const finish = b.finish ?? 'stop';
    if (provider === 'openai') {
      for (const t of b.text) sse(res, null, { id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: { content: t }, finish_reason: null }] });
      sse(res, null, { id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: {}, finish_reason: finish }] });
      res.end('data: [DONE]\n\n');
    } else if (provider === 'anthropic') {
      sse(res, 'message_start', { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'm', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
      sse(res, 'content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
      for (const t of b.text) sse(res, 'content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } });
      sse(res, 'content_block_stop', { type: 'content_block_stop', index: 0 });
      sse(res, 'message_delta', { type: 'message_delta', delta: { stop_reason: finish === 'length' ? 'max_tokens' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } });
      sse(res, 'message_stop', { type: 'message_stop' });
      res.end();
    } else {
      b.text.forEach((t, i) =>
        sse(res, null, { candidates: [{ content: { parts: [{ text: t }], role: 'model' }, index: 0, ...(i === b.text.length - 1 ? { finishReason: finish === 'length' ? 'MAX_TOKENS' : 'STOP' } : {}) }] }),
      );
      res.end();
    }
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    behave: (b) => (behaviour = b),
    close: () =>
      new Promise<void>((r) => {
        for (const s of sockets) s.destroy();
        server.close(() => r());
      }),
  };
}

/** Env for all three providers pointed at the fake (keys are fake test values). */
export function providerEnv(url: string, extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    AI_OPENAI_API_KEY: 'test-openai-key-SECRET', AI_OPENAI_MODELS: 'gpt-approved', AI_OPENAI_BASE_URL: `${url}/v1`,
    AI_ANTHROPIC_API_KEY: 'test-anthropic-key-SECRET', AI_ANTHROPIC_MODELS: 'claude-approved', AI_ANTHROPIC_BASE_URL: url,
    AI_GOOGLE_API_KEY: 'test-google-key-SECRET', AI_GOOGLE_MODELS: 'gemini-approved', AI_GOOGLE_BASE_URL: url,
    ...extra,
  };
}
