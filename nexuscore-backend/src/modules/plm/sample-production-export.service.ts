import { Injectable } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import type { Content, TDocumentDefinitions } from 'pdfmake/interfaces';
import { PrismaService } from '../../prisma/prisma.service';
import { SampleProductionService, SAMPLE_TNA_MAX, type RegisterQuery } from './sample-production.service';
import { buildTnaSheetXlsx, type SheetProcessCell } from './tna-sheet-xlsx';
import { SAMPLE_OVERALL_LABEL, processKeys, sampleOverall, sampleProcessText, sampleProcessTone, sampleSheetColumns } from './sample-tna.calc';

// Sample Production Tracking exports — Excel and PDF of the Sample Tracking Dashboard for the SAME filters the
// screen applies (every matching sample, not just the visible page; or the ticked samples / one sample). The
// workbook holds the summary, the samples, every process with its quantities in its own unit, and each sample's
// daily entries, handovers, inspections and audit trail. Nothing here calculates: every figure is the register's
// or the process summary's own (sample-production.calc.ts). Production Tracking (legacy ERP) is not involved.

// eslint-disable-next-line @typescript-eslint/no-var-requires
const PdfPrinter = require('pdfmake');
const printer = new PdfPrinter({
  Helvetica: { normal: 'Helvetica', bold: 'Helvetica-Bold', italics: 'Helvetica-Oblique', bolditalics: 'Helvetica-BoldOblique' },
});

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const iso = (d: Date | string | null | undefined) => (d == null ? null : typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10));
export const fmtDate = (d: Date | string | null | undefined) => {
  const v = iso(d);
  if (!v) return '';
  const [y, m, day] = v.split('-');
  return y && m && day ? `${day} ${MONTHS[Number(m) - 1]} ${y}` : v;
};
const num = (v: unknown) => (v == null || v === '' ? null : Number(v));
/** A timestamp in the server's local time (the company's clock), 'YYYY-MM-DD HH:mm'. */
const stamp = (d: Date | string) => { const t = new Date(d); const p = (n: number) => String(n).padStart(2, '0'); return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}`; };
/** An audit row's details as readable text (ids left out): "good 2 · unit Kg · before: unit Pcs, plannedQty 10". */
export const auditText = (v: unknown): string => {
  if (v == null || typeof v !== 'object') return v == null ? '' : String(v);
  if (Array.isArray(v)) return v.map(auditText).join(', ');
  return Object.entries(v as Record<string, unknown>).filter(([k, x]) => !/id$/i.test(k) && x != null && x !== '')
    .map(([k, x]) => (typeof x === 'object' ? `${k}: ${auditText(x)}` : `${k} ${x}`)).join(' · ');
};
const fmtNum = (n: unknown) => (n == null || n === '' ? '' : Number(n).toLocaleString('en-US', { maximumFractionDigits: 3 }));

export const FLOW_STATUS: Record<string, string> = { 'not-started': 'Not started', 'in-production': 'In production', completed: 'Completed', blocked: 'Blocked' };
const PROC_STATE: Record<string, string> = { planned: 'Planned', 'in-progress': 'In progress', completed: 'Completed', blocked: 'Blocked' };
const STATUS_COLOR: Record<string, string> = {
  completed: '15803D', 'in-production': '1D4ED8', 'in-progress': '1D4ED8', blocked: 'B91C1C', 'not-started': '6B7280', planned: '6B7280',
};
const REG_STATUS: Record<string, string> = { ...FLOW_STATUS, delayed: 'Delayed', 'awaiting-receipt': 'Awaiting receipt' };

const date = (iso: string | null | undefined) => (iso ? new Date(`${iso.slice(0, 10)}T00:00:00Z`) : null);
type ColType = 'text' | 'num' | 'date';
interface Col { label: string; type?: ColType; width?: number }
interface Sheet { name: string; title: string; columns: Col[]; rows: unknown[][]; statusCol?: number; freeze?: number }

@Injectable()
export class SampleProductionExportService {
  constructor(private readonly prisma: PrismaService, private readonly sp: SampleProductionService) {}

  async export(user: { id: string; companyId: string }, q: RegisterQuery, format: 'xlsx' | 'pdf') {
    const [data, company] = await Promise.all([this.sp.exportData(user as any, q), this.companyName(user.companyId)]);
    const { reg } = data;
    const rows = reg.rows as any[];
    const one = rows.length === 1 && !!q.flowIds && !String(q.flowIds).includes(',');
    const filters = this.describe(q, reg);
    const today = reg.today ?? new Date().toISOString().slice(0, 10);
    const meta = `Generated ${fmtDate(today)}${reg.truncated ? ' — first 5,000 samples only; narrow the filters' : ''}`;
    const title = one ? `Sample ${rows[0].sampleNumber}${rows[0].colorway ? ` — ${rows[0].colorway}` : ''}` : 'Sample Tracking Dashboard';
    const base = one ? `sample-${String(rows[0].sampleNumber).replace(/[^\w.-]+/g, '_')}` : 'sample-tracking';
    const sheets = this.sheets(data);
    const summary = this.summary(reg);
    if (format === 'xlsx') {
      return { buffer: await this.xlsx(company, title, filters, meta, summary, sheets), contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', fileName: `${base}-${today}.xlsx` };
    }
    return { buffer: await this.pdf(company, title, filters, meta, summary, sheets), contentType: 'application/pdf', fileName: `${base}-${today}.pdf` };
  }

  /** TNA Sheet (Excel): the samples under the register's filters in the "TNA SHEET MERCH" layout (plm/tna-sheet-xlsx.ts,
   *  shared with Production TNA) — one row per sample, a column group per process — plus every process's details. */
  async tnaSheet(user: { id: string; companyId: string }, q: RegisterQuery) {
    const [data, company] = await Promise.all([this.sp.tna(user as any, q), this.companyName(user.companyId)]);
    const reg = { truncated: data.truncated };
    const filters = this.describe(q, reg).join('; ') || 'All samples';
    const cols = sampleSheetColumns(data.samples);
    const overall = data.samples.map((x) => sampleOverall(x.processes));
    const count = (t: string) => overall.filter((o) => o === t).length;
    const dayNo = (iso: string) => Math.round(Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) / 86_400_000);
    const details = data.samples.flatMap((x) => x.processes.map((p) => ({ x, p })));
    const buffer = await buildTnaSheetXlsx({
      company, sheetName: 'Sample TNA Sheet', title: 'Sample TNA Sheet', filters, today: data.today,
      truncatedNote: data.truncated ? `Only the first ${SAMPLE_TNA_MAX} samples are included — narrow the filters.` : null,
      totals: [
        ['TOTAL SAMPLES:', data.samples.length], ['TOTAL QTY:', data.samples.reduce((n, x) => n + (Number(x.sampleQuantity) || 0), 0)], ['COMPLETED:', count('ready')],
        ['IN PRODUCTION:', count('in-progress')], ['OVERDUE:', count('overdue')], ['BLOCKED:', count('on-hold')],
      ],
      head: [
        { title: '#', width: 4 }, { title: 'Sample No.', width: 16 }, { title: 'Colorway', width: 14 }, { title: 'Customer', width: 18 }, { title: 'Style', width: 14 },
        { title: 'Sample Type', width: 16 }, { title: 'Qty', kind: 'qty', width: 8 }, { title: 'Start', kind: 'date', width: 11 }, { title: 'Delivery', kind: 'date', width: 11 }, { title: 'Ver.', width: 5 },
      ],
      frozen: 3,
      overallTitle: 'Sample Status',
      columns: cols,
      rows: data.samples.map((x, i) => {
        const keys = processKeys(x.processes);
        const cells = new Map<string, SheetProcessCell>();
        x.processes.forEach((p, k) => cells.set(keys[k], {
          plannedStart: p.plannedStart, plannedEnd: p.plannedEnd, actualStart: p.actualStart, actualEnd: p.actualEnd,
          text: sampleProcessText(p), tone: sampleProcessTone(p), note: p.closeReason ? `Closed short: ${p.closeReason}` : null,
        }));
        const delays = x.processes.map((p) => p.delayDays);
        return {
          values: [i + 1, x.sampleNumber, x.colorway, x.customer, x.style, x.sampleType, x.sampleQuantity, date(x.startDate), date(x.deliveryDate), `V${x.version}`],
          cells, overall: { text: SAMPLE_OVERALL_LABEL[overall[i]], tone: overall[i] },
          devDays: delays.length ? Math.max(...delays) : null, daysToDelivery: x.deliveryDate ? dayNo(x.deliveryDate) - dayNo(data.today) : null, remarks: null,
        };
      }),
      details: {
        headers: ['Sample No.', 'Customer', 'Process', 'Department', 'Previous Order No.', 'Planned Start', 'Planned End', 'Actual Start', 'Actual End',
          'Planned Dur. (wd)', 'Actual Dur. (wd)', 'Delay (days)', 'Completion %', 'Good Qty', 'Planned Qty', 'Unit', 'Status', 'QC', 'Close Reason'],
        rows: details.map(({ x, p }) => [
          x.sampleNumber, x.customer, `${p.itemNo}. ${p.processCode ? `${p.processCode} ` : ''}${p.name}`, p.department, p.previousItemNo,
          p.plannedStart, p.plannedEnd, p.actualStart, p.actualEnd, p.plannedDuration, p.actualDuration, p.delayDays || null, p.completion,
          p.good, p.plannedQty, p.unitCode, sampleProcessText(p), p.latestInspection ? (p.latestInspection === 'pass' ? 'Pass' : 'Fail') : p.inspectionRequired ? 'Required' : '', p.closeReason,
        ]),
        statusColumn: 17, tones: details.map(({ p }) => sampleProcessTone(p)), dateColumns: [6, 7, 8, 9], numberColumns: [13, 14, 15],
        widths: [16, 20, 26, 18, 10, 12, 12, 12, 12, 11, 11, 11, 12, 11, 11, 8, 24, 10, 28],
      },
    });
    return { buffer, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', fileName: `sample-tna-sheet-${data.today}.xlsx` };
  }

  private async companyName(companyId: string) {
    const c = await this.prisma.company.findUnique({ where: { id: companyId }, select: { name: true } }).catch(() => null);
    return c?.name ?? 'Company';
  }

  /** The applied filters as readable text (the export header). */
  private describe(q: RegisterQuery, reg: any): string[] {
    const out: string[] = [];
    if (q.flowIds) { const n = String(q.flowIds).split(',').filter(Boolean).length; out.push(n === 1 ? 'One sample' : `${n} selected samples`); }
    if (q.sampleTypeId) out.push(`Sample Type ${(reg.typeCounts ?? []).find((t: any) => t.id === q.sampleTypeId)?.name ?? q.sampleTypeId}`);
    if (q.status) out.push(`Status ${REG_STATUS[q.status] ?? q.status}`);
    if (q.search) out.push(`Search "${q.search}"`);
    if (q.from || q.to) out.push(`Start Date ${fmtDate(q.from) || '…'} – ${fmtDate(q.to) || '…'}`);
    return out.length ? out : ['All active samples'];
  }

  private summary(reg: any): [string, string | number][] {
    const k = reg.kpis;
    const qty = (reg.rows as any[]).reduce((t, r) => t + (Number(r.sampleQuantity) || 0), 0);
    const avg = reg.rows.length ? Math.round((reg.rows as any[]).reduce((t, r) => t + (Number(r.progress) || 0), 0) / reg.rows.length) : 0;
    const out: [string, string | number][] = [
      ['Samples', reg.total], ['In production', k.inProduction], ['Completed', k.completed], ['Blocked (QC failed)', k.blocked], ['Not started', k.notStarted],
      ['Delayed', k.delayed], ['Awaiting receipt', k.awaitingReceipt], ['Sample quantity (Pcs)', qty], ['Average progress %', avg],
    ];
    for (const t of reg.typeCounts ?? []) out.push([`Sample Type — ${t.name}`, t.count]);
    for (const c of reg.charts?.customers ?? []) out.push([`Customer — ${c.name}`, c.count]);
    return out;
  }

  private sheets(data: Awaited<ReturnType<SampleProductionService['exportData']>>): Sheet[] {
    const n: ColType = 'num', d: ColType = 'date';
    const rows = data.reg.rows as any[];
    const byId = new Map(rows.map((r) => [r.flowId, r] as const));
    const sid = (flowId: string) => byId.get(flowId)?.sampleNumber ?? '';
    const cw = (flowId: string) => byId.get(flowId)?.colorway ?? '';
    return [
      {
        name: 'Samples', title: 'Samples', statusCol: 12, freeze: 3,
        columns: [{ label: '#', type: n, width: 5 }, { label: 'Sample ID', width: 16 }, { label: 'Colorway', width: 20 }, { label: 'Title', width: 22 }, { label: 'Sample Type', width: 18 },
          { label: 'Style', width: 14 }, { label: 'Customer', width: 22 }, { label: 'Department', width: 16 }, { label: 'Quantity (Pcs)', type: n }, { label: 'Start Date', type: d },
          { label: 'Delivery Date', type: d }, { label: 'Status' }, { label: 'Delayed (days)', type: n }, { label: 'Awaiting Receipt' }, { label: 'Progress %', type: n },
          { label: 'Processes Done', type: n }, { label: 'Processes', type: n }, { label: 'Current Stage', width: 20 }, { label: 'Current Department', width: 18 },
          { label: 'Flow Version', type: n }, { label: 'Revisions', type: n }, { label: 'Completed On', type: d }],
        rows: rows.map((r, i) => [i + 1, r.sampleNumber, r.colorway, r.title, r.sampleType, r.style, r.customer, r.department, r.sampleQuantity, r.startDate, r.deliveryDate,
          FLOW_STATUS[r.status] ?? r.status, r.delayed ? r.maxDelayDays : null, r.awaitingReceipt ? 'Yes' : '', r.progress, r.counts?.completed, r.counts?.total,
          r.currentProcess, r.currentDepartment, r.version, r.revisions ?? Math.max(0, r.version - 1), r.completedOn ?? null]),
      },
      {
        name: 'Process Details', title: 'Production Breakdown by Process', statusCol: 18, freeze: 4,
        columns: [{ label: 'Sample ID', width: 16 }, { label: 'Colorway', width: 18 }, { label: 'Item', type: n, width: 6 }, { label: 'Process', width: 20 }, { label: 'After Item', type: n, width: 8 },
          { label: 'Department', width: 16 }, { label: 'Unit', width: 8 }, { label: 'Planned', type: n }, { label: 'Received', type: n }, { label: 'In Transit', type: n },
          { label: 'Available', type: n }, { label: 'Input', type: n }, { label: 'Good', type: n }, { label: 'Rejected', type: n }, { label: 'Rework', type: n },
          { label: 'Handed Over', type: n }, { label: 'Pending', type: n }, { label: 'Status' }, { label: 'Progress %', type: n }, { label: 'QC' },
          { label: 'Planned Start', type: d }, { label: 'Planned End', type: d }, { label: 'Actual Start', type: d }, { label: 'Actual End', type: d }, { label: 'Delay Days', type: n },
          { label: 'Closed Short Reason', width: 24 }],
        rows: data.processes.map(({ sample, task: t, sum: s }: any) => [sample.sampleNumber, sample.colorway, t.itemNo, t.processName ?? t.explanation ?? `Item ${t.itemNo}`, t.previousItemNo,
          t.departmentName, t.unitCode, t.plannedQty, s.isFirst ? null : s.received, s.awaitingReceipt || null, s.available, s.input, s.good, s.rejected, s.rework, s.handedOver, s.pending,
          PROC_STATE[s.state] ?? s.state, Math.round((s.progress ?? 0) * 100),
          s.latestInspection === 'pass' ? 'Passed' : s.latestInspection === 'fail' ? 'Failed' : t.inspectionRequired ? 'Required' : '',
          t.plannedStart, t.plannedEnd, t.actualStart, t.actualEnd, s.delayed ? s.delayDays : null, t.closeReason]),
      },
      {
        name: 'Daily Entries', title: 'Daily Production Entries', freeze: 2,
        columns: [{ label: 'Sample ID', width: 16 }, { label: 'Colorway', width: 18 }, { label: 'Date', type: d }, { label: 'Item', type: n, width: 6 }, { label: 'Process', width: 20 }, { label: 'Shift' },
          { label: 'Input', type: n }, { label: 'Good', type: n }, { label: 'Rejected', type: n }, { label: 'Rework', type: n }, { label: 'Unit', width: 8 }, { label: 'Team' },
          { label: 'Employee', width: 18 }, { label: 'Machine' }, { label: 'Entered By', width: 16 }, { label: 'Entered At', width: 18 }, { label: 'Remarks', width: 24 }, { label: 'Correction', width: 28 }],
        rows: data.entries.map((e: any) => [sid(e.flowId), cw(e.flowId), iso(e.entryDate), e.itemNo, e.process, e.shift, num(e.inputQty), num(e.goodQty), num(e.rejectedQty), num(e.reworkQty),
          e.unitCode, e.team, e.employeeName, e.machine, e.byName, stamp(e.createdAt), e.remarks,
          e.reversalOf ? `Reverses an entry: ${e.reason ?? ''}` : data.entries.some((x: any) => x.reversalOf === e.id) ? 'Reversed' : '']),
      },
      {
        name: 'Handovers', title: 'Handovers', freeze: 2,
        columns: [{ label: 'Sample ID', width: 16 }, { label: 'Colorway', width: 18 }, { label: 'Issued On', type: d }, { label: 'From', width: 20 }, { label: 'To', width: 20 }, { label: 'Qty', type: n },
          { label: 'Unit', width: 8 }, { label: 'Status' }, { label: 'Issued By', width: 16 }, { label: 'Received On', type: d }, { label: 'Received Qty', type: n }, { label: 'Accepted', type: n },
          { label: 'Rejected', type: n }, { label: 'Receiver Unit', width: 10 }, { label: 'Received By', width: 16 }, { label: 'Remarks', width: 24 }],
        rows: data.handovers.map((h: any) => [sid(h.flowId), cw(h.flowId), iso(h.issuedOn), h.fromProcess, h.toProcess, num(h.qty), h.fromUnitCode,
          h.status === 'issued' ? 'Issued (awaiting receipt)' : h.status === 'received' ? 'Received' : 'Cancelled', h.issuedByName, iso(h.receivedOn), num(h.receivedQty),
          num(h.acceptedQty), num(h.rejectedQty), h.toUnitCode, h.receivedByName, [h.remarks, h.receiveRemarks].filter(Boolean).join(' · ')]),
      },
      {
        name: 'Inspections', title: 'Inspections (QC)', freeze: 2,
        columns: [{ label: 'Sample ID', width: 16 }, { label: 'Colorway', width: 18 }, { label: 'Date', type: d }, { label: 'Item', type: n, width: 6 }, { label: 'Process', width: 20 }, { label: 'Result' },
          { label: 'Inspector', width: 18 }, { label: 'Defect Category', width: 18 }, { label: 'Defect Description', width: 26 }, { label: 'Accepted', type: n }, { label: 'Rejected', type: n },
          { label: 'Rework Required' }, { label: 'Checklist', width: 34 }, { label: 'Recorded By', width: 16 }, { label: 'Remarks', width: 24 }],
        rows: data.inspections.map((i: any) => [sid(i.flowId), cw(i.flowId), iso(i.inspectedOn), i.itemNo, i.process, i.result === 'pass' ? 'Pass' : 'Fail', i.inspectorName,
          i.defectCategory, i.defectDescription, num(i.acceptedQty), num(i.rejectedQty), i.reworkRequired ? 'Yes' : '',
          Array.isArray(i.checklist) ? i.checklist.map((c: any) => `${c.ok ? '✓' : '✗'} ${c.item}`).join(', ') : '', i.byName, i.remarks]),
      },
      {
        name: 'Audit Trail', title: 'Audit Trail', freeze: 2,
        columns: [{ label: 'Sample ID', width: 16 }, { label: 'Colorway', width: 18 }, { label: 'When', width: 18 }, { label: 'Who', width: 16 }, { label: 'Action', width: 16 },
          { label: 'Process', width: 20 }, { label: 'Details', width: 60 }],
        rows: data.audit.map((a: any) => [sid(a.flowId), cw(a.flowId), stamp(a.at), a.actorName, a.action, a.taskId ? a.process : '',
          auditText(a.details)]),
      },
    ];
  }

  private async xlsx(company: string, title: string, filters: string[], meta: string, summary: [string, string | number][], sheets: Sheet[]) {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'NexusCore';
    const head = (ws: ExcelJS.Worksheet, t: string) => {
      ws.addRow([company]).font = { bold: true, size: 13 };
      ws.addRow([`${title} — ${t}`]).font = { bold: true, size: 12 };
      ws.addRow([`Filters: ${filters.join('; ')}`]).font = { size: 9, color: { argb: 'FF6B7280' } };
      ws.addRow([meta]).font = { size: 9, color: { argb: 'FF6B7280' } };
      ws.addRow([]);
    };
    const headerRow = (row: ExcelJS.Row) => {
      row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      row.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } }; c.alignment = { vertical: 'middle', wrapText: true }; });
    };

    const s = wb.addWorksheet('Summary');
    head(s, 'Summary');
    headerRow(s.addRow(['Measure', 'Value']));
    for (const [k, v] of summary) s.addRow([k, v]);
    s.getColumn(1).width = 36; s.getColumn(2).width = 14; s.getColumn(2).numFmt = '#,##0.##';

    for (const sh of sheets) {
      const ws = wb.addWorksheet(sh.name.slice(0, 31), { views: [{ state: 'frozen', xSplit: sh.freeze ?? 0, ySplit: 6 }] });
      head(ws, sh.title);
      headerRow(ws.addRow(sh.columns.map((c) => c.label)));
      if (!sh.rows.length) ws.addRow(['Nothing recorded for these samples.']).font = { italic: true, color: { argb: 'FF6B7280' } };
      for (const r of sh.rows) {
        const row = ws.addRow(r.map((v, i) => (sh.columns[i]?.type === 'date' && typeof v === 'string' && v ? new Date(`${v.slice(0, 10)}T00:00:00Z`) : v ?? null)));
        if (sh.statusCol) {
          const key = Object.entries({ ...FLOW_STATUS, ...PROC_STATE }).find(([, label]) => label === r[sh.statusCol! - 1])?.[0];
          if (key && STATUS_COLOR[key]) row.getCell(sh.statusCol).font = { bold: true, color: { argb: `FF${STATUS_COLOR[key]}` } };
        }
      }
      sh.columns.forEach((c, i) => {
        const col = ws.getColumn(i + 1);
        col.width = c.width ?? (c.type === 'num' || c.type === 'date' ? 13 : Math.min(40, Math.max(12, c.label.length + 4)));
        if (c.type === 'num') col.numFmt = '#,##0.###';
        if (c.type === 'date') col.numFmt = 'dd mmm yyyy';
      });
    }
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  private async pdf(company: string, title: string, filters: string[], meta: string, summary: [string, string | number][], sheets: Sheet[]) {
    const widest = Math.max(...sheets.map((s) => s.columns.length));
    const kpis = summary.slice(0, 9);
    const content: Content[] = [
      { columns: [
        { stack: [{ text: company, fontSize: 13, bold: true }, { text: `Sample Production Tracking — ${title}`, fontSize: 11, bold: true, color: '#1E3A8A', margin: [0, 2, 0, 0] }] },
        { stack: [{ text: meta, alignment: 'right', color: '#6B7280' }, { text: filters.join('; '), alignment: 'right', color: '#6B7280' }] },
      ] },
      { margin: [0, 8, 0, 4], table: { widths: kpis.map(() => '*'), body: [
        kpis.map(([k]) => ({ text: k, bold: true, fontSize: 6.5, color: '#374151' })),
        kpis.map(([, v]) => ({ text: fmtNum(v), fontSize: 10, bold: true })),
      ] }, layout: 'lightHorizontalLines' },
    ];
    const extra = summary.slice(9);
    if (extra.length) content.push({ text: extra.map(([k, v]) => `${k}: ${fmtNum(v)}`).join('   ·   '), color: '#374151', margin: [0, 0, 0, 4] });
    for (const sh of sheets) {
      content.push({ text: sh.title, bold: true, fontSize: 9, margin: [0, 10, 0, 4] });
      if (!sh.rows.length) { content.push({ text: 'Nothing recorded for these samples.', color: '#6B7280' }); continue; }
      const body: any[][] = [sh.columns.map((c) => ({ text: c.label, bold: true, color: '#FFFFFF', fillColor: '#1E3A8A' }))];
      for (const r of sh.rows) body.push(r.map((v, i) => {
        const t = sh.columns[i]?.type;
        if (t === 'num') return { text: fmtNum(v), alignment: 'right' };
        if (t === 'date') return fmtDate(v as string);
        const text = String(v ?? '');
        if (sh.statusCol === i + 1) {
          const key = Object.entries({ ...FLOW_STATUS, ...PROC_STATE }).find(([, label]) => label === text)?.[0];
          return { text, bold: true, color: key && STATUS_COLOR[key] ? `#${STATUS_COLOR[key]}` : undefined };
        }
        return text.length > 160 ? `${text.slice(0, 157)}…` : text;
      }));
      content.push({ table: { headerRows: 1, widths: sh.columns.map(() => '*'), body }, layout: 'lightHorizontalLines', fontSize: sh.columns.length > 16 ? 5 : sh.columns.length > 12 ? 5.5 : 6.5 } as Content);
    }
    const doc: TDocumentDefinitions = {
      pageSize: widest > 14 ? 'A3' : 'A4', pageOrientation: 'landscape', pageMargins: [24, 24, 24, 32],
      defaultStyle: { font: 'Helvetica', fontSize: 7 },
      info: { title: `Sample Production Tracking — ${title}`, creator: 'NexusCore' },
      content,
      footer: (current, total) => ({ columns: [
        { text: `Sample Production Tracking · ${title}`, fontSize: 7, color: '#9CA3AF' },
        { text: `Page ${current} of ${total}`, alignment: 'right', fontSize: 7, color: '#9CA3AF' },
      ], margin: [24, 10, 24, 0] }),
    };
    return new Promise<Buffer>((resolve, reject) => {
      const pdf = printer.createPdfKitDocument(doc);
      const chunks: Buffer[] = [];
      pdf.on('data', (c: Buffer) => chunks.push(c));
      pdf.on('end', () => resolve(Buffer.concat(chunks)));
      pdf.on('error', reject);
      pdf.end();
    });
  }
}
