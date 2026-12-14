import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { buildTnaSheetXlsx, type SheetProcessCell, type SheetTone } from '../plm/tna-sheet-xlsx';
import { currentLegacyCompany } from './legacy-company-scope';
import { daysBetween } from './production-tracking.calc';
import { ProductionTnaService } from './production-tna.service';
import { SHEET_ORDER_STATUS_LABEL, sheetCellText, sheetColumns, sheetOrderStatus, type SheetOrderStatus } from './production-tna.calc';

// Production TNA → TNA Sheet → Export Excel. The same orders, filters and figures as the screen (trackingReport),
// laid out like the merchandising "TNA SHEET MERCH" workbook (plm/tna-sheet-xlsx.ts, shared with Sample Production):
// one row per order, a column group per process, the overall status, deviation days, days to delivery and remarks;
// then "Process Details" with every field of every process. Read-only.

type Report = Awaited<ReturnType<ProductionTnaService['trackingReport']>>;
type Line = Report['orders'][number]['lines'][number];

const NOT_APPLICABLE = ['not-required', 'repeat'];
const toneOf = (l: Line): SheetTone => (l.source === 'milestone' && NOT_APPLICABLE.includes(l.milestone.status ?? '') ? 'na' : l.status);
const OVERALL_TONE: Record<SheetOrderStatus, 'ready' | 'overdue' | 'on-hold' | 'in-progress' | 'not-started'> = {
  ready: 'ready', overdue: 'overdue', 'on-hold': 'on-hold', 'in-progress': 'in-progress', 'not-started': 'not-started',
};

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
    return { buffer, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', fileName: `tna-sheet-${data.today}.xlsx` };
  }

  private build(data: Report, company: string, filters: string): Promise<Buffer> {
    const cols = sheetColumns(data.orders);
    const statuses = data.orders.map((o) => sheetOrderStatus(o.lines));
    const count = (s: SheetOrderStatus) => statuses.filter((x) => x === s).length;
    const details = data.orders.flatMap((o) => o.lines.map((l) => ({ o, l })));
    return buildTnaSheetXlsx({
      company, sheetName: 'TNA Sheet', title: 'TNA Sheet', filters, today: data.today,
      truncatedNote: data.truncated ? 'Only the latest 200 orders are included — narrow the search.' : null,
      totals: [
        ['TOTAL ORDERS:', data.orders.length], ['TOTAL QTY:', data.orders.reduce((n, o) => n + (o.orderQty ?? 0), 0)], ['PRODUCTION READY:', count('ready')],
        ['IN PROGRESS:', count('in-progress')], ['OVERDUE:', count('overdue')], ['ON HOLD:', count('on-hold')],
      ],
      head: [
        { title: '#', width: 4 }, { title: 'WO #', width: 16 }, { title: 'PO #', width: 14 }, { title: 'Customer', width: 18 }, { title: 'Style', width: 20 },
        { title: 'Order Date', kind: 'date', width: 11 }, { title: 'Qty', kind: 'qty', width: 10 }, { title: 'Del. Date', kind: 'date', width: 11 }, { title: 'TNA No.', width: 11 },
      ],
      frozen: 5,
      overallTitle: 'TNA Status',
      columns: cols.map((c) => ({ key: String(c.processId), title: `${c.processCode ? `${c.processCode} — ` : ''}${c.processName}` })),
      rows: data.orders.map((o, i) => {
        const cells = new Map<string, SheetProcessCell>();
        for (const l of o.lines) {
          cells.set(String(l.processId), {
            plannedStart: l.plannedStart, plannedEnd: l.plannedEnd, actualStart: l.actualStart, actualEnd: l.actualEnd, text: sheetCellText(l), tone: toneOf(l),
            note: [l.holdReason ? `On hold: ${l.holdReason}` : null, l.milestone.remarks].filter(Boolean).join('\n') || null,
          });
        }
        const delays = o.lines.map((l) => l.delayDays ?? 0);
        return {
          values: [i + 1, o.workOrderNo, o.customerOrderNo, o.customer, [o.style.code, o.style.name].filter(Boolean).join(' — ') || null, sheetDateOf(o.orderDate), o.orderQty, sheetDateOf(o.deliveryDate), o.tnaNo],
          cells, overall: { text: SHEET_ORDER_STATUS_LABEL[statuses[i]], tone: OVERALL_TONE[statuses[i]] },
          devDays: delays.length ? Math.max(...delays) : null, daysToDelivery: o.deliveryDate ? daysBetween(data.today, o.deliveryDate) : null, remarks: o.remarks,
        };
      }),
      details: {
        headers: ['WO #', 'Customer', 'Process', 'Activity', 'Resource', 'Planned Start', 'Planned End', 'Actual Start', 'Actual End', 'Planned Dur. (wd)',
          'Actual Dur. (wd)', 'Delay (days)', 'Completion %', 'Completed Qty', 'Planned Qty', 'Unit', 'Status', 'Actual Source', 'Milestone Status',
          'Submit Date', 'Approved / Received', 'Milestone Remarks', 'On Hold Reason', 'In Plan'],
        rows: details.map(({ o, l }) => [
          o.workOrderNo, o.customer, `${l.itemNo}. ${l.processCode ? `${l.processCode} ` : ''}${l.processName}`, l.activityExplanation, l.resourceName,
          l.plannedStart, l.plannedEnd, l.actualStart, l.actualEnd, l.plannedDuration, l.actualDuration, l.delayDays, l.completion,
          l.completedQty, l.plannedQty, l.unit, sheetCellText(l),
          l.source === 'production' ? 'Order Manufacturing Entry' : l.source === 'milestone' ? 'Milestone (entered)' : '—',
          l.milestone.label, l.milestone.submittedAt, l.milestone.doneAt, l.milestone.remarks, l.holdReason, l.inPlan ? 'Yes' : 'No (TNA dates)',
        ]),
        statusColumn: 17, tones: details.map(({ l }) => toneOf(l)), dateColumns: [6, 7, 8, 9, 20, 21], numberColumns: [13, 14, 15],
        widths: [16, 20, 26, 22, 18, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 10, 22, 22, 16, 12, 14, 28, 28, 14],
      },
    });
  }
}

const sheetDateOf = (iso: string | null) => (iso ? new Date(`${iso.slice(0, 10)}T00:00:00Z`) : null);
