import { BadRequestException, Injectable } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import type { Content, TDocumentDefinitions } from 'pdfmake/interfaces';
import { PrismaService } from '../../prisma/prisma.service';
import { CriticalPathChartService, type ChartTask } from './critical-path-chart.service';

// PLM → Critical Path Chart → Style Card Chart — Excel and PDF export (2026-12-11). Exports exactly what the
// screen shows: the rows the screen's filters left (in the screen's sort order, sent as `flowIds`) and its
// process columns (`processKeys`). READ-ONLY: every figure is the chart's own (CriticalPathChartService — the
// saved Sampling Flows); only the schedule variance is worked out here, by the screen's own rule
// (lib/plm/critical-path-chart.ts taskTiming): a finished task = Actual End − Planned End; an unfinished task
// is overdue only when today is after its Planned End.

// eslint-disable-next-line @typescript-eslint/no-var-requires
const PdfPrinter = require('pdfmake');
const printer = new PdfPrinter({
  Helvetica: { normal: 'Helvetica', bold: 'Helvetica-Bold', italics: 'Helvetica-Oblique', bolditalics: 'Helvetica-BoldOblique' },
});

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const fmtDay = (v: string | null | undefined) => {
  if (!v) return '';
  const [y, m, d] = v.slice(0, 10).split('-');
  return y && m && d ? `${d} ${MONTHS[Number(m) - 1]} ${y}` : v;
};
const dayNo = (v: string | null | undefined) => (v && DAY.test(v.slice(0, 10)) ? Date.parse(`${v.slice(0, 10)}T00:00:00Z`) / 86400000 : null);
/** The PDF's standard Helvetica has no arrow / minus sign (WinAnsi only): plain ASCII for those. */
const pdfSafe = (t: string) => t.replace(/→/g, '->').replace(/−/g, '-');
const plural = (n: number) => `${n} day${n === 1 ? '' : 's'}`;

export const STATUS_LABEL: Record<string, string> = { planned: 'Planned', started: 'Started', completed: 'Completed', cancelled: 'Cancelled' };
const STAGE_LABEL: Record<string, string> = { planned: 'Planned', started: 'Started', completed: 'Completed' };
const STATUS_FILL: Record<string, string> = { planned: 'F1F5F9', started: 'E0F2FE', completed: 'D1FAE5' };
const TIMING_COLOR: Record<string, string> = { overdue: 'BE123C', late: 'B45309', early: '047857', 'on-time': '047857' };

export type Timing = { kind: 'late' | 'early' | 'on-time' | 'overdue'; days: number; label: string; detail: string } | null;

/** The screen's taskTiming rule (see the header). */
export function taskTiming(t: Pick<ChartTask, 'status' | 'plannedEnd' | 'actualEnd'>, today: string): Timing {
  const pe = dayNo(t.plannedEnd);
  if (t.status === 'completed') {
    const ae = dayNo(t.actualEnd);
    if (pe == null || ae == null) return null;
    const d = ae - pe;
    if (d > 0) return { kind: 'late', days: d, label: `+${d} d late`, detail: `Finished ${plural(d)} after the planned end` };
    if (d < 0) return { kind: 'early', days: -d, label: `−${-d} d early`, detail: `Finished ${plural(-d)} before the planned end` };
    return { kind: 'on-time', days: 0, label: 'On time', detail: 'Finished on the planned end' };
  }
  const td = dayNo(today);
  const d = pe != null && td != null ? td - pe : null;
  return d != null && d > 0 ? { kind: 'overdue', days: d, label: `+${d} d overdue`, detail: `Not finished; ${plural(d)} past the planned end` } : null;
}

export interface ChartExportBody { format?: string; flowIds?: unknown; processKeys?: unknown; today?: unknown; filters?: unknown }

type ColType = 'text' | 'num' | 'date';
interface Col { label: string; type?: ColType; width?: number }
interface Sheet { name: string; title: string; columns: Col[]; rows: unknown[][]; freeze?: number; fills?: (string | null)[][]; colors?: (string | null)[][] }

const strList = (v: unknown, max: number, what: string): string[] | null => {
  if (v == null) return null;
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new BadRequestException(`${what} must be a list of ids`);
  if (v.length > max) throw new BadRequestException(`${what}: at most ${max}`);
  return v as string[];
};

