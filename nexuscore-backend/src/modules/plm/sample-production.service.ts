import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { CompanyCalendarService } from '../company/company-calendar.service';
import { replanFollowers, replanVersion, type ReplanTask } from './replan-followers';
import { fromDayNumber, toDayNumber } from './sample-flow-schedule';
import { addWorkingDays, isWorkingDay } from './working-days';

import { readFlowColorways } from './sample-flow-colorway';
import { customerAccountLinkReady, readCustomerAccounts } from './plm-customer-account';
import { assertSampleProduction, resolveLegacyUnit } from './sample-production-schema';
import {
  RuleError, TaskRow, EntryRow, HandoverRow, InspectionRow, TaskSummary,
  summarizeTasks, flowOverview, qty, checkEntry, checkReversal, checkHandover, checkReceive, checkComplete,
} from './sample-production.calc';

// Sample Production Tracking, Phase 1 (user decisions 2026-12-10 — see sample-production.calc.ts for the
// quantity rules). A sample's production route is its ACTIVE Sampling Flow (one per Colorway); each flow task
// is a process. Every write:
//   • is scoped to the signed-in user's company (the flow's branch must be one of its branches);
//   • runs in ONE transaction that first locks the flow row (SELECT … FOR UPDATE), so two users can't both
//     use the same available quantity, and re-reads the quantities inside the lock before checking them;
//   • is idempotent by a client request key where it creates a row (a retried click returns the same state);
//   • writes an audit row (who, when, what) — production history is never edited or deleted (a correction is
//     a reversal entry).

type User = { id: string; companyId: string };
type Tx = Prisma.TransactionClient;

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const day = (d: Date | string | null | undefined) => (d == null ? null : typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10));
const num = (v: unknown) => (v == null ? 0 : Number(v));
const numOrNull = (v: unknown) => (v == null ? null : Number(v));
/** Today in the server's own calendar (never shifted by UTC). */
export const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const validDay = (v: unknown, label: string): string => {
  const s = String(v ?? '').trim();
  if (!ISO.test(s)) throw new BadRequestException(`${label} must be a date (YYYY-MM-DD).`);
  const [y, m, d] = s.split('-').map(Number);
  const back = new Date(Date.UTC(y, m - 1, d));
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) throw new BadRequestException(`${label} is not a real date.`);
  return s;
};
const text = (v: unknown, label: string, max = 500): string | null => {
  if (v == null) return null;
  const s = String(v).trim();
  if (s.length > max) throw new BadRequestException(`${label} is too long (at most ${max} characters).`);
  return s || null;
};
const key = (v: unknown) => {
  const s = String(v ?? '').trim();
  if (!s || s.length > 100) throw new BadRequestException('A request key is required.');
  return s;
};
const rule = <T>(fn: () => T): T => {
  try { return fn(); } catch (e) { if (e instanceof RuleError) throw new BadRequestException(e.message); throw e; }
};

/** The most samples the TNA Sheet / Gantt Chart load at once (narrow the filters for others). */
export const SAMPLE_TNA_MAX = 300;
export const REGISTER_STATUSES = ['not-started', 'in-production', 'completed', 'blocked', 'delayed', 'awaiting-receipt'] as const;
export type RegisterStatus = (typeof REGISTER_STATUSES)[number];

export interface RegisterQuery {
  search?: string; status?: string; sampleTypeId?: string; accountId?: string | number; departmentId?: string; processId?: string;
  from?: string; to?: string; page?: number | string; pageSize?: number | string; sort?: string; dir?: string;
  /** Only these flows (comma-separated; the ticked samples, or one sample's export). */
  flowIds?: string;
}

interface FlowState {
  flow: { id: string; sampleCardId: string; version: number; status: string; startDate: string; deliveryDate: string | null; sampleQuantity: number; branchId: string; sampleTypeIds: string[] };
  tasks: (TaskRow & { processId: string | null; processCode: string | null; processName: string | null; departmentName: string | null; explanation: string | null; unitId: number | null; completedBy: string | null })[];
  entries: (EntryRow & { id: string; entryDate: string; shift: string | null; unitCode: string | null; team: string | null; employeeId: string | null; machine: string | null; remarks: string | null; reversalOf: string | null; reason: string | null; createdBy: string; createdAt: string })[];
  handovers: (HandoverRow & { id: string; fromUnitCode: string | null; toUnitCode: string | null; issuedOn: string; issuedBy: string; remarks: string | null; receivedOn: string | null; receivedBy: string | null; receiveRemarks: string | null; createdAt: string })[];
  inspections: (InspectionRow & { id: string; inspectedOn: string; inspectorId: string | null; checklist: unknown; defectCategory: string | null; defectDescription: string | null; acceptedQty: number | null; rejectedQty: number | null; reworkRequired: boolean; remarks: string | null; createdBy: string })[];
}

@Injectable()
export class SampleProductionService {
  private readonly calendar: CompanyCalendarService;
  constructor(private readonly prisma: PrismaService, @Optional() calendar?: CompanyCalendarService) {
    this.calendar = calendar ?? new CompanyCalendarService(prisma);
  }

  private async branches(companyId: string) {
    return (await this.prisma.branch.findMany({ where: { companyId }, select: { id: true } })).map((b) => b.id);
  }

