import { Injectable } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import { PrismaService } from '../../prisma/prisma.service';
import { currentLegacyCompany } from './legacy-company-scope';
import { daysBetween } from './production-tracking.calc';
import { fmtDate } from './production-tracking-export.service';
import { ProductionTnaService } from './production-tna.service';
import { SHEET_ORDER_STATUS_LABEL, TnaStatus, sheetCellText, sheetColumns, sheetOrderStatus, type SheetOrderStatus } from './production-tna.calc';

// Production TNA → TNA Sheet → Export Excel. The same orders, filters and figures as the screen (trackingReport),
// laid out like the merchandising "TNA SHEET MERCH" workbook: one row per order, a column group per process
// (Target Start / Target End / Submit-Start / Approved-Done / Status), the overall status, deviation days, days to
// delivery and remarks; then "Process Details" with every field of every process. Read-only.

type Report = Awaited<ReturnType<ProductionTnaService['trackingReport']>>;

const FONT = 'Arial';
const NAVY = 'FF1F2D4A';
const TONE: Record<TnaStatus | 'na', { fill: string; font: string }> = {
  completed: { fill: 'FFC6EFCE', font: 'FF006100' },
  delayed: { fill: 'FFFFC7CE', font: 'FF9C0006' },
  'on-hold': { fill: 'FFFFEB9C', font: 'FF9C5700' },
  'in-progress': { fill: 'FFDDEBF7', font: 'FF1F4E79' },
  'not-started': { fill: 'FFF2F2F2', font: 'FF595959' },
  na: { fill: 'FFE7E6E6', font: 'FF595959' },
};
const ORDER_TONE: Record<SheetOrderStatus, string> = { ready: 'FF006100', overdue: 'FF9C0006', 'on-hold': 'FF9C5700', 'in-progress': 'FF1F4E79', 'not-started': 'FF595959' };
const NOT_APPLICABLE = ['not-required', 'repeat'];
const PROCESS_SUB = ['Target Start', 'Target End', 'Submit / Start', 'Approved / Done', 'Status'];

@Injectable()
export class ProductionTnaExportService {
  constructor(private readonly prisma: PrismaService, private readonly tna: ProductionTnaService) {}

  private async companyName() {
    const ctx = await currentLegacyCompany(this.prisma);
    const c = await this.prisma.company.findUnique({ where: { id: ctx.companyId }, select: { name: true } }).catch(() => null);
    return c?.name ?? 'Company';
  }

  async sheetXlsx(q: { tnaId?: number; status?: string; search?: string }) {
    const [data, company] = await Promise.all([this.tna.trackingReport(q), this.companyName()]);
    const scope = q.tnaId ? `TNA ${data.orders[0]?.tnaNo ?? q.tnaId}` : 'All TNAs';
    const filters = [scope, q.status ? `Status: ${q.status}` : null, q.search ? `Search: ${q.search}` : null].filter(Boolean).join('; ');
    const buffer = await this.build(data, company, filters);
    return {
      buffer, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      fileName: `tna-sheet-${data.today}.xlsx`,
    };
  }

