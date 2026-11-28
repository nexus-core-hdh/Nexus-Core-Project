// DIAGNOSTIC (not part of the test suite — no `.test.ts` suffix): reproduces "Summarize this document"
// end to end against the REAL local llama-server. The real AI Assistant controller/services run in a
// real Nest HTTP app (authentication simulated, database = in-memory stub — nothing is written
// anywhere); a synthetic text document (no real data) of about the size of the failing requests is
// uploaded and summarised, and the SSE stream is read exactly as the browser client reads it. Every
// step is printed with its elapsed time. The API key is read from LLM_API_KEY_FILE and never printed.
// Run (takes several minutes on CPU):
//   LLM_API_KEY_FILE=<path> REPRO_CHARS=23000 node -r ts-node/register/transpile-only test/ai-assistant/repro-summary-stream.ts
import 'reflect-metadata';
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

const USER = '33333333-3333-4333-8333-333333333333';
const t0 = Date.now();
const at = () => `${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s`;
const log = (...a: unknown[]) => console.log(at(), ...a);

@Injectable()
class TestAuthGuard implements CanActivate {
  canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest();
    if (!req.headers['x-test-user']) throw new UnauthorizedException('Authentication required');
    req.user = { id: req.headers['x-test-user'], isActive: true };
    return true;
  }
}

/** A synthetic purchase-order style document of about `chars` characters (no real data). */
function syntheticDocument(chars: number): string {
  const lines = ['PURCHASE ORDER PO-TEST-0001', 'Supplier: Example Textiles Ltd, 12 Sample Road, Testville', 'Buyer: Demo Apparel Co.', 'Date: 2026-01-15   Delivery: 2026-03-01', ''];
  let i = 1;
  while (lines.join('\n').length < chars) {
    lines.push(`${String(i).padStart(3, '0')}. Item FAB-${1000 + i} cotton fleece ${200 + (i % 7) * 20} GSM, colour ${['NAVY', 'BLACK', 'GREY MELANGE', 'WHITE'][i % 4]}, quantity ${100 + i * 3} KG at ${(2.5 + (i % 5) * 0.35).toFixed(2)} USD/KG, delivery lot ${i % 9}, inspection AQL 2.5, packing in rolls of 25 KG with labels showing order and lot number.`);
    i++;
  }
  lines.push('', 'Terms: 30% advance, 70% against documents. Incoterm FOB. Penalty 1% per week of delay.');
  return lines.join('\n').slice(0, chars);
}

(async () => {
  const chars = Number(process.env.REPRO_CHARS || 23000);
  const { AiAssistantModule } = require('../../src/modules/ai-assistant/ai-assistant.module');
  const { aiAssistantConfig, apiKeySource } = require('../../src/modules/ai-assistant/ai-assistant.config');
  const cfg = aiAssistantConfig();
  log(`llama-server ${cfg.baseUrl}, key from ${apiKeySource()}, first-token timeout ${cfg.firstTokenTimeoutMs / 1000}s, total ${cfg.totalTimeoutMs / 1000}s, max input ${cfg.maxInputChars} chars`);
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
  const app = moduleRef.createNestApplication({ logger: ['error', 'warn', 'log'] });
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(nexuscoreValidationPipe);
  app.useGlobalGuards(new RolesGuard(app.get(Reflector), prisma as any));
  await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api/v1/ai-assistant`;

  const fd = new FormData();
  fd.append('file', new Blob([Buffer.from(syntheticDocument(chars))]), 'repro-purchase-order.txt');
  const up = await fetch(`${base}/files`, { method: 'POST', body: fd, headers: { 'x-test-user': USER } });
  const upBody: any = await up.json();
  if (!up.ok) throw new Error(`upload HTTP ${up.status}: ${JSON.stringify(upBody).slice(0, 200)}`);
  const file = upBody.data ?? upBody;
  log(`uploaded ${file.fileName}: ${file.chars} chars`);

  log('POST /chat/stream (mode=summary) …');
  const res = await fetch(`${base}/chat/stream`, {
    method: 'POST',
    headers: { 'x-test-user': USER, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({ mode: 'summary', fileIds: [file.id] }),
  });
  log(`response headers: HTTP ${res.status} ${res.headers.get('content-type')}`);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '', deltas = 0, chars_ = 0, heartbeats = 0, firstDelta = false, outcome = 'stream ended';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sep: number;
      while ((sep = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        if (block.startsWith(':')) { heartbeats++; continue; }
        const event = /^event: (.*)$/m.exec(block)?.[1] ?? 'message';
        const data = JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? '{}');
        if (event === 'delta') { deltas++; chars_ += String(data.text).length; if (!firstDelta) { firstDelta = true; log('FIRST DELTA'); } if (deltas % 100 === 0) log(`${deltas} deltas so far`); }
        else log(`event ${event}: ${JSON.stringify(event === 'meta' ? { charsUsed: data.source?.charsUsed, truncated: data.source?.truncated } : data)}`);
        if (event === 'done' || event === 'error') outcome = `event ${event}`;
      }
    }
  } catch (e: any) {
    outcome = `CLIENT STREAM BROKE (browser would show "The connection was interrupted"): ${e?.name}: ${e?.message} ${e?.cause?.code ?? ''}`;
  }
  log(`RESULT: ${outcome}; deltas=${deltas}, text chars=${chars_}, heartbeats=${heartbeats}`);
  await app.close();
  process.exit(0);
})().catch((e) => { console.error(at(), 'REPRO FAILED:', e?.stack || e); process.exit(1); });
