// BENCHMARK (diagnostic, not part of the test suite — no `.test.ts` suffix). Runs a realistic AI Chat V2
// session against the REAL local llama-server through the real AI Assistant controller/services (in a
// real Nest HTTP app; authentication simulated; database = in-memory stub — nothing is written anywhere):
//   S1 summary of a short document · S2 summary of a medium document · S3 follow-up question on the
//   medium document (with the history the browser sends) · S4 structured extraction of it.
// For each request it prints the browser-side times (first text, total) and llama-server's own timings
// from its log: prompt tokens actually evaluated (cache misses), prompt-eval time and speed, generated
// tokens and speed. Synthetic documents only; the API key is read from LLM_API_KEY_FILE, never printed.
// Run: LLM_API_KEY_FILE=<path> node -r ts-node/register/transpile-only test/ai-assistant/bench-ai-chat.ts [S1,S2,S3,S4]
import 'reflect-metadata';
import { readFileSync, statSync } from 'fs';
import { CanActivate, ExecutionContext, Global, Injectable, Module, UnauthorizedException } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import type { AddressInfo } from 'net';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AppThrottlerGuard } from '../../src/common/guards/app-throttler.guard';
import { RolesGuard } from '../../src/common/guards/roles.guard';
import { nexuscoreValidationPipe } from '../../src/common/pipes/validation.pipe';
import { GlobalExceptionFilter } from '../../src/common/filters/http-exception.filter';
import { ResponseInterceptor } from '../../src/common/interceptors/response.interceptor';
import { createPrismaStub } from './prisma-stub';

const USER = '44444444-4444-4444-8444-444444444444';
const LLAMA_LOG = process.env.LLAMA_SERVER_LOG || `${process.env.USERPROFILE}\\nexus-ai\\llama-server.log`;

@Injectable()
class TestAuthGuard implements CanActivate {
  canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest();
    if (!req.headers['x-test-user']) throw new UnauthorizedException('Authentication required');
    req.user = { id: req.headers['x-test-user'], isActive: true };
    return true;
  }
}

/** Deterministic synthetic purchase order of about `chars` characters (no real data). */
export function syntheticDocument(chars: number): string {
  const lines = ['PURCHASE ORDER PO-TEST-0001', 'Supplier: Example Textiles Ltd, 12 Sample Road, Testville', 'Buyer: Demo Apparel Co.', 'Order date: 2026-01-15   Delivery date: 2026-03-01', 'Currency: USD', ''];
  let i = 1;
  while (lines.join('\n').length < chars - 120) {
    lines.push(`${String(i).padStart(3, '0')}. FAB-${1000 + i} cotton fleece ${200 + (i % 7) * 20} GSM, colour ${['NAVY', 'BLACK', 'GREY MELANGE', 'WHITE'][i % 4]}, qty ${100 + i * 3} KG @ ${(2.5 + (i % 5) * 0.35).toFixed(2)} USD/KG, lot ${i % 9}.`);
    i++;
  }
  lines.push('', 'Total amount: USD 48,250.00. Terms: 30% advance, 70% against documents. Incoterm FOB.');
  return lines.join('\n');
}

/**
 * Numeric fidelity: multi-digit numbers in the model's output that do NOT appear in the source
 * document (thousands separators ignored). Every number in a summary must come from the document.
 */
export function numbersNotInSource(output: string, source: string): string[] {
  const norm = (s: string) => s.replace(/(\d),(?=\d{3}\b)/g, '$1');
  const src = norm(source);
  const nums = norm(output).match(/\d+(?:\.\d+)?/g) ?? [];
  return [...new Set(nums.filter((n) => n.replace('.', '').length >= 2 && !new RegExp(`(^|[^\\d.])${n.replace('.', '\\.')}(?![\\d])`).test(src)))];
}

/** llama-server timing lines appended to its log since byte `from`. */
function llamaTimings(from: number) {
  const text = readFileSync(LLAMA_LOG, 'utf8').slice(from);
  const p = /prompt eval time =\s+([\d.]+) ms \/\s+(\d+) tokens.*?([\d.]+) tokens per second/g.exec(text);
  const g = /\|\s+eval time =\s+([\d.]+) ms \/\s+(\d+) tokens.*?([\d.]+) tokens per second/g.exec(text);
  const cancelled = /cancel task/.test(text);
  return {
    promptTokens: p ? Number(p[2]) : null, promptSec: p ? +(Number(p[1]) / 1000).toFixed(1) : null, promptTps: p ? Number(p[3]) : null,
    genTokens: g ? Number(g[2]) : null, genSec: g ? +(Number(g[1]) / 1000).toFixed(1) : null, genTps: g ? Number(g[3]) : null, cancelled,
  };
}

