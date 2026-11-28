// AI Chat V2 — model client against a fake llama-server (no model download needed).
// Run: npm run test:ai-assistant
import { after, before, beforeEach, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { LlmClientService } from '../../src/modules/ai-assistant/llm-client.service';
import { LlmError } from '../../src/modules/ai-assistant/ai-errors';
import { FakeLlama, completionReply, jsonReply, sseChunk, startFakeLlama, startSse, withEnv } from './fake-llama-server';

let fake: FakeLlama;
let restore: () => void;
const MSGS = [{ role: 'user' as const, content: 'hi' }];

before(async () => {
  fake = await startFakeLlama();
});
after(async () => {
  await fake.close();
});
beforeEach(() => {
  restore?.();
  restore = withEnv({ LLM_BASE_URL: fake.url, LLM_API_KEY: 'test-key', LLM_MAX_CONCURRENCY: '1', LLM_MAX_QUEUE: '0', LLM_FIRST_TOKEN_TIMEOUT_MS: undefined, LLM_TIMEOUT_MS: undefined });
  fake.requests.length = 0;
});
after(() => restore?.());

const codeOf = (e: unknown) => (e instanceof LlmError ? e.code : `not LlmError: ${String(e)}`);

test('streams deltas incrementally: the first delta arrives before the server sends the rest', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  fake.setHandler(async (_req, res) => {
    startSse(res);
    res.write(sseChunk('Hello'));
    await gate; // nothing more is sent until the test has seen the first delta
    res.write(sseChunk(', world'));
    res.write(sseChunk('', 'stop'));
    res.end('data: [DONE]\n\n');
  });
  const llm = new LlmClientService();
  const gen = llm.streamChat(MSGS, { maxTokens: 64 });
  const first = await gen.next();
  assert.deepEqual(first, { value: 'Hello', done: false });
  release();
  const rest: string[] = [];
  let r = await gen.next();
  while (!r.done) {
    rest.push(r.value);
    r = await gen.next();
  }
  assert.deepEqual(rest, [', world']);
  assert.equal(r.value, 'stop');
  // Request shape: OpenAI-compatible, streaming, auth header from LLM_API_KEY, prompt caching on.
  const sent = fake.requests[0];
  assert.equal(sent.body.stream, true);
  assert.equal(sent.body.max_tokens, 64);
  assert.equal(sent.body.cache_prompt, true);
  assert.equal(sent.headers.authorization, 'Bearer test-key');
});

test('Stop: ending the generator early closes the upstream request (llama-server stops generating)', async () => {
  fake.setHandler(async (_req, res) => {
    startSse(res);
    res.write(sseChunk('one '));
    // keep the stream open forever
  });
  const llm = new LlmClientService();
  const gen = llm.streamChat(MSGS, { maxTokens: 64 });
  assert.equal((await gen.next()).value, 'one ');
  await gen.return('stop');
  await Promise.race([fake.requests[0].clientClosed, new Promise((_, rej) => setTimeout(() => rej(new Error('upstream not closed')), 3000))]);
});

test('Stop via AbortSignal mid-stream: aborted error and upstream closed; the slot is released', async () => {
  fake.setHandler(async (_req, res) => {
    startSse(res);
    res.write(sseChunk('partial'));
  });
  const llm = new LlmClientService();
  const ctl = new AbortController();
  const gen = llm.streamChat(MSGS, { maxTokens: 64, signal: ctl.signal });
  await gen.next();
  ctl.abort();
  await assert.rejects(gen.next(), (e) => codeOf(e) === 'aborted');
  await fake.requests[0].clientClosed;
  // The concurrency slot was released: a new request is accepted (not "busy").
  fake.setHandler((req, res) => completionReply(req, res, '{"ok":true}'));
  const out = await llm.completeJson(MSGS, { maxTokens: 16, schema: {}, schemaName: 's' });
  assert.equal(out.content, '{"ok":true}');
});

test('runtime down -> unavailable', async () => {
  restore();
  restore = withEnv({ LLM_BASE_URL: 'http://127.0.0.1:9' });
  await assert.rejects(new LlmClientService().streamChat(MSGS, { maxTokens: 8 }).next(), (e) => codeOf(e) === 'unavailable');
  await assert.rejects(new LlmClientService().completeJson(MSGS, { maxTokens: 8, schema: {}, schemaName: 's' }), (e) => codeOf(e) === 'unavailable');
  assert.deepEqual(await new LlmClientService().health(), { available: false, model: 'qwen3-4b-instruct-2507', busy: false });
});