  // ── loading one flow's production state ──
  private async loadState(db: Tx | PrismaService, flowId: string): Promise<FlowState> {
    const [f] = await db.$queryRaw<any[]>(Prisma.sql`
      SELECT id, "sampleCardId", version, status, "startDate", "deliveryDate", "sampleQuantity", "branchId", "sampleTypeIds" FROM "SampleFlow" WHERE id = ${flowId}`);
    if (!f) throw new NotFoundException('Sampling flow not found');
    const tasks = await db.$queryRaw<any[]>(Prisma.sql`
      SELECT t.id, t."itemNo", t."previousItemNo", t.status, t."plannedQty", t."unitId", t."unitCode", t."inspectionRequired",
             t."plannedStart", t."plannedEnd", t."actualStart", t."actualEnd", t."closeReason", t."completedBy",
             t."processId", p.code AS "processCode", p.name AS "processName", d.name AS "departmentName", t.explanation
      FROM "SampleFlowTask" t
      LEFT JOIN "ProcessCard" p ON p.id = t."processId"
      LEFT JOIN "DepartmentCard" d ON d.id = p."departmentId"
      WHERE t."flowId" = ${flowId} AND t.status <> 'cancelled' ORDER BY t."itemNo"`); // a cancelled task (Sample Card popup / Next Step) is not produced
    const entries = await db.$queryRaw<any[]>(Prisma.sql`
      SELECT * FROM "SampleProductionEntry" WHERE "flowId" = ${flowId} ORDER BY "entryDate", "createdAt"`);
    const handovers = await db.$queryRaw<any[]>(Prisma.sql`
      SELECT * FROM "SampleHandover" WHERE "flowId" = ${flowId} ORDER BY "issuedOn", "createdAt"`);
    const inspections = await db.$queryRaw<any[]>(Prisma.sql`
      SELECT * FROM "SampleInspection" WHERE "flowId" = ${flowId} ORDER BY "createdAt"`);
    return {
      flow: {
        id: f.id, sampleCardId: f.sampleCardId, version: f.version, status: f.status, startDate: day(f.startDate)!, deliveryDate: day(f.deliveryDate),
        sampleQuantity: f.sampleQuantity, branchId: f.branchId, sampleTypeIds: Array.isArray(f.sampleTypeIds) ? f.sampleTypeIds : [],
      },
      tasks: tasks.map((t) => ({
        id: t.id, itemNo: t.itemNo, previousItemNo: t.previousItemNo, status: t.status, plannedQty: numOrNull(t.plannedQty),
        unitId: t.unitId == null ? null : Number(t.unitId), unitCode: t.unitCode, inspectionRequired: !!t.inspectionRequired,
        plannedStart: day(t.plannedStart)!, plannedEnd: day(t.plannedEnd)!, actualStart: day(t.actualStart), actualEnd: day(t.actualEnd),
        closeReason: t.closeReason, completedBy: t.completedBy, processId: t.processId, processCode: t.processCode, processName: t.processName,
        departmentName: t.departmentName, explanation: t.explanation,
      })),
      entries: entries.map((e) => ({
        id: e.id, taskId: e.taskId, entryDate: day(e.entryDate)!, shift: e.shift, inputQty: num(e.inputQty), goodQty: num(e.goodQty), rejectedQty: num(e.rejectedQty),
        reworkQty: num(e.reworkQty), unitCode: e.unitCode, team: e.team, employeeId: e.employeeId, machine: e.machine, remarks: e.remarks,
        reversalOf: e.reversalOf, reason: e.reason, createdBy: e.createdBy, createdAt: new Date(e.createdAt).toISOString(),
      })),
      handovers: handovers.map((h) => ({
        id: h.id, fromTaskId: h.fromTaskId, toTaskId: h.toTaskId, qty: num(h.qty), status: h.status, fromUnitCode: h.fromUnitCode, toUnitCode: h.toUnitCode,
        receivedQty: numOrNull(h.receivedQty), acceptedQty: numOrNull(h.acceptedQty), rejectedQty: numOrNull(h.rejectedQty),
        issuedOn: day(h.issuedOn)!, issuedBy: h.issuedBy, remarks: h.remarks, receivedOn: day(h.receivedOn), receivedBy: h.receivedBy,
        receiveRemarks: h.receiveRemarks, createdAt: new Date(h.createdAt).toISOString(),
      })),
      inspections: inspections.map((i) => ({
        id: i.id, taskId: i.taskId, result: i.result, inspectedOn: day(i.inspectedOn)!, inspectorId: i.inspectorId, checklist: i.checklist,
        defectCategory: i.defectCategory, defectDescription: i.defectDescription, acceptedQty: numOrNull(i.acceptedQty), rejectedQty: numOrNull(i.rejectedQty),
        reworkRequired: !!i.reworkRequired, remarks: i.remarks, createdBy: i.createdBy, createdAt: new Date(i.createdAt).toISOString(),
      })),
    };
  }

  private summaries(s: FlowState, today = localToday()) {
    return summarizeTasks(s.tasks, s.entries, s.handovers, s.inspections, today);
  }

  /** Locks the flow, checks company + active, and returns its production state read inside the lock. */
  private async lockFlow(tx: Tx, flowId: string, user: User): Promise<FlowState> {
    const [row] = await tx.$queryRaw<{ id: string; branchId: string; status: string }[]>(Prisma.sql`
      SELECT id, "branchId", status FROM "SampleFlow" WHERE id = ${flowId} FOR UPDATE`);
    if (!row || !(await this.branches(user.companyId)).includes(row.branchId)) throw new NotFoundException('Sampling flow not found');
    if (row.status !== 'active') throw new ConflictException(`This sampling flow is ${row.status}; production can only be recorded on the active flow.`);
    return this.loadState(tx, flowId);
  }

  private task(s: FlowState, taskId: unknown) {
    const t = s.tasks.find((x) => x.id === String(taskId ?? ''));
    if (!t) throw new NotFoundException('Process not found on this flow');
    return t;
  }

  private async audit(tx: Tx, flowId: string, taskId: string | null, action: string, details: Record<string, unknown>, user: User) {
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "SampleProductionAudit" (id, "flowId", "taskId", action, details, "actorId")
      VALUES (${randomUUID()}, ${flowId}, ${taskId}, ${action}, ${JSON.stringify(details)}::jsonb, ${user.id})`);
  }

  private async employee(employeeId: unknown, user: User): Promise<string | null> {
    if (employeeId == null || employeeId === '') return null;
    const ok = await this.prisma.employeeCard.findFirst({ where: { id: String(employeeId), branchId: { in: await this.branches(user.companyId) } }, select: { id: true } });
    if (!ok) throw new BadRequestException('That employee is not one of this company\'s employees.');
    return ok.id;
  }

  /** A unit of the legacy unit master the caller's company may use. */
  resolveUnit(unitId: unknown) { return resolveLegacyUnit(this.prisma, unitId); }

  private notFuture(d: string, label: string) {
    if (d > localToday()) throw new BadRequestException(`${label} can't be in the future.`);
    return d;
  }