// Runs only when executed directly (importing numbersNotInSource / syntheticDocument runs nothing).
if (require.main === module) (async () => {
  const only = (process.argv[2] || 'S1,S2,S3,S4').split(',');
  const { AiAssistantModule } = require('../../src/modules/ai-assistant/ai-assistant.module');
  const prisma = createPrismaStub();
  @Global() @Module({ providers: [{ provide: PrismaService, useValue: prisma }], exports: [PrismaService] }) class StubPrismaModule {}
  const moduleRef = await Test.createTestingModule({
    imports: [ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 600 }]), StubPrismaModule, AiAssistantModule],
    providers: [
      { provide: APP_FILTER, useClass: GlobalExceptionFilter },
      { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
      { provide: APP_GUARD, useClass: TestAuthGuard },
      { provide: APP_GUARD, useClass: AppThrottlerGuard },
    ],
  }).compile();
  const app = moduleRef.createNestApplication({ logger: ['error', 'warn'] });
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(nexuscoreValidationPipe);
  app.useGlobalGuards(new RolesGuard(app.get(Reflector), prisma as any));
  await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api/v1/ai-assistant`;
  const H = { 'x-test-user': USER };

  const upload = async (name: string, chars: number) => {
    const fd = new FormData();
    fd.append('file', new Blob([Buffer.from(syntheticDocument(chars))]), name);
    const r: any = await (await fetch(`${base}/files`, { method: 'POST', body: fd, headers: H })).json();
    return r.data ?? r;
  };
  const chat = async (body: unknown) => {
    const t0 = Date.now();
    const res = await fetch(`${base}/chat/stream`, { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = '', text = '', first: number | null = null, outcome = 'ended', lastPrompt: any = null, parts = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let s: number;
      while ((s = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, s); buf = buf.slice(s + 2);
        const ev = /^event: (.*)$/m.exec(block)?.[1]; const raw = /^data: (.*)$/m.exec(block)?.[1];
        if (!ev || !raw) continue;
        const d = JSON.parse(raw);
        if (ev === 'delta') { first ??= Date.now() - t0; text += d.text; }
        if (ev === 'progress' && d.stage === 'prompt') lastPrompt = d;
        if (ev === 'meta' && d.source?.chunked) parts = d.source.chunked.parts;
        if (ev === 'done') outcome = `done(${d.finishReason})`;
        if (ev === 'error') outcome = `error(${d.code})`;
      }
    }
    return { firstTextSec: first == null ? null : +(first / 1000).toFixed(1), totalSec: +((Date.now() - t0) / 1000).toFixed(1), outcome, serverProgress: lastPrompt, splitParts: parts || undefined, text };
  };
  const measure = async <T>(label: string, fn: () => Promise<T>, source?: string) => {
    const from = statSync(LLAMA_LOG).size;
    const r: any = await fn();
    const { text, ...shown } = r ?? {};
    const fidelity = source && typeof text === 'string' ? { numbersNotInSource: numbersNotInSource(text, source) } : {};
    console.log(JSON.stringify({ scenario: label, ...shown, outputChars: typeof text === 'string' ? text.length : undefined, ...fidelity, llama: llamaTimings(from) }));
    return r;
  };

  if (only.includes('S1')) {
    const short = await upload('short-po.txt', 1500);
    await measure('S1 summary, short doc (1,500 chars)', () => chat({ mode: 'summary', fileIds: [short.id] }), syntheticDocument(1500));
  }
  const medium = await upload('medium-po.txt', 6000);
  const mediumText = syntheticDocument(6000);
  let summary = '';
  if (only.includes('S2') || only.includes('S3')) {
    summary = (await measure('S2 summary, medium doc (6,000 chars)', () => chat({ mode: 'summary', fileIds: [medium.id] }), mediumText)).text;
  }
  if (only.includes('S3')) {
    const history = [{ role: 'user', content: 'Summarize this document.' }, { role: 'assistant', content: summary.slice(0, 4000) }];
    await measure('S3 follow-up question on the medium doc (with history)', () =>
      chat({ mode: 'chat', message: 'What is the total amount and the delivery date?', fileIds: [medium.id], history }), mediumText);
    const history2 = [...history, { role: 'user', content: 'What is the total amount and the delivery date?' }, { role: 'assistant', content: 'See above.' }];
    await measure('S3b second follow-up question on the medium doc', () =>
      chat({ mode: 'chat', message: 'Who is the supplier?', fileIds: [medium.id], history: history2 }), mediumText);
  }
  if (only.includes('S4')) {
    // Streamed extraction (no client response timeout can drop it); only the final `result` counts.
    await measure('S4 extraction of the medium doc (streamed)', async () => {
      const t0 = Date.now();
      const res = await fetch(`${base}/extract/stream`, { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ fileId: medium.id }) });
      const reader = res.body!.getReader();
      const dec = new TextDecoder();
      let buf = '', result: any = null, error: any = null, lastPrompt: any = null, tokens = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let s: number;
        while ((s = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, s); buf = buf.slice(s + 2);
          const ev = /^event: (.*)$/m.exec(block)?.[1]; const raw = /^data: (.*)$/m.exec(block)?.[1];
          if (!ev || !raw) continue;
          const d = JSON.parse(raw);
          if (ev === 'progress' && d.stage === 'prompt') lastPrompt = d;
          if (ev === 'progress' && d.stage === 'generating') tokens = d.tokens;
          if (ev === 'result') result = d.extraction;
          if (ev === 'error') error = d.code;
        }
      }
      return {
        status: res.status, totalSec: +((Date.now() - t0) / 1000).toFixed(1), outcome: result ? 'result' : `error(${error})`, serverProgress: lastPrompt, tokensWritten: tokens,
        fieldsFound: result ? result.fields.filter((f: any) => f.value != null).length : null,
        fieldsVerified: result ? result.fields.filter((f: any) => f.verified).length : null,
        lineItems: result?.lineItems?.length ?? null, lineItemsVerified: result ? result.lineItems.filter((l: any) => l.verified).length : null,
        rowsInDocument: (mediumText.match(/^\d{3}\. /gm) ?? []).length,
      };
    });
  }
  if (only.includes('S5')) {
    // Large document: 23,000 chars (~9,500 tokens) — over the single-pass budget, so split and combined.
    const largeText = syntheticDocument(23000);
    const large = await upload('large-po.txt', 23000);
    await measure('S5 summary, large doc (23,000 chars) — split and combined', () => chat({ mode: 'summary', fileIds: [large.id] }), largeText);
  }
  await app.close();
  process.exit(0);
})().catch((e) => { console.error('BENCH FAILED:', e?.stack || e); process.exit(1); });
