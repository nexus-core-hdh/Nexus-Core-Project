import { BadRequestException, Controller, Get, Param, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import * as ExcelJS from 'exceljs';
import { PermissionModule, Permissions } from '../../common/decorators/permissions.decorator';
import { LineReportFilters, LineTnaReportsService } from './line-tna-reports.service';

// Line-wise Production TNA, Phase C — line-wise reports (C, D, E, G, H, I), the TNA dashboard and the line figures the
// existing order reports (A Order, B Multi-Order, F Order-to-Dispatch) show. Read only: line-tna:read for all of it.
// Company isolation: every query goes through the caller's legacy company (line-tna-reports.service.ts).
const READ = { module: 'line-tna', action: 'read' };

const ids = (v: unknown, label: string, maxN = 200): number[] | undefined => {
  if (v == null || v === '') return undefined;
  const list = String(v).split(',').map((x) => x.trim()).filter(Boolean).map(Number);
  if (list.some((n) => !Number.isInteger(n) || n <= 0) || list.length > maxN) throw new BadRequestException(`${label} is not valid`);
  return list;
};
const text = (v: unknown, n = 100) => (v == null || String(v).trim() === '' ? undefined : String(v).trim().slice(0, n));
function filtersOf(q: Record<string, string>): LineReportFilters {
  return {
    from: text(q.from, 10), to: text(q.to, 10), status: text(q.status, 20), employeeId: text(q.employeeId, 64),
    workOrderIds: ids(q.workOrderIds, 'Order'), lineIds: ids(q.lineIds, 'Line'), processIds: ids(q.processIds, 'Process'), teamIds: ids(q.teamIds, 'Team'),
  };
}

export const LINE_REPORTS = ['line-tracking', 'process-detail', 'plan-vs-actual', 'delays', 'efficiency', 'people', 'expense'] as const;
type LineReport = (typeof LINE_REPORTS)[number];

interface Col { key: string; header: string; width?: number; date?: boolean; num?: boolean; pct?: boolean; money?: boolean }
interface Sheet { name: string; columns: Col[]; rows: Record<string, unknown>[] }

const C = (key: string, header: string, extra: Partial<Col> = {}): Col => ({ key, header, ...extra });
const N = (key: string, header: string) => C(key, header, { num: true, width: 12 });
const P = (key: string, header: string) => C(key, header, { pct: true, width: 10 });
const D = (key: string, header: string) => C(key, header, { date: true, width: 12 });
const M = (key: string, header: string) => C(key, header, { money: true, width: 14 });
const LINE_KIND: Record<string, string> = { planned: 'Planned', 'without-plan': 'Without plan', none: 'No line' };
const MODE: Record<string, string> = { in: 'Manufacturing IN', out: 'Manufacturing OUT', 'repair-sent': 'Sent (Repair)', 'repair-received': 'Received (Repair)' };
const STATUS: Record<string, string> = { completed: 'Completed', delayed: 'Delayed', 'in-progress': 'In Progress', due: 'Due', planned: 'Planned' };
const LP_COLS = [C('workOrderNo', 'Order', { width: 14 }), C('customer', 'Customer', { width: 20 }), C('lineCode', 'Line', { width: 10 }),
  C('color', 'Colour'), C('size', 'Size'), N('itemNo', 'Item'), C('processName', 'Process', { width: 20 })];

@ApiTags('Legacy ERP - Line-wise Production TNA')
@PermissionModule('line-tna', 'Line-wise Production TNA')
@Controller('legacy-erp/line-tna/reports')
export class LineTnaReportsController {
  constructor(private readonly svc: LineTnaReportsService) {}

  @Get('dashboard') @Permissions(READ)
  dashboard(@Query() q: Record<string, string>) { return this.svc.dashboard(filtersOf(q)); }

  @Get('order-lines') @Permissions(READ)
  orderLines(@Query() q: Record<string, string>) { return this.svc.orderLines(ids(q.workOrderIds, 'Order', 500) ?? []); }

  @Get(':report/export') @Permissions(READ)
  async export(@Param('report') report: string, @Query() q: Record<string, string>, @Res() res: Response) {
    const r = this.report(report);
    const data: any = await this.run(r, filtersOf(q));
    const wb = new ExcelJS.Workbook();
    wb.creator = 'NexusCore';
    for (const sheet of this.sheets(r, data)) {
      const ws = wb.addWorksheet(sheet.name, { views: [{ state: 'frozen', ySplit: 1 }] });
      ws.columns = sheet.columns.map((c) => ({ key: c.key, header: c.header, width: c.width ?? (c.date ? 12 : 14) }));
      ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
      ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F2A5C' } };
      for (const row of sheet.rows) {
        const added = ws.addRow(Object.fromEntries(sheet.columns.map((c) => {
          const v = row[c.key];
          if (v == null || v === '') return [c.key, ''];
          if (c.date) return [c.key, new Date(`${String(v).slice(0, 10)}T00:00:00Z`)];
          if (c.pct) return [c.key, Number(v) / 100];
          if (c.key === 'status') return [c.key, STATUS[String(v)] ?? v];
          return [c.key, v];
        })));
        sheet.columns.forEach((c, i) => {
          const cell = added.getCell(i + 1);
          if (c.date) cell.numFmt = 'dd mmm yyyy';
          else if (c.pct) cell.numFmt = '0.0%';
          else if (c.money) cell.numFmt = '#,##0.00';
          else if (c.num) cell.numFmt = '#,##0.####';
        });
      }
      if (sheet.columns.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: sheet.columns.length } };
    }
    const buffer = Buffer.from(await wb.xlsx.writeBuffer());
    res.set({
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Length': String(buffer.length),
      'Content-Disposition': `attachment; filename="line-${r}-${data.today ?? 'report'}.xlsx"`,
      'Cache-Control': 'no-store',
    });
    res.send(buffer);
  }

  @Get(':report') @Permissions(READ)
  get(@Param('report') report: string, @Query() q: Record<string, string>) { return this.run(this.report(report), filtersOf(q)); }

  private report(v: string): LineReport {
    if (!(LINE_REPORTS as readonly string[]).includes(v)) throw new BadRequestException('Report is not valid');
    return v as LineReport;
  }

  private run(r: LineReport, f: LineReportFilters) {
    switch (r) {
      case 'line-tracking': return this.svc.lineTracking(f);
      case 'process-detail': return this.svc.processDetail(f);
      case 'plan-vs-actual': return this.svc.planVsActual(f);
      case 'delays': return this.svc.delays(f);
      case 'efficiency': return this.svc.lineEfficiency(f);
      case 'people': return this.svc.people(f);
      case 'expense': return this.svc.expense(f);
    }
  }

  /** The tables of a report as Excel sheets — the same rows the screen shows. */
  private sheets(r: LineReport, d: any): Sheet[] {
    switch (r) {
      case 'line-tracking':
        return [
          { name: 'Line-wise', columns: [...LP_COLS, C('lotNo', 'Lot'), N('plannedQty', 'Planned Qty'), C('unitCode', 'Unit'), D('plannedStart', 'Planned Start'), D('plannedEnd', 'Planned End'),
            N('good', 'Good'), N('rejected', 'Rejected'), N('rework', 'Rework'), N('balance', 'Balance'), P('percent', '% Done'), N('plannedToDate', 'Planned to Date'), P('efficiency', 'Efficiency'),
            D('actualStart', 'Actual Start'), D('lastEntry', 'Last Entry'), D('completedOn', 'Completed On'), C('status', 'Status'), N('delayDays', 'Delay (days)'),
            N('handedOver', 'Handed Over'), N('receivedAccepted', 'Received (accepted)'), N('awaitingReceipt', 'Awaiting Receipt'),
            C('supervisorName', 'Supervisor', { width: 18 }), C('teamName', 'Team', { width: 16 })], rows: d.rows },
          { name: 'Order totals', columns: [C('workOrderNo', 'Order'), C('customer', 'Customer', { width: 20 }), D('deliveryDate', 'Delivery'), N('itemNo', 'Item'), C('processName', 'Process', { width: 20 }), N('lines', 'Lines'),
            N('plannedQty', 'Planned Qty'), N('good', 'Good'), N('rejected', 'Rejected'), N('rework', 'Rework'), N('balance', 'Balance'), P('percent', '% Done'),
            D('plannedStart', 'Planned Start'), D('plannedEnd', 'Planned End'), D('actualStart', 'Actual Start'), D('lastEntry', 'Last Entry'), D('completedOn', 'Completed On'),
            N('delayed', 'Delayed (lines)'), N('handedOver', 'Handed Over')], rows: d.orderTotals },
          { name: 'Line totals', columns: [C('lineCode', 'Line'), C('lineName', 'Line Name', { width: 20 }), N('orders', 'Orders'), N('processes', 'Processes'), N('good', 'Good'), N('rejected', 'Rejected'),
            N('rework', 'Rework'), N('plannedToDate', 'Planned to Date'), P('efficiency', 'Efficiency'), N('completed', 'Completed'), N('delayed', 'Delayed')], rows: d.lineTotals },
        ];
      case 'process-detail':
        return [
          { name: 'Entries', columns: [D('actualDate', 'Date'), C('documentNo', 'Document No'), C('workOrderNo', 'Order'), C('lineCode', 'Line'), N('itemNo', 'Item'), C('processName', 'Process', { width: 20 }),
            C('color', 'Colour'), C('sizesText', 'Sizes', { width: 26 }), N('good', 'Good'), N('rejected', 'Rejected'), N('rework', 'Rework'), N('downtimeMinutes', 'Downtime (min)'),
            C('shiftName', 'Shift'), C('employeeName', 'Employee', { width: 18 }), C('resourceCode', 'Machine'), C('teamName', 'Team'), C('qualityName', 'Quality Type'),
            C('delayReason', 'Delay Reason', { width: 22 }), C('remarks', 'Remarks', { width: 22 }), C('planText', 'Plan'), M('unitPrice', 'Price / Piece'), M('amount', 'Amount')],
            rows: d.rows.map((x: any) => ({ ...x, planText: x.planned === false ? 'Without plan' : 'Planned', sizesText: Object.entries(x.sizes ?? {}).map(([k, v]) => `${k}: ${v}`).join(', ') })) },
          { name: 'By process', columns: [C('processName', 'Process', { width: 20 }), C('unitCode', 'Unit'), N('entries', 'Entries'), N('orders', 'Orders'), N('lines', 'Lines'), N('good', 'Good'),
            N('withoutPlan', 'Good without Plan'), N('rejected', 'Rejected'), N('rework', 'Rework'), P('quality', 'Quality'), N('downtimeMinutes', 'Downtime (min)'), D('first', 'First'), D('last', 'Last'), M('amount', 'Amount')], rows: d.processes },
        ];
      case 'plan-vs-actual':
        return [
          { name: 'Plan vs Actual', columns: [C('workOrderNo', 'Order'), C('lineCode', 'Line'), C('color', 'Colour'), C('size', 'Size'), N('itemNo', 'Item'), C('processName', 'Process', { width: 20 }),
            D('plannedStart', 'Planned Start'), D('plannedEnd', 'Planned End'), C('planSource', 'Plan From'), N('plan', 'Planned'), N('good', 'Good'), N('variance', 'Variance'), P('achievement', 'Achievement')], rows: d.rows },
          { name: 'By day', columns: [C('processName', 'Process', { width: 20 }), D('date', 'Date'), N('plan', 'Planned'), N('good', 'Good'), N('cumPlan', 'Cum. Planned'), N('cumGood', 'Cum. Good')],
            rows: d.processes.flatMap((p: any) => p.series.filter((s: any) => s.plan || s.good).map((s: any) => ({ processName: p.processName, ...s }))) },
        ];
      case 'delays':
        return [
          { name: 'Delays', columns: [...LP_COLS, C('kind', 'Kind'), D('plannedStart', 'Planned Start'), D('plannedEnd', 'Planned End'), D('deliveryDate', 'Delivery'), N('delayDays', 'Delay (days)'),
            N('plannedQty', 'Planned Qty'), N('good', 'Good'), N('balance', 'Balance'), N('behind', 'Behind Plan'), N('downtimeMinutes', 'Downtime (min)'),
            C('reasonsText', 'Delay Reasons', { width: 30 }), C('supervisorName', 'Supervisor'), C('teamName', 'Team')],
            rows: d.rows.map((x: any) => ({ ...x, kind: x.kind === 'delayed' ? 'Delayed' : 'Behind plan', reasonsText: x.reasons.map((y: any) => `${y.reason} (${y.count})`).join(', ') })) },
          { name: 'Bottlenecks', columns: [C('processName', 'Process', { width: 20 }), N('lineProcesses', 'Line Processes'), N('delayed', 'Delayed'), N('behindPlan', 'Behind Plan'), N('delayDays', 'Delay Days'),
            N('maxDelayDays', 'Max Delay'), N('balance', 'Balance'), N('behind', 'Behind'), N('downtimeMinutes', 'Downtime (min)'), N('awaitingReceipt', 'Awaiting Receipt'), C('reasonsText', 'Top Reasons', { width: 30 })],
            rows: d.bottlenecks.map((x: any) => ({ ...x, reasonsText: x.topReasons.map((y: any) => `${y.reason} (${y.count})`).join(', ') })) },
        ];
      case 'efficiency':
        return [
          { name: 'Lines', columns: [C('lineCode', 'Line'), C('lineName', 'Line Name', { width: 20 }), N('dailyCapacity', 'Daily Capacity'), N('orders', 'Orders'), N('planned', 'Planned'), N('good', 'Good'),
            N('rejected', 'Rejected'), N('rework', 'Rework'), P('efficiency', 'Efficiency'), P('quality', 'Quality'), P('reworkRate', 'Rework Rate'), N('downtimeMinutes', 'Downtime (min)'),
            N('activeDays', 'Active Days'), N('entries', 'Entries'), N('withoutPlan', 'Good without Plan'), M('amount', 'Expense'), M('costPerPiece', 'Cost per Piece'), N('unpriced', 'Unpriced Entries')], rows: d.lines },
          { name: 'Line × process', columns: [C('lineCode', 'Line'), C('processName', 'Process', { width: 20 }), C('unitCode', 'Unit'), N('planned', 'Planned'), N('good', 'Good'), N('rejected', 'Rejected'),
            N('rework', 'Rework'), P('efficiency', 'Efficiency'), N('activeDays', 'Active Days'), N('perDay', 'Good per Day'), N('dailyCapacity', 'Daily Capacity'), P('utilization', 'Utilization'),
            N('withoutPlan', 'Good without Plan'), M('amount', 'Expense')],
            rows: d.lines.flatMap((l: any) => l.processes.map((p: any) => ({ lineCode: l.lineCode, ...p }))) },
        ];
      case 'people': {
        const grp = [C('name', 'Name', { width: 20 }), N('lines', 'Lines'), N('orders', 'Orders'), N('processes', 'Line Processes'), N('planned', 'Planned'), N('good', 'Good'),
          N('rejected', 'Rejected'), N('rework', 'Rework'), P('efficiency', 'Efficiency'), P('quality', 'Quality'), N('downtimeMinutes', 'Downtime (min)'), N('entries', 'Entries'),
          N('withoutPlan', 'Good without Plan'), M('amount', 'Expense')];
        return [
          { name: 'Employees', columns: [C('code', 'Code'), C('name', 'Employee', { width: 20 }), N('entries', 'Entries'), N('days', 'Days'), N('lines', 'Lines'), C('processNames', 'Processes', { width: 24 }),
            N('good', 'Good'), N('rejected', 'Rejected'), N('rework', 'Rework'), N('perDay', 'Good per Day'), P('quality', 'Quality'), N('downtimeMinutes', 'Downtime (min)')],
            rows: d.employees.map((e: any) => ({ ...e, name: e.name ?? '(no employee recorded)' })) },
          { name: 'Teams', columns: grp, rows: d.teams },
          { name: 'Supervisors', columns: grp, rows: d.supervisors },
        ];
      }
      case 'expense': {
        const sums = [N('entries', 'Entries'), N('qty', 'Pieces'), N('pricedQty', 'Priced Pieces'), M('avgPrice', 'Avg Price / Piece'), M('amount', 'Expense'), N('unpriced', 'Unpriced Entries')];
        return [
          { name: 'Entries', columns: [D('date', 'Date'), C('modeText', 'Transaction', { width: 18 }), C('documentNo', 'Document No'), C('workOrderNo', 'Order'), C('customer', 'Customer', { width: 20 }), C('processName', 'Process', { width: 20 }),
            C('color', 'Colour'), C('factoryName', 'Factory', { width: 18 }), C('lineCode', 'Line'), C('lineKindText', 'Line Plan'), N('qty', 'Pieces'), M('unitPrice', 'Price / Piece'), M('amount', 'Amount')],
            rows: d.rows.map((x: any) => ({ ...x, modeText: MODE[x.mode] ?? x.mode, lineKindText: LINE_KIND[x.lineKind] ?? x.lineKind })) },
          { name: 'By transaction', columns: [C('modeLabel', 'Transaction', { width: 20 }), ...sums], rows: d.byMode },
          { name: 'By line', columns: [C('lineCode', 'Line'), C('lineName', 'Line Name', { width: 20 }), N('orders', 'Orders'), ...sums, N('withoutPlanQty', 'Pieces without Plan')],
            rows: d.byLine.map((x: any) => ({ ...x, lineCode: x.lineCode ?? '(no line)' })) },
          { name: 'By order', columns: [C('workOrderNo', 'Order'), C('customer', 'Customer', { width: 20 }), N('lines', 'Lines'), ...sums], rows: d.byOrder },
          { name: 'By process', columns: [C('processName', 'Process', { width: 20 }), N('lines', 'Lines'), ...sums], rows: d.byProcess },
        ];
      }
    }
  }
}
