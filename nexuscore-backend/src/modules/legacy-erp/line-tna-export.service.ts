import { Injectable } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import type { Content, TDocumentDefinitions } from 'pdfmake/interfaces';
import { LineTnaService } from './line-tna.service';

// Line-wise TNA Grand Chart export — exactly the rows the screen shows (same filters, same order):
//   Excel: "Line-wise TNA" (every process with plan, float, critical, order-level actuals) + "Chart" (one column per
//   calendar day, planned bars coloured by status, critical bars outlined).
//   PDF: the same table, landscape, with each row's bar drawn on a day scale.

// eslint-disable-next-line @typescript-eslint/no-var-requires
const PdfPrinter = require('pdfmake');
const printer = new PdfPrinter({
  Helvetica: { normal: 'Helvetica', bold: 'Helvetica-Bold', italics: 'Helvetica-Oblique', bolditalics: 'Helvetica-BoldOblique' },
});

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDay = (v: string | null | undefined) => {
  if (!v) return '';
  const [y, m, d] = v.slice(0, 10).split('-');
  return `${d} ${MONTHS[Number(m) - 1]} ${y}`;
};
const dayNo = (v: string) => Date.parse(`${v}T00:00:00Z`) / 86400000;
const STATUS_LABEL: Record<string, string> = { completed: 'Completed', delayed: 'Delayed', 'in-progress': 'In Progress', due: 'Due', planned: 'Planned' };
const STATUS_ARGB: Record<string, string> = { completed: 'FF22C55E', delayed: 'FFEF4444', 'in-progress': 'FF3B82F6', due: 'FFF59E0B', planned: 'FF94A3B8' };
const STATUS_HEX: Record<string, string> = { completed: '#22C55E', delayed: '#EF4444', 'in-progress': '#3B82F6', due: '#F59E0B', planned: '#94A3B8' };

type GanttQuery = Parameters<LineTnaService['gantt']>[0];

@Injectable()
export class LineTnaExportService {
  constructor(private readonly svc: LineTnaService) {}

  private columns() {
    return [
      { key: 'workOrderNo', header: 'Order', width: 14 }, { key: 'lineCode', header: 'Line', width: 10 }, { key: 'itemNo', header: 'Item', width: 6 },
      { key: 'processName', header: 'Process', width: 22 }, { key: 'deps', header: 'Previous Order No.', width: 16 }, { key: 'plannedQty', header: 'Planned Qty', width: 12 },
      { key: 'unit', header: 'Unit', width: 8 }, { key: 'plannedStart', header: 'Planned Start', width: 13 }, { key: 'plannedEnd', header: 'Planned End', width: 13 },
      { key: 'floatDays', header: 'Float (days)', width: 10 }, { key: 'critical', header: 'Critical', width: 9 }, { key: 'status', header: 'Status', width: 12 },
      { key: 'delayDays', header: 'Delay (days)', width: 10 }, { key: 'department', header: 'Department', width: 16 }, { key: 'supervisor', header: 'Supervisor', width: 16 },
      { key: 'team', header: 'Team', width: 14 },
      { key: 'lineGood', header: 'Line Good', width: 11 }, { key: 'lineRejected', header: 'Line Rejected', width: 11 }, { key: 'lineRework', header: 'Line Rework', width: 11 },
      { key: 'linePercent', header: 'Line %', width: 8 }, { key: 'lineStart', header: 'Line Actual Start', width: 14 }, { key: 'lineLast', header: 'Line Last Entry', width: 14 },
      { key: 'actualStart', header: 'Order Actual Start', width: 14 }, { key: 'actualEnd', header: 'Order Actual End', width: 14 },
    ];
  }

