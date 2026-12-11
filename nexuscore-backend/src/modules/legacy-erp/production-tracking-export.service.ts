import { Injectable } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import type { Content, TDocumentDefinitions } from 'pdfmake/interfaces';
import { PrismaService } from '../../prisma/prisma.service';
import { currentLegacyCompany } from './legacy-company-scope';
import { ProductionTrackingService, TrackingFilters, OrderSnapshot } from './production-tracking.service';
import type { Stage } from './production-tracking.calc';

// Production Tracking exports — Excel and PDF of the Multi-Order Progress report for the SAME filters
// the screen applies (ProductionTrackingService.all: every matching order, not just the visible
// page). Nothing here calculates: every figure is the snapshot's own.

// eslint-disable-next-line @typescript-eslint/no-var-requires
const PdfPrinter = require('pdfmake');
const printer = new PdfPrinter({
  Helvetica: { normal: 'Helvetica', bold: 'Helvetica-Bold', italics: 'Helvetica-Oblique', bolditalics: 'Helvetica-BoldOblique' },
});

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const fmtDate = (iso: string | null | undefined) => {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return y && m && d ? `${d} ${MONTHS[Number(m) - 1]} ${y}` : iso;
};
const fmtNum = (n: number | null | undefined) => (n == null ? '' : Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 }));
export const STATUS_LABEL: Record<string, string> = {
  completed: 'Completed', 'in-progress': 'In Progress', pending: 'Pending', delayed: 'Delayed', attention: 'Attention', 'no-data': '—',
};
const STATUS_COLOR: Record<string, string> = { completed: '15803D', 'in-progress': '1D4ED8', pending: '6B7280', delayed: 'B91C1C', attention: 'C2410C', 'no-data': '9CA3AF' };

/** The applied filters as readable text (the export header). */
export function describeFilters(f: TrackingFilters): string[] {
  const out: string[] = [];
  if (f.orderDateFrom || f.orderDateTo) out.push(`Order Date ${fmtDate(f.orderDateFrom) || '…'} – ${fmtDate(f.orderDateTo) || '…'}`);
  if (f.deliveryDateFrom || f.deliveryDateTo) out.push(`Dispatch Date ${fmtDate(f.deliveryDateFrom) || '…'} – ${fmtDate(f.deliveryDateTo) || '…'}`);
  if (f.customerId) out.push(`Customer #${f.customerId}`);
  if (f.orderNo) out.push(`Order No contains "${f.orderNo}"`);
  if (f.style) out.push(`Style contains "${f.style}"`);
  if (f.search) out.push(`Search "${f.search}"`);
  if (f.status) out.push(`Status ${STATUS_LABEL[f.status] ?? f.status}`);
  if (f.orderState) out.push(f.orderState === 'open' ? 'Open orders' : 'Closed orders');
  if (f.stage) out.push(`Department ${f.stage}`);
  return out.length ? out : ['All orders'];
}

const stageCell = (st: Stage | undefined) => {
  if (!st || st.status === 'no-data') return '—';
  const u = st.unit ? ` ${st.unit}` : '';
  return `${fmtNum(st.completed)} / ${fmtNum(st.planned)}${u}${st.percent != null ? ` (${st.percent}%)` : ''}`;
};

// ── Phase 2 reports: one generic table export (each report says what its sheets hold) ──
const MATERIAL_NAME: Record<string, string> = { yarn: 'Yarn', fabric: 'Fabric', trim: 'Trim' };
export type TrackingReport = 'departments' | 'materials' | 'daily' | 'delayed';
type ColType = 'text' | 'num' | 'date';
interface Sheet { name: string; columns: { label: string; type?: ColType }[]; rows: unknown[][] }
const AVAIL_LABEL: Record<string, string> = { available: 'Available', 'on-order': 'On Order', short: 'Short' };
export const ISSUE_LABEL: Record<string, string> = {
  'stage-delayed': 'Stage past planned end', 'dispatch-overdue': 'Dispatch target passed', 'not-started': 'Should have started',
  'near-deadline': 'Dispatch within 7 days', 'nothing-started': 'Nothing started', 'no-target': 'No dispatch target',
};

