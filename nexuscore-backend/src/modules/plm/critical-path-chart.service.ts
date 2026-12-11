import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { SampleFlowService, SAMPLE_FLOW_MISSING } from './sample-flow.service';
import { orderSavedTasks } from './sample-flow-schedule';
import { readFlowColorways } from './sample-flow-colorway';

// PLM → Critical Path Chart → Style Card Chart (2026-12-02): Style Cards × processes, filled from the SAVED
// Sampling Flows (SampleFlow / SampleFlowTask — the only real schedule data in NexusCore). READ-ONLY: nothing
// is recalculated or written here; the dates are exactly what the Sampling Flow saved.
//
//   • One row per ACTIVE flow (one per Sample Card) of the signed-in user's company (flow branch ∈ company
//     branches). Revised / cancelled versions are history and are not charted.
//   • Columns = the processes used by those flows. Tasks without a Process are grouped by their Explanation.
//   • `critical` = the task is on the dependency chain (Previous Order No) that ends at the flow's latest
//     planned end — the chain that sets the Delivery Date. Dependent tasks start the day after their
//     predecessor ends (sample-flow-schedule.ts), so that chain has no slack. Derived, never stored.
//   • Dates are YYYY-MM-DD strings (the columns are DATE; no timezone conversion).

export const CHART_ROW_LIMIT = 1000;

const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

type User = { id: string; companyId: string };

export interface ChartTask {
  id: string; itemNo: number; previousItemNo: number | null; explanation: string | null; mandatory: boolean;
  duration: number; plannedStart: string | null; plannedEnd: string | null; actualStart: string | null; actualEnd: string | null;
  status: string; critical: boolean; plmTask: { id: string; taskNumber: string; status: string } | null;
}

/** The chain of tasks that ends at the latest planned end, followed back through Previous Order No. */
export function criticalItemNos(tasks: { itemNo: number; previousItemNo: number | null; plannedEnd: string | null }[]): Set<number> {
  const ends = tasks.map((t) => t.plannedEnd).filter((e): e is string => !!e).sort();
  const last = ends[ends.length - 1];
  const out = new Set<number>();
  if (!last) return out;
  const byItem = new Map(tasks.map((t) => [t.itemNo, t]));
  for (const t of tasks) {
    if (t.plannedEnd !== last) continue;
    let cur: (typeof tasks)[number] | undefined = t;
    while (cur && !out.has(cur.itemNo)) {
      out.add(cur.itemNo);
      cur = cur.previousItemNo == null ? undefined : byItem.get(cur.previousItemNo);
    }
  }
  return out;
}

/** The first picture, by the frontend's firstImageAttachment rule (lib/stored-file.ts): a plain string entry is
 *  a URL; an object entry counts when it has a url and (Style Card attachments) an image/* type. */
type Column = { key: string; processId: string | null; code: string | null; name: string; rank: number };

/**
 * One column order for all flows: each flow's process sequence (its tasks in dependency order) says "A comes
 * before B" for consecutive processes; those precedences are merged (topological order). Ties — and
 * contradictions between flows — go to the column seen earliest (relative position in its flow), then by name.
 */
export function mergeColumnOrder(sequences: string[][], columns: Map<string, Column>): Column[] {
  const after = new Map<string, Set<string>>();
  const indegree = new Map<string, number>([...columns.keys()].map((k) => [k, 0]));
  for (const seq of sequences) {
    for (let i = 1; i < seq.length; i++) {
      const [a, b] = [seq[i - 1], seq[i]];
      const next = after.get(a) ?? new Set<string>();
      if (!next.has(b)) { next.add(b); after.set(a, next); indegree.set(b, (indegree.get(b) ?? 0) + 1); }
    }
  }
  const cmp = (a: string, b: string) => columns.get(a)!.rank - columns.get(b)!.rank || columns.get(a)!.name.localeCompare(columns.get(b)!.name);
  const left = new Set(columns.keys());
  const out: Column[] = [];
  while (left.size) {
    const pool = [...left];
    const ready = pool.filter((k) => (indegree.get(k) ?? 0) === 0);
    const pick = (ready.length ? ready : pool).sort(cmp)[0];
    left.delete(pick);
    out.push(columns.get(pick)!);
    for (const b of after.get(pick) ?? []) indegree.set(b, (indegree.get(b) ?? 0) - 1);
  }
  return out;
}

const firstImage =(list: unknown, imagesOnly: boolean) => {
  for (const a of Array.isArray(list) ? list : []) {
    if (typeof a === 'string' && a.trim()) return { url: a, name: '' };
    if (a && typeof a === 'object' && typeof (a as any).url === 'string' && (a as any).url && (!imagesOnly || String((a as any).type || '').startsWith('image/'))) {
      return { url: String((a as any).url), name: String((a as any).name || '') };
    }
  }
  return null;
};

@Injectable()
export class CriticalPathChartService {
  constructor(private readonly prisma: PrismaService, private readonly flows: SampleFlowService) {}

