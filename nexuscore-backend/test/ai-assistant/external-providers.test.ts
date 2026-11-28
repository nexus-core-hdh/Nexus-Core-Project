// External providers (OpenAI / Anthropic / Google) through their OFFICIAL SDKs, against a local fake
// speaking each provider's real streaming format (no network, no cost). Covers: configuration and what
// the browser may see (never keys), each provider's own request format, streaming, finish reasons,
// cancellation, stall/ceiling, HTTP errors (401/403/404/429/5xx) reduced to safe codes, unapproved models.
// Run: npm run test:ai-assistant
import { after, before, beforeEach, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { ExternalLlmService, toTurns } from '../../src/modules/ai-assistant/external-llm.service';
import { externalProviderConfig, publicProviders, unavailableReason } from '../../src/modules/ai-assistant/external-providers.config';
import { LlmError, userMessage } from '../../src/modules/ai-assistant/ai-errors';
import { describeForLog, providerErrorInfo, redact } from '../../src/modules/ai-assistant/provider-errors';
import { FakeProviders, providerEnv, startFakeProviders } from './fake-providers';
import { withEnv } from './fake-llama-server';

let fake: FakeProviders;
let restore: () => void = () => undefined;
const MSGS = [
  { role: 'system' as const, content: 'SYSTEM PROMPT' },
  { role: 'user' as const, content: 'Reference documents: DOC' },
  { role: 'user' as const, content: 'Summarise.' },
];
const codeOf = (e: unknown) => (e instanceof LlmError ? `${e.code}${e.detail ? `:${e.detail}` : ''}` : `not LlmError: ${String(e)}`);
async function drain(gen: AsyncGenerator<string, unknown>) {
  let text = '';
  for (;;) {
    const n = await gen.next();
    if (n.done) return { text, finish: n.value };
    text += n.value;
  }
}
const NO_PROVIDER_ENV = Object.fromEntries(['OPENAI', 'ANTHROPIC', 'GOOGLE'].flatMap((p) => [`AI_${p}_API_KEY`, `AI_${p}_MODELS`, `AI_${p}_BASE_URL`, `AI_${p}_MAX_OUTPUT_TOKENS`].map((k) => [k, undefined])));

before(async () => {
  fake = await startFakeProviders();
});
after(async () => {
  restore();
  await fake.close();
});
beforeEach(() => {
  restore();
  restore = withEnv({ ...NO_PROVIDER_ENV, ...providerEnv(fake.url), LLM_STALL_TIMEOUT_MS: undefined, LLM_TIMEOUT_MS: undefined });
  fake.requests.length = 0;
  fake.behave({ kind: 'ok', text: ['Hel', 'lo'] });
});

test('configuration: nothing configured -> every external provider unavailable, with the setting to fix (never a value)', () => {
  restore();
  restore = withEnv(NO_PROVIDER_ENV);
  const list = publicProviders('qwen3-4b-instruct-2507');
  assert.deepEqual(list.map((p) => [p.id, p.available]), [['local', true], ['openai', false], ['anthropic', false], ['google', false]]);
  assert.match(list[1].reason!, /AI_OPENAI_API_KEY/);
  assert.deepEqual(list[1].models, []);
  // A key without approved models is still not usable.
  restore();
  restore = withEnv({ ...NO_PROVIDER_ENV, AI_GOOGLE_API_KEY: 'k' });
  assert.match(unavailableReason(externalProviderConfig('google'))!, /no approved models \(AI_GOOGLE_MODELS\)/);
});

test('configuration: template placeholders left in .env are "not configured" — never offered to users, never sent to a provider', async () => {
  // Exactly the shape of the values found in a developer's .env (no real credential anywhere).
  restore();
  restore = withEnv({
    ...NO_PROVIDER_ENV,
    AI_OPENAI_API_KEY: 'YOUR_OPENAI_API_KEY', AI_OPENAI_MODELS: 'YOUR_OPENAI_MODEL_ID', AI_OPENAI_BASE_URL: `${fake.url}/v1`,
    AI_ANTHROPIC_API_KEY: 'YOUR_ANTHROPIC_API_KEY', AI_ANTHROPIC_MODELS: 'YOUR_ANTHROPIC_MODEL_ID',
    AI_GOOGLE_API_KEY: 'YOUR_GOOGLE_API_KEY', AI_GOOGLE_MODELS: 'YOUR_GEMINI_MODEL_ID',
  });
  const list = publicProviders('qwen3-4b-instruct-2507');
  assert.deepEqual(list.map((p) => [p.id, p.available, p.models.length]), [['local', true, 1], ['openai', false, 0], ['anthropic', false, 0], ['google', false, 0]]);
  assert.match(list[1].reason!, /AI_OPENAI_API_KEY on the server still contains a placeholder/);
  assert.ok(!JSON.stringify(list).includes('YOUR_'), 'placeholder values are not echoed to the browser');
  // Even a direct call with the placeholder model id never reaches the provider.
  const err = await drain(new ExternalLlmService().streamChat('openai', 'YOUR_OPENAI_MODEL_ID', MSGS, { maxTokens: 50 })).catch((e) => e);
  assert.equal(codeOf(err), 'unavailable:provider_not_configured');
  assert.equal(fake.requests.length, 0, 'no request was sent');

  // Real key but placeholder model list -> still not configured, with the precise setting named.
  restore();
  restore = withEnv({ ...NO_PROVIDER_ENV, AI_OPENAI_API_KEY: 'sk-proj-Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z', AI_OPENAI_MODELS: 'YOUR_OPENAI_MODEL_ID' });
  assert.match(unavailableReason(externalProviderConfig('openai'))!, /AI_OPENAI_MODELS on the server contains only placeholder or invalid model ids/);
  // Other placeholder spellings.
  for (const v of ['<your-api-key>', 'sk-...', 'changeme', 'xxxxxxxx', 'paste-key-here', 'your_api_key']) {
    restore();
    restore = withEnv({ ...NO_PROVIDER_ENV, AI_OPENAI_API_KEY: v, AI_OPENAI_MODELS: 'gpt-approved' });
    assert.equal(externalProviderConfig('openai').apiKeyPlaceholder, true, v);
  }
  // Realistic-looking keys and model ids are NOT flagged; a mixed list keeps only the real ids.
  restore();
  restore = withEnv({ ...NO_PROVIDER_ENV, AI_OPENAI_API_KEY: 'sk-proj-Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z', AI_OPENAI_MODELS: 'gpt-approved, YOUR_MODEL_ID, o4-mini',
    AI_GOOGLE_API_KEY: 'AIzaSyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q', AI_GOOGLE_MODELS: 'gemini-approved', AI_ANTHROPIC_API_KEY: 'sk-ant-api03-Ab3dEf6hIj9kLm2nOp5q', AI_ANTHROPIC_MODELS: 'claude-approved' });
  const ok = publicProviders('qwen3-4b-instruct-2507');
  assert.deepEqual(ok.map((p) => [p.id, p.available, p.models.map((m) => m.id)]), [
    ['local', true, ['qwen3-4b-instruct-2507']], ['openai', true, ['gpt-approved', 'o4-mini']], ['anthropic', true, ['claude-approved']], ['google', true, ['gemini-approved']],
  ]);
});

test('what the browser may see: provider names, approved model ids, availability, billing note — never a key or URL', () => {
  const list = publicProviders('qwen3-4b-instruct-2507');
  assert.deepEqual(list.map((p) => [p.id, p.kind, p.available, p.models.map((m) => m.id)]), [
    ['local', 'local', true, ['qwen3-4b-instruct-2507']],
    ['openai', 'external', true, ['gpt-approved']],
    ['anthropic', 'external', true, ['claude-approved']],
    ['google', 'external', true, ['gemini-approved']],
  ]);
  const json = JSON.stringify(list);
  assert.ok(!/SECRET|127\.0\.0\.1|api[_-]?key/i.test(json.replace(/AI_[A-Z]+_API_KEY/g, '')), 'no key, no base URL');
  assert.match(list[0].billing, /No external API cost/);
  assert.match(list[1].billing, /billed to the organization's OpenAI API account/);
});

test('message conversion: system separated, consecutive same-role turns merged (every provider accepts that)', () => {
  assert.deepEqual(toTurns(MSGS), { system: 'SYSTEM PROMPT', turns: [{ role: 'user', content: 'Reference documents: DOC\n\nSummarise.' }] });
});

for (const [provider, model] of [['openai', 'gpt-approved'], ['anthropic', 'claude-approved'], ['google', 'gemini-approved']] as const) {
  test(`${provider}: streams the reply through the official SDK with the provider's own request format`, async () => {
    const out = await drain(new ExternalLlmService().streamChat(provider, model, MSGS, { maxTokens: 512 }));
    assert.deepEqual(out, { text: 'Hello', finish: 'stop' });
    const [req] = fake.requests;
    assert.equal(req.provider, provider);
    if (provider === 'openai') {
      assert.equal(req.path, '/v1/chat/completions');
      assert.equal(req.headers.authorization, 'Bearer test-openai-key-SECRET');
      assert.equal(req.body.stream, true);
      assert.equal(req.body.model, 'gpt-approved');
      assert.equal(req.body.max_completion_tokens, 4096, 'max_completion_tokens (max_tokens is deprecated)');
      assert.equal(req.body.max_tokens, undefined);
      assert.deepEqual(req.body.messages, [{ role: 'system', content: 'SYSTEM PROMPT' }, { role: 'user', content: 'Reference documents: DOC\n\nSummarise.' }]);
    } else if (provider === 'anthropic') {
      assert.equal(req.path, '/v1/messages');
      // The SDK chooses its auth header (this version: authorization); the configured key must be the one sent.
      assert.ok([req.headers['x-api-key'], req.headers.authorization].some((v) => String(v ?? '').includes('test-anthropic-key-SECRET')));
      assert.equal(req.body.system, 'SYSTEM PROMPT', 'system is a top-level field');
      assert.equal(req.body.max_tokens, 4096);
      assert.deepEqual(req.body.messages, [{ role: 'user', content: 'Reference documents: DOC\n\nSummarise.' }]);
    } else {
      assert.match(req.path, /\/models\/gemini-approved:streamGenerateContent\?alt=sse/);
      assert.equal(req.headers['x-goog-api-key'], 'test-google-key-SECRET');
      assert.deepEqual(req.body.contents, [{ role: 'user', parts: [{ text: 'Reference documents: DOC\n\nSummarise.' }] }]);
      assert.equal(req.body.systemInstruction.parts[0].text, 'SYSTEM PROMPT');
      assert.equal(req.body.generationConfig.maxOutputTokens, 4096);
    }
    assert.ok(!('temperature' in req.body), 'no sampling parameters (several current models reject them)');
  });

  test(`${provider}: output cut at the token limit is reported as finish "length"`, async () => {
    fake.behave({ kind: 'ok', text: ['partial'], finish: 'length' });
    assert.equal((await drain(new ExternalLlmService().streamChat(provider, model, MSGS, { maxTokens: 512 }))).finish, 'length');
  });

  test(`${provider}: HTTP errors become safe codes (401 key, 429 without a cause, 404 model, 500) — upstream text never passed on`, async () => {
    // A 429 whose body does not name a cause is NOT claimed to be a rate limit (see the 429 tests below).
    for (const [status, code] of [[401, 'unavailable:provider_auth'], [429, 'unavailable:provider_rate_limit_unknown'], [404, 'unavailable:provider_model'], [500, 'unavailable:provider_error']] as const) {
      fake.behave({ kind: 'status', status });
      await assert.rejects(drain(new ExternalLlmService().streamChat(provider, model, MSGS, { maxTokens: 64 })), (e) => {
        assert.equal(codeOf(e), code, `${provider} ${status}`);
        assert.ok(!String((e as Error).message).includes('secret-upstream-detail'));
        return true;
      });
    }
  });

  test(`${provider}: Stop cancels the provider request (aborted, upstream connection closed)`, async () => {
    fake.behave({ kind: 'hang' });
    const ctl = new AbortController();
    const gen = new ExternalLlmService().streamChat(provider, model, MSGS, { maxTokens: 64, signal: ctl.signal });
    const p = gen.next();
    while (!fake.requests.length) await new Promise((r) => setTimeout(r, 5));
    ctl.abort();
    await assert.rejects(p, (e) => codeOf(e) === 'aborted');
    await Promise.race([fake.requests[0].closed, new Promise((_, rej) => setTimeout(() => rej(new Error('upstream not closed')), 3000))]);
  });
}

test('a silent provider is stopped by the stall timer (timeout), not left hanging', async () => {
  restore();
  restore = withEnv({ ...NO_PROVIDER_ENV, ...providerEnv(fake.url), LLM_STALL_TIMEOUT_MS: '200' });
  fake.behave({ kind: 'hang' });
  await assert.rejects(drain(new ExternalLlmService().streamChat('openai', 'gpt-approved', MSGS, { maxTokens: 64 })), (e) => codeOf(e) === 'timeout:stall');
});

test('unapproved model or unconfigured provider is refused before any request is sent', async () => {
  await assert.rejects(drain(new ExternalLlmService().streamChat('openai', 'gpt-not-approved', MSGS, { maxTokens: 64 })), (e) => codeOf(e) === 'bad_response:provider_model_not_approved');
  restore();
  restore = withEnv(NO_PROVIDER_ENV);
  await assert.rejects(drain(new ExternalLlmService().streamChat('anthropic', 'claude-approved', MSGS, { maxTokens: 64 })), (e) => codeOf(e) === 'unavailable:provider_not_configured');
  assert.equal(fake.requests.length, 0);
});

test('a per-provider output cap (AI_<PROVIDER>_MAX_OUTPUT_TOKENS) is used in that provider\'s own parameter', async () => {
  restore();
  restore = withEnv({ ...NO_PROVIDER_ENV, ...providerEnv(fake.url), AI_ANTHROPIC_MAX_OUTPUT_TOKENS: '2000' });
  await drain(new ExternalLlmService().streamChat('anthropic', 'claude-approved', MSGS, { maxTokens: 512 }));
  assert.equal(fake.requests[0].body.max_tokens, 2000);
});

// ── HTTP 429: the provider's own error code decides the cause (mocked responses in each provider's real format) ──
const failWith = (provider: 'openai' | 'anthropic' | 'google', model: string) =>
  drain(new ExternalLlmService().streamChat(provider, model, MSGS, { maxTokens: 64 })).then(
    () => assert.fail('expected an error'),
    (e) => e as LlmError,
  );

test('OpenAI 429 insufficient_quota -> "quota" (not "busy"), not retried, never claims a temporary rate limit', async () => {
  fake.behave({
    kind: 'status', status: 429, headers: { 'x-request-id': 'req_abc123' },
    body: { error: { message: 'You exceeded your current quota, please check your plan and billing details.', type: 'insufficient_quota', param: null, code: 'insufficient_quota' } },
  });
  const e = await failWith('openai', 'gpt-approved');
  assert.equal(codeOf(e), 'unavailable:provider_quota');
  assert.equal(fake.requests.length, 1, 'a quota failure is not retried automatically');
  const msg = userMessage(e);
  assert.match(msg, /no quota left .* Retrying will not help/);
  assert.ok(!/busy|try again in/i.test(msg), 'does not tell the user to just wait');
});

test("OpenAI 429 rate_limit_exceeded -> \"busy\" with the provider's Retry-After; not retried by the SDK", async () => {
  fake.behave({
    kind: 'status', status: 429,
    headers: { 'retry-after': '20', 'x-ratelimit-limit-requests': '500', 'x-ratelimit-remaining-requests': '0', 'x-ratelimit-reset-requests': '20s', 'x-request-id': 'req_def456' },
    body: { error: { message: 'Rate limit reached for gpt-approved in organization org-AbCdEf123456 on requests per min (RPM): Limit 500, Used 500, Requested 1. Please try again in 20s.', type: 'requests', param: null, code: 'rate_limit_exceeded' } },
  });
  const e = await failWith('openai', 'gpt-approved');
  assert.equal(codeOf(e), 'busy:provider_rate_limit');
  assert.equal(e.retryAfterSec, 20);
  assert.equal(fake.requests.length, 1, 'no automatic retry of a 429');
  assert.match(userMessage(e), /try again in about 20 seconds/);
  assert.match(userMessage(e), /temporarily rate-limiting .* wait 20 s/);
});

test('OpenAI spending limit (billing_hard_limit_reached) -> "spend limit"', async () => {
  fake.behave({ kind: 'status', status: 429, body: { error: { message: 'Billing hard limit has been reached.', type: 'invalid_request_error', code: 'billing_hard_limit_reached' } } });
  const e = await failWith('openai', 'gpt-approved');
  assert.equal(codeOf(e), 'unavailable:provider_spend_limit');
  assert.match(userMessage(e), /spending limit has been reached/);
});

test('OpenAI 429 with no code -> "unknown cause": a safe message that claims neither rate limit nor quota', async () => {
  fake.behave({ kind: 'status', status: 429, body: { error: { message: 'Too many requests', type: 'error' } } });
  const e = await failWith('openai', 'gpt-approved');
  assert.equal(codeOf(e), 'unavailable:provider_rate_limit_unknown');
  assert.match(userMessage(e), /did not say whether it is a temporary rate limit or an exhausted quota/);
});

test('OpenAI 500 is still retried once (only 429 retries were switched off)', async () => {
  fake.behave({ kind: 'status', status: 500 });
  assert.equal(codeOf(await failWith('openai', 'gpt-approved')), 'unavailable:provider_error');
  assert.equal(fake.requests.length, 2);
});

test('Anthropic: 429 rate_limit_error -> "busy" with retry-after; empty credit balance (HTTP 400) -> "quota"', async () => {
  fake.behave({
    kind: 'status', status: 429, headers: { 'retry-after': '7', 'anthropic-ratelimit-requests-remaining': '0' },
    body: { type: 'error', error: { type: 'rate_limit_error', message: 'Number of requests has exceeded your per-minute rate limit' } },
  });
  const a = await failWith('anthropic', 'claude-approved');
  assert.equal(codeOf(a), 'busy:provider_rate_limit');
  assert.equal(a.retryAfterSec, 7);
  assert.equal(fake.requests.length, 1);
  fake.behave({
    kind: 'status', status: 400,
    body: { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.' } },
  });
  assert.equal(codeOf(await failWith('anthropic', 'claude-approved')), 'unavailable:provider_quota');
});

test('Google: RESOURCE_EXHAUSTED per-minute -> "busy" with retryDelay; per-day quota -> "quota"', async () => {
  const body = (quotaId: string, retry: string) => ({
    error: {
      code: 429, message: `You exceeded your current quota. Please retry in ${retry}.`, status: 'RESOURCE_EXHAUSTED',
      details: [
        { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaMetric: 'generativelanguage.googleapis.com/generate_content_requests', quotaId }] },
        { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: retry },
      ],
    },
  });
  fake.behave({ kind: 'status', status: 429, body: body('GenerateRequestsPerMinutePerProjectPerModel', '23s') });
  const g = await failWith('google', 'gemini-approved');
  assert.equal(codeOf(g), 'busy:provider_rate_limit');
  assert.equal(g.retryAfterSec, 23);
  fake.behave({ kind: 'status', status: 429, body: body('GenerateRequestsPerDayPerProjectPerModel', '3600s') });
  assert.equal(codeOf(await failWith('google', 'gemini-approved')), 'unavailable:provider_quota');
});

test('the diagnostic log line: status, code, type, request id, Retry-After, rate-limit headers, redacted message — never a key or account id', () => {
  const info = providerErrorInfo({
    status: 429, code: 'rate_limit_exceeded', type: 'tokens',
    headers: new Headers({ 'retry-after': '3', 'x-request-id': 'req_1', 'x-ratelimit-remaining-tokens': '0', authorization: 'Bearer sk-proj-SECRETSECRET', 'set-cookie': 'session=SECRET' }),
    message: 'Limit hit for org-AbCdEf123456 proj_XyZ98765 key sk-proj-SECRETSECRET1234 user a@b.com. Please try again in 3s.',
  });
  const line = describeForLog('OpenAI', info);
  assert.match(line, /^OpenAI answered HTTP 429 \| code=rate_limit_exceeded \| type=tokens \| request_id=req_1 \| retry_after=3s \| x-ratelimit-remaining-tokens=0 \| message="/);
  assert.ok(!/SECRET|sk-proj|org-AbCd|proj_XyZ|a@b\.com|authorization|cookie/i.test(line), line);
  assert.equal(redact('x'.repeat(1000)).length, 300);
});
