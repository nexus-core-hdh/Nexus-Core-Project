import * as ExcelJS from 'exceljs';

// The TNA Sheet workbook — the merchandising "TNA SHEET MERCH" layout — shared by Production TNA (one row per
// Production Order) and Sample Production (one row per sample). Sheet 1: a row per order / sample, a column group per
// process (Target Start / Target End / Submit-Start / Approved-Done / Status), overall status, deviation days, days
// to delivery, remarks. Sheet 2: every process's details. The caller maps its own data; nothing is computed here.

export type SheetTone = 'completed' | 'delayed' | 'on-hold' | 'in-progress' | 'not-started' | 'na';
export type SheetOverallTone = 'ready' | 'overdue' | 'on-hold' | 'in-progress' | 'not-started';

export interface SheetProcessCell {
  plannedStart: string | null; plannedEnd: string | null; actualStart: string | null; actualEnd: string | null;
  text: string; tone: SheetTone; note?: string | null;
}
export interface SheetModel {
  company: string;
  /** Worksheet name, e.g. "TNA Sheet". */
  sheetName: string;
  /** Banner title, e.g. "TNA SHEET", "SAMPLE TNA SHEET". */
  title: string;
  filters: string;
  today: string;
  truncatedNote: string | null;
  /** Row 2 figures. */
  totals: [string, number | string][];
  /** The order / sample columns ('#' first). */
  head: { title: string; kind?: 'text' | 'date' | 'qty'; width?: number }[];
  /** Columns frozen on the left. */
  frozen: number;
  /** The tail group's first column title, e.g. "TNA Status". */
  overallTitle: string;
  columns: { key: string; title: string }[];
  rows: {
    values: unknown[];
    cells: Map<string, SheetProcessCell>;
    overall: { text: string; tone: SheetOverallTone };
    devDays: number | null;
    daysToDelivery: number | null;
    remarks: string | null;
  }[];
  details: { headers: string[]; rows: unknown[][]; statusColumn: number; tones: SheetTone[]; dateColumns: number[]; numberColumns: number[]; widths: number[] };
}

const FONT = 'Arial';
const NAVY = 'FF1F2D4A';
const TONE: Record<SheetTone, { fill: string; font: string }> = {
  completed: { fill: 'FFC6EFCE', font: 'FF006100' },
  delayed: { fill: 'FFFFC7CE', font: 'FF9C0006' },
  'on-hold': { fill: 'FFFFEB9C', font: 'FF9C5700' },
  'in-progress': { fill: 'FFDDEBF7', font: 'FF1F4E79' },
  'not-started': { fill: 'FFF2F2F2', font: 'FF595959' },
  na: { fill: 'FFE7E6E6', font: 'FF595959' },
};
const OVERALL: Record<SheetOverallTone, string> = { ready: 'FF006100', overdue: 'FF9C0006', 'on-hold': 'FF9C5700', 'in-progress': 'FF1F4E79', 'not-started': 'FF595959' };
const SUB = ['Target Start', 'Target End', 'Submit / Start', 'Approved / Done', 'Status'];
const TAIL_REST = ['Dev (days)', 'Days to Del.', 'Remarks'];

const fmt = (iso: string) => { const [y, m, d] = iso.split('-'); return `${d}-${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1]}-${y}`; };
export const sheetDate = (iso: string | null | undefined) => (iso ? new Date(`${iso.slice(0, 10)}T00:00:00Z`) : null);

