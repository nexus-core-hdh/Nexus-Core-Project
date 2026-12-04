import { BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { PlmDefinitionsService } from './plm-definitions.service';
import { PlmOperationsService } from './plm-operations.service';
import { computeSchedule, orderSavedTasks, toDayNumber, type ScheduleTaskInput } from './sample-flow-schedule';
import { CompanyCalendarService } from '../company/company-calendar.service';
import { assertAssignableResources, assertPlmResourceLink, readResourceLinks, writeResourceLinks, type ResourceRef } from './plm-resource-link';

// Sample Card → Start Sampling Flow (2026-12-01).
//
//   1. Template picker  — the company's in-use PLM Templates whose Department IS the Sample Card's saved
//                         Department (templates without a Department are not offered — user's decision).
//   2. Sample Types     — the distinct Sample Types on the chosen template's in-use detail lines.
//   3. Request Tasks    — the chosen template's in-use detail lines of the selected Sample Types (lines with
//                         no Sample Type belong to every selection), with the template's own Item No, Previous
//                         Order No, Process, Activity explanation, Mandatory, Duration and Resource, scheduled
//                         by sample-flow-schedule.ts. Nothing is written until Confirm.
//   4. Confirm          — ONE transaction: the flow and its tasks, recomputed here from the saved template (the
//                         browser only sends the user's choices: start dates of root tasks, durations,
//                         resources, removed rows, quantity). Idempotent by `requestKey`; at most one ACTIVE
//                         flow per Sample Card (partial unique index).
//   Sidebar actions     — Next / Previous Step, Revise (a new version; the old one is kept as "revised"),
//                         Request Task (a PLM Task, the existing task pipeline), Cancel Sampling Flow.
//
// Tables: SampleFlow / SampleFlowTask — migration 20261201000000_sample_flow (applied to development 2026-12-01).
// A database without it: the flow endpoints answer 503 with that explanation (the template picker still works).

export const SAMPLE_FLOW_MIGRATION = '20261201000000_sample_flow';
export const SAMPLE_FLOW_MISSING =
  `The sampling flow isn't available yet: this database doesn't have the Sampling Flow tables (migration ${SAMPLE_FLOW_MIGRATION} is not applied). Ask an administrator to apply it.`;

type User = { id: string; companyId: string; branchId?: string | null };

export interface FlowTaskChoice {
  /** The template detail line id. */
  key: string;
  /** Root tasks only: its own start date (YYYY-MM-DD). */
  start?: string | null;
  duration?: number | null;
  /** A Resource Card (MA_Resource RecId) — undefined = keep the template's resource; null = none. */
  resourceId?: number | null;
  /** Legacy Employee Card resource (templates saved before Resource Cards) — undefined = the template's; null = none. */
  resourceEmployeeId?: string | null;
  /** This flow's Previous Order No (an Item No) — undefined = the template line's; null / "" = none (a root task).
   *  The template itself is never changed. */
  previousOrderNo?: string | number | null;
  deleted?: boolean;
}

export interface CreateFlowDto {
  requestKey: string;
  templateId: string;
  sampleTypeIds: string[];
  startDate: string;
  sampleQuantity: number;
  tasks?: FlowTaskChoice[];
  /** Revise: the active flow this new version replaces. */
  previousFlowId?: string | null;
}

/** One shape for a task's resource: a Resource Card (kind 'resource', MA_Resource RecId) or, for templates saved
 *  before Resource Cards, an Employee Card (kind 'employee', EmployeeCard id). Never mixed. */
export type FlowResource =
  | { kind: 'resource'; id: number; code: string | null; name: string | null; resourceType: number | null; inUse: boolean }
  | { kind: 'employee'; id: string; code: string; name: string };
function resourceOf(card: ResourceRef | undefined, emp: { id: string; employeeNumber: string; name: string } | null | undefined): FlowResource | null {
  if (card) return { kind: 'resource', ...card };
  return emp ? { kind: 'employee', id: emp.id, code: emp.employeeNumber, name: emp.name } : null;
}

const dateOut = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
const dateIn = (s: string) => new Date(`${s}T00:00:00.000Z`);

@Injectable()
export class SampleFlowService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly defs: PlmDefinitionsService,
    private readonly ops: PlmOperationsService,
    private readonly calendar: CompanyCalendarService,
  ) {}

  // ── availability ──
  private static ready = false;
  async tablesReady(): Promise<boolean> {
    if (SampleFlowService.ready) return true;
    const rows = await this.prisma.$queryRaw<{ n: number }[]>(Prisma.sql`
      SELECT count(*)::int AS n FROM information_schema.tables
      WHERE table_schema = current_schema() AND table_name IN ('SampleFlow', 'SampleFlowTask')`);
    SampleFlowService.ready = (rows[0]?.n ?? 0) === 2;
    return SampleFlowService.ready;
  }
  private async assertReady() {
    if (!(await this.tablesReady())) throw new ServiceUnavailableException(SAMPLE_FLOW_MISSING);
  }

  // ── company scope ──
  private async companyBranchIds(companyId: string) {
    return (await this.prisma.branch.findMany({ where: { companyId }, select: { id: true } })).map((b) => b.id);
  }

  /** The Sample Card as SAVED (its saved Department is what the picker uses), if it is the user's company's. */
  private async loadCard(cardId: string, user: User) {
    const card = await this.prisma.sampleCard.findFirst({
      where: { id: cardId, branchId: { in: await this.companyBranchIds(user.companyId) } },
      select: { id: true, sampleNumber: true, title: true, branchId: true, departmentId: true, department: { select: { id: true, code: true, name: true } } },
    });
    if (!card) throw new NotFoundException('Sample card not found');
    return card;
  }

  private async eligibleTemplateWhere(card: { departmentId: string | null }, user: User): Promise<Prisma.PlmTemplateWhereInput> {
    return { AND: [await this.defs.templateCompanyScope(user.companyId), { isActive: true }, { departmentId: card.departmentId ?? '__none__' }] };
  }

  // ── 1. template picker ──
  async eligibleTemplates(cardId: string, user: User, search?: string) {
    const card = await this.loadCard(cardId, user);
    if (!card.departmentId) {
      return { department: null, templates: [], message: 'This Sample Card has no Department. Choose its Department and save the card, then start the sampling flow.' };
    }
    const q = String(search ?? '').trim();
    const templates = await this.prisma.plmTemplate.findMany({
      where: { AND: [await this.eligibleTemplateWhere(card, user), ...(q ? [{ OR: [{ code: { contains: q, mode: 'insensitive' as const } }, { name: { contains: q, mode: 'insensitive' as const } }] }] : [])] },
      select: { id: true, code: true, name: true, description: true, department: { select: { id: true, code: true, name: true } } },
      orderBy: [{ code: 'asc' }, { name: 'asc' }],
    });
    return { department: card.department, templates, message: null };
  }

  // ── 2/3. the chosen template's Sample Types and detail lines ──
  async templateForFlow(cardId: string, templateId: string, user: User) {
    const card = await this.loadCard(cardId, user);
    const template = await this.prisma.plmTemplate.findFirst({
      where: { AND: [{ id: templateId }, await this.eligibleTemplateWhere(card, user)] },
      select: {
        id: true, code: true, name: true, department: { select: { id: true, code: true, name: true } },
        lines: {
          orderBy: [{ sequence: 'asc' }, { id: 'asc' }],
          select: {
            id: true, sequence: true, previousOrderNo: true, mandatory: true, duration: true, explanation: true, inUse: true,
            sampleTypeId: true, sampleType: { select: { id: true, code: true, name: true, sequence: true } },
            processId: true, process: { select: { id: true, code: true, name: true } },
            activityTypeId: true, activityType: { select: { id: true, code: true, name: true, explanation: true, durationDay: true, process: { select: { id: true, code: true, name: true } } } },
            resourceEmployee: { select: { id: true, employeeNumber: true, name: true } },
          },
        },
      },
    });
    if (!template) throw new NotFoundException('That PLM Template is not available for this Sample Card\'s Department.');
    // A line's resource: its Resource Card (resourceId → MA_Resource) when linked, else the Employee Card it names.
    const cards = await readResourceLinks(this.prisma, 'PlmTemplateLine', template.lines.map((l) => l.id));
    // Item No = the row number shown in the template's "Item" column (its position, 1-based, all rows).
    const lines = template.lines.map((l, i) => {
      const process = l.process ?? l.activityType?.process ?? null;
      return {
        key: l.id,
        itemNo: i + 1,
        previousOrderNo: l.previousOrderNo ?? null,
        inUse: l.inUse,
        sampleTypeId: l.sampleTypeId,
        sampleType: l.sampleType ? { id: l.sampleType.id, code: l.sampleType.code, name: l.sampleType.name } : null,
        processId: process?.id ?? null,
        process: process ? { id: process.id, code: process.code, name: process.name } : null,
        activityTypeId: l.activityTypeId,
        activity: l.activityType ? { id: l.activityType.id, code: l.activityType.code, name: l.activityType.name } : null,
        explanation: l.explanation || l.activityType?.explanation || l.activityType?.name || null,
        mandatory: l.mandatory,
        // The line's own Duration; else its Activity's default Duration (ActivityTypeCard.durationDay).
        duration: l.duration ?? l.activityType?.durationDay ?? null,
        resource: resourceOf(cards.get(l.id), l.resourceEmployee),
      };
    }).filter((l) => l.inUse);
    const types = new Map<string, { id: string; code: string; name: string; sequence: number; tasks: number }>();
    for (const l of template.lines) {
      if (!l.inUse || !l.sampleType) continue;
      const t = types.get(l.sampleType.id) ?? { ...l.sampleType, tasks: 0 };
      t.tasks += 1;
      types.set(l.sampleType.id, t);
    }
    const sampleTypes = [...types.values()].sort((a, b) => a.sequence - b.sequence || a.code.localeCompare(b.code)).map(({ sequence: _s, ...t }) => t);
    // The company's Working Days: the Request Tasks grid schedules with them, exactly as Confirm will.
    const workingDays = await this.calendar.workingDays(user.companyId);
    return { card: { id: card.id, sampleNumber: card.sampleNumber, department: card.department }, template: { id: template.id, code: template.code, name: template.name, department: template.department }, sampleTypes, lines, workingDays };
  }

  // ── 4. confirm (and revise) ──
  async createFlow(cardId: string, dto: CreateFlowDto, user: User) {
    await this.assertReady();
    const requestKey = String(dto?.requestKey ?? '').trim();
    if (!requestKey || requestKey.length > 100) throw new BadRequestException('A request key is required.');
    const replay = await this.prisma.sampleFlow.findUnique({ where: { requestKey }, select: { id: true, sampleCardId: true } });
    if (replay) {
      if (replay.sampleCardId !== cardId) throw new ConflictException('That request was already used for another Sample Card.');
      return this.getFlow(replay.id); // a repeated / retried Confirm: the flow it already created
    }
    const card = await this.loadCard(cardId, user);
    const tpl = await this.templateForFlow(cardId, dto.templateId, user);

    const selected = Array.isArray(dto.sampleTypeIds) ? dto.sampleTypeIds.map(String) : [];
    if (!selected.length) throw new BadRequestException('Select at least one Sample Type.');
    if (new Set(selected).size !== selected.length) throw new BadRequestException('A Sample Type was selected twice.');
    const offered = new Set(tpl.sampleTypes.map((t) => t.id));
    if (selected.some((id) => !offered.has(id))) throw new BadRequestException('A selected Sample Type is not on this template.');

    const included = tpl.lines.filter((l) => l.sampleTypeId == null || selected.includes(l.sampleTypeId));
    const choices = new Map<string, FlowTaskChoice>();
    for (const c of dto.tasks ?? []) {
      if (!included.some((l) => l.key === c.key)) throw new BadRequestException('A task does not belong to the selected template and Sample Types.');
      choices.set(c.key, c);
    }
    // Previous Order No: the user's for this flow when sent, else the template line's. The scheduler validates it
    // (not an Item No / not in the flow / itself / circular) exactly as the Request Tasks grid does.
    const prevOf = (l: (typeof included)[number]): string | null => {
      const c = choices.get(l.key);
      if (!c || c.previousOrderNo === undefined) return l.previousOrderNo;
      const v = c.previousOrderNo == null ? "" : String(c.previousOrderNo).trim();
      if (v.length > 20) throw new BadRequestException(`Item ${l.itemNo}: Previous Order No is too long.`);
      return v || null;
    };
    const deleted = new Set(included.filter((l) => choices.get(l.key)?.deleted).map((l) => l.key));
    for (const l of included) {
      if (!deleted.has(l.key)) continue;
      if (l.mandatory) throw new BadRequestException(`Item ${l.itemNo} is mandatory and can't be removed.`);
    }
    const kept = included.filter((l) => !deleted.has(l.key));
    for (const l of kept) {
      const p = Number(String(prevOf(l) ?? '').trim());
      const before = included.find((x) => x.itemNo === p);
      if (before && deleted.has(before.key)) throw new BadRequestException(`Item ${before.itemNo} can't be removed: Item ${l.itemNo} follows it.`);
    }
    if (!kept.length) throw new BadRequestException('The flow has no tasks.');

    const quantity = Number(dto.sampleQuantity);
    if (!Number.isInteger(quantity) || quantity < 1) throw new BadRequestException('Sample Quantity must be a whole number of 1 or more.');
    if (toDayNumber(dto.startDate) == null) throw new BadRequestException('Enter a valid Start Date.');

    // Resources: the template's, unless the user assigned a Resource Card / Employee Card of this company or cleared it.
    const finalResource = (l: (typeof kept)[number]) => {
      const c = choices.get(l.key);
      const tplCard = l.resource?.kind === 'resource' ? (l.resource.id as number) : null;
      const tplEmp = l.resource?.kind === 'employee' ? (l.resource.id as string) : null;
      if (c && c.resourceId !== undefined) return { card: c.resourceId == null ? null : Number(c.resourceId), employee: c.resourceEmployeeId !== undefined ? c.resourceEmployeeId : null };
      if (c && c.resourceEmployeeId !== undefined) return { card: null, employee: c.resourceEmployeeId };
      return { card: tplCard, employee: tplEmp };
    };
    const cardIds = kept.map((l) => finalResource(l).card).filter((n): n is number => n != null);
    if (cardIds.length) {
      await assertPlmResourceLink(this.prisma);
      const keptCards = new Set<number>(kept.map((l) => (l.resource?.kind === 'resource' ? (l.resource.id as number) : null)).filter((n): n is number => n != null));
      if (dto.previousFlowId) {
        const prevTasks = await this.prisma.sampleFlowTask.findMany({ where: { flowId: dto.previousFlowId }, select: { id: true } });
        for (const r of (await readResourceLinks(this.prisma, 'SampleFlowTask', prevTasks.map((t) => t.id))).values()) keptCards.add(r.id);
      }
      await assertAssignableResources(this.prisma, cardIds, keptCards);
    }
    const assigned = [...new Set(kept.map((l) => choices.get(l.key)?.resourceEmployeeId).filter((v): v is string => typeof v === 'string' && !!v))];
    if (assigned.length) {
      const ok = await this.prisma.employeeCard.count({ where: { id: { in: assigned }, branchId: { in: await this.companyBranchIds(user.companyId) } } });
      if (ok !== assigned.length) throw new BadRequestException('An assigned resource is not one of this company\'s employees.');
    }

    const inputs: ScheduleTaskInput[] = kept.map((l) => {
      const c = choices.get(l.key);
      return { key: l.key, itemNo: l.itemNo, previousOrderNo: prevOf(l), duration: c && c.duration !== undefined ? c.duration : l.duration, start: c?.start ?? null };
    });
    // The company's current Working Days (the same ones the Request Tasks grid was given).
    const schedule = computeSchedule(inputs, dto.startDate, await this.calendar.workingDays(user.companyId));
    if (schedule.errors.length) throw new BadRequestException(schedule.errors.join(' '));
    const byKey = new Map(kept.map((l) => [l.key, l]));

    try {
      const flowId = await this.prisma.$transaction(async (tx) => {
        // Versions number every flow of the card (a flow started after a cancelled one continues the count).
        let version = ((await tx.sampleFlow.aggregate({ where: { sampleCardId: cardId }, _max: { version: true } }))._max.version ?? 0) + 1;
        let carried = new Map<string, { status: string; actualStart: Date | null; actualEnd: Date | null; plmTaskId: string | null }>();
        if (dto.previousFlowId) {
          const prev = await tx.sampleFlow.findFirst({ where: { id: dto.previousFlowId, sampleCardId: cardId, status: 'active' }, include: { tasks: true } });
          if (!prev) throw new ConflictException('The flow being revised is no longer the active flow of this Sample Card.');
          await tx.sampleFlow.update({ where: { id: prev.id }, data: { status: 'revised' } });
          carried = new Map(prev.tasks.filter((t) => t.templateLineId).map((t) => [t.templateLineId!, { status: t.status, actualStart: t.actualStart, actualEnd: t.actualEnd, plmTaskId: t.plmTaskId }]));
        } else if (await tx.sampleFlow.findFirst({ where: { sampleCardId: cardId, status: 'active' }, select: { id: true } })) {
          throw new ConflictException('This Sample Card already has an active sampling flow.');
        }
        const flow = await tx.sampleFlow.create({
          data: {
            sampleCardId: cardId, templateId: tpl.template.id, templateCode: tpl.template.code, templateName: tpl.template.name,
            sampleTypeIds: selected, version, status: 'active', startDate: dateIn(dto.startDate), deliveryDate: dateIn(schedule.deliveryDate!),
            sampleQuantity: quantity, requestKey, previousFlowId: dto.previousFlowId ?? null, branchId: card.branchId, createdBy: user.id,
            tasks: {
              create: schedule.tasks.map((s, i) => {
                const l = byKey.get(s.key)!;
                const c = choices.get(s.key);
                const before = carried.get(l.key);
                const duration = c && c.duration !== undefined ? c.duration : l.duration;
                return {
                  templateLineId: l.key, itemNo: l.itemNo, previousOrderNo: prevOf(l), previousItemNo: s.predecessorItemNo, sequence: i,
                  sampleTypeId: l.sampleTypeId, processId: l.processId, activityTypeId: l.activityTypeId, explanation: l.explanation,
                  resourceEmployeeId: finalResource(l).employee,
                  mandatory: l.mandatory, duration: duration!, plannedStart: dateIn(s.start!), plannedEnd: dateIn(s.end!),
                  status: before?.status ?? 'planned', actualStart: before?.actualStart ?? null, actualEnd: before?.actualEnd ?? null, plmTaskId: before?.plmTaskId ?? null,
                };
              }),
            },
          },
          select: { id: true, tasks: { select: { id: true, templateLineId: true } } },
        });
        const links = flow.tasks.map((t) => ({ id: t.id, resourceId: finalResource(byKey.get(t.templateLineId!)!).card })).filter((x) => x.resourceId != null);
        if (links.length) await writeResourceLinks(tx, 'SampleFlowTask', links);
        return flow.id;
      });
      return this.getFlow(flowId);
    } catch (e: any) {
      // The same Confirm sent twice at once: whichever lost the race returns the flow the winner created.
      const again = await this.prisma.sampleFlow.findUnique({ where: { requestKey }, select: { id: true } });
      if (again) return this.getFlow(again.id);
      if (e?.code === 'P2002') throw new ConflictException('This Sample Card already has an active sampling flow.');
      throw e;
    }
  }

  // ── read ──
  async getCardFlow(cardId: string, user: User) {
    await this.loadCard(cardId, user);
    if (!(await this.tablesReady())) return { available: false, message: SAMPLE_FLOW_MISSING, flow: null, versions: 0 };
    const active = await this.prisma.sampleFlow.findFirst({ where: { sampleCardId: cardId, status: 'active' }, select: { id: true } });
    const versions = await this.prisma.sampleFlow.count({ where: { sampleCardId: cardId } });
    return { available: true, message: null, flow: active ? await this.getFlow(active.id) : null, versions };
  }

  async getFlow(flowId: string) {
    const f = await this.prisma.sampleFlow.findUnique({
      where: { id: flowId },
      include: {
        tasks: {
          include: {
            process: { select: { id: true, code: true, name: true } },
            sampleType: { select: { id: true, code: true, name: true } },
            resourceEmployee: { select: { id: true, employeeNumber: true, name: true } },
            plmTask: { select: { id: true, taskNumber: true, status: true } },
          },
        },
      },
    });
    if (!f) throw new NotFoundException('Sampling flow not found');
    // Dependency order of the SAVED tasks by their saved dates (never recalculated — a later Working Days change
    // doesn't touch or reorder a saved flow).
    const order = this.orderedTaskIds(f);
    const rank = new Map(order.map((k, i) => [k, i]));
    const cards = await readResourceLinks(this.prisma, 'SampleFlowTask', f.tasks.map((t) => t.id));
    const tasks = [...f.tasks].sort((a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9) || a.itemNo - b.itemNo).map((t) => ({
      id: t.id, itemNo: t.itemNo, previousOrderNo: t.previousOrderNo, previousItemNo: t.previousItemNo, templateLineId: t.templateLineId,
      sampleType: t.sampleType, process: t.process, explanation: t.explanation,
      resource: resourceOf(cards.get(t.id), t.resourceEmployee),
      mandatory: t.mandatory, duration: t.duration, plannedStart: dateOut(t.plannedStart), plannedEnd: dateOut(t.plannedEnd),
      status: t.status, actualStart: dateOut(t.actualStart), actualEnd: dateOut(t.actualEnd), plmTask: t.plmTask,
    }));
    const typeIds = Array.isArray(f.sampleTypeIds) ? (f.sampleTypeIds as string[]) : [];
    const typeRows = typeIds.length ? await this.prisma.styleSampleType.findMany({ where: { id: { in: typeIds } }, select: { id: true, code: true, name: true } }) : [];
    const sampleTypes = typeIds.map((id) => typeRows.find((t) => t.id === id)).filter(Boolean);
    const current = tasks.find((t) => t.status === 'started') ?? null;
    const stage = tasks.length && tasks.every((t) => t.status === 'completed') ? 'completed' : tasks.some((t) => t.status !== 'planned') ? 'started' : 'planned';
    return {
      id: f.id, sampleCardId: f.sampleCardId, version: f.version, status: f.status, stage,
      template: { id: f.templateId, code: f.templateCode, name: f.templateName }, sampleTypes,
      startDate: dateOut(f.startDate), deliveryDate: dateOut(f.deliveryDate), sampleQuantity: f.sampleQuantity,
      currentTaskId: current?.id ?? null, createdAt: f.createdAt, tasks,
    };
  }

  // ── sidebar actions (each locks the flow row, so a double click can't apply twice) ──
  private async lockActiveFlow(tx: Prisma.TransactionClient, flowId: string, user: User) {
    const branches = await this.companyBranchIds(user.companyId);
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "SampleFlow" WHERE id = ${flowId} FOR UPDATE`);
    const flow = await tx.sampleFlow.findFirst({ where: { id: flowId, branchId: { in: branches } }, include: { tasks: true } });
    if (!flow) throw new NotFoundException('Sampling flow not found');
    if (flow.status !== 'active') throw new ConflictException(`This sampling flow is ${flow.status}; refresh the Sample Card.`);
    return flow;
  }

  private orderedTaskIds(flow: { tasks: { id: string; itemNo: number; previousItemNo: number | null; plannedStart: Date }[] }) {
    return orderSavedTasks(flow.tasks.map((t) => ({ id: t.id, itemNo: t.itemNo, previousItemNo: t.previousItemNo, plannedStart: dateOut(t.plannedStart) }))).map((t) => t.id);
  }

  private today(value?: string) {
    return value && toDayNumber(value) != null ? dateIn(value) : dateIn(new Date().toISOString().slice(0, 10));
  }

  /** Next Step: completes the started task, then starts the next planned task (in schedule order) whose
   *  predecessor is complete. With no task started yet, starts the first one. */
  async nextStep(flowId: string, user: User, today?: string) {
    await this.assertReady();
    await this.prisma.$transaction(async (tx) => {
      const flow = await this.lockActiveFlow(tx, flowId, user);
      const order = this.orderedTaskIds(flow);
      const byId = new Map(flow.tasks.map((t) => [t.id, t]));
      const status = new Map(flow.tasks.map((t) => [t.id, t.status]));
      const day = this.today(today);
      const started = order.find((id) => status.get(id) === 'started');
      if (started) { await tx.sampleFlowTask.update({ where: { id: started }, data: { status: 'completed', actualEnd: day } }); status.set(started, 'completed'); }
      const done = new Set(flow.tasks.filter((t) => status.get(t.id) === 'completed').map((t) => t.itemNo));
      const next = order.find((id) => { const t = byId.get(id)!; return status.get(id) === 'planned' && (t.previousItemNo == null || done.has(t.previousItemNo)); });
      if (next) await tx.sampleFlowTask.update({ where: { id: next }, data: { status: 'started', actualStart: day } });
      else if (!started) throw new BadRequestException('Every task of this flow is already completed.');
    });
    return this.getFlow(flowId);
  }

  /** Previous Step: undoes Next Step — the started task goes back to planned and the last completed task
   *  is started again. */
  async previousStep(flowId: string, user: User) {
    await this.assertReady();
    await this.prisma.$transaction(async (tx) => {
      const flow = await this.lockActiveFlow(tx, flowId, user);
      const order = this.orderedTaskIds(flow);
      const byId = new Map(flow.tasks.map((t) => [t.id, t]));
      const started = order.find((id) => byId.get(id)!.status === 'started');
      const completed = order.filter((id) => byId.get(id)!.status === 'completed');
      if (!started && !completed.length) throw new BadRequestException('There is no earlier step: no task has been started yet.');
      if (started) await tx.sampleFlowTask.update({ where: { id: started }, data: { status: 'planned', actualStart: null } });
      const last = completed[completed.length - 1];
      if (last) await tx.sampleFlowTask.update({ where: { id: last }, data: { status: 'started', actualEnd: null } });
    });
    return this.getFlow(flowId);
  }

  async cancelFlow(flowId: string, user: User) {
    await this.assertReady();
    await this.prisma.$transaction(async (tx) => {
      await this.lockActiveFlow(tx, flowId, user);
      await tx.sampleFlow.update({ where: { id: flowId }, data: { status: 'cancelled', cancelledBy: user.id, cancelledAt: new Date() } });
    });
    return { id: flowId, status: 'cancelled' };
  }

  /** Request Task: raises a PLM Task (the existing task pipeline — PLM → Tasks) for one flow task, once. */
  async requestTask(flowId: string, taskId: string, user: User) {
    await this.assertReady();
    const flow = await this.prisma.sampleFlow.findFirst({
      where: { id: flowId, status: 'active', branchId: { in: await this.companyBranchIds(user.companyId) } },
      include: { sampleCard: { select: { sampleNumber: true, title: true, departmentId: true, branchId: true } } },
    });
    if (!flow) throw new NotFoundException('Sampling flow not found (or no longer active)');
    const task = await this.prisma.sampleFlowTask.findFirst({
      where: { id: taskId, flowId },
      include: { process: { select: { name: true } }, resourceEmployee: { select: { employeeNumber: true, name: true } }, plmTask: { select: { id: true, taskNumber: true } } },
    });
    if (!task) throw new NotFoundException('Task not found on this flow');
    if (task.plmTask) return { created: false, plmTask: task.plmTask };
    // The task's resource: its Resource Card when linked, else its Employee Card.
    const assignee = resourceOf((await readResourceLinks(this.prisma, 'SampleFlowTask', [taskId])).get(taskId), task.resourceEmployee ? { id: '', ...task.resourceEmployee } : null);
    // The flow task's row is locked while its PLM Task is raised, so a second click waits and then finds it.
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "SampleFlowTask" WHERE id = ${taskId} FOR UPDATE`);
      const fresh = await tx.sampleFlowTask.findUnique({ where: { id: taskId }, include: { plmTask: { select: { id: true, taskNumber: true } } } });
      if (fresh?.plmTask) return { created: false, plmTask: fresh.plmTask };
      const created: any = await this.ops.createTask({
        title: `${task.process?.name || task.explanation || `Item ${task.itemNo}`} — ${flow.sampleCard.sampleNumber}`,
        description: [task.explanation, `Sampling flow v${flow.version}, Item ${task.itemNo}`].filter(Boolean).join(' — '),
        taskType: 'sample-flow',
        assignedTo: assignee ? `${assignee.code} - ${assignee.name}` : undefined,
        departmentId: flow.sampleCard.departmentId ?? undefined,
        plannedStart: task.plannedStart, plannedEnd: task.plannedEnd,
      }, flow.sampleCard.branchId, user.id);
      await tx.sampleFlowTask.update({ where: { id: taskId }, data: { plmTaskId: created.id } });
      return { created: true, plmTask: { id: created.id, taskNumber: created.taskNumber } };
    }, { timeout: 15_000 });
  }
}
