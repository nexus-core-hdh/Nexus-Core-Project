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

@Injectable()
export class ProductionTrackingExportService {
  constructor(private readonly prisma: PrismaService, private readonly tracking: ProductionTrackingService) {}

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