  // ── reads ──
  async register(user: User, q: RegisterQuery) {
    await assertSampleProduction(this.prisma);
    const page = Math.max(1, Math.floor(Number(q.page) || 1));
    // pageSize "all" (Export Report): every filtered row, up to the 5000 the register reads.
    const pageSize = q.pageSize === 'all' ? 5000 : Math.min(100, Math.max(5, Math.floor(Number(q.pageSize) || 25)));
    const status = q.status && (REGISTER_STATUSES as readonly string[]).includes(q.status) ? (q.status as RegisterStatus) : null;
    if (q.status && !status) throw new BadRequestException('Unknown status filter.');
    const from = q.from ? validDay(q.from, 'From') : null;
    const to = q.to ? validDay(q.to, 'To') : null;
    const branchIds = await this.branches(user.companyId);
    if (!branchIds.length) return { kpis: emptyKpis(), rows: [], total: 0, page, pageSize, typeCounts: [], charts: { customers: [], trend: [] } };
    const search = String(q.search ?? '').trim().slice(0, 100);
    const flowIds = [...new Set(String(q.flowIds ?? '').split(',').map((x) => x.trim()).filter(Boolean))].slice(0, 5000);
    const like = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    // Customer = the card's Current Account (FI_Account via the staged column "CurrentAccountId") when that link
    // exists; the older CRM Customer otherwise.
    const acct = await customerAccountLinkReady(this.prisma);
    const accountId = q.accountId == null || q.accountId === '' ? null : Number(q.accountId);
    if (accountId != null && (!Number.isInteger(accountId) || accountId <= 0)) throw new BadRequestException('Unknown customer.');
    if (accountId != null && !acct) throw new BadRequestException('Filtering by customer needs the Customer (Current Account) link.');
    const accountName = acct ? Prisma.sql`fa."CurrentAccountName"` : Prisma.sql`NULL::text`;
    const accountJoin = acct ? Prisma.sql`LEFT JOIN "FI_Account" fa ON fa."RecId" = c."CurrentAccountId"` : Prisma.empty;
    const accountSearch = acct ? Prisma.sql` OR fa."CurrentAccountName" ILIKE ${like} OR fa."CurrentAccountCode" ILIKE ${like}` : Prisma.empty;
    // Database-side filters (company, active, card fields, dates, process); status is derived below.
    const flows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT f.id, f.version, f."startDate", f."deliveryDate", f."sampleQuantity", f."sampleTypeIds", f."createdAt",
             c.id AS "cardId", c."sampleNumber", c.title, ${accountName} AS "accountName", cu.name AS "customerName", c."departmentId", dp.name AS "departmentName",
             (SELECT string_agg(st.name, ', ' ORDER BY st.sequence, st.name) FROM "StyleSampleType" st
               WHERE st.id IN (SELECT jsonb_array_elements_text(COALESCE(f."sampleTypeIds", '[]'::jsonb)))) AS "flowSampleTypes",
             sc."styleNumber"
      FROM "SampleFlow" f
      JOIN "SampleCard" c ON c.id = f."sampleCardId"
      LEFT JOIN "Customer" cu ON cu.id = c."customerId"
      ${accountJoin}
      LEFT JOIN "DepartmentCard" dp ON dp.id = c."departmentId"
      LEFT JOIN "StyleCard" sc ON sc.id = c."styleCardId"
      WHERE f.status = 'active' AND f."branchId" IN (${Prisma.join(branchIds)})
        ${search ? Prisma.sql`AND (c."sampleNumber" ILIKE ${like} OR c.title ILIKE ${like} OR cu.name ILIKE ${like} OR sc."styleNumber" ILIKE ${like}${accountSearch})` : Prisma.empty}
        ${accountId != null ? Prisma.sql`AND c."CurrentAccountId" = ${accountId}` : Prisma.empty}
        ${q.departmentId ? Prisma.sql`AND c."departmentId" = ${String(q.departmentId)}` : Prisma.empty}
        ${flowIds.length ? Prisma.sql`AND f.id IN (${Prisma.join(flowIds)})` : Prisma.empty}
        ${q.processId ? Prisma.sql`AND EXISTS (SELECT 1 FROM "SampleFlowTask" x WHERE x."flowId" = f.id AND x."processId" = ${String(q.processId)})` : Prisma.empty}
        ${from ? Prisma.sql`AND f."startDate" >= ${from}::date` : Prisma.empty}
        ${to ? Prisma.sql`AND f."startDate" <= ${to}::date` : Prisma.empty}
      ORDER BY f."startDate" DESC, c."sampleNumber"
      LIMIT 5001`);
    const truncated = flows.length > 5000;
    const ids = flows.slice(0, 5000).map((f) => f.id);
    const states = await this.batchStates(ids);
    const colorways = await readFlowColorways(this.prisma, ids);
    const today = localToday();
    const rows = flows.slice(0, 5000).map((f) => {
      const st = states.get(f.id)!;
      const sums = summarizeTasks(st.tasks, st.entries, st.handovers, st.inspections, today);
      const ov = flowOverview(st.tasks, sums);
      const cur = st.tasks.find((t) => t.id === ov.currentTaskId) ?? null;
      return {
        flowId: f.id, cardId: f.cardId, sampleNumber: f.sampleNumber, title: f.title, version: f.version,
        colorway: colorways.get(f.id)?.name ?? null, customer: f.accountName ?? f.customerName, department: f.departmentName, style: f.styleNumber,
        // Sample Type comes from the PLM Template: the types chosen when the flow started.
        sampleType: f.flowSampleTypes ?? null, sampleTypeIds: Array.isArray(f.sampleTypeIds) ? (f.sampleTypeIds as string[]) : [],
        sampleQuantity: f.sampleQuantity, revisions: Math.max(0, f.version - 1),
        // A completed flow's completion day: its last process's end.
        completedOn: ov.status === 'completed' ? st.tasks.map((t) => t.actualEnd).filter((d): d is string => !!d).sort().pop() ?? null : null,
        startDate: day(f.startDate), deliveryDate: day(f.deliveryDate),
        currentProcess: cur ? (cur.processName ?? cur.explanation ?? `Item ${cur.itemNo}`) : null,
        currentDepartment: cur?.departmentName ?? null,
        progress: Math.round(ov.progress * 1000) / 10, status: ov.status, delayed: ov.delayed, maxDelayDays: ov.maxDelayDays,
        awaitingReceipt: ov.awaitingReceipt, counts: ov.counts,
      };
    });
    // The Sample Type tabs: every type's count under the other filters; the chosen type then narrows everything below.
    const typeIds = [...new Set(rows.flatMap((r) => r.sampleTypeIds))];
    const typeRows = typeIds.length ? await this.prisma.styleSampleType.findMany({ where: { id: { in: typeIds } }, select: { id: true, code: true, name: true, sequence: true } }) : [];
    const typeCounts = typeRows.sort((a, b) => a.sequence - b.sequence || a.name.localeCompare(b.name))
      .map((t) => ({ id: t.id, code: t.code, name: t.name, count: rows.filter((r) => r.sampleTypeIds.includes(t.id)).length }));
    const allRows = rows;
    const typed = q.sampleTypeId ? allRows.filter((r) => r.sampleTypeIds.includes(String(q.sampleTypeId))) : allRows;
    const kpis = {
      total: typed.length,
      notStarted: typed.filter((r) => r.status === 'not-started').length,
      inProduction: typed.filter((r) => r.status === 'in-production').length,
      completed: typed.filter((r) => r.status === 'completed').length,
      blocked: typed.filter((r) => r.status === 'blocked').length,
      delayed: typed.filter((r) => r.delayed).length,
      awaitingReceipt: typed.filter((r) => r.awaitingReceipt).length,
    };
    const charts = { customers: topCustomers(typed), trend: weeklyTrend(typed, from, to, today) };
    const filtered = !status ? typed : typed.filter((r) =>
      status === 'delayed' ? r.delayed : status === 'awaiting-receipt' ? r.awaitingReceipt : r.status === status);
    const dir = q.dir === 'asc' ? 1 : -1;
    const sortKey = ['startDate', 'deliveryDate', 'sampleNumber', 'progress', 'customer'].includes(String(q.sort)) ? String(q.sort) : null;
    if (sortKey) filtered.sort((a: any, b: any) => (a[sortKey] ?? '') < (b[sortKey] ?? '') ? -dir : (a[sortKey] ?? '') > (b[sortKey] ?? '') ? dir : 0);
    return { kpis, rows: filtered.slice((page - 1) * pageSize, page * pageSize), total: filtered.length, page, pageSize, truncated, today, typeCounts, charts, allTotal: allRows.length };
  }

  /** Production state of many flows in 5 queries (no N+1). */
  private async batchStates(flowIds: string[]) {
    const out = new Map<string, Pick<FlowState, 'tasks' | 'entries' | 'handovers' | 'inspections'>>();
    for (const id of flowIds) out.set(id, { tasks: [], entries: [], handovers: [], inspections: [] });
    if (!flowIds.length) return out;
    const ids = Prisma.join(flowIds);
    const tasks = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT t."flowId", t.id, t."itemNo", t."previousItemNo", t.status, t."plannedQty", t."unitCode", t."inspectionRequired",
             t."plannedStart", t."plannedEnd", t."actualStart", t."actualEnd", t."closeReason", t.explanation, p.name AS "processName", d.name AS "departmentName",
             t."processId", p.code AS "processCode"
      FROM "SampleFlowTask" t LEFT JOIN "ProcessCard" p ON p.id = t."processId" LEFT JOIN "DepartmentCard" d ON d.id = p."departmentId"
      WHERE t."flowId" IN (${ids}) AND t.status <> 'cancelled'`);
    const entries = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "flowId", "taskId", sum("inputQty") AS i, sum("goodQty") AS g, sum("rejectedQty") AS r, sum("reworkQty") AS w, count(*)::int AS n
      FROM "SampleProductionEntry" WHERE "flowId" IN (${ids}) GROUP BY "flowId", "taskId"`);
    const handovers = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "flowId", "fromTaskId", "toTaskId", qty, status, "receivedQty", "acceptedQty", "rejectedQty" FROM "SampleHandover" WHERE "flowId" IN (${ids})`);
    const inspections = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "flowId", "taskId", result, "createdAt" FROM "SampleInspection" WHERE "flowId" IN (${ids})`);
    for (const t of tasks) out.get(t.flowId)!.tasks.push({
      id: t.id, itemNo: t.itemNo, previousItemNo: t.previousItemNo, status: t.status, plannedQty: numOrNull(t.plannedQty), unitCode: t.unitCode,
      inspectionRequired: !!t.inspectionRequired, plannedStart: day(t.plannedStart)!, plannedEnd: day(t.plannedEnd)!, actualStart: day(t.actualStart),
      actualEnd: day(t.actualEnd), closeReason: t.closeReason, processName: t.processName, departmentName: t.departmentName, explanation: t.explanation,
      processId: t.processId, processCode: t.processCode,
    } as any);
    for (const e of entries) out.get(e.flowId)!.entries.push({ taskId: e.taskId, inputQty: num(e.i), goodQty: num(e.g), rejectedQty: num(e.r), reworkQty: num(e.w), id: '', n: e.n } as any);
    for (const h of handovers) out.get(h.flowId)!.handovers.push({ fromTaskId: h.fromTaskId, toTaskId: h.toTaskId, qty: num(h.qty), status: h.status, receivedQty: numOrNull(h.receivedQty), acceptedQty: numOrNull(h.acceptedQty), rejectedQty: numOrNull(h.rejectedQty) } as any);
    for (const i of inspections) out.get(i.flowId)!.inspections.push({ taskId: i.taskId, result: i.result, createdAt: new Date(i.createdAt).toISOString() } as any);
    return out;
  }

  /** Everything the Excel / PDF export holds, for the register's filters (every matching sample, not one page):
   *  the register (summary + samples), each sample's processes with their quantities, and its daily entries,
   *  handovers, inspections and audit trail. Read-only; company-scoped through register(). */
  async exportData(user: User, q: RegisterQuery) {
    const reg = await this.register(user, { ...q, page: 1, pageSize: 'all' });
    const ids = reg.rows.map((r) => r.flowId);
    const today = reg.today ?? localToday();
    const states = await this.batchStates(ids);
    const processes = reg.rows.flatMap((r) => {
      const st = states.get(r.flowId)!;
      const sums = summarizeTasks(st.tasks, st.entries, st.handovers, st.inspections, today);
      return [...st.tasks].sort((a, b) => a.itemNo - b.itemNo).map((t: any) => ({ sample: r, task: t, sum: sums.get(t.id)! }));
    });
    if (!ids.length) return { reg, processes, entries: [] as any[], handovers: [] as any[], inspections: [] as any[], audit: [] as any[] };
    const IDS = Prisma.join(ids);
    const proc = Prisma.sql`COALESCE(p.name, t.explanation, 'Item ' || t."itemNo")`;
    const entries = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT e.*, t."itemNo", ${proc} AS process, u.name AS "byName", em.name AS "employeeName"
      FROM "SampleProductionEntry" e JOIN "SampleFlowTask" t ON t.id = e."taskId" LEFT JOIN "ProcessCard" p ON p.id = t."processId"
      LEFT JOIN "User" u ON u.id = e."createdBy" LEFT JOIN "EmployeeCard" em ON em.id = e."employeeId"
      WHERE e."flowId" IN (${IDS}) ORDER BY e."entryDate", e."createdAt"`);
    const handovers = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT h.*, COALESCE(pf.name, tf.explanation, 'Item ' || tf."itemNo") AS "fromProcess", COALESCE(pt.name, tt.explanation, 'Item ' || tt."itemNo") AS "toProcess",
             ui.name AS "issuedByName", ur.name AS "receivedByName"
      FROM "SampleHandover" h JOIN "SampleFlowTask" tf ON tf.id = h."fromTaskId" JOIN "SampleFlowTask" tt ON tt.id = h."toTaskId"
      LEFT JOIN "ProcessCard" pf ON pf.id = tf."processId" LEFT JOIN "ProcessCard" pt ON pt.id = tt."processId"
      LEFT JOIN "User" ui ON ui.id = h."issuedBy" LEFT JOIN "User" ur ON ur.id = h."receivedBy"
      WHERE h."flowId" IN (${IDS}) ORDER BY h."issuedOn", h."createdAt"`);
    const inspections = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT i.*, t."itemNo", ${proc} AS process, u.name AS "byName", em.name AS "inspectorName"
      FROM "SampleInspection" i JOIN "SampleFlowTask" t ON t.id = i."taskId" LEFT JOIN "ProcessCard" p ON p.id = t."processId"
      LEFT JOIN "User" u ON u.id = i."createdBy" LEFT JOIN "EmployeeCard" em ON em.id = i."inspectorId"
      WHERE i."flowId" IN (${IDS}) ORDER BY i."inspectedOn", i."createdAt"`);
    const audit = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT a.*, ${proc} AS process, u.name AS "actorName"
      FROM "SampleProductionAudit" a LEFT JOIN "SampleFlowTask" t ON t.id = a."taskId" LEFT JOIN "ProcessCard" p ON p.id = t."processId"
      LEFT JOIN "User" u ON u.id = a."actorId"
      WHERE a."flowId" IN (${IDS}) ORDER BY a.at`);
    return { reg, processes, entries, handovers, inspections, audit };
  }

  /** TNA Sheet / Gantt Chart (user decision 2026-12-14): the register's samples (same filters, up to SAMPLE_TNA_MAX)
   *  with every process's planned and actual dates, status, delay and completion. Read-only; company-scoped through
   *  register(). Actuals come from the daily entries / Complete, as everywhere in Sample Production. */
  async tna(user: User, q: RegisterQuery) {
    const reg = await this.register(user, { ...q, page: 1, pageSize: 'all' });
    const rows = reg.rows.slice(0, SAMPLE_TNA_MAX);
    const today = reg.today ?? localToday();
    const states = await this.batchStates(rows.map((r) => r.flowId));
    const workingDays = await this.calendar.workingDays(user.companyId);
    const span = (a: string | null, b: string | null) => {
      const x = toDayNumber(a); const y = toDayNumber(b);
      if (x == null || y == null) return null;
      let n = 0;
      for (let d = x + 1; d <= y; d++) if (isWorkingDay(d, workingDays)) n++;
      return n;
    };
    return {
      today, workingDays, truncated: reg.rows.length > SAMPLE_TNA_MAX,
      samples: rows.map((r) => {
        const st = states.get(r.flowId)!;
        const sums = summarizeTasks(st.tasks, st.entries, st.handovers, st.inspections, today);
        return {
          ...r,
          processes: [...st.tasks].sort((a, b) => a.itemNo - b.itemNo).map((t: any) => {
            const x = sums.get(t.id)!;
            const completed = x.state === 'completed';
            return {
              id: t.id, itemNo: t.itemNo, previousItemNo: t.previousItemNo, processId: t.processId ?? null, processCode: t.processCode ?? null,
              name: t.processName ?? t.explanation ?? `Item ${t.itemNo}`, department: t.departmentName ?? null, unitCode: t.unitCode, plannedQty: t.plannedQty,
              good: x.good, pending: x.pending, plannedStart: t.plannedStart, plannedEnd: t.plannedEnd, actualStart: t.actualStart, actualEnd: t.actualEnd,
              plannedDuration: span(t.plannedStart, t.plannedEnd), actualDuration: completed ? span(t.actualStart, t.actualEnd) : null,
              state: x.state, delayed: x.delayed, delayDays: x.delayDays, completion: Math.round(x.progress * 10000) / 100,
              latestInspection: x.latestInspection, inspectionRequired: !!t.inspectionRequired, closeReason: t.closeReason ?? null,
            };
          }),
        };
      }),
    };
  }

  // ── Re-plan following processes (user decision 2026-12-14: preview, then confirm) ──
  // A late process pushes the not-started processes after it (Previous Order No.) forward, keeping their working-day
  // durations (replan-followers.ts); the flow's Delivery follows (first working day after the last end). Actual dates
  // are never changed; started / completed processes keep their planned dates. Only the active flow.

  private async replanOf(s: FlowState, companyId: string) {
    const today = localToday();
    const sums = this.summaries(s, today);
    const tasks: (ReplanTask & { name: string })[] = s.tasks.map((t) => ({
      key: t.id, itemNo: t.itemNo, previousItemNo: t.previousItemNo, plannedStart: t.plannedStart, plannedEnd: t.plannedEnd,
      actualStart: t.actualStart, actualEnd: t.actualEnd, completed: sums.get(t.id)!.state === 'completed', editable: true,
      name: t.processName ?? t.explanation ?? `Item ${t.itemNo}`,
    }));
    const workingDays = await this.calendar.workingDays(companyId);
    const { changes } = replanFollowers(tasks, today, workingDays);
    const moved = new Map(changes.map((c) => [c.key, c.to]));
    const lastEnd = Math.max(...tasks.map((t) => toDayNumber(moved.get(t.key)?.end ?? t.plannedEnd) ?? -Infinity));
    const deliveryDate = Number.isFinite(lastEnd) ? fromDayNumber(addWorkingDays(lastEnd, 1, workingDays)) : s.flow.deliveryDate;
    const name = new Map(tasks.map((t) => [t.itemNo, t.name]));
    return {
      flowId: s.flow.id, today, version: replanVersion(tasks),
      deliveryDate: { from: s.flow.deliveryDate, to: changes.length && deliveryDate && (!s.flow.deliveryDate || deliveryDate > s.flow.deliveryDate) ? deliveryDate : s.flow.deliveryDate },
      changes: changes.map((c) => ({ ...c, taskId: c.key, processName: name.get(c.itemNo) ?? null, afterName: name.get(c.after) ?? null })),
    };
  }

  async previewReplan(user: User, flowId: string) {
    await assertSampleProduction(this.prisma);
    const [row] = await this.prisma.$queryRaw<{ branchId: string; status: string }[]>(Prisma.sql`SELECT "branchId", status FROM "SampleFlow" WHERE id = ${flowId}`);
    if (!row || !(await this.branches(user.companyId)).includes(row.branchId)) throw new NotFoundException('Sampling flow not found');
    const s = await this.loadState(this.prisma, flowId);
    const sample = await this.prisma.sampleCard.findUnique({ where: { id: s.flow.sampleCardId }, select: { sampleNumber: true } });
    return { ...(await this.replanOf(s, user.companyId)), sampleNumber: sample?.sampleNumber ?? null, active: row.status === 'active' };
  }

  async applyReplan(user: User, flowId: string, dto: { version?: unknown }) {
    await assertSampleProduction(this.prisma);
    const version = String(dto?.version ?? '').trim();
    if (!version) throw new BadRequestException('Preview the re-plan first');
    return this.prisma.$transaction(async (tx) => {
      const s = await this.lockFlow(tx, flowId, user);
      const r = await this.replanOf(s, user.companyId);
      if (r.version !== version) throw new ConflictException({ message: 'The dates changed since the preview. Review the re-plan again.', preview: r });
      if (!r.changes.length) return { ...r, applied: 0 };
      for (const c of r.changes) {
        await tx.$executeRaw(Prisma.sql`UPDATE "SampleFlowTask" SET "plannedStart" = ${c.to.start}::date, "plannedEnd" = ${c.to.end}::date, "updatedAt" = now() WHERE id = ${c.taskId} AND "flowId" = ${flowId}`);
      }
      if (r.deliveryDate.to && r.deliveryDate.to !== r.deliveryDate.from) {
        await tx.$executeRaw(Prisma.sql`UPDATE "SampleFlow" SET "deliveryDate" = ${r.deliveryDate.to}::date, "updatedAt" = now() WHERE id = ${flowId}`);
      }
      await this.audit(tx, flowId, null, 'replan', {
        moved: r.changes.map((c) => ({ process: c.processName, itemNo: c.itemNo, after: c.afterName, from: c.from, to: c.to, shiftDays: c.shiftDays })),
        deliveryDate: r.deliveryDate,
      }, user);
      return { ...r, applied: r.changes.length };
    });
  }

  async detail(user: User, flowId: string) {
    await assertSampleProduction(this.prisma);
    const [row] = await this.prisma.$queryRaw<{ branchId: string }[]>(Prisma.sql`SELECT "branchId" FROM "SampleFlow" WHERE id = ${flowId}`);
    if (!row || !(await this.branches(user.companyId)).includes(row.branchId)) throw new NotFoundException('Sampling flow not found');
    return this.view(await this.loadState(this.prisma, flowId));
  }

  private async view(s: FlowState) {
    const today = localToday();
    const sums = this.summaries(s, today);
    const ov = flowOverview(s.tasks, sums);
    const card = await this.prisma.sampleCard.findUnique({
      where: { id: s.flow.sampleCardId },
      select: {
        id: true, sampleNumber: true, title: true, quantity: true, dueDate: true,
        customer: { select: { id: true, name: true } },
        department: { select: { id: true, name: true } }, styleCard: { select: { id: true, styleNumber: true } },
        designer: { select: { id: true, name: true } }, representative: { select: { id: true, name: true } },
      },
    });
    const colorway = (await readFlowColorways(this.prisma, [s.flow.id])).get(s.flow.id) ?? null;
    const account = (await customerAccountLinkReady(this.prisma)) ? (await readCustomerAccounts(this.prisma, 'SampleCard', [s.flow.sampleCardId])).get(s.flow.sampleCardId) ?? null : null;
    const userIds = [...new Set([
      ...s.entries.map((e) => e.createdBy), ...s.handovers.flatMap((h) => [h.issuedBy, h.receivedBy]), ...s.inspections.map((i) => i.createdBy),
      ...s.tasks.map((t) => t.completedBy),
    ].filter((x): x is string => !!x))];
    const users = new Map((userIds.length ? await this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : []).map((u) => [u.id, u.name]));
    const empIds = [...new Set([...s.entries.map((e) => e.employeeId), ...s.inspections.map((i) => i.inspectorId)].filter((x): x is string => !!x))];
    const emps = new Map((empIds.length ? await this.prisma.employeeCard.findMany({ where: { id: { in: empIds } }, select: { id: true, employeeNumber: true, name: true } }) : []).map((e) => [e.id, e]));
    const audit = await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT a.*, u.name AS "actorName" FROM "SampleProductionAudit" a LEFT JOIN "User" u ON u.id = a."actorId" WHERE a."flowId" = ${s.flow.id} ORDER BY a.at DESC LIMIT 200`);
    const reversed = new Set(s.entries.filter((e) => e.reversalOf).map((e) => e.reversalOf!));
    const label = (taskId: string) => { const t = s.tasks.find((x) => x.id === taskId); return t ? (t.processName ?? t.explanation ?? `Item ${t.itemNo}`) : null; };
    return {
      today,
      // Sample Type comes from the PLM Template: the types chosen when the flow was started.
      flow: {
        ...s.flow, colorway,
        sampleTypes: s.flow.sampleTypeIds.length
          ? await this.prisma.styleSampleType.findMany({ where: { id: { in: s.flow.sampleTypeIds } }, select: { id: true, name: true }, orderBy: [{ sequence: 'asc' }, { name: 'asc' }] })
          : [],
      },
      card: card ? { ...card, customerName: account?.name ?? card.customer?.name ?? null } : null,
      overview: ov,
      processes: s.tasks.map((t) => {
        const { taskId: _t, itemNo: _i, unitCode: _u, plannedQty: _p, ...q } = sums.get(t.id)!;
        return {
        id: t.id, itemNo: t.itemNo, previousItemNo: t.previousItemNo, name: t.processName ?? t.explanation ?? `Item ${t.itemNo}`,
        processCode: t.processCode, department: t.departmentName, unitId: t.unitId, unitCode: t.unitCode, plannedQty: t.plannedQty,
        inspectionRequired: t.inspectionRequired, plannedStart: t.plannedStart, plannedEnd: t.plannedEnd, actualStart: t.actualStart, actualEnd: t.actualEnd,
        status: t.status, closeReason: t.closeReason, completedBy: t.completedBy ? users.get(t.completedBy) ?? null : null,
        followers: s.tasks.filter((x) => x.previousItemNo === t.itemNo).map((x) => x.id),
        ...q,
        };
      }),
      entries: s.entries.map((e) => ({
        ...e, process: label(e.taskId), createdByName: users.get(e.createdBy) ?? null, reversed: reversed.has(e.id),
        employee: e.employeeId ? emps.get(e.employeeId) ?? null : null,
      })),
      handovers: s.handovers.map((h) => ({
        ...h, from: label(h.fromTaskId), to: label(h.toTaskId), issuedByName: users.get(h.issuedBy) ?? null, receivedByName: h.receivedBy ? users.get(h.receivedBy) ?? null : null,
      })),
      inspections: s.inspections.map((i) => ({ ...i, process: label(i.taskId), createdByName: users.get(i.createdBy) ?? null, inspector: i.inspectorId ? emps.get(i.inspectorId) ?? null : null })),
      audit: audit.map((a) => ({ id: a.id, taskId: a.taskId, process: a.taskId ? label(a.taskId) : null, action: a.action, details: a.details, actor: a.actorName, at: new Date(a.at).toISOString() })),
    };
  }

  // ── writes ──
  /** A process's Unit / Planned Qty / inspection flag. The Unit can't change once quantities were recorded in it. */
  async setPlan(user: User, flowId: string, taskId: string, dto: { unitId?: unknown; plannedQty?: unknown; inspectionRequired?: unknown }) {
    await assertSampleProduction(this.prisma);
    const unit = dto.unitId === undefined ? undefined : await this.resolveUnit(dto.unitId);
    const planned = dto.plannedQty === undefined ? undefined : rule(() => qty(dto.plannedQty, 'Planned Qty', { positive: true, optional: true }));
    const inspection = dto.inspectionRequired === undefined ? undefined : dto.inspectionRequired === true || dto.inspectionRequired === 'true';
    await this.prisma.$transaction(async (tx) => {
      const s = await this.lockFlow(tx, flowId, user);
      const t = this.task(s, taskId);
      if (t.status === 'completed') throw new BadRequestException('This process is completed; reopen it to change its plan.');
      const used = s.entries.some((e) => e.taskId === t.id) || s.handovers.some((h) => (h.fromTaskId === t.id || (h.toTaskId === t.id && h.status === 'received')) && h.status !== 'cancelled');
      if (unit !== undefined && (unit?.id ?? null) !== t.unitId && used) throw new BadRequestException('Quantities were already recorded in this process\'s unit; its Unit can\'t change.');
      await tx.$executeRaw(Prisma.sql`
        UPDATE "SampleFlowTask" SET
          "unitId" = ${unit === undefined ? t.unitId : unit?.id ?? null}, "unitCode" = ${unit === undefined ? t.unitCode : unit?.code ?? null},
          "plannedQty" = ${planned === undefined ? t.plannedQty : planned}, "inspectionRequired" = ${inspection === undefined ? t.inspectionRequired : inspection},
          "updatedAt" = now()
        WHERE id = ${t.id}`);
      await this.audit(tx, flowId, t.id, 'plan', {
        unit: unit === undefined ? undefined : unit?.code ?? null, plannedQty: planned, inspectionRequired: inspection,
        before: { unit: t.unitCode, plannedQty: t.plannedQty, inspectionRequired: t.inspectionRequired },
      }, user);
    });
    return this.detail(user, flowId);
  }

  async addEntry(user: User, flowId: string, dto: any) {
    await assertSampleProduction(this.prisma);
    const requestKey = key(dto?.requestKey);
    const entryDate = this.notFuture(validDay(dto?.entryDate, 'Production Date'), 'Production Date');
    const e = rule(() => ({
      input: qty(dto?.inputQty, 'Input Qty', { positive: true })!,
      good: qty(dto?.goodQty ?? 0, 'Good Qty')!, rejected: qty(dto?.rejectedQty ?? 0, 'Rejected Qty')!, rework: qty(dto?.reworkQty ?? 0, 'Rework Qty')!,
    }));
    const employeeId = await this.employee(dto?.employeeId, user);
    const fields = { shift: text(dto?.shift, 'Shift', 40), team: text(dto?.team, 'Team', 100), machine: text(dto?.machine, 'Machine', 100), remarks: text(dto?.remarks, 'Remarks', 1000) };
    await this.prisma.$transaction(async (tx) => {
      const s = await this.lockFlow(tx, flowId, user);
      if (await this.replayed(tx, 'SampleProductionEntry', requestKey, flowId)) return;
      const t = this.task(s, dto?.taskId);
      rule(() => checkEntry(t, this.summaries(s).get(t.id)!, e));
      const id = randomUUID();
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO "SampleProductionEntry" (id, "flowId", "taskId", "entryDate", shift, "inputQty", "goodQty", "rejectedQty", "reworkQty", "unitCode", team, "employeeId", machine, remarks, "requestKey", "branchId", "createdBy")
        VALUES (${id}, ${flowId}, ${t.id}, ${entryDate}::date, ${fields.shift}, ${e.input}, ${e.good}, ${e.rejected}, ${e.rework}, ${t.unitCode}, ${fields.team}, ${employeeId}, ${fields.machine}, ${fields.remarks}, ${requestKey}, ${s.flow.branchId}, ${user.id})`);
      if (t.status === 'planned') await tx.$executeRaw(Prisma.sql`UPDATE "SampleFlowTask" SET status = 'started', "actualStart" = COALESCE("actualStart", ${entryDate}::date), "updatedAt" = now() WHERE id = ${t.id}`);
      await this.audit(tx, flowId, t.id, 'entry', { entryId: id, entryDate, ...e, unit: t.unitCode }, user);
    });
    return this.detail(user, flowId);
  }

  async reverseEntry(user: User, flowId: string, entryId: string, dto: any) {
    await assertSampleProduction(this.prisma);
    const reason = text(dto?.reason, 'Reason', 500);
    if (!reason) throw new BadRequestException('Give a reason for the correction.');
    await this.prisma.$transaction(async (tx) => {
      const s = await this.lockFlow(tx, flowId, user);
      const orig = s.entries.find((x) => x.id === entryId);
      if (!orig) throw new NotFoundException('Production entry not found on this flow');
      if (orig.reversalOf) throw new BadRequestException('A correction can\'t itself be reversed.');
      if (s.entries.some((x) => x.reversalOf === orig.id)) throw new BadRequestException('This entry was already reversed.');
      const t = this.task(s, orig.taskId);
      rule(() => checkReversal(t, this.summaries(s).get(t.id)!, { input: orig.inputQty, good: orig.goodQty, rejected: orig.rejectedQty, rework: orig.reworkQty }));
      const id = randomUUID();
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO "SampleProductionEntry" (id, "flowId", "taskId", "entryDate", shift, "inputQty", "goodQty", "rejectedQty", "reworkQty", "unitCode", team, "employeeId", machine, remarks, "reversalOf", reason, "branchId", "createdBy")
        VALUES (${id}, ${flowId}, ${t.id}, ${localToday()}::date, ${orig.shift}, ${-orig.inputQty}, ${-orig.goodQty}, ${-orig.rejectedQty}, ${-orig.reworkQty}, ${orig.unitCode}, ${orig.team}, ${orig.employeeId}, ${orig.machine}, ${null}, ${orig.id}, ${reason}, ${s.flow.branchId}, ${user.id})`);
      await this.audit(tx, flowId, t.id, 'entry-reversed', { entryId: orig.id, reversalId: id, reason }, user);
    });
    return this.detail(user, flowId);
  }

  async issueHandover(user: User, flowId: string, dto: any) {
    await assertSampleProduction(this.prisma);
    const requestKey = key(dto?.requestKey);
    const issuedOn = this.notFuture(validDay(dto?.issuedOn, 'Handover Date'), 'Handover Date');
    const q = rule(() => qty(dto?.qty, 'Handover Qty', { positive: true })!);
    const remarks = text(dto?.remarks, 'Remarks', 1000);
    await this.prisma.$transaction(async (tx) => {
      const s = await this.lockFlow(tx, flowId, user);
      if (await this.replayed(tx, 'SampleHandover', requestKey, flowId)) return;
      const from = this.task(s, dto?.fromTaskId);
      const to = this.task(s, dto?.toTaskId);
      rule(() => checkHandover(from, this.summaries(s).get(from.id)!, to, q));
      const id = randomUUID();
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO "SampleHandover" (id, "flowId", "fromTaskId", "toTaskId", qty, "fromUnitCode", "issuedOn", "issuedBy", remarks, "requestKey", "branchId")
        VALUES (${id}, ${flowId}, ${from.id}, ${to.id}, ${q}, ${from.unitCode}, ${issuedOn}::date, ${user.id}, ${remarks}, ${requestKey}, ${s.flow.branchId})`);
      await this.audit(tx, flowId, from.id, 'handover-issued', { handoverId: id, to: to.itemNo, qty: q, unit: from.unitCode, issuedOn }, user);
    });
    return this.detail(user, flowId);
  }

  async receiveHandover(user: User, flowId: string, handoverId: string, dto: any) {
    await assertSampleProduction(this.prisma);
    const receivedOn = this.notFuture(validDay(dto?.receivedOn, 'Receipt Date'), 'Receipt Date');
    const r = rule(() => {
      const received = qty(dto?.receivedQty, 'Received Qty', { positive: true })!;
      const rejected = qty(dto?.rejectedQty ?? 0, 'Rejected Qty')!;
      const accepted = dto?.acceptedQty === undefined || dto?.acceptedQty === '' ? Math.round((received - rejected) * 1000) / 1000 : qty(dto.acceptedQty, 'Accepted Qty')!;
      return { received, accepted, rejected };
    });
    const remarks = text(dto?.remarks, 'Remarks', 1000);
    await this.prisma.$transaction(async (tx) => {
      const s = await this.lockFlow(tx, flowId, user);
      const h = s.handovers.find((x) => x.id === handoverId);
      if (!h) throw new NotFoundException('Handover not found on this flow');
      const to = this.task(s, h.toTaskId);
      rule(() => checkReceive(h, to, r));
      if (h.issuedOn > receivedOn) throw new BadRequestException('The receipt date can\'t be before the handover date.');
      await tx.$executeRaw(Prisma.sql`
        UPDATE "SampleHandover" SET status = 'received', "receivedOn" = ${receivedOn}::date, "receivedBy" = ${user.id}, "receivedQty" = ${r.received},
          "acceptedQty" = ${r.accepted}, "rejectedQty" = ${r.rejected}, "toUnitCode" = ${to.unitCode}, "receiveRemarks" = ${remarks}
        WHERE id = ${h.id} AND status = 'issued'`);
      await this.audit(tx, flowId, to.id, 'handover-received', { handoverId: h.id, ...r, unit: to.unitCode, receivedOn }, user);
    });
    return this.detail(user, flowId);
  }

  async cancelHandover(user: User, flowId: string, handoverId: string, dto: any) {
    await assertSampleProduction(this.prisma);
    const reason = text(dto?.reason, 'Reason', 500);
    await this.prisma.$transaction(async (tx) => {
      const s = await this.lockFlow(tx, flowId, user);
      const h = s.handovers.find((x) => x.id === handoverId);
      if (!h) throw new NotFoundException('Handover not found on this flow');
      if (h.status !== 'issued') throw new BadRequestException(h.status === 'received' ? 'A received handover can\'t be cancelled.' : 'This handover was already cancelled.');
      await tx.$executeRaw(Prisma.sql`UPDATE "SampleHandover" SET status = 'cancelled', "cancelledBy" = ${user.id}, "cancelledAt" = now() WHERE id = ${h.id} AND status = 'issued'`);
      await this.audit(tx, flowId, h.fromTaskId, 'handover-cancelled', { handoverId: h.id, reason }, user);
    });
    return this.detail(user, flowId);
  }

  async addInspection(user: User, flowId: string, dto: any) {
    await assertSampleProduction(this.prisma);
    const requestKey = key(dto?.requestKey);
    const inspectedOn = this.notFuture(validDay(dto?.inspectedOn, 'Inspection Date'), 'Inspection Date');
    const result = dto?.result === 'pass' || dto?.result === 'fail' ? dto.result : null;
    if (!result) throw new BadRequestException('Choose Pass or Fail.');
    const q = rule(() => ({ accepted: qty(dto?.acceptedQty, 'Accepted Qty', { optional: true }), rejected: qty(dto?.rejectedQty, 'Rejected Qty', { optional: true }) }));
    const checklist = Array.isArray(dto?.checklist) ? dto.checklist.slice(0, 50).map((c: any) => ({ item: text(c?.item, 'Checklist item', 200) ?? '', ok: c?.ok === true, note: text(c?.note, 'Checklist note', 300) })) : [];
    const inspectorId = await this.employee(dto?.inspectorId, user);
    const fields = {
      defectCategory: text(dto?.defectCategory, 'Defect Category', 100), defectDescription: text(dto?.defectDescription, 'Defect Description', 1000),
      remarks: text(dto?.remarks, 'Remarks', 1000), reworkRequired: dto?.reworkRequired === true,
    };
    if (result === 'fail' && !fields.defectCategory && !fields.defectDescription) throw new BadRequestException('Describe the defect of a failed inspection.');
    await this.prisma.$transaction(async (tx) => {
      const s = await this.lockFlow(tx, flowId, user);
      if (await this.replayed(tx, 'SampleInspection', requestKey, flowId)) return;
      const t = this.task(s, dto?.taskId);
      const id = randomUUID();
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO "SampleInspection" (id, "flowId", "taskId", "inspectedOn", "inspectorId", result, checklist, "defectCategory", "defectDescription", "acceptedQty", "rejectedQty", "reworkRequired", remarks, "requestKey", "branchId", "createdBy")
        VALUES (${id}, ${flowId}, ${t.id}, ${inspectedOn}::date, ${inspectorId}, ${result}, ${JSON.stringify(checklist)}::jsonb, ${fields.defectCategory}, ${fields.defectDescription}, ${q.accepted}, ${q.rejected}, ${fields.reworkRequired}, ${fields.remarks}, ${requestKey}, ${s.flow.branchId}, ${user.id})`);
      await this.audit(tx, flowId, t.id, 'inspection', { inspectionId: id, result, inspectedOn }, user);
    });
    return this.detail(user, flowId);
  }

  async completeTask(user: User, flowId: string, taskId: string, dto: any) {
    await assertSampleProduction(this.prisma);
    const reason = text(dto?.reason, 'Reason', 500);
    const completedOn = this.notFuture(dto?.completedOn ? validDay(dto.completedOn, 'Completion Date') : localToday(), 'Completion Date');
    await this.prisma.$transaction(async (tx) => {
      const s = await this.lockFlow(tx, flowId, user);
      const t = this.task(s, taskId);
      const sum = this.summaries(s).get(t.id)!;
      rule(() => checkComplete(t, sum, reason));
      if (t.actualStart && completedOn < t.actualStart) throw new BadRequestException('The completion date can\'t be before the process started.');
      const short = (sum.pending ?? 0) > 0;
      await tx.$executeRaw(Prisma.sql`
        UPDATE "SampleFlowTask" SET status = 'completed', "actualStart" = COALESCE("actualStart", ${completedOn}::date), "actualEnd" = ${completedOn}::date,
          "closeReason" = ${short ? reason : null}, "completedBy" = ${user.id}, "updatedAt" = now()
        WHERE id = ${t.id}`);
      await this.audit(tx, flowId, t.id, 'completed', { completedOn, good: sum.good, planned: sum.plannedQty, short, reason: short ? reason : null }, user);
    });
    return this.detail(user, flowId);
  }

  async reopenTask(user: User, flowId: string, taskId: string, dto: any) {
    await assertSampleProduction(this.prisma);
    const reason = text(dto?.reason, 'Reason', 500);
    if (!reason) throw new BadRequestException('Give a reason to reopen the process.');
    await this.prisma.$transaction(async (tx) => {
      const s = await this.lockFlow(tx, flowId, user);
      const t = this.task(s, taskId);
      if (t.status !== 'completed') throw new BadRequestException('This process is not completed.');
      await tx.$executeRaw(Prisma.sql`UPDATE "SampleFlowTask" SET status = 'started', "actualEnd" = NULL, "closeReason" = NULL, "completedBy" = NULL, "updatedAt" = now() WHERE id = ${t.id}`);
      await this.audit(tx, flowId, t.id, 'reopened', { reason, closeReason: t.closeReason, actualEnd: t.actualEnd }, user);
    });
    return this.detail(user, flowId);
  }

  /** The same request key already wrote a row: on this flow → a retried click (nothing more to do); elsewhere → refused. */
  private async replayed(tx: Tx, table: 'SampleProductionEntry' | 'SampleHandover' | 'SampleInspection', requestKey: string, flowId: string) {
    const [r] = await tx.$queryRaw<{ flowId: string }[]>(Prisma.sql`SELECT "flowId" FROM ${Prisma.raw(`"${table}"`)} WHERE "requestKey" = ${requestKey}`);
    if (!r) return false;
    if (r.flowId !== flowId) throw new ConflictException('That request was already used for another flow.');
    return true;
  }
}