test('health reports available when /health answers 200', async () => {
  assert.equal((await new LlmClientService().health()).available, true);
});

test('first-token timeout -> timeout, and the upstream request is closed', async () => {
  restore();
  restore = withEnv({ LLM_BASE_URL: fake.url, LLM_FIRST_TOKEN_TIMEOUT_MS: '200' });
  fake.setHandler((_req, res) => startSse(res)); // headers, then silence
  const started = Date.now();
  await assert.rejects(new LlmClientService().streamChat(MSGS, { maxTokens: 8 }).next(), (e) => codeOf(e) === 'timeout');
  assert.ok(Date.now() - started < 3000);
  await fake.requests[0].clientClosed;
});

test('total timeout applies to JSON completions', async () => {
  restore();
  restore = withEnv({ LLM_BASE_URL: fake.url, LLM_TIMEOUT_MS: '200' });
  fake.setHandler(() => undefined); // never answers
  await assert.rejects(new LlmClientService().completeJson(MSGS, { maxTokens: 8, schema: {}, schemaName: 's' }), (e) => codeOf(e) === 'timeout');
});

test('busy: with one slot and no queue, a second concurrent request is refused immediately', async () => {
  fake.setHandler(async (_req, res) => {
    startSse(res);
    res.write(sseChunk('x'));
  });
  const llm = new LlmClientService();
  const first = llm.streamChat(MSGS, { maxTokens: 8 });
  await first.next();
  await assert.rejects(llm.completeJson(MSGS, { maxTokens: 8, schema: {}, schemaName: 's' }), (e) => codeOf(e) === 'busy');
  await first.return('stop');
});

test('JSON completion sends the schema as response_format json_schema (strict)', async () => {
  fake.setHandler((req, res) => completionReply(req, res, '{"fields":{}}'));
  const schema = { type: 'object', properties: {} };
  const out = await new LlmClientService().completeJson(MSGS, { maxTokens: 32, schema, schemaName: 'document_extraction', temperature: 0 });
  assert.equal(out.content, '{"fields":{}}');
  const body = fake.requests[0].body;
  assert.equal(body.stream, true, 'streamed internally (progress, stall detection) — only the complete content is returned');
  assert.equal(body.return_progress, true);
  assert.equal(body.temperature, 0);
  assert.deepEqual(body.response_format, { type: 'json_schema', json_schema: { name: 'document_extraction', strict: true, schema } });
});

test('upstream errors are reduced to safe codes (no upstream body passed on)', async () => {
  const cases: Array<[number, string]> = [
    [500, 'bad_response'],
    [400, 'bad_response'],
    [503, 'unavailable'],
    [401, 'unavailable'],
    [429, 'busy'],
  ];
  for (const [status, code] of cases) {
    fake.setHandler((_req, res) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end('{"error":{"message":"secret prompt text echoed here"}}');
    });
    await assert.rejects(new LlmClientService().completeJson(MSGS, { maxTokens: 8, schema: {}, schemaName: 's' }), (e: any) => {
      assert.equal(codeOf(e), code, `HTTP ${status}`);
      assert.ok(!String(e.message).includes('secret'));
      return true;
    });
  }
});

test('malformed stream data and mid-stream error events -> bad_response', async () => {
  fake.setHandler((_req, res) => {
    startSse(res);
    res.end('data: {not json}\n\n');
  });
  await assert.rejects(new LlmClientService().streamChat(MSGS, { maxTokens: 8 }).next(), (e) => codeOf(e) === 'bad_response');
  fake.setHandler((_req, res) => {
    startSse(res);
    res.write(sseChunk('ok '));
    res.end(`data: ${JSON.stringify({ error: { message: 'context exceeded' } })}\n\n`);
  });
  const gen = new LlmClientService().streamChat(MSGS, { maxTokens: 8 });
  assert.equal((await gen.next()).value, 'ok ');
  await assert.rejects(gen.next(), (e) => codeOf(e) === 'bad_response');
});

test('a JSON completion without message content -> bad_response', async () => {
  fake.setHandler((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"choices":[]}');
  });
  await assert.rejects(new LlmClientService().completeJson(MSGS, { maxTokens: 8, schema: {}, schemaName: 's' }), (e) => codeOf(e) === 'bad_response');
});
