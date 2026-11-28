// Work Order BOM routes — the HTTP router must send each URL to the intended handler.
// No database: the real WorkOrderController is mounted in a real Nest/Express app with stub services,
// and real HTTP requests are sent to it. Run: npm run test:bom-routes
//
// Regression: GET /:id/bom/style-card-transfer used to be declared AFTER GET /:id/bom/:lineType, so
// Express matched it as listBom(id, "style-card-transfer") → [] (no such recipe type). The Work
// Order screen then saw an EMPTY "latest" Style Card BOM on every C/S Details mapping save
// ("F1 is no longer in this Work Order's fabric BOM"), and Transfer from Style Card transferred nothing.
import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkOrderController } from '../../src/modules/legacy-erp/work-order.controller';
import { WorkOrderService } from '../../src/modules/legacy-erp/work-order.service';
import { YarnCardSatellitesService } from '../../src/modules/legacy-erp/yarn-card-satellites.service';
import { WorkOrderHistoryService } from '../../src/modules/legacy-erp/work-order-history.service';

const calls: { handler: string; args: any[] }[] = [];
const record = (handler: string) => async (...args: any[]) => { calls.push({ handler, args }); return { handler }; };
// Every property is a recording handler — except `then` (or the stub would look like a Promise to
// Nest and never resolve) and Nest's lifecycle hooks.
const NOT_HANDLERS = new Set(['then', 'onModuleInit', 'onApplicationBootstrap', 'onModuleDestroy', 'beforeApplicationShutdown', 'onApplicationShutdown']);
const stub = (prefix = '') => new Proxy({}, { get: (_t, prop) => (typeof prop === 'string' && !NOT_HANDLERS.has(prop) ? record(`${prefix}${prop}`) : undefined) });
const svcStub = stub();

@Module({
  controllers: [WorkOrderController],
  providers: [
    { provide: WorkOrderService, useValue: svcStub },
    { provide: YarnCardSatellitesService, useValue: stub('satellites.') },
    { provide: WorkOrderHistoryService, useValue: stub('history.') },
  ],
})
class RouteTestModule {}

let app: any;
let base = '';
before(async () => {
  app = await NestFactory.create(RouteTestModule, { logger: false });
  await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${app.getHttpServer().address().port}/legacy-erp/work-orders`;
});
after(async () => { await app?.close(); });

const hit = async (method: string, path: string) => {
  calls.length = 0;
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'PUT' ? '[]' : undefined });
  return { status: res.status, body: await res.json().catch(() => null), calls: [...calls] };
};

describe('Work Order BOM routes reach the intended handler', () => {
  test('GET /:id/bom/style-card-transfer → previewBomTransferFromStyleCard (never listBom)', async () => {
    const r = await hit('GET', '/249/bom/style-card-transfer?styleCardId=5629d60c-3a9f-402e-b75b-64e3e931e2a5&lineType=fabric');
    assert.equal(r.status, 200);
    assert.deepEqual(r.calls.map((c) => c.handler), ['previewBomTransferFromStyleCard']);
    assert.deepEqual(r.calls[0].args, [249, '5629d60c-3a9f-402e-b75b-64e3e931e2a5', 'fabric']);
  });

  test('…also without a lineType (Transfer Recipe All Detail)', async () => {
    const r = await hit('GET', '/249/bom/style-card-transfer?styleCardId=sc-1');
    assert.deepEqual(r.calls.map((c) => [c.handler, ...c.args]), [['previewBomTransferFromStyleCard', 249, 'sc-1', undefined]]);
  });

  for (const lt of ['fabric', 'trim', 'ornament', 'process']) {
    test(`GET /:id/bom/${lt} → listBom(id, "${lt}")`, async () => {
      const r = await hit('GET', `/249/bom/${lt}`);
      assert.deepEqual(r.calls.map((c) => [c.handler, ...c.args]), [['listBom', 249, lt]]);
    });
  }

  test('an unknown line type is a 400 — never answered as an empty BOM, never written', async () => {
    for (const method of ['GET', 'PUT']) {
      const r = await hit(method, '/249/bom/not-a-type');
      assert.equal(r.status, 400, method);
      assert.deepEqual(r.calls, [], `${method}: no service call`);
    }
  });

  test('GET /:id/bom/:lineType/mapping-history → listBomMappingHistory (validated line type)', async () => {
    const r = await hit('GET', '/249/bom/fabric/mapping-history');
    assert.deepEqual(r.calls.map((c) => [c.handler, ...c.args]), [['listBomMappingHistory', 249, 'fabric']]);
    assert.equal((await hit('GET', '/249/bom/bogus/mapping-history')).status, 400);
  });

  test('GET /:id/bom-status → getBomStatus (not the generic :id/:tab route)', async () => {
    const r = await hit('GET', '/249/bom-status');
    assert.deepEqual(r.calls.map((c) => [c.handler, ...c.args]), [['getBomStatus', 249]]);
  });

  test('PUT /:id/bom/fabric → upsertBom', async () => {
    const r = await hit('PUT', '/249/bom/fabric');
    assert.deepEqual(r.calls.map((c) => c.handler), ['upsertBom']);
    assert.equal(r.calls[0].args[1], 'fabric');
  });
});

describe('Style row links route', () => {
  test('GET /style-row-links → hasItemStyleCardColumn (never get(":id"), which would 400 on a non-number)', async () => {
    const r = await hit('GET', '/style-row-links');
    assert.equal(r.status, 200);
    assert.deepEqual(r.calls.map((c) => c.handler), ['hasItemStyleCardColumn']);
  });
});
