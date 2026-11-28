// A fake llama.cpp `llama-server` for tests: speaks the OpenAI-compatible /v1/chat/completions
// protocol (SSE when stream:true) and /health. Each test scripts the behaviour per request.
import * as http from 'http';
import type { AddressInfo } from 'net';

export interface FakeRequest {
  body: any;
  headers: http.IncomingHttpHeaders;
  /** Resolves when the client closed the connection before the response finished. */
  clientClosed: Promise<void>;
}

export type Handler = (req: FakeRequest, res: http.ServerResponse) => void | Promise<void>;

export interface FakeLlama {
  url: string;
  requests: FakeRequest[];
  setHandler(h: Handler): void;
  close(): Promise<void>;
}

export const sseChunk = (text: string, finish: string | null = null) =>
  `data: ${JSON.stringify({ choices: [{ index: 0, delta: text ? { content: text } : {}, finish_reason: finish }] })}\n\n`;

export function startSse(res: http.ServerResponse) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  res.flushHeaders();
}

export function jsonReply(res: http.ServerResponse, content: string, finish = 'stop') {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: finish }] }));
}

/** llama-server's prompt-processing progress event (sent when the request has return_progress). */
export const progressChunk = (processed: number, total: number, cache = 0) =>
  `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: null }], prompt_progress: { total, cache, processed, time_ms: 0 } })}\n\n`;

/**
 * Answers a completion the way llama-server does: streamed (SSE, a progress event, then the content
 * in small chunks, the finish reason and [DONE]) when the request asked for stream:true, otherwise a
 * plain JSON body.
 */
export function completionReply(req: FakeRequest, res: http.ServerResponse, content: string, finish = 'stop') {
  if (!req.body?.stream) return jsonReply(res, content, finish);
  startSse(res);
  if (req.body.return_progress) res.write(progressChunk(10, 10));
  for (let i = 0; i < content.length; i += 8) res.write(sseChunk(content.slice(i, i + 8)));
  res.write(sseChunk('', finish));
  res.end('data: [DONE]\n\n');
}

export async function startFakeLlama(initial?: Handler): Promise<FakeLlama> {
  let handler: Handler = initial ?? ((_, res) => { res.end(); });
  const requests: FakeRequest[] = [];
  const sockets = new Set<import('net').Socket>();
  const server = http.createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"status":"ok"}');
      return;
    }
    let raw = '';
    for await (const c of req) raw += c;
    let closedResolve!: () => void;
    const clientClosed = new Promise<void>((r) => (closedResolve = r));
    res.on('close', () => {
      if (!res.writableFinished) closedResolve();
    });
    const fr: FakeRequest = { body: raw ? JSON.parse(raw) : null, headers: req.headers, clientClosed };
    requests.push(fr);
    await handler(fr, res);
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
    setHandler: (h) => (handler = h),
    close: () =>
      new Promise<void>((r) => {
        for (const s of sockets) s.destroy();
        server.close(() => r());
      }),
  };
}

/** Sets env vars for the duration of a test; returns a restore function. */
export function withEnv(vars: Record<string, string | undefined>): () => void {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return () => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
}

/** URL of a local port with nothing listening (bound, then closed) — a stopped llama-server. */
export async function closedPortUrl(): Promise<string> {
  const srv = http.createServer();
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address() as AddressInfo;
  await new Promise<void>((r) => srv.close(() => r()));
  return `http://127.0.0.1:${port}`;
}