@Injectable()
export class CriticalPathChartExportService {
  constructor(private readonly prisma: PrismaService, private readonly chart: CriticalPathChartService) {}

  async export(user: { id: string; companyId: string }, body: ChartExportBody) {
    const format = (body.format ?? 'xlsx') as string;
    if (format !== 'xlsx' && format !== 'pdf') throw new BadRequestException('format must be xlsx or pdf');
    const flowIds = strList(body.flowIds, 5000, 'flowIds');
    const processKeys = strList(body.processKeys, 2000, 'processKeys');
    const filters = Array.isArray(body.filters) ? body.filters.filter((x): x is string => typeof x === 'string' && !!x.trim()).slice(0, 20).map((x) => x.slice(0, 200)) : [];
    // "Today" is the user's calendar day (the screen's), so the overdue figures match what they see.
    const today = typeof body.today === 'string' && DAY.test(body.today) && dayNo(body.today) != null ? body.today : new Date().toISOString().slice(0, 10);

    const [data, company] = await Promise.all([this.chart.chart(user), this.companyName(user.companyId)]);
    // Rows: the screen's (ids it sent, in its order; ids of another company / no longer active simply aren't found).
    const byId = new Map<string, any>((data.rows as any[]).map((r) => [r.flowId, r] as [string, any]));
    const rows: any[] = flowIds ? flowIds.map((id) => byId.get(id)).filter(Boolean) : data.rows;
    const known = new Set(processKeys ?? []);
    const processes = processKeys ? (data.processes as any[]).filter((p) => known.has(p.key)) : data.processes;

    const meta = `Generated ${fmtDay(today)} · ${rows.length} style${rows.length === 1 ? '' : 's'} · ${processes.length} process${processes.length === 1 ? '' : 'es'}${data.truncated ? ' · first 1,000 active sampling flows only' : ''}`;
    const filterText = filters.length ? filters : ['All active sampling flows'];
    const model = this.model(rows, processes, today);
    const base = `critical-path-chart-${today}`;
    if (format === 'xlsx') {
      return { buffer: await this.xlsx(company, filterText, meta, model), contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', fileName: `${base}.xlsx` };
    }
    return { buffer: await this.pdf(company, filterText, meta, model), contentType: 'application/pdf', fileName: `${base}.pdf` };
  }

  private async companyName(companyId: string) {
    const c = await this.prisma.company.findUnique({ where: { id: companyId }, select: { name: true } }).catch(() => null);
    return c?.name ?? 'Company';
  }

  /** Everything the workbook and the PDF print, built once. */
  model(rows: any[], processes: { key: string; code: string | null; name: string }[], today: string) {
    const n: ColType = 'num', d: ColType = 'date';
    const styleCode = (r: any) => r.styleCard?.styleNumber ?? r.sampleCard.sampleNumber;
    const styleName = (r: any) => r.styleCard?.title ?? r.sampleCard.title;
    const tasksOf = (r: any) => processes.flatMap((p) => (r.cells[p.key] ?? []).map((t: ChartTask) => ({ p, t, timing: taskTiming(t, today) })));
    const all = rows.flatMap((r) => tasksOf(r).map((x) => ({ r, ...x })));

    const count = (pred: (x: (typeof all)[number]) => boolean) => all.filter(pred).length;
    const summary: [string, number][] = [
      ['Styles (sampling flows)', rows.length], ['Processes', processes.length], ['Tasks', all.length],
      ['Planned', count((x) => x.t.status === 'planned')], ['Started', count((x) => x.t.status === 'started')], ['Completed', count((x) => x.t.status === 'completed')],
      ['Overdue', count((x) => x.timing?.kind === 'overdue')], ['Finished late', count((x) => x.timing?.kind === 'late')],
      ['Finished early', count((x) => x.timing?.kind === 'early')], ['Finished on time', count((x) => x.timing?.kind === 'on-time')],
      ['On the critical path', count((x) => x.t.critical)], ['PLM Task requested', count((x) => !!x.t.plmTask)],
      ['Styles completed', rows.filter((r) => r.stage === 'completed').length], ['Styles started', rows.filter((r) => r.stage === 'started').length],
      ['Styles not started', rows.filter((r) => r.stage === 'planned').length],
    ];

    // The chart itself: one cell per style × process, as the screen's chip reads.
    const cellText = (t: ChartTask, timing: Timing) => [
      `${STATUS_LABEL[t.status] ?? t.status}${t.critical ? ' · Critical' : ''}${t.plmTask ? ` · ${t.plmTask.taskNumber}` : ''}`,
      `Plan ${fmtDay(t.plannedStart) || '—'} → ${fmtDay(t.plannedEnd) || '—'}`,
      t.actualStart || t.actualEnd ? `Act ${fmtDay(t.actualStart) || '—'} → ${fmtDay(t.actualEnd) || '—'}` : null,
      timing?.label ?? null,
    ].filter(Boolean).join('\n');
    const chartRows: unknown[][] = [];
    const chartFills: (string | null)[][] = [];
    const chartColors: (string | null)[][] = [];
    const fixed = 6;
    for (const r of rows) {
      const cells = processes.map((p) => (r.cells[p.key] ?? []) as ChartTask[]);
      chartRows.push([styleCode(r), r.colorway?.name ?? '', styleName(r), r.department?.name ?? '', r.startDate, r.deliveryDate,
        ...cells.map((ts) => !ts.length ? null : ts.map((t) => (ts.length > 1 ? `Item ${t.itemNo}: ` : '') + cellText(t, taskTiming(t, today))).join('\n\n'))]);
      chartFills.push([...Array(fixed).fill(null), ...cells.map((ts) => (ts.length ? STATUS_FILL[ts[0].status] ?? null : null))]);
      chartColors.push([...Array(fixed).fill(null), ...cells.map((ts) => {
        const k = ts.map((t) => taskTiming(t, today)?.kind).find((x) => x === 'overdue' || x === 'late');
        return k ? TIMING_COLOR[k] : null;
      })]);
    }
    const chart: Sheet = {
      name: 'Chart', title: 'Style Card Chart', freeze: 2, fills: chartFills, colors: chartColors,
      columns: [{ label: 'Style Code', width: 16 }, { label: 'Colorway', width: 22 }, { label: 'Style Name', width: 24 }, { label: 'Department', width: 18 },
        { label: 'Start Date', type: d }, { label: 'Delivery Date', type: d }, ...processes.map((p) => ({ label: p.name, width: 26 }))],
      rows: chartRows,
    };

    const byProcess: Sheet = {
      name: 'By Process', title: 'By Process', freeze: 1,
      columns: [{ label: 'Process', width: 24 }, { label: 'Code', width: 10 }, { label: 'Styles', type: n }, { label: 'Tasks', type: n }, { label: 'Planned', type: n },
        { label: 'Started', type: n }, { label: 'Completed', type: n }, { label: 'Overdue', type: n }, { label: 'Finished Late', type: n }, { label: 'Finished Early', type: n },
        { label: 'Critical Path', type: n }, { label: 'PLM Task Requested', type: n }, { label: 'Earliest Planned Start', type: d }, { label: 'Latest Planned End', type: d }],
      rows: processes.map((p) => {
        const xs = all.filter((x) => x.p.key === p.key);
        const c = (pred: (x: (typeof xs)[number]) => boolean) => xs.filter(pred).length;
        const starts = xs.map((x) => x.t.plannedStart).filter((v): v is string => !!v).sort();
        const ends = xs.map((x) => x.t.plannedEnd).filter((v): v is string => !!v).sort();
        return [p.name, p.code, new Set(xs.map((x) => x.r.flowId)).size, xs.length, c((x) => x.t.status === 'planned'), c((x) => x.t.status === 'started'),
          c((x) => x.t.status === 'completed'), c((x) => x.timing?.kind === 'overdue'), c((x) => x.timing?.kind === 'late'), c((x) => x.timing?.kind === 'early'),
          c((x) => x.t.critical), c((x) => !!x.t.plmTask), starts[0] ?? null, ends[ends.length - 1] ?? null];
      }),
    };

    const styles: Sheet = {
      name: 'Styles', title: 'Styles', freeze: 2,
      columns: [{ label: '#', type: n, width: 5 }, { label: 'Style Code', width: 16 }, { label: 'Style Name', width: 24 }, { label: 'Colorway', width: 22 },
        { label: 'Sample Card', width: 16 }, { label: 'Sample Title', width: 22 }, { label: 'Sample Types', width: 22 }, { label: 'Department', width: 18 },
        { label: 'Customer Style', width: 16 }, { label: 'Flow Version', type: n }, { label: 'Stage' }, { label: 'Start Date', type: d }, { label: 'Delivery Date', type: d },
        { label: 'Tasks', type: n }, { label: 'Completed', type: n }, { label: 'Progress %', type: n }, { label: 'Overdue', type: n }, { label: 'Finished Late', type: n },
        { label: 'Current Process', width: 22 }, { label: 'Critical Path', width: 40 }, { label: 'Explanation', width: 30 }],
      rows: rows.map((r, i) => {
        const xs = tasksOf(r);
        const done = xs.filter((x) => x.t.status === 'completed').length;
        const current = xs.find((x) => x.t.status === 'started') ?? xs.find((x) => x.t.status === 'planned');
        return [i + 1, styleCode(r), styleName(r), r.colorway?.name ?? '', r.sampleCard.sampleNumber, r.sampleCard.title, (r.sampleTypes ?? []).join(', '),
          r.department?.name ?? '', r.customerStyle ?? '', r.version, STAGE_LABEL[r.stage] ?? r.stage, r.startDate, r.deliveryDate, xs.length, done,
          xs.length ? Math.round((done / xs.length) * 100) : null, xs.filter((x) => x.timing?.kind === 'overdue').length, xs.filter((x) => x.timing?.kind === 'late').length,
          current ? current.p.name : xs.length ? 'All done' : '', xs.filter((x) => x.t.critical).map((x) => x.p.name).join(' → '), r.explanation ?? ''];
      }),
    };

    const details: Sheet = {
      name: 'Task Details', title: 'Task Details', freeze: 2,
      columns: [{ label: 'Style Code', width: 16 }, { label: 'Colorway', width: 20 }, { label: 'Sample Card', width: 14 }, { label: 'Process', width: 22 },
        { label: 'Item', type: n, width: 6 }, { label: 'After Item', type: n, width: 8 }, { label: 'Mandatory' }, { label: 'Duration (d)', type: n },
        { label: 'Planned Start', type: d }, { label: 'Planned End', type: d }, { label: 'Actual Start', type: d }, { label: 'Actual End', type: d },
        { label: 'Status' }, { label: 'Variance', width: 16 }, { label: 'Variance Days', type: n }, { label: 'Critical Path' }, { label: 'PLM Task', width: 16 },
        { label: 'PLM Task Status', width: 14 }, { label: 'Explanation', width: 30 }],
      rows: all.map(({ r, p, t, timing }) => [styleCode(r), r.colorway?.name ?? '', r.sampleCard.sampleNumber, p.name, t.itemNo, t.previousItemNo, t.mandatory ? 'Yes' : '',
        t.duration, t.plannedStart, t.plannedEnd, t.actualStart, t.actualEnd, STATUS_LABEL[t.status] ?? t.status, timing?.label ?? '',
        timing ? (timing.kind === 'early' ? -timing.days : timing.days) : null, t.critical ? 'Yes' : '', t.plmTask?.taskNumber ?? '', t.plmTask?.status ?? '', t.explanation ?? '']),
      colors: all.map(({ timing }) => [...Array(13).fill(null), timing ? TIMING_COLOR[timing.kind] : null]),
    };
    return { summary, sheets: [chart, byProcess, styles, details] };
  }

  private async xlsx(company: string, filters: string[], meta: string, m: ReturnType<CriticalPathChartExportService['model']>) {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'NexusCore';
    const head = (ws: ExcelJS.Worksheet, t: string) => {
      ws.addRow([company]).font = { bold: true, size: 13 };
      ws.addRow([`Critical Path Chart — ${t}`]).font = { bold: true, size: 12 };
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
    for (const [k, v] of m.summary) s.addRow([k, v]);
    s.getColumn(1).width = 30; s.getColumn(2).width = 12;

    for (const sh of m.sheets) {
      const ws = wb.addWorksheet(sh.name.slice(0, 31), { views: [{ state: 'frozen', xSplit: sh.freeze ?? 0, ySplit: 6 }] });
      head(ws, sh.title);
      headerRow(ws.addRow(sh.columns.map((c) => c.label)));
      if (!sh.rows.length) ws.addRow(['Nothing to show for these filters.']).font = { italic: true, color: { argb: 'FF6B7280' } };
      sh.rows.forEach((r, ri) => {
        const row = ws.addRow(r.map((v, i) => (sh.columns[i]?.type === 'date' && typeof v === 'string' && v ? new Date(`${v.slice(0, 10)}T00:00:00Z`) : v ?? null)));
        row.alignment = { vertical: 'top', wrapText: sh.name === 'Chart' };
        r.forEach((_, ci) => {
          const fill = sh.fills?.[ri]?.[ci];
          const color = sh.colors?.[ri]?.[ci];
          if (fill) row.getCell(ci + 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${fill}` } };
          if (color) row.getCell(ci + 1).font = { bold: true, color: { argb: `FF${color}` } };
        });
      });
      sh.columns.forEach((c, i) => {
        const col = ws.getColumn(i + 1);
        col.width = c.width ?? (c.type === 'num' || c.type === 'date' ? 13 : Math.min(40, Math.max(12, c.label.length + 4)));
        if (c.type === 'num') col.numFmt = '#,##0.###';
        if (c.type === 'date') col.numFmt = 'dd mmm yyyy';
      });
    }
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  private async pdf(company: string, filters: string[], meta: string, m: ReturnType<CriticalPathChartExportService['model']>) {
    const kpis = m.summary.slice(0, 12);
    const content: Content[] = [
      { columns: [
        { stack: [{ text: company, fontSize: 13, bold: true }, { text: 'Critical Path Chart — Style Card Chart', fontSize: 11, bold: true, color: '#1E3A8A', margin: [0, 2, 0, 0] }] },
        { stack: [{ text: meta, alignment: 'right', color: '#6B7280' }, { text: pdfSafe(filters.join('; ')), alignment: 'right', color: '#6B7280' }] },
      ] },
      { margin: [0, 8, 0, 4], table: { widths: kpis.map(() => '*'), body: [
        kpis.map(([k]) => ({ text: k, bold: true, fontSize: 6.5, color: '#374151' })),
        kpis.map(([, v]) => ({ text: String(v), fontSize: 10, bold: true })),
      ] }, layout: 'lightHorizontalLines' },
    ];
    for (const sh of m.sheets) {
      content.push({ text: sh.title, bold: true, fontSize: 9, margin: [0, 10, 0, 4], pageBreak: sh.name === 'Chart' ? undefined : 'before' } as Content);
      if (!sh.rows.length) { content.push({ text: 'Nothing to show for these filters.', color: '#6B7280' }); continue; }
      const body: any[][] = [sh.columns.map((c) => ({ text: c.label, bold: true, color: '#FFFFFF', fillColor: '#1E3A8A' }))];
      sh.rows.forEach((r, ri) => body.push(r.map((v, i) => {
        const t = sh.columns[i]?.type;
        const fill = sh.fills?.[ri]?.[i];
        const color = sh.colors?.[ri]?.[i];
        const text = t === 'date' ? fmtDay(v as string) : v == null ? '' : String(v);
        return { text: pdfSafe(text), alignment: t === 'num' ? 'right' : undefined, fillColor: fill ? `#${fill}` : undefined, color: color ? `#${color}` : undefined, bold: !!color };
      })));
      const cols = sh.columns.length;
      content.push({ table: { headerRows: 1, dontBreakRows: true, widths: sh.columns.map(() => '*'), body }, layout: 'lightHorizontalLines', fontSize: cols > 16 ? 5 : cols > 12 ? 5.5 : 6.5 } as Content);
    }
    const widest = Math.max(...m.sheets.map((s) => s.columns.length));
    const doc: TDocumentDefinitions = {
      pageSize: widest > 14 ? 'A3' : 'A4', pageOrientation: 'landscape', pageMargins: [24, 24, 24, 32],
      defaultStyle: { font: 'Helvetica', fontSize: 7 },
      info: { title: 'Critical Path Chart — Style Card Chart', creator: 'NexusCore' },
      content,
      footer: (current, total) => ({ columns: [
        { text: 'Critical Path Chart · Style Card Chart', fontSize: 7, color: '#9CA3AF' },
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