  private async build(data: Report, company: string, filters: string): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'NexusCore';
    const cols = sheetColumns(data.orders);
    const date = (iso: string | null | undefined) => (iso ? new Date(`${iso}T00:00:00Z`) : null);
    const font = (extra: Partial<ExcelJS.Font> = {}): Partial<ExcelJS.Font> => ({ name: FONT, size: 9, ...extra });
    const thin: Partial<ExcelJS.Borders> = { top: { style: 'thin', color: { argb: 'FFBFBFBF' } }, left: { style: 'thin', color: { argb: 'FFBFBFBF' } }, bottom: { style: 'thin', color: { argb: 'FFBFBFBF' } }, right: { style: 'thin', color: { argb: 'FFBFBFBF' } } };
    const head = (c: ExcelJS.Cell) => {
      c.font = font({ bold: true, color: { argb: 'FFFFFFFF' } });
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } };
      c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      c.border = thin;
    };

    // ── TNA Sheet ──
    const ORDER_HEAD = ['#', 'WO #', 'PO #', 'Customer', 'Style', 'Order Date', 'Qty', 'Del. Date', 'TNA No.'];
    const TAIL = ['TNA Status', 'Dev (days)', 'Days to Del.', 'Remarks'];
    const width = ORDER_HEAD.length + cols.length * PROCESS_SUB.length + TAIL.length;
    const ws = wb.addWorksheet('TNA Sheet', { views: [{ state: 'frozen', xSplit: 5, ySplit: 6 }], pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 } });
    ws.mergeCells(1, 1, 1, width);
    const t = ws.getCell(1, 1);
    t.value = `${company.toUpperCase()}   ◆   TNA SHEET   ◆   ${filters}`;
    t.font = font({ bold: true, size: 13, color: { argb: 'FFFFFFFF' } });
    t.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } };
    t.alignment = { vertical: 'middle' };
    ws.getRow(1).height = 24;

    const statuses = data.orders.map((o) => sheetOrderStatus(o.lines));
    const count = (s: SheetOrderStatus) => statuses.filter((x) => x === s).length;
    const totalQty = data.orders.reduce((n, o) => n + (o.orderQty ?? 0), 0);
    ws.getRow(2).values = [
      'TOTAL ORDERS:', data.orders.length, 'TOTAL QTY:', totalQty, 'PRODUCTION READY:', count('ready'), 'IN PROGRESS:', count('in-progress'),
      'OVERDUE:', count('overdue'), 'ON HOLD:', count('on-hold'), `As of ${fmtDate(data.today)}`,
    ];
    ws.getRow(2).font = font({ bold: true });
    ws.getCell(2, 4).numFmt = '#,##0';
    ws.getRow(3).values = ['Status colours:', 'Completed / Approved', 'In Progress', 'Delayed / Overdue', 'On Hold', 'Not Started', 'Not Required / Repeat'];
    (['completed', 'in-progress', 'delayed', 'on-hold', 'not-started', 'na'] as const).forEach((k, i) => {
      const c = ws.getCell(3, i + 2);
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TONE[k].fill } };
      c.font = font({ color: { argb: TONE[k].font } });
    });
    ws.getCell(3, 1).font = font({ bold: true });
    if (data.truncated) ws.getCell(4, 1).value = 'Only the latest 200 orders are included — narrow the search.';

    // Row 5: groups; row 6: column names.
    ws.mergeCells(5, 1, 5, ORDER_HEAD.length);
    ws.getCell(5, 1).value = 'ORDER';
    cols.forEach((c, i) => {
      const from = ORDER_HEAD.length + 1 + i * PROCESS_SUB.length;
      ws.mergeCells(5, from, 5, from + PROCESS_SUB.length - 1);
      ws.getCell(5, from).value = `${c.processCode ? `${c.processCode} — ` : ''}${c.processName}`.toUpperCase();
    });
    const tailFrom = ORDER_HEAD.length + cols.length * PROCESS_SUB.length + 1;
    ws.mergeCells(5, tailFrom, 5, width);
    ws.getCell(5, tailFrom).value = 'OVERALL';
    ws.getRow(6).values = [...ORDER_HEAD, ...cols.flatMap(() => PROCESS_SUB), ...TAIL];
    for (const r of [5, 6]) for (let c = 1; c <= width; c++) head(ws.getCell(r, c));
    ws.getRow(6).height = 30;

    data.orders.forEach((o, i) => {
      const st = statuses[i];
      const values: unknown[] = [
        i + 1, o.workOrderNo, o.customerOrderNo, o.customer, [o.style.code, o.style.name].filter(Boolean).join(' — ') || null, date(o.orderDate), o.orderQty, date(o.deliveryDate), o.tnaNo,
      ];
      for (const c of cols) {
        const l = o.lines.find((x) => x.processId === c.processId);
        values.push(...(l ? [date(l.plannedStart), date(l.plannedEnd), date(l.actualStart), date(l.actualEnd), sheetCellText(l)] : [null, null, null, null, '—']));
      }
      const delays = o.lines.map((l) => l.delayDays ?? 0);
      values.push(SHEET_ORDER_STATUS_LABEL[st], delays.length ? Math.max(...delays) : null, o.deliveryDate ? daysBetween(data.today, o.deliveryDate) : null, o.remarks);
      const row = ws.addRow(values);
      row.font = font();
      row.eachCell({ includeEmpty: true }, (cell) => { cell.border = thin; cell.alignment = { vertical: 'middle', wrapText: true }; });
      cols.forEach((c, ci) => {
        const l = o.lines.find((x) => x.processId === c.processId);
        const cell = row.getCell(ORDER_HEAD.length + ci * PROCESS_SUB.length + PROCESS_SUB.length);
        if (!l) return;
        const tone = l.source === 'milestone' && NOT_APPLICABLE.includes(l.milestone.status ?? '') ? TONE.na : TONE[l.status];
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: tone.fill } };
        cell.font = font({ bold: true, color: { argb: tone.font } });
        if (l.holdReason || l.milestone.remarks) cell.note = [l.holdReason ? `On hold: ${l.holdReason}` : null, l.milestone.remarks].filter(Boolean).join('\n');
      });
      row.getCell(tailFrom).font = font({ bold: true, color: { argb: ORDER_TONE[st] } });
      const dev = row.getCell(tailFrom + 1);
      if (typeof dev.value === 'number' && dev.value > 0) dev.font = font({ bold: true, color: { argb: 'FF9C0006' } });
    });
    const dateCols = [6, 8, ...cols.flatMap((_, ci) => [0, 1, 2, 3].map((k) => ORDER_HEAD.length + ci * PROCESS_SUB.length + k + 1))];
    for (const c of dateCols) ws.getColumn(c).numFmt = 'dd-mmm-yy';
    ws.getColumn(7).numFmt = '#,##0';
    ws.columns.forEach((col, i) => {
      const n = i + 1;
      col.width = n === 1 ? 4 : n <= 5 ? 18 : n <= ORDER_HEAD.length ? 11 : n >= tailFrom ? (n === width ? 34 : 13) : (n - ORDER_HEAD.length) % PROCESS_SUB.length === 0 ? 17 : 10;
    });
    ws.autoFilter = { from: { row: 6, column: 1 }, to: { row: 6, column: width } };

    // ── Process Details ──
    const d = wb.addWorksheet('Process Details', { views: [{ state: 'frozen', xSplit: 3, ySplit: 1 }] });
    const DH = ['WO #', 'Customer', 'Process', 'Activity', 'Resource', 'Planned Start', 'Planned End', 'Actual Start', 'Actual End', 'Planned Dur. (wd)',
      'Actual Dur. (wd)', 'Delay (days)', 'Completion %', 'Completed Qty', 'Planned Qty', 'Unit', 'Status', 'Actual Source', 'Milestone Status',
      'Submit Date', 'Approved / Received', 'Milestone Remarks', 'On Hold Reason', 'In Plan'];
    d.addRow(DH);
    d.getRow(1).eachCell((c) => head(c));
    d.getRow(1).height = 30;
    for (const o of data.orders) for (const l of o.lines) {
      const row = d.addRow([
        o.workOrderNo, o.customer, `${l.itemNo}. ${l.processCode ? `${l.processCode} ` : ''}${l.processName}`, l.activityExplanation, l.resourceName,
        date(l.plannedStart), date(l.plannedEnd), date(l.actualStart), date(l.actualEnd), l.plannedDuration, l.actualDuration, l.delayDays, l.completion,
        l.completedQty, l.plannedQty, l.unit, sheetCellText(l),
        l.source === 'production' ? 'Order Manufacturing Entry' : l.source === 'milestone' ? 'Milestone (entered)' : '—',
        l.milestone.label, date(l.milestone.submittedAt), date(l.milestone.doneAt), l.milestone.remarks, l.holdReason, l.inPlan ? 'Yes' : 'No (TNA dates)',
      ]);
      row.font = font();
      const tone = l.source === 'milestone' && NOT_APPLICABLE.includes(l.milestone.status ?? '') ? TONE.na : TONE[l.status];
      const s = row.getCell(17);
      s.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: tone.fill } };
      s.font = font({ bold: true, color: { argb: tone.font } });
    }
    for (const c of [6, 7, 8, 9, 20, 21]) d.getColumn(c).numFmt = 'dd-mmm-yy';
    for (const c of [13, 14, 15]) d.getColumn(c).numFmt = '#,##0.##';
    d.columns.forEach((col, i) => { col.width = [16, 20, 26, 22, 18].at(i) ?? (i === 16 ? 22 : i === 21 || i === 22 ? 28 : 12); });
    d.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: DH.length } };

    return Buffer.from(await wb.xlsx.writeBuffer());
  }
}