  private rowValues(r: any) {
    return {
      workOrderNo: r.workOrderNo, lineCode: r.lineCode, itemNo: r.itemNo, processName: r.processName,
      deps: (r.deps ?? []).map((d: any) => `${d.itemNo}${d.type !== 'FS' || d.lagDays ? ` ${d.type}${d.lagDays ? (d.lagDays > 0 ? `+${d.lagDays}` : d.lagDays) : ''}` : ''}`).join(', '),
      plannedQty: r.plannedQty, unit: r.unitCode ?? (r.plannedQty != null ? 'Pcs' : ''), plannedStart: r.plannedStart, plannedEnd: r.plannedEnd,
      floatDays: r.floatDays, critical: r.critical ? 'Yes' : '', status: STATUS_LABEL[r.status] ?? r.status, delayDays: r.delayDays || '',
      department: r.departmentName ?? '', supervisor: r.supervisorName ?? '', team: r.teamName ?? '',
      lineGood: r.lineActual?.entries ? r.lineActual.good : '', lineRejected: r.lineActual?.entries ? r.lineActual.rejected : '', lineRework: r.lineActual?.entries ? r.lineActual.rework : '',
      linePercent: r.lineActual?.percent ?? '', lineStart: r.lineActual?.start ?? '', lineLast: r.lineActual?.last ?? '',
      actualStart: r.orderActual?.start ?? '', actualEnd: r.orderActual?.end ?? '',
    };
  }