function reportSheets(report: TrackingReport, data: any): { title: string; sheets: Sheet[] } {
  const n: ColType = 'num', d: ColType = 'date';
  if (report === 'departments') {
    const sheets: Sheet[] = [{
      name: 'Departments',
      columns: [{ label: 'Department' }, { label: 'Unit' }, { label: 'Orders', type: n }, { label: 'Planned', type: n }, { label: 'Completed', type: n }, { label: 'Pending', type: n }, { label: '%', type: n }, { label: 'Completed Orders', type: n }, { label: 'Delayed', type: n }, { label: 'Should Have Started', type: n }],
      rows: data.departments.map((x: any) => [x.name, x.unit, x.orders, x.planned, x.completed, x.pending, x.percent, x.completedOrders, x.delayed, x.attention]),
    }];
    if (data.selected) {
      sheets.push({
        name: 'Orders',
        columns: [{ label: 'Order No' }, { label: 'Customer' }, { label: 'Style' }, { label: 'Dispatch Target', type: d }, { label: `Planned (${data.selected.unit ?? ''})`, type: n }, { label: 'Completed', type: n }, { label: 'Remaining', type: n }, { label: '%', type: n }, { label: 'Status' }, { label: 'Planned End', type: d }, { label: 'Delay Days', type: n }],
        rows: data.selected.orders.map((o: any) => [o.workOrderNo, o.customer, o.style, o.deliveryDate, o.stage.planned, o.stage.completed, o.stage.remaining, o.stage.percent, STATUS_LABEL[o.stage.status], o.stage.planEnd, o.stage.delayDays]),
      });
      if (data.selected.workers.length) sheets.push({
        name: data.selected.workersKind === 'factory' ? 'Factories' : 'Subcontractors',
        columns: [{ label: data.selected.workersKind === 'factory' ? 'Factory' : 'Subcontractor' }, { label: 'Orders', type: n }, { label: 'Sent', type: n }, { label: 'Received', type: n }, { label: data.selected.workersKind === 'factory' ? 'Repair Sent' : 'Returned', type: n }, { label: 'Completed', type: n }],
        rows: data.selected.workers.map((w: any) => [w.name, w.orders, w.sent, w.received, w.returned, w.completed]),
      });
    }
    return { title: `Department-wise Production${data.selected ? ` — ${data.selected.name}` : ''}`, sheets };
  }
  if (report === 'materials') {
    return {
      title: 'Material Planning & Availability',
      sheets: [
        { name: 'By Order', columns: [{ label: 'Order No' }, { label: 'Customer' }, { label: 'Dispatch Target', type: d }, { label: 'Material' }, { label: 'Code' }, { label: 'Name' }, { label: 'Colours' }, { label: 'Unit' }, { label: 'Required', type: n }, { label: 'Ordered', type: n }, { label: 'Received', type: n }, { label: 'To Receive', type: n }, { label: 'Available Stock', type: n }, { label: 'Stock Unit' }, { label: 'Not Ordered', type: n }, { label: 'Availability' }],
          rows: data.lines.map((l: any) => [l.workOrderNo, l.customer, l.deliveryDate, MATERIAL_NAME[l.material] ?? l.material, l.code, l.name, l.colors, l.unit, l.required, l.ordered, l.received, l.toReceive, l.stock ?? null, l.stock != null ? l.stockUnit : null, l.notOrdered, AVAIL_LABEL[l.availability]]) },
        { name: 'By Material', columns: [{ label: 'Material' }, { label: 'Code' }, { label: 'Name' }, { label: 'Unit' }, { label: 'Orders', type: n }, { label: 'Required', type: n }, { label: 'Ordered', type: n }, { label: 'Received', type: n }, { label: 'To Receive', type: n }, { label: 'Available Stock', type: n }, { label: 'Stock Unit' }, { label: 'Not Ordered', type: n }, { label: 'Orders Short', type: n }],
          rows: data.items.map((t: any) => [MATERIAL_NAME[t.material] ?? t.material, t.code, t.name, t.unit, t.orders, t.required, t.ordered, t.received, t.toReceive, t.stock ?? null, t.stock != null ? t.stockUnit : null, t.notOrdered, t.short]) },
      ],
    };
  }
  if (report === 'daily') {
    const procs = data.processes as any[];
    return {
      title: `Daily Production Plan vs Actual (${fmtDate(data.from)} – ${fmtDate(data.to)})`,
      sheets: [
        { name: 'Daily', columns: [{ label: 'Date', type: d }, ...procs.flatMap((p) => [{ label: `${p.name} Completed (Pcs)`, type: n }, { label: `${p.name} Due`, type: n }])],
          rows: data.days.map((day: string, i: number) => [day, ...procs.flatMap((p) => [p.series[i].completed, p.series[i].due])]) },
        { name: 'Totals', columns: [{ label: 'Process' }, { label: 'Sent', type: n }, { label: 'Received', type: n }, { label: 'Repair Sent', type: n }, { label: 'Completed', type: n }, { label: 'Due', type: n }, { label: 'Completed to Date', type: n }, { label: 'Due to Date', type: n }, { label: 'Ahead (+) / Behind (−)', type: n }],
          rows: procs.map((p) => [p.name, p.totals.sent, p.totals.received, p.totals.repairSent, p.totals.completed, p.totals.due, p.closing.cumCompleted, p.closing.cumDue, p.closing.gap]) },
        { name: 'Plans', columns: [{ label: 'Order No' }, { label: 'Customer' }, { label: 'Process' }, { label: 'Planned Start', type: d }, { label: 'Planned End', type: d }, { label: 'Planned (Pcs)', type: n }, { label: 'Completed', type: n }, { label: 'Remaining', type: n }, { label: '%', type: n }, { label: 'Status' }, { label: 'Delay Days', type: n }],
          rows: data.plans.map((p: any) => [p.workOrderNo, p.customer, p.process, p.planStart, p.planEnd, p.planned, p.completed, p.remaining, p.percent, STATUS_LABEL[p.status], p.delayDays]) },
      ],
    };
  }
  return {
    title: 'Delayed & Pending Orders',
    sheets: [{
      name: 'Orders',
      columns: [{ label: 'Order No' }, { label: 'Customer' }, { label: 'Style' }, { label: 'Order Qty (Pcs)', type: n }, { label: 'Dispatched (Pcs)', type: n }, { label: 'Dispatch Target', type: d }, { label: 'Days to Target', type: n }, { label: 'Status' }, { label: 'Completion %', type: n }, { label: 'Current Stage' }, { label: 'Max Delay Days', type: n }, { label: 'Issues' }],
      rows: data.rows.map((r: any) => [r.workOrderNo, r.customer, r.style, r.orderQty, r.dispatched, r.deliveryDate, r.daysToDelivery, STATUS_LABEL[r.status], r.completion, r.currentStage,
        r.maxDelayDays, r.issues.map((i: any) => `${ISSUE_LABEL[i.kind]}${i.stage ? `: ${i.stage}` : ''}${i.delayDays ? ` (${i.delayDays} d)` : ''}`).join('; ')]),
    }],
  };
}

