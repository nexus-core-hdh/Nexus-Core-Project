// Order Summary — WorkOrderSummaryService assembly and the report layout, WITHOUT a database: the
// real service with in-memory stand-ins for the services it reuses (each returning the shape the real
// one returns). Covers: the exact Work Order id reaches every source, decimals, negative balances,
// no double counting, empty sections and the section layout. Run: npm run test:order-summary
import { describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { WorkOrderSummaryService, materialRowsWithBalances, shipmentPercent } from '../../src/modules/legacy-erp/work-order-summary.service';
import { ORDER_SUMMARY_SECTIONS, orderSummarySections } from '../../src/modules/reports/work-order-summary.report';
import { processBalance, processTotals } from '../../src/modules/legacy-erp/process-follow-up.service';

const procLine = (color: string, factory: string, sent: number, received: number, returned = 0) => ({ color, factory, sent, received, returned, balance: processBalance(sent, received, returned) });

/** Stand-ins recording which Work Order each source was asked for. */
function stubs(opts: { empty?: boolean; missing?: boolean; master?: { id: number; code: string; name: string; active: number | null }[] } = {}) {
  const asked: Record<string, unknown[]> = {};
  const rec = (name: string, v: unknown) => { (asked[name] ||= []).push(v); };
  const empty = !!opts.empty;
  const sewing = [procLine('MIXED GRAY 1', 'Factory A', 1000, 1000), procLine('MIXED GRAY 1', 'Factory B', 1120, 1120)];
  const finishing = [procLine('MIXED GRAY 1', 'Factory A', 2120, 2090)];
  const workOrders = { assertOwned: async (id: number) => { rec('assertOwned', id); if (opts.missing) { const e: any = new Error('Work order not found'); e.status = 404; throw e; } } };
  const planning = { resolveHeaders: async (ids: number[]) => { rec('headers', ids); return new Map([[ids[0], { workOrderNo: 'W/O-000216', styleCode: 'SC-2026-8611', styleName: 'JOGGERS PANT', customerName: 'Creative', quantity: '2000', isClosed: 0 }]]); } };
  const cutting = {
    getColorMatrix: async (id: number) => {
      rec('matrix', id);
      return empty ? { colors: [], extraCuttingPercent: 0 } : {
        extraCuttingPercent: 5.1,
        colors: [{ color: 'MIXED GRAY 1', total: { orderQty: 2000, willBeCutQty: 2102, cutQty: 2120.5 } }],
      };
    },
  };
  const processFollowUp = {
    build: async (sel: any) => {
      rec('process', sel.workOrderIds);
      return empty ? { processes: [], truncated: false } : {
        truncated: false,
        processes: [
          { name: 'Sewing', lines: sewing, totals: processTotals(sewing as any) },
          { name: 'Finishing', lines: finishing, totals: processTotals(finishing as any) },
          { name: 'Packing', lines: [], totals: processTotals([]) },
        ],
      };
    },
  };
  const packingLists = {
    shippedByColor: async (id: number) => {
      rec('shipped', id);
      return empty ? { byColor: new Map(), labels: new Map() } : { byColor: new Map([['mixed gray 1', 2090], ['old color', 5]]), labels: new Map([['mixed gray 1', 'MIXED GRAY 1'], ['old color', 'OLD COLOR']]) };
    },
  };
  const mat = (material: string) => (empty ? [] : material === 'fabric'
    ? [
      // One fabric, two rows (two production colours): procurement on its FIRST row only.
      { inventoryId: 9, code: 'F-9', name: 'L.S FLEECE', variant1: 'F1', productionColor: 'MIXED GRAY 1', materialColor: 'MIXED GRAY 1', unit: 'KG', requirement: 600.05, purchaseOrdered: 1021, received: 1021 },
      { inventoryId: 9, code: 'F-9', name: 'L.S FLEECE', variant1: 'F1', productionColor: 'NAVY', materialColor: 'MIXED GRAY 1', unit: 'KG', requirement: 399.05, purchaseOrdered: null, received: null },
    ]
    : material === 'trim'
      ? [{ inventoryId: 5, code: 'T-5', name: 'SEWING THREAD', unit: 'PCS', requirement: 247.87, purchaseOrdered: 266, received: 0 }]
      : [{ inventoryId: 1, code: 'Y-1', name: '16/1 PC RP 52:48', unit: 'KG', requirement: 395.81, purchaseOrdered: 0, received: 0 }]);
  const materials = {
    build: async (sel: any, material: string, o: any) => {
      rec(`materials:${material}`, [sel.workOrderIds, o.calculateFromBom]);
      return { workOrders: [{ source: material === 'trim' ? 'saved' : 'calculated', rows: mat(material) }] };
    },
  };
  const requirements = { getBomSource: async (id: number, tab: string) => { rec(`bomSource:${tab}`, id); return { source: tab === 'trim' ? 'style-card' : 'effective' }; } };
  const subLine = (process: string, unit: string, sent: number, grossReceived: number, returned = 0) => ({ process, unit, sent, grossReceived, netReceived: grossReceived, returned, amount: 0 });
  const dyeing = {
    build: async (sel: any) => {
      rec('dyeing', sel.workOrderIds);
      return empty ? { subcontractors: [], truncated: false } : {
        truncated: false,
        subcontractors: [
          { parties: [{ lines: [subLine('Dyeing', 'KG', 0, 500), subLine('Knitting', 'KG', 1069.57, 5321)] }] },
          { parties: [{ lines: [subLine('Dyeing', 'KG', 0, 493.3)] }] },
        ],
      };
    },
  };
  // The subcontract process master (LegacyMasterLookupService.listManaged('subcontract-type')): active AND inactive rows.
  const masterLookup = { listManaged: async (key: string) => { rec('master', key); return opts.master ?? []; } };
  const svc = new WorkOrderSummaryService(workOrders as any, cutting as any, processFollowUp as any, packingLists as any, materials as any, dyeing as any, planning as any, requirements as any, masterLookup as any);
  return { svc, asked };
}

describe('Order Summary — assembled from the existing services for exactly the chosen Work Order', () => {
  test('every source is asked for that Work Order only (and company ownership is checked first)', async () => {
    const { svc, asked } = stubs();
    await svc.build(249);
    assert.deepEqual(asked.assertOwned, [249]);
    assert.deepEqual(asked.headers, [[249]]);
    assert.deepEqual(asked.matrix, [249]);
    assert.deepEqual(asked.process, [[249]]);
    assert.deepEqual(asked.shipped, [249]);
    assert.deepEqual(asked.dyeing, [[249]]);
    for (const m of ['yarn', 'fabric', 'trim']) assert.deepEqual(asked[`materials:${m}`], [[[249], true]], m);
  });

  test('a Work Order of another company / unknown is refused before anything is read', async () => {
    const { svc, asked } = stubs({ missing: true });
    await assert.rejects(svc.build(250), /not found/);
    assert.equal(asked.matrix, undefined);
  });

  test('production per color: decimals kept, Balance = Will be Cut − Cut (negative allowed), totals', async () => {
    const d = await stubs().svc.build(249);
    assert.deepEqual(d.production.colors, [{ color: 'MIXED GRAY 1', orderQty: 2000, willBeCutQty: 2102, cutQty: 2120.5, balance: -18.5 }]);
    assert.deepEqual(d.production.total, { orderQty: 2000, willBeCutQty: 2102, cutQty: 2120.5, balance: -18.5 });
    assert.equal(d.header.extraCuttingPercent, 5.1);
  });

  test('manufacturing: factories of one color added together, each line\'s own Balance; empty processes left out', async () => {
    const d = await stubs().svc.build(249);
    assert.deepEqual(d.manufacturing.processes.map((p) => p.process), ['Sewing', 'Finishing']);
    assert.deepEqual(d.manufacturing.processes[0].colors, [{ color: 'MIXED GRAY 1', sent: 2120, received: 2120, returned: 0, balance: 0 }], 'no double counting across factories');
    assert.deepEqual(d.manufacturing.processes[1].total, { sent: 2120, received: 2090, returned: 0, balance: 30 });
  });

  test('shipment: per Work Order color, Balance = Order − Shipment, % = Shipment ÷ Order; a shipped color not on the Work Order is still listed', async () => {
    const d = await stubs().svc.build(249);
    assert.deepEqual(d.shipment.colors[0], { color: 'MIXED GRAY 1', orderQty: 2000, shippedQty: 2090, balance: -90, shipmentPct: 104.5 });
    assert.deepEqual(d.shipment.colors[1], { color: 'OLD COLOR', orderQty: 0, shippedQty: 5, balance: -5, shipmentPct: null });
    assert.deepEqual(d.shipment.total, { orderQty: 2000, shippedQty: 2095, balance: -95, shipmentPct: 104.75 });
    assert.equal(shipmentPercent(0, 10), null, 'no division by a zero Order');
  });

  test('materials: Order / Received once per material; Balance = the material\'s total Required − Received; Order Balance = Order − Received', async () => {
    const d = await stubs().svc.build(249);
    const [first, second] = d.fabric.rows;
    assert.equal(first.required, 600.05);
    assert.equal(first.ordered, 1021);
    assert.equal(first.received, 1021);
    assert.equal(first.orderBalance, 0);
    assert.equal(first.balance, -21.9, '999.10 required in total − 1021 received (the reference\'s L.S FLEECE)');
    assert.deepEqual([second.ordered, second.received, second.orderBalance, second.balance], [null, null, null, null], 'never repeated on the second row');
    assert.deepEqual(d.trim.rows.map((r) => [r.required, r.ordered, r.received, r.orderBalance, r.balance]), [[247.87, 266, 0, 266, 247.87]]);
    assert.equal(d.trim.requirementSource, 'saved');
    assert.equal(d.trim.bomSource, 'style-card');
    assert.equal(d.fabric.requirementSource, 'calculated');
  });

  test('subcontracting: per process (and unit), Balance = Sent − Received − Return', async () => {
    const d = await stubs().svc.build(249);
    assert.deepEqual(d.subcontracting.processes.map((p) => [p.process, p.sent, p.received, p.returned, p.balance]), [
      ['Dyeing', 0, 993.3, 0, -993.3],
      ['Knitting', 1069.57, 5321, 0, -4251.43],
    ]);
  });

  // The five active processes of the dev master (Dyeing, General, knitting, printing, washing), in its order.
  const FIVE = [{ id: 30, code: '', name: 'Dyeing', active: 1 }, { id: 33, code: '', name: 'General', active: 1 }, { id: 29, code: '', name: 'knitting', active: 1 }, { id: 31, code: '', name: 'printing', active: 1 }, { id: 32, code: '', name: ' washing ', active: 1 }];

  test('subcontracting: every ACTIVE master process is listed; one without receipts shows 0 (unit blank); real figures unchanged', async () => {
    const { svc, asked } = stubs({ master: FIVE });
    const d = await svc.build(249);
    assert.deepEqual(asked.master, ['subcontract-type'], 'the active master is read through the existing lookup');
    assert.deepEqual(d.subcontracting.processes.map((p) => [p.process, p.unit, p.sent, p.received, p.returned, p.balance]), [
      ['Dyeing', 'KG', 0, 993.3, 0, -993.3],
      ['General', null, 0, 0, 0, 0],
      ['Knitting', 'KG', 1069.57, 5321, 0, -4251.43], // matched to the master's "knitting" — no duplicate zero row
      ['printing', null, 0, 0, 0, 0],
      ['washing', null, 0, 0, 0, 0],
    ]);
    for (const p of d.subcontracting.processes) assert.equal(p.balance, +(p.sent - p.received - p.returned).toFixed(2), p.process);
  });

  test('subcontracting: names come from the master (none hardcoded); inactive master rows are not listed; a process with receipts but not active is still listed', async () => {
    const d = await stubs({ master: [{ id: 1, code: '', name: 'Laser Cut', active: 1 }, { id: 2, code: '', name: 'Dyeing', active: 1 }, { id: 3, code: '', name: 'Old Process', active: 0 }, { id: 4, code: '', name: 'Never Set', active: null }] }).svc.build(249);
    assert.deepEqual(d.subcontracting.processes.map((p) => [p.process, p.sent, p.received, p.balance]), [
      ['Laser Cut', 0, 0, 0],
      ['Dyeing', 0, 993.3, -993.3],
      ['Knitting', 1069.57, 5321, -4251.43],
    ]);
  });

  test('subcontracting: a Work Order with no receipts at all still lists every active process, all 0', async () => {
    const d = await stubs({ empty: true, master: FIVE }).svc.build(249);
    assert.deepEqual(d.subcontracting.processes.map((p) => [p.process, p.sent, p.received, p.returned, p.balance]),
      ['Dyeing', 'General', 'knitting', 'printing', 'washing'].map((n) => [n, 0, 0, 0, 0]));
  });

  test('no data: every section empty, nothing invented', async () => {
    const d = await stubs({ empty: true }).svc.build(249);
    assert.deepEqual([d.production.colors, d.manufacturing.processes, d.shipment.colors, d.yarn.rows, d.fabric.rows, d.trim.rows, d.subcontracting.processes], [[], [], [], [], [], [], []]);
    assert.deepEqual(d.shipment.total, { orderQty: 0, shippedQty: 0, balance: 0, shipmentPct: null });
  });

  test('materialRowsWithBalances keeps units apart and handles a material without an inventory id', () => {
    const rows = materialRowsWithBalances([{ name: 'X', unit: 'KG', requirement: 1.23456, purchaseOrdered: 0, received: 2 }]);
    assert.deepEqual([rows[0].required, rows[0].orderBalance, rows[0].balance], [1.2346, -2, -0.7654]);
  });
});

describe('Order Summary report layout', () => {
  const columns = ORDER_SUMMARY_SECTIONS.map(([field]) => ({ field }));
  test('every section, in order, with real values; negative balances tinted, values unchanged', async () => {
    const d = await stubs().svc.build(249);
    const sections = orderSummarySections(d, columns);
    assert.deepEqual(sections.map((s) => s.title), ORDER_SUMMARY_SECTIONS.map(([, t]) => t));
    const header = sections[0];
    assert.equal(header.layout, 'fields');
    assert.equal(header.rows.find((r: any) => r.key === 'workOrderNo')?.value, 'W/O-000216');
    const prod = sections.find((s) => s.key === 'section.production')!;
    assert.equal(prod.rows[0].balance, -18.5);
    assert.deepEqual((prod.rows[0] as any).__cellFills, { balance: '#FDE2E2' });
    const mfg = sections.find((s) => s.key === 'section.manufacturing')!;
    assert.deepEqual(mfg.rows.map((r: any) => [r.process, r.color, r.balance]), [['Sewing', 'MIXED GRAY 1', 0], ['', 'Total', 0], ['Finishing', 'MIXED GRAY 1', 30], ['', 'Total', 30]]);
    const fabric = sections.find((s) => s.key === 'section.fabric')!;
    assert.match(fabric.note ?? '', /not saved on the Requirements screen yet/);
    assert.match(sections.find((s) => s.key === 'section.trim')!.note ?? '', /no BOM of its own for this type yet/);
    assert.ok(!fabric.columns.some((c) => /P\.?Required/i.test(c.label)), 'no column without a source');
  });
  test('empty sections say so', async () => {
    const d = await stubs({ empty: true }).svc.build(249);
    const sections = orderSummarySections(d, columns);
    for (const s of sections.filter((x) => x.layout === 'table')) {
      assert.deepEqual(s.rows, [], s.key);
      assert.ok(s.emptyText.length > 0, s.key);
    }
  });
});