  async chart(user: User) {
    if (!(await this.flows.tablesReady())) return { available: false, message: SAMPLE_FLOW_MISSING, processes: [], rows: [], truncated: false };
    const branches = (await this.prisma.branch.findMany({ where: { companyId: user.companyId }, select: { id: true } })).map((b) => b.id);
    const found = await this.prisma.sampleFlow.findMany({
      where: { status: 'active', branchId: { in: branches } },
      orderBy: [{ startDate: 'asc' }, { createdAt: 'asc' }],
      take: CHART_ROW_LIMIT + 1,
      include: {
        sampleCard: {
          select: {
            id: true, sampleNumber: true, title: true, explanations: true, images: true,
            department: { select: { code: true, name: true } },
            styleCard: { select: { id: true, styleNumber: true, title: true, customerStyleNo: true, explanations: true, attachments: true, department: { select: { code: true, name: true } } } },
          },
        },
        tasks: {
          include: {
            process: { select: { id: true, code: true, name: true } },
            plmTask: { select: { id: true, taskNumber: true, status: true } },
          },
        },
      },
    });
    const truncated = found.length > CHART_ROW_LIMIT;
    const flows = found.slice(0, CHART_ROW_LIMIT);
    // Each Colorway has its own flow, so a card can have several rows: each row names its Colorway.
    const colorways = await readFlowColorways(this.prisma, flows.map((f) => f.id));

    const typeIds = [...new Set(flows.flatMap((f) => (Array.isArray(f.sampleTypeIds) ? (f.sampleTypeIds as string[]) : [])))];
    const types = typeIds.length ? await this.prisma.styleSampleType.findMany({ where: { id: { in: typeIds } }, select: { id: true, name: true } }) : [];
    const typeName = new Map(types.map((t) => [t.id, t.name]));

    // Columns: every process used, in the flows' dependency order (merged; see mergeColumnOrder).
    const columns = new Map<string, Column>();
    const sequences: string[][] = [];
    const rows = flows.map((f) => {
      // The saved tasks in dependency order by their SAVED dates (the chart never recalculates a schedule).
      const order = orderSavedTasks(f.tasks.map((t) => ({ id: t.id, itemNo: t.itemNo, previousItemNo: t.previousItemNo, plannedStart: day(t.plannedStart) }))).map((t) => t.id);
      const rank = new Map(order.map((k, i) => [k, i]));
      const sorted = [...f.tasks].sort((a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9) || a.itemNo - b.itemNo);
      const critical = criticalItemNos(sorted.map((t) => ({ itemNo: t.itemNo, previousItemNo: t.previousItemNo, plannedEnd: day(t.plannedEnd) })));
      const cells: Record<string, ChartTask[]> = {};
      const sequence: string[] = [];
      sequences.push(sequence);
      sorted.forEach((t, i) => {
        const label = t.process?.name || t.explanation?.trim() || 'No process';
        const key = t.process ? `p:${t.process.id}` : `x:${label.toLowerCase()}`;
        const rel = sorted.length > 1 ? i / (sorted.length - 1) : 0;
        const col = columns.get(key);
        if (!col) columns.set(key, { key, processId: t.process?.id ?? null, code: t.process?.code ?? null, name: label, rank: rel });
        else col.rank = Math.min(col.rank, rel);
        if (!sequence.includes(key)) sequence.push(key);
        (cells[key] ||= []).push({
          id: t.id, itemNo: t.itemNo, previousItemNo: t.previousItemNo, explanation: t.explanation, mandatory: t.mandatory,
          duration: t.duration, plannedStart: day(t.plannedStart), plannedEnd: day(t.plannedEnd),
          actualStart: day(t.actualStart), actualEnd: day(t.actualEnd), status: t.status,
          critical: critical.has(t.itemNo), plmTask: t.plmTask,
        });
      });
      const sc = f.sampleCard;
      const style = sc.styleCard;
      const stage = sorted.length && sorted.every((t) => t.status === 'completed' || t.status === 'cancelled') ? 'completed' : sorted.some((t) => t.status !== 'planned') ? 'started' : 'planned';
      return {
        flowId: f.id, version: f.version, stage,
        colorway: colorways.get(f.id)?.id ? { id: colorways.get(f.id)!.id!, name: colorways.get(f.id)!.name ?? colorways.get(f.id)!.id! } : null,
        startDate: day(f.startDate), deliveryDate: day(f.deliveryDate),
        sampleTypes: (Array.isArray(f.sampleTypeIds) ? (f.sampleTypeIds as string[]) : []).map((id) => typeName.get(id)).filter(Boolean) as string[],
        sampleCard: { id: sc.id, sampleNumber: sc.sampleNumber, title: sc.title },
        styleCard: style ? { id: style.id, styleNumber: style.styleNumber, title: style.title } : null,
        department: style?.department ?? sc.department ?? null,
        customerStyle: style?.customerStyleNo ?? null,
        explanation: (style?.explanations ?? sc.explanations ?? null) || null,
        picture: firstImage(style?.attachments, true) ?? firstImage(sc.images, false),
        cells,
      };
    });
    const processes = mergeColumnOrder(sequences, columns).map(({ rank: _r, ...c }) => c);
    return { available: true, message: null, processes, rows, truncated };
  }
}
