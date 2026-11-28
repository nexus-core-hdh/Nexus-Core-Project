// AI Chat V2 — runtime failure diagnostics: each failure is classified (runtime not running, key
// rejected/missing, model loading); developers get an actionable hint, production users only the
// fixed safe message; the API key value never appears anywhere.
// Run: npm run test:ai-assistant
import { after, before, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { LlmClientService } from '../../src/modules/ai-assistant/llm-client.service';
import { LlmError, llmHttpException, userMessage } from '../../src/modules/ai-assistant/ai-errors';
import { closedPortUrl, completionReply, FakeLlama, startFakeLlama, withEnv } from './fake-llama-server';

const MSGS = [{ role: 'user' as const, content: 'hi' }];
const KEY = 'super-secret-key-value';
let fake: FakeLlama;
let STOPPED: string;

before(async () => {
  fake = await startFakeLlama();
  STOPPED = await closedPortUrl();
});
after(async () => {
  await fake.close();
});

async function failure(env: Record<string, string | undefined>): Promise<LlmError> {
  const restore = withEnv(env);
  try {
    await new LlmClientService().streamChat(MSGS, { maxTokens: 4 }).next();
    throw new Error('expected a failure');
  } catch (e) {
    assert.ok(e instanceof LlmError, String(e));
    return e;
  } finally {
    restore();
  }
}

test('runtime not running -> connection_refused, with a "start llama-server" hint in development', async () => {
  const err = await failure({ LLM_BASE_URL: STOPPED, LLM_API_KEY: KEY, NODE_ENV: 'development' });
  assert.equal(err.code, 'unavailable');
  assert.equal(err.detail, 'connection_refused');
  const restore = withEnv({ LLM_BASE_URL: STOPPED, LLM_API_KEY: KEY, NODE_ENV: 'development' });
  try {
    const msg = userMessage(err);
    assert.match(msg, /^The AI assistant is not available right now\./);
    assert.ok(msg.includes(`Development: llama-server at ${STOPPED} is not running (connection refused)`), msg);
    assert.match(msg, /docs\/ai-assistant-runtime\.md/);
    assert.ok(!msg.includes(KEY));
    assert.equal(llmHttpException(err).getStatus(), 503);
  } finally {
    restore();
  }
});

test('API key rejected (401) -> auth_rejected; hint says LLM_API_KEY is missing or wrong', async () => {
  fake.setHandler((_req, res) => {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end('{"error":{"message":"Invalid API Key"}}');
  });
  const missing = await failure({ LLM_BASE_URL: fake.url, LLM_API_KEY: undefined, NODE_ENV: 'development' });
  assert.equal(missing.detail, 'auth_rejected');
  let restore = withEnv({ LLM_BASE_URL: fake.url, LLM_API_KEY: undefined, NODE_ENV: 'development' });
  try {
    assert.match(userMessage(missing), /neither LLM_API_KEY nor LLM_API_KEY_FILE is set/);
  } finally {
    restore();
  }
  const wrong = await failure({ LLM_BASE_URL: fake.url, LLM_API_KEY: KEY, NODE_ENV: 'development' });
  restore = withEnv({ LLM_BASE_URL: fake.url, LLM_API_KEY: KEY, NODE_ENV: 'development' });
  try {
    const msg = userMessage(wrong);
    assert.match(msg, /rejected the API key \(HTTP 401\/403\)\. LLM_API_KEY in nexuscore-backend\/\.env must equal/);
    assert.ok(!msg.includes(KEY), 'the key value is never shown');
  } finally {
    restore();
  }
});

test('model still loading (503) -> loading hint', async () => {
  fake.setHandler((_req, res) => {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end('{"error":{"message":"Loading model"}}');
  });
  const err = await failure({ LLM_BASE_URL: fake.url, NODE_ENV: 'development' });
  assert.equal(err.detail, 'loading');
  const restore = withEnv({ LLM_BASE_URL: fake.url, NODE_ENV: 'development' });
  try {
    assert.match(userMessage(err), /still loading the model .*\/health/);
  } finally {
    restore();
  }
});

test('production: only the fixed safe message — no URL, configuration names or hints', async () => {
  const err = await failure({ LLM_BASE_URL: STOPPED, LLM_API_KEY: KEY, NODE_ENV: 'production' });
  const restore = withEnv({ LLM_BASE_URL: STOPPED, NODE_ENV: 'production' });
  try {
    const msg = userMessage(err);
    assert.equal(msg, 'The AI assistant is not available right now. Please try again later or contact your administrator.');
    assert.equal((llmHttpException(err).getResponse() as any).message, msg);
    for (const e of [new LlmError('unavailable', 'auth_rejected'), new LlmError('timeout', 'stall'), new LlmError('busy'), new LlmError('bad_response', 'HTTP 500')]) {
      assert.ok(!/Development|LLM_|127\.0\.0\.1|llama-server/.test(userMessage(e)), e.detail ?? e.code);
    }
  } finally {
    restore();
  }
});

test('API key from LLM_API_KEY_FILE when LLM_API_KEY is not set (value sent to llama-server, never logged)', async () => {
  const { mkdtempSync, writeFileSync } = await import('fs');
  const { join } = await import('path');
  const { tmpdir } = await import('os');
  const file = join(mkdtempSync(join(tmpdir(), 'ai-key-')), 'llama-api-key.txt');
  writeFileSync(file, 'file-key-123\n');
  const { aiAssistantConfig, apiKeySource } = await import('../../src/modules/ai-assistant/ai-assistant.config');
  let restore = withEnv({ LLM_API_KEY: undefined, LLM_API_KEY_FILE: file, LLM_BASE_URL: fake.url });
  try {
    assert.equal(aiAssistantConfig().apiKey, 'file-key-123');
    assert.equal(apiKeySource(), 'LLM_API_KEY_FILE');
    fake.setHandler((req, res) => completionReply(req, res, '{}'));
    fake.requests.length = 0;
    await new LlmClientService().completeJson(MSGS, { maxTokens: 4, schema: {}, schemaName: 's' });
    assert.equal(fake.requests[0].headers.authorization, 'Bearer file-key-123');
  } finally {
    restore();
  }
  restore = withEnv({ LLM_API_KEY: 'env-wins', LLM_API_KEY_FILE: file });
  try {
    assert.equal(aiAssistantConfig().apiKey, 'env-wins', 'LLM_API_KEY keeps priority (existing contract)');
  } finally {
    restore();
  }
  restore = withEnv({ LLM_API_KEY: undefined, LLM_API_KEY_FILE: join(tmpdir(), 'does-not-exist-key.txt') });
  try {
    assert.equal(aiAssistantConfig().apiKey, undefined);
    assert.equal(apiKeySource(), 'none');
  } finally {
    restore();
  }
});
