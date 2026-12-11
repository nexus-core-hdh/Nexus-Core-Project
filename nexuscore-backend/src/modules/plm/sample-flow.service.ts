import { BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { PlmDefinitionsService } from './plm-definitions.service';
import { PlmOperationsService } from './plm-operations.service';
import { computeSchedule, earliestStartAfter, orderSavedTasks, shiftPastRemoved, toDayNumber, type ScheduleTaskInput } from './sample-flow-schedule';
import { flowsWithProduction, readProductionColumns, resolveLegacyUnit, sampleProductionReady, SAMPLE_PRODUCTION_MISSING } from './sample-production-schema';
import { isPieceUnit, qty, RuleError } from './sample-production.calc';
import { CompanyCalendarService } from '../company/company-calendar.service';
import { assertAssignableResources, assertPlmResourceLink, readResourceLinks, writeResourceLinks, type ResourceRef } from './plm-resource-link';
import {
  FLOW_STARTING, SAMPLE_FLOW_COLORWAY_MISSING, activateWithColorway, activeFlowIdFor, cardColorways, isUniqueViolation,
  readFlowColorways, sampleFlowColorwayReady, type FlowColorway,
} from './sample-flow-colorway';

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
// Colorway-wise flows (2026-12-07, sample-flow-colorway.ts): every flow belongs to ONE of the card's Colorways
// (chosen first in the wizard) and each Colorway has its own independent flow — its own Template, Sample Types,
// Start, tasks, Delivery, steps and versions; at most one ACTIVE flow per Sample Card + Colorway. A revision
// keeps its flow's Colorway. Flows started before that have no Colorway and are kept as they are. Needs the
// staged migration 20261207000000_sample_flow_colorway; without it the card keeps its single flow.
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
  /** Sample Production: the process's Unit (MD_UnitSetItem RecId) — undefined = the template line's; null = none. */
  unitId?: number | string | null;
  /** Sample Production: Planned Qty in that unit — undefined = the default (line Qty, else Sample Quantity for a piece unit). */
  plannedQty?: number | string | null;
  /** Sample Production: a passing inspection is required — undefined = the template line's. */
  inspectionRequired?: boolean;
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
  /** The Colorway (its swatchCardId on the Sample Card) this flow is for. Required for a new flow once Colorway
   *  flows are available; a revision keeps its flow's Colorway (may be omitted, must not differ). */
  colorwayId?: string | null;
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
/** A task that is finished with: completed, or cancelled (kept in the list, counts as done for what follows). */
const DONE = new Set(['completed', 'cancelled']);
export const NEXT_STEP_MODES = ['complete', 'continue', 'cancel'] as const;
export type NextStepMode = (typeof NEXT_STEP_MODES)[number];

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
      select: { id: true, sampleNumber: true, title: true, branchId: true, departmentId: true, colorways: true, department: { select: { id: true, code: true, name: true } } },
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
            id: true, sequence: true, previousOrderNo: true, mandatory: true, duration: true, explanation: true, inUse: true, quantity: true,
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
    // Sample Production (migration 20261210000000_sample_production): each line's Unit and inspection flag.
    const production = await sampleProductionReady(this.prisma);
    const prodCols = await readProductionColumns(this.prisma, 'PlmTemplateLine', template.lines.map((l) => l.id));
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
        ...(production ? {
          unitId: prodCols.get(l.id)?.unitId ?? null, unitCode: prodCols.get(l.id)?.unitCode ?? null,
          inspectionRequired: prodCols.get(l.id)?.inspectionRequired ?? false, quantity: l.quantity == null ? null : Number(l.quantity),
        } : {}),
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
    return { card: { id: card.id, sampleNumber: card.sampleNumber, department: card.department }, template: { id: template.id, code: template.code, name: template.name, department: template.department }, sampleTypes, lines, workingDays, production };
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
    // A flow with production records keeps them; revising it (with its history) comes with Sample Revisions.
    if (dto.previousFlowId && (await flowsWithProduction(this.prisma, { flowIds: [String(dto.previousFlowId)] })).size) {
      throw new ConflictException('This flow already has production records (entries, handovers or inspections), so it cannot be revised here yet: a revision that keeps its production history comes with Sample Revisions.');
    }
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
    const givenPrevOf = (l: (typeof included)[number]): string | null => {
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
    if (!kept.length) throw new BadRequestException('The flow has no tasks.');
    // Auto-shift (the same function the Request Tasks grid shows live): a kept task following a removed one
    // follows the nearest earlier kept row (by Item No) instead; what is saved is the shifted value.
    const shifted = shiftPastRemoved(included.map((l) => ({ key: l.key, itemNo: l.itemNo, previousOrderNo: givenPrevOf(l), removed: deleted.has(l.key) }))).previousOrderNo;
    const prevOf = (l: (typeof included)[number]): string | null => (shifted.has(l.key) ? shifted.get(l.key)! : givenPrevOf(l));

    const quantity = Number(dto.sampleQuantity);
    if (!Number.isInteger(quantity) || quantity < 1) throw new BadRequestException('Sample Quantity must be a whole number of 1 or more.');
    if (toDayNumber(dto.startDate) == null) throw new BadRequestException('Enter a valid Start Date.');

    // Sample Production (migration 20261210000000_sample_production): each process's Unit, Planned Qty and
    // inspection flag — the user's choice, else the template line's Unit / flag; Planned Qty defaults to the line's
    // Qty, else (a piece unit) the Sample Quantity, else blank (set it before recording production).
    const production = await sampleProductionReady(this.prisma);
    const prodChosen = (dto.tasks ?? []).some((c) => c && !c.deleted && (c.unitId !== undefined || c.plannedQty !== undefined || c.inspectionRequired !== undefined));
    if (prodChosen && !production) throw new ServiceUnavailableException(SAMPLE_PRODUCTION_MISSING);
    const plans = new Map<string, { unitId: number | null; unitCode: string | null; plannedQty: number | null; inspectionRequired: boolean }>();
    if (production) {
      const lineCols = await readProductionColumns(this.prisma, 'PlmTemplateLine', kept.map((l) => l.key));
      for (const l of kept) {
        const c = choices.get(l.key);
        const col = lineCols.get(l.key);
        const unit = c && c.unitId !== undefined ? await resolveLegacyUnit(this.prisma, c.unitId) : col?.unitId ? { id: col.unitId, code: col.unitCode ?? String(col.unitId) } : null;
        let plannedQty: number | null;
        try {
          plannedQty = c && c.plannedQty !== undefined ? qty(c.plannedQty, `Item ${l.itemNo}: Planned Qty`, { positive: true, optional: true })
            : (l as any).quantity != null && Number((l as any).quantity) > 0 ? Number((l as any).quantity) : unit && isPieceUnit(unit.code) ? quantity : null;
        } catch (e) { if (e instanceof RuleError) throw new BadRequestException(e.message); throw e; }
        plans.set(l.key, { unitId: unit?.id ?? null, unitCode: unit?.code ?? null, plannedQty, inspectionRequired: c && c.inspectionRequired !== undefined ? c.inspectionRequired === true : col?.inspectionRequired ?? false });
      }
    }

    // The Colorway: one of THIS card's saved Colorways (a new flow), or the revised flow's own (a revision —
    // never changed, even if the Colorway was since renamed or removed on the card).
    const colorwayMode = await sampleFlowColorwayReady(this.prisma);
    const askedColorway = dto.colorwayId == null || String(dto.colorwayId).trim() === '' ? null : String(dto.colorwayId).trim();
    let colorway: FlowColorway = { id: null, name: null };
    if (!colorwayMode) {
      if (askedColorway) throw new ServiceUnavailableException(SAMPLE_FLOW_COLORWAY_MISSING);
    } else if (dto.previousFlowId) {
      colorway = (await readFlowColorways(this.prisma, [String(dto.previousFlowId)])).get(String(dto.previousFlowId)) ?? { id: null, name: null };
      if (askedColorway && askedColorway !== colorway.id) throw new BadRequestException('A revision keeps its flow\'s Colorway; it can\'t be changed.');
    } else {
      if (!askedColorway) throw new BadRequestException('Select a Colorway.');
      const found = cardColorways(card.colorways).find((c) => c.id === askedColorway);
      if (!found) throw new BadRequestException('That Colorway is not on this Sample Card.');
      colorway = { id: found.id, name: found.name };
    }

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
        if (colorwayMode) await tx.$queryRaw(Prisma.sql`SELECT id FROM "SampleCard" WHERE id = ${cardId} FOR UPDATE`); // one Confirm per card at a time
        // Versions number every flow of the card — of the card + Colorway with Colorway flows (a flow started
        // after a cancelled one continues the count).
        const version = (colorwayMode
          ? ((await tx.$queryRaw<{ v: number | null }[]>(Prisma.sql`SELECT max("version")::int AS v FROM "SampleFlow" WHERE "sampleCardId" = ${cardId} AND "colorwayId" IS NOT DISTINCT FROM ${colorway.id}`))[0]?.v ?? 0)
          : ((await tx.sampleFlow.aggregate({ where: { sampleCardId: cardId }, _max: { version: true } }))._max.version ?? 0)) + 1;
        let carried = new Map<string, { status: string; actualStart: Date | null; actualEnd: Date | null; plmTaskId: string | null }>();
        if (dto.previousFlowId) {
          const prev = await tx.sampleFlow.findFirst({ where: { id: dto.previousFlowId, sampleCardId: cardId, status: 'active' }, include: { tasks: true } });
          if (!prev) throw new ConflictException('The flow being revised is no longer the active flow of this Sample Card.');
          if (colorwayMode) {
            const now = (await tx.$queryRaw<{ c: string | null }[]>(Prisma.sql`SELECT "colorwayId" AS c FROM "SampleFlow" WHERE id = ${prev.id}`))[0]?.c ?? null;
            if (now !== colorway.id) throw new ConflictException('The flow being revised changed its Colorway; refresh the Sample Card.');
          }
          await tx.sampleFlow.update({ where: { id: prev.id }, data: { status: 'revised' } });
          carried = new Map(prev.tasks.filter((t) => t.templateLineId).map((t) => [t.templateLineId!, { status: t.status, actualStart: t.actualStart, actualEnd: t.actualEnd, plmTaskId: t.plmTaskId }]));
        } else if (colorwayMode) {
          if (await activeFlowIdFor(tx, cardId, colorway.id)) throw new ConflictException(`Colorway ${colorway.name} already has an active sampling flow.`);
        } else if (await tx.sampleFlow.findFirst({ where: { sampleCardId: cardId, status: 'active' }, select: { id: true } })) {
          throw new ConflictException('This Sample Card already has an active sampling flow.');
        }
        const flow = await tx.sampleFlow.create({
          data: {
            sampleCardId: cardId, templateId: tpl.template.id, templateCode: tpl.template.code, templateName: tpl.template.name,
            sampleTypeIds: selected, version, status: colorwayMode ? FLOW_STARTING : 'active', startDate: dateIn(dto.startDate), deliveryDate: dateIn(schedule.deliveryDate!),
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
        for (const t of flow.tasks) {
          const p = plans.get(t.templateLineId!);
          if (p) await tx.$executeRaw(Prisma.sql`UPDATE "SampleFlowTask" SET "unitId" = ${p.unitId}, "unitCode" = ${p.unitCode}, "plannedQty" = ${p.plannedQty}, "inspectionRequired" = ${p.inspectionRequired} WHERE id = ${t.id}`);
        }
        if (colorwayMode) await activateWithColorway(tx, flow.id, colorway);
        return flow.id;
      });
      return this.getFlow(flowId);
    } catch (e: any) {
      // The same Confirm sent twice at once: whichever lost the race returns the flow the winner created.
      const again = await this.prisma.sampleFlow.findUnique({ where: { requestKey }, select: { id: true } });
      if (again) return this.getFlow(again.id);
      if (isUniqueViolation(e)) throw new ConflictException(colorwayMode ? `Colorway ${colorway.name ?? '(none)'} already has an active sampling flow.` : 'This Sample Card already has an active sampling flow.');
      throw e;
    }
  }

  // ── read ──
  /**
   * The card's sampling flows. `flows`: every ACTIVE flow — one per Colorway (in the card's Colorway order),
   * then the card's older flow without a Colorway, if it has one. `colorways`: the card's saved Colorways, each
   * with its active flow's id (null = none yet; a new flow can be started for it). `flow` (the first active
   * flow) is kept for older screens. Without the Colorway migration: the single flow, `colorwayFlows: false`.
   */
  async getCardFlow(cardId: string, user: User) {
    const card = await this.loadCard(cardId, user);
    const saved = cardColorways(card.colorways);
    if (!(await this.tablesReady())) {
      return { available: false, message: SAMPLE_FLOW_MISSING, colorwayFlows: false, colorwayMessage: null, colorways: [], flows: [], flow: null, versions: 0 };
    }
    const colorwayMode = await sampleFlowColorwayReady(this.prisma);
    const active = await this.prisma.sampleFlow.findMany({ where: { sampleCardId: cardId, status: 'active' }, orderBy: { createdAt: 'asc' }, select: { id: true } });
    const flows = await Promise.all(active.map((a) => this.getFlow(a.id)));
    const pos = (f: { colorway: FlowColorway | null }) => {
      if (!f.colorway?.id) return 1e6; // the card's older flow without a Colorway: last
      const i = saved.findIndex((c) => c.id === f.colorway!.id);
      return i < 0 ? 1e5 : i; // a Colorway since removed from the card: after the current ones
    };
    flows.sort((a, b) => pos(a) - pos(b));
    const versions = await this.prisma.sampleFlow.count({ where: { sampleCardId: cardId } });
    const colorways = saved.map((c) => ({ ...c, flowId: flows.find((f) => f.colorway?.id === c.id)?.id ?? null }));
    return {
      available: true, message: null,
      colorwayFlows: colorwayMode, colorwayMessage: colorwayMode ? null : SAMPLE_FLOW_COLORWAY_MISSING,
      colorways: colorwayMode ? colorways : [],
      flows, flow: flows[0] ?? null, versions,
    };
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
    const cw = (await readFlowColorways(this.prisma, [f.id])).get(f.id);
    // Sample Production columns (empty on a database without migration 20261210000000_sample_production).
    const prod = await readProductionColumns(this.prisma, 'SampleFlowTask', f.tasks.map((t) => t.id));
    const hasProduction = (await flowsWithProduction(this.prisma, { flowIds: [f.id] })).size > 0;
    const tasks = [...f.tasks].sort((a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9) || a.itemNo - b.itemNo).map((t) => ({
      id: t.id, itemNo: t.itemNo, previousOrderNo: t.previousOrderNo, previousItemNo: t.previousItemNo, templateLineId: t.templateLineId,
      sampleType: t.sampleType, process: t.process, explanation: t.explanation,
      resource: resourceOf(cards.get(t.id), t.resourceEmployee),
      mandatory: t.mandatory, duration: t.duration, plannedStart: dateOut(t.plannedStart), plannedEnd: dateOut(t.plannedEnd),
      status: t.status, actualStart: dateOut(t.actualStart), actualEnd: dateOut(t.actualEnd), plmTask: t.plmTask,
      unitId: prod.get(t.id)?.unitId ?? null, unitCode: prod.get(t.id)?.unitCode ?? null,
      plannedQty: prod.get(t.id)?.plannedQty ?? null, inspectionRequired: prod.get(t.id)?.inspectionRequired ?? false,
    }));
    const typeIds = Array.isArray(f.sampleTypeIds) ? (f.sampleTypeIds as string[]) : [];
    const typeRows = typeIds.length ? await this.prisma.styleSampleType.findMany({ where: { id: { in: typeIds } }, select: { id: true, code: true, name: true } }) : [];
    const sampleTypes = typeIds.map((id) => typeRows.find((t) => t.id === id)).filter(Boolean);
    const current = [...tasks].reverse().find((t) => t.status === 'started') ?? null;
    const stage = tasks.length && tasks.every((t) => DONE.has(t.status)) ? 'completed' : tasks.some((t) => t.status !== 'planned') ? 'started' : 'planned';
    return {
      id: f.id, sampleCardId: f.sampleCardId, version: f.version, status: f.status, stage,
      // The flow's Colorway (null: a flow started before Colorway flows, or a database without them).
      colorway: cw?.id ? { id: cw.id, name: cw.name ?? cw.id } : null,
      progress: { completed: tasks.filter((t) => DONE.has(t.status)).length, total: tasks.length },
      template: { id: f.templateId, code: f.templateCode, name: f.templateName }, sampleTypes,
      startDate: dateOut(f.startDate), deliveryDate: dateOut(f.deliveryDate), sampleQuantity: f.sampleQuantity,
      currentTaskId: current?.id ?? null, createdAt: f.createdAt, tasks,
      // Tracked in Sample Production (entries / handovers / inspections): Next / Previous Step and Revise are off.
      hasProduction,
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

  /** Execution order of a saved flow (user decision 2026-12-10: Sample Types run one after another): the tasks are
   *  grouped by Sample Type — the types in template order (first Item No of each), tasks without a type as one more
   *  group — and inside a group by dependency, then saved start. */
  private orderedTaskIds(flow: { tasks: { id: string; itemNo: number; previousItemNo: number | null; plannedStart: Date; sampleTypeId: string | null }[] }) {
    const groupRank = this.typeGroupRank(flow.tasks);
    const order = orderSavedTasks(flow.tasks.map((t) => ({ id: t.id, itemNo: t.itemNo, previousItemNo: t.previousItemNo, plannedStart: dateOut(t.plannedStart), group: groupRank.get(t.sampleTypeId ?? null)! })));
    return order.map((t, i) => ({ id: t.id, group: t.group, i })).sort((a, b) => a.group - b.group || a.i - b.i).map((t) => t.id);
  }

  /** Each Sample Type's place in the flow (null = tasks without a type): by the first Item No that carries it. */
  private typeGroupRank(tasks: { itemNo: number; sampleTypeId: string | null }[]) {
    const rank = new Map<string | null, number>();
    for (const t of [...tasks].sort((a, b) => a.itemNo - b.itemNo)) if (!rank.has(t.sampleTypeId ?? null)) rank.set(t.sampleTypeId ?? null, rank.size);
    return rank;
  }

  /** Next / Previous Step only for a flow without production records (user decision 2026-12-10): once a process
   *  has entries, handovers or inspections, its status comes from those and from Complete in Sample Production. */
  private async assertNoProduction(flowId: string) {
    if ((await flowsWithProduction(this.prisma, { flowIds: [flowId] })).size) {
      throw new BadRequestException('This flow is being tracked in Sample Production (entries, handovers, Complete), so Next / Previous Step are off for it.');
    }
  }

  private today(value?: string) {
    return value && toDayNumber(value) != null ? dateIn(value) : dateIn(new Date().toISOString().slice(0, 10));
  }

  /**
   * Next Step (user decisions 2026-12-10). `mode` says what happens to the current step — the started task latest
   * in execution order:
   *  - 'complete' (default): it is completed; the next task may start once its predecessor is done.
   *  - 'continue': it stays Started (2+ steps may run at once); the next task may start once its predecessor has
   *    at least started.
   *  - 'cancel': it is marked Cancelled (kept in the list); cancelled counts as done.
   * Sample Types run one after another: a task starts only when every task of the earlier types is done
   * ('continue': at least started). With no task started yet, the first task starts (mode is not used).
   */
  async nextStep(flowId: string, user: User, today?: string, mode: NextStepMode = 'complete') {
    if (!NEXT_STEP_MODES.includes(mode)) throw new BadRequestException('Unknown Next Step option.');
    await this.assertReady();
    await this.assertNoProduction(flowId);
    await this.prisma.$transaction(async (tx) => {
      const flow = await this.lockActiveFlow(tx, flowId, user);
      const order = this.orderedTaskIds(flow);
      const byId = new Map(flow.tasks.map((t) => [t.id, t]));
      const byItem = new Map(flow.tasks.map((t) => [t.itemNo, t]));
      const status = new Map(flow.tasks.map((t) => [t.id, t.status]));
      const day = this.today(today);
      const current = [...order].reverse().find((id) => status.get(id) === 'started');
      if (current && mode === 'complete') {
        await tx.sampleFlowTask.update({ where: { id: current }, data: { status: 'completed', actualEnd: day } });
        status.set(current, 'completed');
      } else if (current && mode === 'cancel') {
        if (byId.get(current)!.mandatory) throw new BadRequestException(`${this.taskLabel(byId.get(current)!)} is mandatory, so it can't be cancelled.`);
        await tx.sampleFlowTask.update({ where: { id: current }, data: { status: 'cancelled', actualEnd: day } });
        status.set(current, 'cancelled');
      }
      const ready = (id: string) => (current && mode === 'continue' ? status.get(id) !== 'planned' : DONE.has(status.get(id)!));
      const groupRank = this.typeGroupRank(flow.tasks);
      const group = (id: string) => groupRank.get(byId.get(id)!.sampleTypeId ?? null)!;
      const next = order.find((id) => {
        const t = byId.get(id)!;
        if (status.get(id) !== 'planned') return false;
        const pred = t.previousItemNo != null && t.previousItemNo !== t.itemNo ? byItem.get(t.previousItemNo) : undefined;
        if (pred && !ready(pred.id)) return false;
        return order.every((o) => group(o) >= group(id) || ready(o)); // the earlier Sample Types come first
      });
      if (next) await tx.sampleFlowTask.update({ where: { id: next }, data: { status: 'started', actualStart: day } });
      else if (!current) throw new BadRequestException(order.some((id) => status.get(id) === 'planned') ? 'No task can start yet.' : 'Every task of this flow is already done.');
      else if (mode === 'continue') throw new BadRequestException(order.some((id) => status.get(id) === 'planned')
        ? 'The next step can\'t start yet: its previous step (or an earlier Sample Type) hasn\'t started.' : 'There is no next step: every other task is already done.');
    });
    return this.getFlow(flowId);
  }

  private taskLabel(t: { itemNo: number; explanation: string | null }) {
    return `Item ${t.itemNo}${t.explanation ? ` (${t.explanation})` : ''}`;
  }

  /** The process popup (user decisions 2026-12-10), on a flow without production records. */
  private async lockTask(tx: Prisma.TransactionClient, flowId: string, taskId: string, user: User) {
    const flow = await this.lockActiveFlow(tx, flowId, user);
    const task = flow.tasks.find((t) => t.id === taskId);
    if (!task) throw new NotFoundException('This task is not part of the sampling flow; refresh the Sample Card.');
    return { flow, task };
  }

  /** Complete a task: a planned or started one (a planned one starts and ends on that day). */
  async completeTask(flowId: string, taskId: string, user: User, today?: string) {
    await this.assertReady();
    await this.assertNoProduction(flowId);
    await this.prisma.$transaction(async (tx) => {
      const { task } = await this.lockTask(tx, flowId, taskId, user);
      if (DONE.has(task.status)) throw new BadRequestException(`This task is already ${task.status}.`);
      const day = this.today(today);
      await tx.sampleFlowTask.update({ where: { id: task.id }, data: { status: 'completed', actualStart: task.actualStart ?? day, actualEnd: day } });
    });
    return this.getFlow(flowId);
  }

  /** Cancel a task: it stays in the flow, marked Cancelled (counts as done for the steps after it). Not a mandatory one. */
  async cancelTask(flowId: string, taskId: string, user: User, today?: string) {
    await this.assertReady();
    await this.assertNoProduction(flowId);
    await this.prisma.$transaction(async (tx) => {
      const { task } = await this.lockTask(tx, flowId, taskId, user);
      if (DONE.has(task.status)) throw new BadRequestException(`This task is already ${task.status}.`);
      if (task.mandatory) throw new BadRequestException('This task is mandatory, so it can\'t be cancelled.');
      await tx.sampleFlowTask.update({ where: { id: task.id }, data: { status: 'cancelled', actualEnd: this.today(today) } });
    });
    return this.getFlow(flowId);
  }

  /** Delete a task from the flow: only a planned, non-mandatory one without a Request Task. The tasks that
   *  followed it follow the nearest earlier kept task (the Request Tasks rule), and the flow is re-dated. */
  async deleteTask(flowId: string, taskId: string, user: User) {
    await this.assertReady();
    await this.assertNoProduction(flowId);
    const workingDays = await this.calendar.workingDays(user.companyId);
    await this.prisma.$transaction(async (tx) => {
      const { flow, task } = await this.lockTask(tx, flowId, taskId, user);
      if (task.status !== 'planned') throw new BadRequestException('Only a task that hasn\'t started can be deleted; cancel it instead.');
      if (task.mandatory) throw new BadRequestException('This task is mandatory, so it can\'t be deleted.');
      if (task.plmTaskId) throw new BadRequestException('A Request Task was raised for this task, so it can\'t be deleted; cancel it instead.');
      if (flow.tasks.length === 1) throw new BadRequestException('This is the flow\'s only task; cancel the sampling flow instead.');
      const { previousOrderNo } = shiftPastRemoved(flow.tasks.map((t) => ({ key: t.id, itemNo: t.itemNo, previousOrderNo: t.previousOrderNo, removed: t.id === task.id })));
      const kept = flow.tasks.filter((t) => t.id !== task.id).map((t) => {
        const p = previousOrderNo.get(t.id) ?? null;
        return p === (String(t.previousOrderNo ?? '').trim() || null) ? t : { ...t, previousOrderNo: p, previousItemNo: p == null ? null : Number(p), shifted: true };
      });
      await tx.sampleFlowTask.delete({ where: { id: task.id } });
      for (const t of kept) if ((t as any).shifted) await tx.sampleFlowTask.update({ where: { id: t.id }, data: { previousOrderNo: t.previousOrderNo, previousItemNo: t.previousItemNo } });
      // A task that now follows another task takes the automatic date after it.
      await this.redate(tx, flow.id, kept, new Map(), workingDays, new Set(kept.filter((t) => (t as any).shifted).map((t) => t.id)));
    });
    return this.getFlow(flowId);
  }

  /** Change a task's planned start: the tasks after it are re-dated by the company's working days and the Delivery
   *  Date is recalculated (as in Request Tasks: a following task can't start before its previous task ends). */
  async setTaskStart(flowId: string, taskId: string, start: string, user: User) {
    if (toDayNumber(start) == null) throw new BadRequestException('Enter a valid date.');
    await this.assertReady();
    await this.assertNoProduction(flowId);
    const workingDays = await this.calendar.workingDays(user.companyId);
    await this.prisma.$transaction(async (tx) => {
      const { flow, task } = await this.lockTask(tx, flowId, taskId, user);
      if (DONE.has(task.status)) throw new BadRequestException(`This task is ${task.status}; its date can't be changed.`);
      await this.redate(tx, flow.id, flow.tasks, new Map([[task.id, start]]), workingDays);
    });
    return this.getFlow(flowId);
  }

  /** Re-date a saved flow's tasks with the schedule rule. A root task keeps its own start; a following task keeps a
   *  start later than its previous task allows (a manual one), otherwise it takes the automatic date. */
  private async redate(
    tx: Prisma.TransactionClient, flowId: string,
    tasks: { id: string; itemNo: number; previousOrderNo: string | null; previousItemNo: number | null; duration: number; plannedStart: Date; plannedEnd: Date }[],
    starts: Map<string, string>, workingDays: number[], automatic: Set<string> = new Set(),
  ) {
    const byItem = new Map(tasks.map((t) => [t.itemNo, t]));
    const inputs: ScheduleTaskInput[] = tasks.map((t) => {
      const pred = t.previousItemNo != null && t.previousItemNo !== t.itemNo ? byItem.get(t.previousItemNo) : undefined;
      const own = dateOut(t.plannedStart)!;
      const manual = !pred || (!automatic.has(t.id) && toDayNumber(own)! > (toDayNumber(earliestStartAfter(dateOut(pred.plannedEnd)!, workingDays)) ?? Infinity));
      return { key: t.id, itemNo: t.itemNo, previousOrderNo: t.previousOrderNo, duration: t.duration, start: starts.get(t.id) ?? (manual ? own : null) };
    });
    const flowStart = inputs.map((i) => i.start).filter((s): s is string => !!s).sort()[0] ?? dateOut(tasks[0].plannedStart)!;
    let schedule = computeSchedule(inputs, flowStart, workingDays);
    // A kept manual start that the change has overtaken (its previous task now ends later) takes the automatic date;
    // only the date the user chose here is refused when too early.
    for (let pass = 0; pass < inputs.length && schedule.errors.length; pass++) {
      const overtaken = schedule.tasks.filter((s) => s.error && !starts.has(s.key) && tasks.find((t) => t.id === s.key)!.previousItemNo != null && inputs.find((i) => i.key === s.key)!.start);
      if (!overtaken.length) break;
      for (const s of overtaken) inputs.find((i) => i.key === s.key)!.start = null;
      schedule = computeSchedule(inputs, flowStart, workingDays);
    }
    if (schedule.errors.length) throw new BadRequestException(schedule.errors.join(' '));
    const byId = new Map(tasks.map((t) => [t.id, t]));
    for (const s of schedule.tasks) {
      const t = byId.get(s.key)!;
      if (dateOut(t.plannedStart) !== s.start || dateOut(t.plannedEnd) !== s.end) {
        await tx.sampleFlowTask.update({ where: { id: s.key }, data: { plannedStart: dateIn(s.start!), plannedEnd: dateIn(s.end!) } });
      }
    }
    const starts2 = schedule.tasks.map((s) => s.start!).sort();
    await tx.sampleFlow.update({ where: { id: flowId }, data: { startDate: dateIn(starts2[0]), deliveryDate: dateIn(schedule.deliveryDate!) } });
  }

  /** Previous Step: undoes Next Step — the started task goes back to planned and the last completed task
   *  is started again. */
  async previousStep(flowId: string, user: User) {
    await this.assertReady();
    await this.assertNoProduction(flowId);
    await this.prisma.$transaction(async (tx) => {
      const flow = await this.lockActiveFlow(tx, flowId, user);
      const order = this.orderedTaskIds(flow);
      const byId = new Map(flow.tasks.map((t) => [t.id, t]));
      const started = order.find((id) => byId.get(id)!.status === 'started');
      const completed = order.filter((id) => DONE.has(byId.get(id)!.status));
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
    const colorwayName = (await readFlowColorways(this.prisma, [flowId])).get(flowId)?.name ?? null;
    // The task's resource: its Resource Card when linked, else its Employee Card.
    const assignee = resourceOf((await readResourceLinks(this.prisma, 'SampleFlowTask', [taskId])).get(taskId), task.resourceEmployee ? { id: '', ...task.resourceEmployee } : null);
    // The flow task's row is locked while its PLM Task is raised, so a second click waits and then finds it.
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "SampleFlowTask" WHERE id = ${taskId} FOR UPDATE`);
      const fresh = await tx.sampleFlowTask.findUnique({ where: { id: taskId }, include: { plmTask: { select: { id: true, taskNumber: true } } } });
      if (fresh?.plmTask) return { created: false, plmTask: fresh.plmTask };
      const created: any = await this.ops.createTask({
        title: `${task.process?.name || task.explanation || `Item ${task.itemNo}`} — ${flow.sampleCard.sampleNumber}`,
        description: [task.explanation, `Sampling flow v${flow.version}${colorwayName ? ` (Colorway ${colorwayName})` : ''}, Item ${task.itemNo}`].filter(Boolean).join(' — '),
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