@Injectable()
export class ProductionTrackingExportService {
  constructor(private readonly prisma: PrismaService, private readonly tracking: ProductionTrackingService) {}

  /** Excel / PDF of a Phase 2 report — `data` is exactly what its screen endpoint returned for the same filters. */
  async exportReport(report: TrackingReport, data: any, f: TrackingFilters, format: 'xlsx' | 'pdf') {
    const { title, sheets } = reportSheets(report, data);
    const company = await this.companyName();
    const filters = describeFilters(f);
    const meta = `Generated ${fmtDate(data.today)}${data.truncated ? ' — first 2,000 orders only; narrow the filters' : ''}`;
    const fileName = `production-tracking-${report}-${data.today}.${format}`;
    if (format === 'xlsx') {
      const wb = new ExcelJS.Workbook();
      wb.creator = 'NexusCore';
      for (const sh of sheets) {
        const ws = wb.addWorksheet(sh.name.slice(0, 31), { views: [{ state: 'frozen', ySplit: 6 }] });
        ws.addRow([company]).font = { bold: true, size: 13 };
        ws.addRow([title]).font = { bold: true, size: 12 };
        ws.addRow([`Filters: ${filters.join('; ')}`]).font = { size: 9, color: { argb: 'FF6B7280' } };
        ws.addRow([meta]).font = { size: 9, color: { argb: 'FF6B7280' } };
        ws.addRow([]);
        const hr = ws.addRow(sh.columns.map((c) => c.label));
        hr.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        hr.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } }; c.alignment = { vertical: 'middle', wrapText: true }; });
        for (const r of sh.rows) ws.addRow(r.map((v, i) => (sh.columns[i]?.type === 'date' && typeof v === 'string' && v ? new Date(`${v.slice(0, 10)}T00:00:00Z`) : v ?? null)));
        sh.columns.forEach((c, i) => {
          const col = ws.getColumn(i + 1);
          col.width = c.type === 'num' ? 13 : c.type === 'date' ? 13 : Math.min(40, Math.max(12, c.label.length + 4));
          if (c.type === 'num') col.numFmt = '#,##0.##';
          if (c.type === 'date') col.numFmt = 'dd mmm yyyy';
        });
      }
      return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', fileName };
    }
    const widest = Math.max(...sheets.map((s) => s.columns.length));
    const content: Content[] = [{ columns: [
      { stack: [{ text: company, fontSize: 13, bold: true }, { text: `Production Tracking — ${title}`, fontSize: 11, bold: true, color: '#1E3A8A', margin: [0, 2, 0, 0] }] },
      { stack: [{ text: meta, alignment: 'right', color: '#6B7280' }, { text: filters.join('; '), alignment: 'right', color: '#6B7280' }] },
    ] }];
    for (const sh of sheets) {
      content.push({ text: sh.name, bold: true, fontSize: 9, margin: [0, 10, 0, 4] });
      if (!sh.rows.length) { content.push({ text: 'Nothing to show for these filters.', color: '#6B7280' }); continue; }
      const body: any[][] = [sh.columns.map((c) => ({ text: c.label, bold: true, color: '#FFFFFF', fillColor: '#1E3A8A' }))];
      for (const r of sh.rows) body.push(r.map((v, i) => {
        const t = sh.columns[i]?.type;
        return t === 'num' ? { text: fmtNum(v as number), alignment: 'right' } : t === 'date' ? fmtDate(v as string) : String(v ?? '');
      }));
      content.push({ table: { headerRows: 1, widths: sh.columns.map(() => '*'), body }, layout: 'lightHorizontalLines', fontSize: sh.columns.length > 12 ? 5.5 : 6.5 } as Content);
    }
    const doc: TDocumentDefinitions = {
      pageSize: widest > 14 ? 'A3' : 'A4', pageOrientation: 'landscape', pageMargins: [24, 24, 24, 32],
      defaultStyle: { font: 'Helvetica', fontSize: 7 },
      info: { title: `Production Tracking — ${title}`, creator: 'NexusCore' },
      content,
      footer: (current, total) => ({ columns: [
        { text: `Production Tracking · ${title}`, fontSize: 7, color: '#9CA3AF' },
        { text: `Page ${current} of ${total}`, alignment: 'right', fontSize: 7, color: '#9CA3AF' },
      ], margin: [24, 10, 24, 0] }),
    };
    const buffer = await new Promise<Buffer>((resolve, reject) => {
      const pdf = printer.createPdfKitDocument(doc);
      const chunks: Buffer[] = [];
      pdf.on('data', (c: Buffer) => chunks.push(c));
      pdf.on('end', () => resolve(Buffer.concat(chunks)));
      pdf.on('error', reject);
      pdf.end();
    });
    return { buffer, contentType: 'application/pdf', fileName };
  }

  private async companyName() {
    const ctx = await currentLegacyCompany(this.prisma);
    const c = await this.prisma.company.findUnique({ where: { id: ctx.companyId }, select: { name: true } }).catch(() => null);
    return c?.name ?? 'Company';
  }

  async export(f: TrackingFilters, format: 'xlsx' | 'pdf') {
    const [data, company] = await Promise.all([this.tracking.all(f), this.companyName()]);
    const filters = describeFilters(f);
    const stamp = data.today;
    if (format === 'xlsx') {
      return { buffer: await this.xlsx(data, company, filters), contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', fileName: `production-tracking-${stamp}.xlsx` };
    }
    return { buffer: await this.pdf(data, company, filters), contentType: 'application/pdf', fileName: `production-tracking-${stamp}.pdf` };
  }

  private summary(rows: OrderSnapshot[]) {
    const count = (s: string) => rows.filter((r) => r.status === s).length;
    const disp = (r: OrderSnapshot) => r.stages.find((s) => s.group === 'dispatch')?.completed ?? 0;
    const orderQty = rows.reduce((t, r) => t + r.orderQty, 0);
    const dispatched = rows.reduce((t, r) => t + disp(r), 0);
    return [
      ['Orders', rows.length], ['Completed', count('completed')], ['In Progress', count('in-progress')], ['Pending', count('pending')], ['Delayed', count('delayed')],
      ['Order Quantity (Pcs)', orderQty], ['Dispatched (Pcs)', dispatched], ['Pending Dispatch (Pcs)', Math.max(0, orderQty - dispatched)],
    ] as [string, number][];
  }

  private async xlsx(data: Awaited<ReturnType<ProductionTrackingService['all']>>, company: string, filters: string[]): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'NexusCore';
    const head = (ws: ExcelJS.Worksheet, title: string) => {
      ws.addRow([company]).font = { bold: true, size: 13 };
      ws.addRow([title]).font = { bold: true, size: 12 };
      ws.addRow([`Filters: ${filters.join('; ')}`]).font = { size: 9, color: { argb: 'FF6B7280' } };
      ws.addRow([`Generated ${fmtDate(data.today)}${data.truncated ? ' — first 2,000 orders only; narrow the filters' : ''}`]).font = { size: 9, color: { argb: 'FF6B7280' } };
      ws.addRow([]);
    };
    const headerRow = (row: ExcelJS.Row) => {
      row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      row.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } }; c.alignment = { vertical: 'middle', wrapText: true }; });
    };
    const dateCell = (iso: string | null) => (iso ? new Date(`${iso}T00:00:00Z`) : null);

    // Summary
    const s = wb.addWorksheet('Summary');
    head(s, 'Production Tracking — Summary');
    for (const [k, v] of this.summary(data.rows)) s.addRow([k, v]);
    s.getColumn(1).width = 28; s.getColumn(2).width = 16; s.getColumn(2).numFmt = '#,##0.##';

    // Orders — one row per order; per stage Planned / Completed / %.
    const o = wb.addWorksheet('Orders', { views: [{ state: 'frozen', xSplit: 3, ySplit: 6 }] });
    head(o, 'Multi-Order Progress');
    const base = ['#', 'Order No', 'Customer', 'Style', 'Order Date', 'Order Qty (Pcs)', 'Dispatch Target', 'Status', 'Completion %'];
    headerRow(o.addRow([...base, ...data.columns.flatMap((c) => [`${c.name} Planned${c.unit ? ` (${c.unit})` : ''}`, `${c.name} Completed`, `${c.name} %`])]));
    data.rows.forEach((r, i) => {
      const row = o.addRow([
        i + 1, r.workOrderNo, r.customer.name, [r.style.code, r.style.name].filter(Boolean).join(' — '), dateCell(r.orderDate), r.orderQty,
        dateCell(r.deliveryDate), STATUS_LABEL[r.status], r.completion,
        ...data.columns.flatMap((c) => { const st = r.stages.find((x) => x.key === c.key); return st && st.status !== 'no-data' ? [st.planned, st.completed, st.percent] : [null, null, null]; }),
      ]);
      row.getCell(8).font = { bold: true, color: { argb: `FF${STATUS_COLOR[r.status]}` } };
    });
    o.getColumn(5).numFmt = 'dd mmm yyyy'; o.getColumn(7).numFmt = 'dd mmm yyyy';
    for (let c = 6; c <= base.length + data.columns.length * 3; c++) if (c !== 7 && c !== 8) o.getColumn(c).numFmt = '#,##0.##';
    o.columns.forEach((col, i) => { col.width = i === 0 ? 5 : i < 4 ? 20 : 13; });

    // Stage details — one row per order × stage.
    const d = wb.addWorksheet('Stage Details', { views: [{ state: 'frozen', ySplit: 6 }] });
    head(d, 'Production Breakdown by Stage');
    headerRow(d.addRow(['Order No', 'Customer', 'Stage', 'Unit', 'Planned', 'Completed', 'Remaining', '%', 'Status', 'Planned Start', 'Planned End', 'Actual Start', 'Actual End', 'Delay Days', 'Planned From']));
    for (const r of data.rows) for (const st of r.stages) {
      if (st.status === 'no-data') continue;
      const row = d.addRow([r.workOrderNo, r.customer.name, st.name, st.unit, st.planned, st.completed, st.remaining, st.percent, STATUS_LABEL[st.status],
        dateCell(st.plan?.start ?? null), dateCell(st.plan?.end ?? null), dateCell(st.actualStart), dateCell(st.actualEnd), st.delayDays, st.plannedSource]);
      row.getCell(9).font = { color: { argb: `FF${STATUS_COLOR[st.status]}` } };
    }
    [10, 11, 12, 13].forEach((c) => (d.getColumn(c).numFmt = 'dd mmm yyyy'));
    [5, 6, 7, 8].forEach((c) => (d.getColumn(c).numFmt = '#,##0.##'));
    d.columns.forEach((col, i) => { col.width = i < 3 ? 22 : 13; });

    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  private async pdf(data: Awaited<ReturnType<ProductionTrackingService['all']>>, company: string, filters: string[]): Promise<Buffer> {
    const cols = data.columns;
    const wide = cols.length > 9;
    const summary = this.summary(data.rows);
    const content: Content[] = [
      { columns: [
        { stack: [{ text: company, fontSize: 13, bold: true }, { text: 'Production Tracking — Multi-Order Progress', fontSize: 11, bold: true, color: '#1E3A8A', margin: [0, 2, 0, 0] }] },
        { stack: [{ text: `Generated ${fmtDate(data.today)}`, alignment: 'right', color: '#6B7280' }, { text: filters.join('; '), alignment: 'right', color: '#6B7280' }] },
      ] },
      { margin: [0, 8, 0, 8], table: { widths: summary.map(() => '*'), body: [
        summary.map(([k]) => ({ text: k, bold: true, fontSize: 6.5, color: '#374151' })),
        summary.map(([, v]) => ({ text: fmtNum(v), fontSize: 10, bold: true })),
      ] }, layout: 'lightHorizontalLines' },
    ];
    if (data.truncated) content.push({ text: 'Only the first 2,000 orders are included — narrow the filters.', color: '#B91C1C', margin: [0, 0, 0, 6] });
    const header = ['#', 'Order No', 'Customer', 'Style', 'Order Date', 'Qty (Pcs)', 'Dispatch Target', 'Status', ...cols.map((c) => c.name)];
    const body: any[][] = [header.map((h) => ({ text: h, bold: true, color: '#FFFFFF', fillColor: '#1E3A8A' }))];
    data.rows.forEach((r, i) => body.push([
      String(i + 1), r.workOrderNo ?? '', r.customer.name ?? '', r.style.code ?? r.style.name ?? '', fmtDate(r.orderDate), { text: fmtNum(r.orderQty), alignment: 'right' },
      fmtDate(r.deliveryDate), { text: STATUS_LABEL[r.status], color: `#${STATUS_COLOR[r.status]}`, bold: true },
      ...cols.map((c) => { const st = r.stages.find((x) => x.key === c.key); return { text: stageCell(st), color: st ? `#${STATUS_COLOR[st.status]}` : '#9CA3AF' }; }),
    ]));
    if (data.rows.length) {
      content.push({ table: { headerRows: 1, widths: header.map((_, i) => (i === 0 ? 14 : i < 4 ? 'auto' : '*')), body }, layout: 'lightHorizontalLines', fontSize: wide ? 5.5 : 6.5 } as Content);
    } else {
      content.push({ text: 'No orders match these filters.', color: '#6B7280' });
    }
    const doc: TDocumentDefinitions = {
      pageSize: wide ? 'A3' : 'A4', pageOrientation: 'landscape', pageMargins: [24, 24, 24, 32],
      defaultStyle: { font: 'Helvetica', fontSize: 7 },
      info: { title: 'Production Tracking — Multi-Order Progress', creator: 'NexusCore' },
      content,
      footer: (current, total) => ({
        columns: [
          { text: `Production Tracking · ${filters.join('; ')}`, fontSize: 7, color: '#9CA3AF' },
          { text: `Page ${current} of ${total}`, alignment: 'right', fontSize: 7, color: '#9CA3AF' },
        ],
        margin: [24, 10, 24, 0],
      }),
    };
    return new Promise((resolve, reject) => {
      const pdf = printer.createPdfKitDocument(doc);
      const chunks: Buffer[] = [];
      pdf.on('data', (c: Buffer) => chunks.push(c));
      pdf.on('end', () => resolve(Buffer.concat(chunks)));
      pdf.on('error', reject);
      pdf.end();
    });
  }
}