  async xlsx(q: GanttQuery): Promise<Buffer> {
    const g = await this.svc.gantt(q);
    const wb = new ExcelJS.Workbook();
    wb.creator = 'NexusCore';
    const ws = wb.addWorksheet('Line-wise TNA', { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = this.columns();
    ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
    for (const r of g.rows) {
      const v = this.rowValues(r);
      const row = ws.addRow({ ...v, plannedStart: v.plannedStart ? new Date(`${v.plannedStart}T00:00:00Z`) : '', plannedEnd: v.plannedEnd ? new Date(`${v.plannedEnd}T00:00:00Z`) : '' });
      row.getCell('plannedStart').numFmt = 'dd mmm yyyy';
      row.getCell('plannedEnd').numFmt = 'dd mmm yyyy';
      if (r.critical) row.getCell('critical').font = { bold: true, color: { argb: 'FFDC2626' } };
      row.getCell('status').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STATUS_ARGB[r.status] ?? 'FFE5E7EB' } };
    }
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columns.length } };

    const chart = wb.addWorksheet('Chart', { views: [{ state: 'frozen', xSplit: 4, ySplit: 2 }] });
    if (g.range) {
      const d0 = dayNo(g.range.from);
      const days = Math.min(400, dayNo(g.range.to) - d0 + 1);
      chart.getRow(1).getCell(1).value = 'Order'; chart.getRow(1).getCell(2).value = 'Line'; chart.getRow(1).getCell(3).value = 'Item'; chart.getRow(1).getCell(4).value = 'Process';
      chart.getRow(1).font = { bold: true };
      chart.getColumn(1).width = 14; chart.getColumn(2).width = 9; chart.getColumn(3).width = 5; chart.getColumn(4).width = 22;
      for (let i = 0; i < days; i++) {
        const iso = new Date((d0 + i) * 86400000).toISOString().slice(0, 10);
        const c = chart.getColumn(5 + i); c.width = 3.2;
        chart.getRow(1).getCell(5 + i).value = iso.slice(8, 10) === '01' || i === 0 ? fmtDay(iso).slice(3) : '';
        chart.getRow(2).getCell(5 + i).value = Number(iso.slice(8, 10));
        chart.getRow(2).getCell(5 + i).alignment = { horizontal: 'center' };
        if (iso === g.today) chart.getRow(2).getCell(5 + i).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFECACA' } };
      }
      g.rows.forEach((r, idx) => {
        const row = chart.getRow(3 + idx);
        row.getCell(1).value = r.workOrderNo; row.getCell(2).value = r.lineCode; row.getCell(3).value = r.itemNo; row.getCell(4).value = r.processName;
        const a = dayNo(r.plannedStart) - d0; const b = dayNo(r.plannedEnd) - d0;
        for (let i = Math.max(0, a); i <= Math.min(days - 1, b); i++) {
          const cell = row.getCell(5 + i);
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STATUS_ARGB[r.status] ?? 'FF94A3B8' } };
          if (r.critical) cell.border = { top: { style: 'thin', color: { argb: 'FFDC2626' } }, bottom: { style: 'thin', color: { argb: 'FFDC2626' } } };
        }
      });
    }
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  async pdf(q: GanttQuery): Promise<Buffer> {
    const g = await this.svc.gantt(q);
    const BAR_W = 220;
    const d0 = g.range ? dayNo(g.range.from) : 0;
    const span = g.range ? Math.max(1, dayNo(g.range.to) - d0 + 1) : 1;
    const head = ['Order', 'Line', 'Item', 'Process', 'Prev.', 'Qty', 'Start', 'End', 'Float', 'Status', `Chart ${g.range ? `${fmtDay(g.range.from)} – ${fmtDay(g.range.to)}` : ''}`];
    const body: any[][] = [head.map((h) => ({ text: h, bold: true, color: '#FFFFFF', fillColor: '#1E293B' }))];
    for (const r of g.rows) {
      const v = this.rowValues(r);
      const x = ((dayNo(r.plannedStart) - d0) / span) * BAR_W;
      const w = Math.max(2, ((dayNo(r.plannedEnd) - dayNo(r.plannedStart) + 1) / span) * BAR_W);
      const t = g.today ? ((dayNo(g.today) - d0) / span) * BAR_W : -1;
      body.push([
        v.workOrderNo, v.lineCode, String(v.itemNo), { text: v.processName, bold: !!r.critical, color: r.critical ? '#DC2626' : undefined }, v.deps,
        v.plannedQty == null ? '' : `${Number(v.plannedQty).toLocaleString('en-US')} ${v.unit}`, fmtDay(v.plannedStart), fmtDay(v.plannedEnd), String(v.floatDays),
        v.status,
        { canvas: [
          { type: 'rect', x: 0, y: 1, w: BAR_W, h: 7, color: '#F1F5F9' },
          { type: 'rect', x, y: 1, w, h: 7, color: STATUS_HEX[r.status] ?? '#94A3B8', ...(r.critical ? { lineColor: '#DC2626', lineWidth: 1 } : {}) },
          ...(t >= 0 && t <= BAR_W ? [{ type: 'line', x1: t, y1: 0, x2: t, y2: 9, lineColor: '#DC2626', lineWidth: 0.6 }] : []),
        ] },
      ]);
    }
    const content: Content[] = [
      { text: 'Line-wise Production TNA — Grand Chart', fontSize: 13, bold: true, margin: [0, 0, 0, 4] },
      { text: `${g.summary.orders} order(s) · ${g.summary.lines} line(s) · ${g.summary.processes} processes · ${g.summary.critical} critical · ${g.summary.delayed} delayed · today ${fmtDay(g.today)}`, fontSize: 8, color: '#475569', margin: [0, 0, 0, 2] },
      { text: 'Bars: planned dates per line (grey planned, amber due, blue in progress, green completed, red delayed; red outline = critical path). Status follows each line\'s own daily actuals (order-level figures only where a process has its own unit).', fontSize: 7, color: '#64748B', margin: [0, 0, 0, 6] },
      ...(g.truncated ? [{ text: `Only the first ${g.rows.length} processes are shown — narrow the filters.`, color: '#B45309', fontSize: 8, margin: [0, 0, 0, 4] } as Content] : []),
      { table: { headerRows: 1, widths: [48, 30, 18, 80, 40, 50, 42, 42, 22, 40, BAR_W], body }, layout: 'lightHorizontalLines' },
    ];
    const doc: TDocumentDefinitions = {
      pageSize: 'A3', pageOrientation: 'landscape', pageMargins: [24, 24, 24, 32],
      defaultStyle: { font: 'Helvetica', fontSize: 7 },
      info: { title: 'Line-wise Production TNA — Grand Chart', creator: 'NexusCore' },
      content,
      footer: (current, total) => ({ columns: [
        { text: 'Line-wise Production TNA', fontSize: 7, color: '#9CA3AF' },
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