export async function buildTnaSheetXlsx(m: SheetModel): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'NexusCore';
  const font = (extra: Partial<ExcelJS.Font> = {}): Partial<ExcelJS.Font> => ({ name: FONT, size: 9, ...extra });
  const line = { style: 'thin' as const, color: { argb: 'FFBFBFBF' } };
  const thin: Partial<ExcelJS.Borders> = { top: line, left: line, bottom: line, right: line };
  const head = (c: ExcelJS.Cell) => {
    c.font = font({ bold: true, color: { argb: 'FFFFFFFF' } });
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } };
    c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    c.border = thin;
  };
  const paint = (c: ExcelJS.Cell, tone: SheetTone) => {
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TONE[tone].fill } };
    c.font = font({ bold: true, color: { argb: TONE[tone].font } });
  };

  // ── Sheet 1 ──
  const H = m.head.length;
  const tailFrom = H + m.columns.length * SUB.length + 1;
  const width = tailFrom + TAIL_REST.length;
  const ws = wb.addWorksheet(m.sheetName.slice(0, 31), {
    views: [{ state: 'frozen', xSplit: m.frozen, ySplit: 6 }],
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 },
  });
  ws.mergeCells(1, 1, 1, width);
  const t = ws.getCell(1, 1);
  t.value = `${m.company.toUpperCase()}   ◆   ${m.title.toUpperCase()}   ◆   ${m.filters}`;
  t.font = font({ bold: true, size: 13, color: { argb: 'FFFFFFFF' } });
  t.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } };
  t.alignment = { vertical: 'middle' };
  ws.getRow(1).height = 24;
  ws.getRow(2).values = [...m.totals.flat(), `As of ${fmt(m.today)}`];
  ws.getRow(2).font = font({ bold: true });
  m.totals.forEach(([, v], i) => { if (typeof v === 'number') ws.getCell(2, i * 2 + 2).numFmt = '#,##0'; });
  ws.getRow(3).values = ['Status colours:', 'Completed / Approved', 'In Progress', 'Delayed / Overdue', 'On Hold / Blocked', 'Not Started', 'Not Required / Repeat'];
  ws.getCell(3, 1).font = font({ bold: true });
  (['completed', 'in-progress', 'delayed', 'on-hold', 'not-started', 'na'] as const).forEach((k, i) => {
    const c = ws.getCell(3, i + 2);
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TONE[k].fill } };
    c.font = font({ color: { argb: TONE[k].font } });
  });
  if (m.truncatedNote) ws.getCell(4, 1).value = m.truncatedNote;

  ws.mergeCells(5, 1, 5, H);
  ws.getCell(5, 1).value = 'ORDER';
  m.columns.forEach((c, i) => {
    const from = H + 1 + i * SUB.length;
    ws.mergeCells(5, from, 5, from + SUB.length - 1);
    ws.getCell(5, from).value = c.title.toUpperCase();
  });
  ws.mergeCells(5, tailFrom, 5, width);
  ws.getCell(5, tailFrom).value = 'OVERALL';
  ws.getRow(6).values = [...m.head.map((h) => h.title), ...m.columns.flatMap(() => SUB), m.overallTitle, ...TAIL_REST];
  for (const r of [5, 6]) for (let c = 1; c <= width; c++) head(ws.getCell(r, c));
  ws.getRow(6).height = 30;

  for (const r of m.rows) {
    const values: unknown[] = [...r.values];
    for (const c of m.columns) {
      const x = r.cells.get(c.key);
      values.push(...(x ? [sheetDate(x.plannedStart), sheetDate(x.plannedEnd), sheetDate(x.actualStart), sheetDate(x.actualEnd), x.text] : [null, null, null, null, '—']));
    }
    values.push(r.overall.text, r.devDays, r.daysToDelivery, r.remarks);
    const row = ws.addRow(values);
    row.font = font();
    row.eachCell({ includeEmpty: true }, (cell) => { cell.border = thin; cell.alignment = { vertical: 'middle', wrapText: true }; });
    m.columns.forEach((c, ci) => {
      const x = r.cells.get(c.key);
      if (!x) return;
      const cell = row.getCell(H + ci * SUB.length + SUB.length);
      paint(cell, x.tone);
      if (x.note) cell.note = x.note;
    });
    row.getCell(tailFrom).font = font({ bold: true, color: { argb: OVERALL[r.overall.tone] } });
    if (r.devDays && r.devDays > 0) row.getCell(tailFrom + 1).font = font({ bold: true, color: { argb: 'FF9C0006' } });
    if (r.daysToDelivery != null && r.daysToDelivery < 0) row.getCell(tailFrom + 2).font = font({ bold: true, color: { argb: 'FF9C0006' } });
  }
  m.head.forEach((h, i) => {
    const col = ws.getColumn(i + 1);
    if (h.kind === 'date') col.numFmt = 'dd-mmm-yy';
    if (h.kind === 'qty') col.numFmt = '#,##0.###';
    col.width = h.width ?? (i === 0 ? 4 : 14);
  });
  m.columns.forEach((_, ci) => SUB.forEach((s, k) => {
    const col = ws.getColumn(H + ci * SUB.length + k + 1);
    if (k < 4) col.numFmt = 'dd-mmm-yy';
    col.width = k === 4 ? 18 : 10;
  }));
  [13, 11, 11, 34].forEach((w, i) => { ws.getColumn(tailFrom + i).width = w; });
  ws.autoFilter = { from: { row: 6, column: 1 }, to: { row: 6, column: width } };

  // ── Sheet 2: Process Details ──
  const d = wb.addWorksheet('Process Details', { views: [{ state: 'frozen', xSplit: 3, ySplit: 1 }] });
  d.addRow(m.details.headers);
  d.getRow(1).eachCell((c) => head(c));
  d.getRow(1).height = 30;
  m.details.rows.forEach((values, i) => {
    const row = d.addRow(values.map((v, ci) => (m.details.dateColumns.includes(ci + 1) && typeof v === 'string' ? sheetDate(v) : v)));
    row.font = font();
    paint(row.getCell(m.details.statusColumn), m.details.tones[i]);
  });
  for (const c of m.details.dateColumns) d.getColumn(c).numFmt = 'dd-mmm-yy';
  for (const c of m.details.numberColumns) d.getColumn(c).numFmt = '#,##0.##';
  d.columns.forEach((col, i) => { col.width = m.details.widths[i] ?? 12; });
  d.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: m.details.headers.length } };

  return Buffer.from(await wb.xlsx.writeBuffer());
}