function emptyKpis() {
  return { total: 0, notStarted: 0, inProduction: 0, completed: 0, blocked: 0, delayed: 0, awaitingReceipt: 0 };
}

/** Top Customers chart: the five customers with the most samples (no customer = left out). */
function topCustomers(rows: { customer: string | null }[]) {
  const n = new Map<string, number>();
  for (const r of rows) if (r.customer) n.set(r.customer, (n.get(r.customer) ?? 0) + 1);
  return [...n].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 5);
}

/** Production Trend chart: samples started (flow Start Date) and completed (last process done) per week, Monday
 *  to Sunday. The weeks of the From–To range (the last 12 at most); without a range the last 6 up to today. */
function weeklyTrend(rows: { startDate: string | null; completedOn: string | null }[], from: string | null, to: string | null, today: string) {
  const DAY = 86_400_000;
  const n = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / DAY);
  const monday = (x: number) => x - ((new Date(x * DAY).getUTCDay() + 6) % 7);
  const last = monday(n(to ?? today));
  const first = Math.max(monday(n(from ?? new Date((last - 35) * DAY).toISOString().slice(0, 10))), last - 77);
  const weeks: { weekStart: string; started: number; completed: number }[] = [];
  for (let w = first; w <= last; w += 7) weeks.push({ weekStart: new Date(w * DAY).toISOString().slice(0, 10), started: 0, completed: 0 });
  const slot = (d: string | null) => (d ? weeks[(monday(n(d)) - first) / 7] : undefined);
  for (const r of rows) {
    const s = slot(r.startDate); if (s) s.started++;
    const c = slot(r.completedOn); if (c) c.completed++;
  }
  return weeks;
}

export type { TaskSummary };
