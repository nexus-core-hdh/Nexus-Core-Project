import { Injectable, NotFoundException, ConflictException, BadRequestException, ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { legacyCompanyOrNull } from '../legacy-erp/legacy-company-scope';
import { randomUUID } from 'crypto';
import { assertPlmLineProcess, plmLineProcessReady } from './plm-template-line-process';
import { readProductionColumns, resolveLegacyUnit, sampleProductionReady, SAMPLE_PRODUCTION_MISSING } from './sample-production-schema';
import { assertAssignableResources, assertPlmResourceLink, plmResourceLinkReady, readResourceLinks, writeResourceLinks } from './plm-resource-link';
import {
  assertBranchChangeInCompany, assertBranchRowInCompany, assertCardLinksInCompany, assertRefsInCompany, branchForCreate, inCompanyBranches,
  listBranchWhere, OWNED_REFS, SHARED_WHEN_UNBRANCHED, type OwnedRef, type ScopeUser, type SharedAccess,
} from './plm-card-scope';

// Branch-owned PLM masters (General Definitions): each belongs to the company of its branch (plm-card-scope.ts).
// A Measurement Chart without a branch is shared — every company reads and links it, none changes it.
export type MasterModel = 'measurementChart' | 'departmentCard' | 'employeeCard' | 'resourceCard' | 'activityTypeCard' | 'colorCard'
  | 'brandCard' | 'seasonCard' | 'genderCard' | 'sizeCard' | 'sampleTaskType' | 'routeCard';
const MASTER_NOT_FOUND: Record<MasterModel, string> = {
  measurementChart: 'MeasurementChart not found', departmentCard: 'DepartmentCard not found', employeeCard: 'EmployeeCard not found',
  resourceCard: 'ResourceCard not found', activityTypeCard: 'ActivityTypeCard not found', colorCard: 'ColorCard not found',
  brandCard: 'BrandCard not found', seasonCard: 'SeasonCard not found', genderCard: 'GenderCard not found', sizeCard: 'SizeCard not found',
  sampleTaskType: 'SampleTaskType not found', routeCard: 'RouteCard not found',
};
/** Records a master links to that must be the same company's. */
const MASTER_REFS: Partial<Record<MasterModel, Record<string, OwnedRef>>> = {
  employeeCard: { departmentId: OWNED_REFS.department },
  activityTypeCard: { departmentId: OWNED_REFS.department, resourceId: OWNED_REFS.resource },
};
type MasterUser = ScopeUser & { branchId?: string | null };


// Translates a Prisma unique-constraint violation (P2002) into a clean, user-facing message
// instead of letting the raw Prisma error object (full stack trace, internal file paths) reach
// the frontend toast as-is — same intent as the ConflictException work-order.service.ts already
// throws for its own WorkOrderNo uniqueness check, just applied via catch here since this path
// goes straight through Prisma with no pre-check of its own.
function rethrowFriendlyUniqueError(e: any, message: string): never {
  if (e?.code === 'P2002') throw new ConflictException(message);
  throw e;
}

@Injectable()
export class PlmDefinitionsService {
  constructor(private readonly prisma: PrismaService) {}

  // ── Style Sample Types ────────────────────────────────────────────────────────
  async listSampleTypes() {
    return this.prisma.styleSampleType.findMany({ orderBy: { sequence: 'asc' } });
  }
  async createSampleType(dto: any) {
    return this.prisma.styleSampleType.create({ data: dto });
  }
  async getSampleType(id: string) {
    const r = await this.prisma.styleSampleType.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('StyleSampleType not found');
    return r;
  }
  async updateSampleType(id: string, dto: any) {
    await this.getSampleType(id);
    return this.prisma.styleSampleType.update({ where: { id }, data: dto });
  }
  async deleteSampleType(id: string) {
    await this.getSampleType(id);
    await this.prisma.styleSampleType.delete({ where: { id } });
    return { message: 'Deleted' };
  }

  // ── Design Detail Types ───────────────────────────────────────────────────────
  async listDesignDetailTypes() {
    return this.prisma.designDetailType.findMany({ orderBy: { name: 'asc' } });
  }
  async createDesignDetailType(dto: any) {
    return this.prisma.designDetailType.create({ data: dto });
  }
  async getDesignDetailType(id: string) {
    const r = await this.prisma.designDetailType.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('DesignDetailType not found');
    return r;
  }
  async updateDesignDetailType(id: string, dto: any) {
    await this.getDesignDetailType(id);
    return this.prisma.designDetailType.update({ where: { id }, data: dto });
  }
  async deleteDesignDetailType(id: string) {
    await this.getDesignDetailType(id);
    await this.prisma.designDetailType.delete({ where: { id } });
    return { message: 'Deleted' };
  }

  // ── Measurement Definitions ───────────────────────────────────────────────────
  async listMeasurementDefs() {
    return this.prisma.measurementDefinition.findMany({ orderBy: { sequence: 'asc' } });
  }
  async createMeasurementDef(dto: any) {
    return this.prisma.measurementDefinition.create({ data: dto });
  }
  async getMeasurementDef(id: string) {
    const r = await this.prisma.measurementDefinition.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('MeasurementDefinition not found');
    return r;
  }
  async updateMeasurementDef(id: string, dto: any) {
    await this.getMeasurementDef(id);
    return this.prisma.measurementDefinition.update({ where: { id }, data: dto });
  }
  async deleteMeasurementDef(id: string) {
    await this.getMeasurementDef(id);
    await this.prisma.measurementDefinition.delete({ where: { id } });
    return { message: 'Deleted' };
  }

  // ── Branch-owned masters: company checks used by every route below (controller) ──────────────
  /** 404 (as for a missing id) unless the master is the company's; a shared Measurement Chart passes for 'read' only. */
  async assertMasterInCompany(model: MasterModel, id: string, user: ScopeUser, access: SharedAccess) {
    await assertBranchRowInCompany(this.prisma, model, id, user, MASTER_NOT_FOUND[model], access);
  }
  /** A list / lookup: a requested branch must be the company's (403); else the user's branch; never another company's. */
  async masterListScope(model: MasterModel, user: MasterUser, requestedBranchId?: string) {
    return listBranchWhere(this.prisma, user, requestedBranchId, { shared: SHARED_WHEN_UNBRANCHED.has(model) });
  }
  /** The data a create may write: its branch is the company's (the one sent, else the user's own) and its links are the company's. */
  async masterCreateData(model: MasterModel, dto: any, user: MasterUser) {
    const { id: _id, ...data } = dto ?? {};
    data.branchId = await branchForCreate(this.prisma, user, data.branchId);
    await assertRefsInCompany(this.prisma, data, user, MASTER_REFS[model] ?? {});
    if (model === 'employeeCard') await this.cleanLoginUser(data, user, null);
    else delete data.userId;
    return data;
  }
  /** The data an update may write: never another company's branch (nor clearing it), and its links stay the company's. */
  async masterUpdateData(model: MasterModel, id: string, dto: any, user: ScopeUser) {
    const saved = await (this.prisma[model] as any).findUnique({ where: { id } });
    const { id: _id, ...data } = dto ?? {};
    await assertBranchChangeInCompany(this.prisma, data, user, saved?.branchId);
    await assertRefsInCompany(this.prisma, data, user, MASTER_REFS[model] ?? {}, saved ?? {});
    if (model === 'employeeCard') await this.cleanLoginUser(data, user, id);
    return data;
  }

  // ── Measurement Charts ────────────────────────────────────────────────────────
  async listMeasurementCharts(branchId?: string, scope?: Record<string, unknown>) {
    return this.prisma.measurementChart.findMany({
      where: scope ?? (branchId ? { branchId } : undefined),
      include: { lines: { include: { measurementDefinition: true } } },
      orderBy: { name: 'asc' },
    });
  }
  async createMeasurementChart(dto: any) {
    const { lines, ...chartData } = dto;
    return this.prisma.measurementChart.create({
      data: { ...chartData, lines: lines ? { create: lines } : undefined },
      include: { lines: { include: { measurementDefinition: true } } },
    });
  }
  async getMeasurementChart(id: string) {
    const r = await this.prisma.measurementChart.findUnique({
      where: { id },
      include: { lines: { include: { measurementDefinition: true } } },
    });
    if (!r) throw new NotFoundException('MeasurementChart not found');
    return r;
  }
  async updateMeasurementChart(id: string, dto: any) {
    await this.getMeasurementChart(id);
    const { lines, ...chartData } = dto;
    return this.prisma.measurementChart.update({
      where: { id },
      data: chartData,
      include: { lines: { include: { measurementDefinition: true } } },
    });
  }
  async deleteMeasurementChart(id: string) {
    await this.getMeasurementChart(id);
    await this.prisma.measurementChart.delete({ where: { id } });
    return { message: 'Deleted' };
  }
  async upsertChartLines(chartId: string, lines: any[]) {
    await this.getMeasurementChart(chartId);
    await this.prisma.measurementChartLine.deleteMany({ where: { chartId } });
    return this.prisma.measurementChartLine.createMany({
      data: lines.map((l) => ({ ...l, chartId })),
    });
  }

  // ── Department Cards ──────────────────────────────────────────────────────────
  async listDepartments(branchId?: string, scope?: Record<string, unknown>) {
    return this.prisma.departmentCard.findMany({
      where: scope ?? (branchId ? { branchId } : undefined),
      include: { _count: { select: { employees: true, processCards: true } } },
      orderBy: { name: 'asc' },
    });
  }
  async createDepartment(dto: any) {
    return this.prisma.departmentCard.create({ data: dto });
  }
  /** `user`: only the company's employees are listed (an employee of another company on this department is not). */
  async getDepartment(id: string, user?: ScopeUser) {
    const r = await this.prisma.departmentCard.findUnique({
      where: { id },
      include: { employees: user ? { where: await inCompanyBranches(this.prisma, user.companyId) } : true, processCards: true },
    });
    if (!r) throw new NotFoundException('DepartmentCard not found');
    return r;
  }
  async updateDepartment(id: string, dto: any) {
    await this.getDepartment(id);
    return this.prisma.departmentCard.update({ where: { id }, data: dto });
  }
  async deleteDepartment(id: string) {
    await this.getDepartment(id);
    await this.prisma.departmentCard.delete({ where: { id } });
    return { message: 'Deleted' };
  }
  async getDepartmentEmployees(id: string, user?: ScopeUser) {
    return this.prisma.employeeCard.findMany({ where: { departmentId: id, ...(user ? await inCompanyBranches(this.prisma, user.companyId) : {}) }, orderBy: { name: 'asc' } });
  }

  // ── Process Cards ─────────────────────────────────────────────────────────────
  async listProcessCards(departmentId?: string) {
    const rows = await this.prisma.processCard.findMany({
      where: departmentId ? { departmentId } : undefined,
      include: { department: { select: { id: true, name: true } } },
      orderBy: { name: 'asc' },
    });
    // The Subcontract Type's name (MD_SubcontractType) for the list / form display.
    const ids = [...new Set(rows.map((r) => r.subcontractTypeId).filter((v): v is number => v != null))];
    const names = ids.length
      ? new Map((await this.prisma.$queryRaw<{ id: number; name: string }[]>(Prisma.sql`SELECT "RecId"::int AS id, "SubcontractTypeName" AS name FROM "MD_SubcontractType" WHERE "RecId" IN (${Prisma.join(ids)})`)).map((r) => [r.id, r.name]))
      : new Map<number, string>();
    return rows.map((r) => ({ ...r, subcontractTypeName: r.subcontractTypeId != null ? names.get(r.subcontractTypeId) ?? null : null }));
  }
  /**
   * How the process is done (Task Center phase 2, user decision 2026-12-29) — only when "workMode" is sent:
   *   inhouse      no Subcontract Type, no requirement (both cleared)
   *   subcontract  a Subcontract Type is required (its Sent / Received receipts are the task's progress);
   *                the requirement type is optional (the task's Requirements link)
   *   purchase     a requirement type is required (that requirement vs Purchase Receipts is the progress)
   *   blank        not set: all three cleared
   */
  private async checkWorkMode(dto: any) {
    if (!('workMode' in dto)) {
      const { subcontractTypeId: _s, requirementType: _r, ...rest } = dto;
      return rest;
    }
    const blank = (v: any) => v === '' || v === null || v === undefined;
    const mode = blank(dto.workMode) ? null : String(dto.workMode);
    if (mode && !['inhouse', 'subcontract', 'purchase'].includes(mode)) throw new BadRequestException('Work done by must be In-house, Subcontract or Purchase.');
    let req = blank(dto.requirementType) ? null : String(dto.requirementType);
    if (req && !['fabric', 'yarn', 'trim', 'ornament'].includes(req)) throw new BadRequestException('Requirement must be Fabric, Yarn, Trim or Ornament.');
    let sub: number | null = blank(dto.subcontractTypeId) ? null : Number(dto.subcontractTypeId);
    if (mode === 'subcontract') {
      if (sub == null) throw new BadRequestException('Choose the Subcontract Type of this subcontract process.');
      if (!Number.isInteger(sub) || sub <= 0) throw new BadRequestException('Choose a valid Subcontract Type.');
      const found = await this.prisma.$queryRaw<{ id: number }[]>(Prisma.sql`SELECT "RecId" AS id FROM "MD_SubcontractType" WHERE "RecId" = ${sub} AND COALESCE("IsDeleted", 0) = 0`);
      if (!found.length) throw new BadRequestException('The chosen Subcontract Type does not exist (or has been deleted).');
    } else sub = null;
    if (mode === 'purchase' && !req) throw new BadRequestException('Choose the Requirement (Fabric, Yarn, Trim or Ornament) this purchase process buys.');
    if (mode === 'inhouse' || mode === null) req = null;
    return { ...dto, workMode: mode, subcontractTypeId: sub, requirementType: req };
  }
  // Department is optional (departmentId is a nullable FK) — "" (the Select's own empty-option
  // value) must become a real NULL, not a literal empty-string FK value, which Postgres would
  // reject as a foreign key violation the same way an empty swatchCardId once did elsewhere.
  private normalizeProcessCardDto(dto: any) {
    return dto.departmentId === '' ? { ...dto, departmentId: null } : dto;
  }
  /**
   * The Legacy Process link (ProcessCard.legacyProcessId → MA_Process.RecId) — the process Order
   * Manufacturing Entry records this Route process under. Blank clears it; otherwise it must be an
   * existing, not deleted MA_Process not already linked to another Process Card (one-to-one, so a
   * legacy process never stands for two route processes). Left untouched when not sent.
   */
  private async checkLegacyProcessLink(dto: any, selfId?: string) {
    if (!('legacyProcessId' in dto)) return dto;
    const raw = dto.legacyProcessId;
    if (raw === '' || raw === null || raw === undefined) return { ...dto, legacyProcessId: null };
    const id = Number(raw);
    if (!Number.isInteger(id) || id <= 0) throw new BadRequestException('Choose a valid Legacy Process.');
    const found = await this.prisma.$queryRaw<{ id: number }[]>(Prisma.sql`SELECT "RecId" as id FROM "MA_Process" WHERE "RecId" = ${id} AND COALESCE("IsDeleted", 0) = 0
      AND ("CompanyId" IS NULL OR "CompanyId" = ${(await legacyCompanyOrNull(this.prisma))?.legacyCompanyId ?? -1})`);
    if (!found.length) throw new BadRequestException('The chosen Legacy Process does not exist (or has been deleted).');
    const taken = await this.prisma.processCard.findFirst({ where: { legacyProcessId: id, ...(selfId ? { NOT: { id: selfId } } : {}) }, select: { code: true, name: true } });
    if (taken) throw new BadRequestException(`That Legacy Process is already linked to Process ${taken.code} ${taken.name}.`);
    return { ...dto, legacyProcessId: id };
  }
  async createProcessCard(dto: any) {
    try {
      return await this.prisma.processCard.create({
        data: await this.checkWorkMode(await this.checkLegacyProcessLink(this.normalizeProcessCardDto(dto))),
        include: { department: { select: { id: true, name: true } } },
      });
    } catch (e: any) {
      rethrowFriendlyUniqueError(e, 'A process already exists with this code.');
    }
  }
  async getProcessCard(id: string) {
    const r = await this.prisma.processCard.findUnique({
      where: { id },
      include: { department: true },
    });
    if (!r) throw new NotFoundException('ProcessCard not found');
    return r;
  }
  async updateProcessCard(id: string, dto: any) {
    await this.getProcessCard(id);
    try {
      return await this.prisma.processCard.update({ where: { id }, data: await this.checkWorkMode(await this.checkLegacyProcessLink(this.normalizeProcessCardDto(dto), id)) });
    } catch (e: any) {
      rethrowFriendlyUniqueError(e, 'A process already exists with this code.');
    }
  }
  async deleteProcessCard(id: string) {
    await this.getProcessCard(id);
    await this.prisma.processCard.delete({ where: { id } });
    return { message: 'Deleted' };
  }

  // ── Employee Cards ────────────────────────────────────────────────────────────
  // Login User (Task Center, user decision 2026-12-28): EmployeeCard.userId names the NexusCore login that IS this
  // employee — the Task Center's My / Department tasks follow it. It must be a user of the same company, and one
  // login is one employee (a second card naming it is refused).
  private async cleanLoginUser(data: any, user: ScopeUser, employeeId: string | null) {
    if (!('userId' in data)) return;
    const v = data.userId == null || String(data.userId).trim() === '' ? null : String(data.userId).trim();
    data.userId = v;
    if (!v) return;
    const u = await this.prisma.user.findFirst({ where: { id: v, companyId: user.companyId }, select: { id: true } });
    if (!u) throw new BadRequestException('Login User is not a user of this company');
    const taken = await this.prisma.employeeCard.findFirst({ where: { userId: v, ...(employeeId ? { id: { not: employeeId } } : {}) }, select: { name: true, employeeNumber: true } });
    if (taken) throw new ConflictException(`This login is already linked to employee ${taken.employeeNumber} ${taken.name}`);
  }
  /** The company's active logins for the Login User picker, each with the employee it is linked to (if any). */
  async loginUsers(user: ScopeUser) {
    const users = await this.prisma.user.findMany({ where: { companyId: user.companyId, isActive: true }, select: { id: true, name: true, email: true }, orderBy: { name: 'asc' } });
    const linked = users.length ? await this.prisma.employeeCard.findMany({ where: { userId: { in: users.map((u) => u.id) } }, select: { id: true, userId: true, name: true, employeeNumber: true } }) : [];
    const by = new Map(linked.map((e) => [e.userId, e]));
    return users.map((u) => ({ ...u, employee: by.has(u.id) ? { id: by.get(u.id)!.id, name: by.get(u.id)!.name, employeeNumber: by.get(u.id)!.employeeNumber } : null }));
  }
  async listEmployees(branchId?: string, departmentId?: string, scope?: Record<string, unknown>) {
    const rows = await this.prisma.employeeCard.findMany({
      where: {
        ...(scope ?? (branchId ? { branchId } : {})),
        ...(departmentId ? { departmentId } : {}),
      },
      include: { department: { select: { id: true, name: true } } },
      orderBy: { name: 'asc' },
    });
    const ids = [...new Set(rows.map((r) => r.userId).filter(Boolean) as string[])];
    const users = ids.length ? await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } }) : [];
    const by = new Map(users.map((u) => [u.id, u]));
    return rows.map((r) => ({ ...r, loginUser: r.userId ? by.get(r.userId) ?? null : null }));
  }
  async createEmployee(dto: any) {
    return this.prisma.employeeCard.create({
      data: dto,
      include: { department: { select: { id: true, name: true } } },
    });
  }
  async getEmployee(id: string) {
    const r = await this.prisma.employeeCard.findUnique({
      where: { id },
      include: { department: true },
    });
    if (!r) throw new NotFoundException('EmployeeCard not found');
    return r;
  }
  async updateEmployee(id: string, dto: any) {
    await this.getEmployee(id);
    return this.prisma.employeeCard.update({ where: { id }, data: dto });
  }
  async deleteEmployee(id: string) {
    await this.getEmployee(id);
    await this.prisma.employeeCard.delete({ where: { id } });
    return { message: 'Deleted' };
  }

  // ── Resource Cards ────────────────────────────────────────────────────────────
  async listResources(branchId?: string, type?: string, scope?: Record<string, unknown>) {
    return this.prisma.resourceCard.findMany({
      where: { ...(scope ?? (branchId ? { branchId } : {})), ...(type ? { type } : {}) },
      orderBy: { name: 'asc' },
    });
  }
  async createResource(dto: any) {
    return this.prisma.resourceCard.create({ data: dto });
  }
  async getResource(id: string) {
    const r = await this.prisma.resourceCard.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('ResourceCard not found');
    return r;
  }
  async updateResource(id: string, dto: any) {
    await this.getResource(id);
    return this.prisma.resourceCard.update({ where: { id }, data: dto });
  }
  async deleteResource(id: string) {
    await this.getResource(id);
    await this.prisma.resourceCard.delete({ where: { id } });
    return { message: 'Deleted' };
  }

  // ── Study Template Cards ──────────────────────────────────────────────────────
  // Study Templates (Style / Sample Card → Study tab) belong to the company of their branch (plm-card-scope.ts):
  // the list never leaves the user's company (a requested branch must be one of its branches), by-id routes
  // answer 404 for another company's template, and a template's card / branch must be the company's own.
  async assertStudyTemplateInCompany(id: string, user: ScopeUser) { await assertBranchRowInCompany(this.prisma, 'studyTemplateCard', id, user, 'StudyTemplateCard not found'); }

  async listStudyTemplates(branchId?: string, styleCardId?: string, sampleCardId?: string, user?: ScopeUser) {
    let company: { branchId: { in: string[] } } | undefined;
    if (user) {
      company = await inCompanyBranches(this.prisma, user.companyId);
      if (branchId && !company.branchId.in.includes(branchId)) throw new ForbiddenException("That branch is not one of your company's branches.");
    }
    return this.prisma.studyTemplateCard.findMany({
      where: { ...(company ?? {}), ...(branchId ? { branchId } : {}), ...(styleCardId ? { styleCardId } : {}), ...(sampleCardId ? { sampleCardId } : {}) },
      include: {
        lines: { include: { processCard: { select: { id: true, name: true } } }, orderBy: { sequence: 'asc' } },
      },
      orderBy: { name: 'asc' },
    });
  }
  async createStudyTemplate(dto: any, createdBy: string, user?: ScopeUser) {
    const { lines, ...data } = dto;
    if (user) await assertCardLinksInCompany(this.prisma, data, user);
    return this.prisma.studyTemplateCard.create({
      data: { ...data, createdBy, lines: lines ? { create: lines } : undefined },
      include: { lines: { include: { processCard: true }, orderBy: { sequence: 'asc' } } },
    });
  }
  async getStudyTemplate(id: string) {
    const r = await this.prisma.studyTemplateCard.findUnique({
      where: { id },
      include: { lines: { include: { processCard: true }, orderBy: { sequence: 'asc' } } },
    });
    if (!r) throw new NotFoundException('StudyTemplateCard not found');
    return r;
  }
  async updateStudyTemplate(id: string, dto: any, user?: ScopeUser) {
    const saved = await this.getStudyTemplate(id);
    const { lines, ...data } = dto;
    if (user) await assertCardLinksInCompany(this.prisma, data, user, saved);
    return this.prisma.studyTemplateCard.update({ where: { id }, data });
  }
  async deleteStudyTemplate(id: string) {
    await this.getStudyTemplate(id);
    await this.prisma.studyTemplateCard.delete({ where: { id } });
    return { message: 'Deleted' };
  }
  async upsertStudyTemplateLines(templateId: string, lines: any[]) {
    await this.getStudyTemplate(templateId);
    await this.prisma.studyTemplateLine.deleteMany({ where: { studyTemplateId: templateId } });
    return this.prisma.studyTemplateLine.createMany({
      data: lines.map((l) => ({ ...l, studyTemplateId: templateId })),
    });
  }
  async deleteStudyTemplateLine(templateId: string, lineId: string) {
    // The line must be on this template (a line id is never trusted on its own).
    const line = await this.prisma.studyTemplateLine.findFirst({ where: { id: String(lineId ?? ''), studyTemplateId: String(templateId ?? '') }, select: { id: true } });
    if (!line) throw new NotFoundException('Study template line not found');
    await this.prisma.studyTemplateLine.delete({ where: { id: lineId } });
    return { message: 'Line deleted' };
  }

  // ── Activity Type Cards ───────────────────────────────────────────────────────
  async listActivityTypes(branchId?: string, scope?: Record<string, unknown>) {
    return this.prisma.activityTypeCard.findMany({
      where: scope ?? (branchId ? { branchId } : undefined),
      include: { department: true, resource: true, process: true, sampleType: true },
      orderBy: { name: 'asc' },
    });
  }
  async createActivityType(dto: any) {
    return this.prisma.activityTypeCard.create({ data: dto });
  }
  async getActivityType(id: string) {
    const r = await this.prisma.activityTypeCard.findUnique({
      where: { id },
      include: { department: true, resource: true, process: true, sampleType: true },
    });
    if (!r) throw new NotFoundException('ActivityTypeCard not found');
    return r;
  }
  async updateActivityType(id: string, dto: any) {
    await this.getActivityType(id);
    return this.prisma.activityTypeCard.update({ where: { id }, data: dto });
  }
  async deleteActivityType(id: string) {
    await this.getActivityType(id);
    await this.prisma.activityTypeCard.delete({ where: { id } });
    return { message: 'Deleted' };
  }

  // ── Color Cards ───────────────────────────────────────────────────────────────
  async listColors(branchId?: string, scope?: Record<string, unknown>) {
    return this.prisma.colorCard.findMany({
      where: scope ?? (branchId ? { branchId } : undefined),
      orderBy: { name: 'asc' },
    });
  }
  async createColor(dto: any) {
    return this.prisma.colorCard.create({ data: dto });
  }
  async getColor(id: string) {
    const r = await this.prisma.colorCard.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('ColorCard not found');
    return r;
  }
  async updateColor(id: string, dto: any) {
    await this.getColor(id);
    return this.prisma.colorCard.update({ where: { id }, data: dto });
  }
  async deleteColor(id: string) {
    await this.getColor(id);
    await this.prisma.colorCard.delete({ where: { id } });
    return { message: 'Deleted' };
  }

  // ── Brand Cards ───────────────────────────────────────────────────────────────
  async listBrands(branchId?: string, search?: string, scope?: Record<string, unknown>) {
    return this.prisma.brandCard.findMany({
      where: {
        ...(scope ?? (branchId ? { branchId } : {})),
        ...(search ? { OR: [{ code: { contains: search, mode: 'insensitive' } }, { name: { contains: search, mode: 'insensitive' } }] } : {}),
      },
      orderBy: { name: 'asc' },
    });
  }
  async createBrand(dto: any) {
    return this.prisma.brandCard.create({ data: dto });
  }
  async getBrand(id: string) {
    const r = await this.prisma.brandCard.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('BrandCard not found');
    return r;
  }
  async updateBrand(id: string, dto: any) {
    await this.getBrand(id);
    return this.prisma.brandCard.update({ where: { id }, data: dto });
  }
  async deleteBrand(id: string) {
    await this.getBrand(id);
    await this.prisma.brandCard.delete({ where: { id } });
    return { message: 'Deleted' };
  }

  // ── Season Cards ──────────────────────────────────────────────────────────────
  async listSeasons(branchId?: string, search?: string, scope?: Record<string, unknown>) {
    return this.prisma.seasonCard.findMany({
      where: {
        ...(scope ?? (branchId ? { branchId } : {})),
        ...(search ? { OR: [{ code: { contains: search, mode: 'insensitive' } }, { name: { contains: search, mode: 'insensitive' } }] } : {}),
      },
      orderBy: { name: 'asc' },
    });
  }
  async createSeason(dto: any) {
    return this.prisma.seasonCard.create({ data: dto });
  }
  async getSeason(id: string) {
    const r = await this.prisma.seasonCard.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('SeasonCard not found');
    return r;
  }
  async updateSeason(id: string, dto: any) {
    await this.getSeason(id);
    return this.prisma.seasonCard.update({ where: { id }, data: dto });
  }
  async deleteSeason(id: string) {
    await this.getSeason(id);
    await this.prisma.seasonCard.delete({ where: { id } });
    return { message: 'Deleted' };
  }

  // ── Gender Cards ──────────────────────────────────────────────────────────────
  async listGenders(branchId?: string, search?: string, scope?: Record<string, unknown>) {
    return this.prisma.genderCard.findMany({
      where: {
        ...(scope ?? (branchId ? { branchId } : {})),
        ...(search ? { OR: [{ code: { contains: search, mode: 'insensitive' } }, { name: { contains: search, mode: 'insensitive' } }] } : {}),
      },
      orderBy: { name: 'asc' },
    });
  }
  async createGender(dto: any) {
    return this.prisma.genderCard.create({ data: dto });
  }
  async getGender(id: string) {
    const r = await this.prisma.genderCard.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('GenderCard not found');
    return r;
  }
  async updateGender(id: string, dto: any) {
    await this.getGender(id);
    return this.prisma.genderCard.update({ where: { id }, data: dto });
  }
  async deleteGender(id: string) {
    await this.getGender(id);
    await this.prisma.genderCard.delete({ where: { id } });
    return { message: 'Deleted' };
  }

  // ── Size Cards ────────────────────────────────────────────────────────────────
  async listSizes(branchId?: string, search?: string, scope?: Record<string, unknown>) {
    return this.prisma.sizeCard.findMany({
      where: {
        ...(scope ?? (branchId ? { branchId } : {})),
        ...(search ? { OR: [{ code: { contains: search, mode: 'insensitive' } }, { name: { contains: search, mode: 'insensitive' } }] } : {}),
      },
      orderBy: { sequence: 'asc' },
    });
  }
  async createSize(dto: any) {
    return this.prisma.sizeCard.create({ data: dto });
  }
  async getSize(id: string) {
    const r = await this.prisma.sizeCard.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('SizeCard not found');
    return r;
  }
  async updateSize(id: string, dto: any) {
    await this.getSize(id);
    return this.prisma.sizeCard.update({ where: { id }, data: dto });
  }
  async deleteSize(id: string) {
    await this.getSize(id);
    await this.prisma.sizeCard.delete({ where: { id } });
    return { message: 'Deleted' };
  }

  // ── Company Cards ─────────────────────────────────────────────────────────────
  async listCompanyCards() {
    return this.prisma.companyCard.findMany({ orderBy: { name: 'asc' } });
  }
  async createCompanyCard(dto: any) {
    return this.prisma.companyCard.create({ data: dto });
  }
  async getCompanyCard(id: string) {
    const r = await this.prisma.companyCard.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('CompanyCard not found');
    return r;
  }
  async updateCompanyCard(id: string, dto: any) {
    await this.getCompanyCard(id);
    return this.prisma.companyCard.update({ where: { id }, data: dto });
  }
  async deleteCompanyCard(id: string) {
    await this.getCompanyCard(id);
    await this.prisma.companyCard.delete({ where: { id } });
    return { message: 'Deleted' };
  }

  // ── Sample Task Types ─────────────────────────────────────────────────────────
  async listSampleTaskTypes(branchId?: string, scope?: Record<string, unknown>) {
    return this.prisma.sampleTaskType.findMany({
      where: scope ?? (branchId ? { branchId } : undefined),
      orderBy: { sequence: 'asc' },
    });
  }
  async createSampleTaskType(dto: any) {
    return this.prisma.sampleTaskType.create({ data: dto });
  }
  async getSampleTaskType(id: string) {
    const r = await this.prisma.sampleTaskType.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('SampleTaskType not found');
    return r;
  }
  async updateSampleTaskType(id: string, dto: any) {
    await this.getSampleTaskType(id);
    return this.prisma.sampleTaskType.update({ where: { id }, data: dto });
  }
  async deleteSampleTaskType(id: string) {
    await this.getSampleTaskType(id);
    await this.prisma.sampleTaskType.delete({ where: { id } });
    return { message: 'Deleted' };
  }

  // ── Route Cards ───────────────────────────────────────────────────────────────
  async listRouteCards(branchId?: string, scope?: Record<string, unknown>) {
    return this.prisma.routeCard.findMany({
      where: scope ?? (branchId ? { branchId } : undefined),
      include: { lines: { include: { process: true }, orderBy: { sequence: 'asc' } } },
      orderBy: { name: 'asc' },
    });
  }
  async createRouteCard(dto: any) {
    try {
      return await this.prisma.routeCard.create({ data: dto });
    } catch (e: any) {
      rethrowFriendlyUniqueError(e, 'A route already exists with this code.');
    }
  }
  async getRouteCard(id: string) {
    const r = await this.prisma.routeCard.findUnique({
      where: { id },
      include: { lines: { include: { process: true }, orderBy: { sequence: 'asc' } } },
    });
    if (!r) throw new NotFoundException('RouteCard not found');
    return r;
  }
  async updateRouteCard(id: string, dto: any) {
    await this.getRouteCard(id);
    try {
      return await this.prisma.routeCard.update({ where: { id }, data: dto });
    } catch (e: any) {
      rethrowFriendlyUniqueError(e, 'A route already exists with this code.');
    }
  }
  async deleteRouteCard(id: string) {
    await this.getRouteCard(id);
    await this.prisma.routeCard.delete({ where: { id } });
    return { message: 'Deleted' };
  }
  async addRouteCardLine(routeCardId: string, dto: any) {
    await this.getRouteCard(routeCardId);
    return this.prisma.routeCardLine.create({ data: { ...dto, routeCardId }, include: { process: true } });
  }
  /** `routeCardId` (the route in the address): the line must be that route's — never another route's line by its id. */
  async updateRouteCardLine(lineId: string, dto: any, routeCardId?: string) {
    if (routeCardId !== undefined) await this.assertRouteLine(routeCardId, lineId);
    const { id: _id, routeCardId: _r, ...data } = dto ?? {};
    return this.prisma.routeCardLine.update({ where: { id: lineId }, data: routeCardId !== undefined ? data : dto, include: { process: true } });
  }
  private async assertRouteLine(routeCardId: string, lineId: string) {
    const line = await this.prisma.routeCardLine.findFirst({ where: { id: String(lineId ?? ''), routeCardId: String(routeCardId ?? '') }, select: { id: true } });
    if (!line) throw new NotFoundException('Route line not found');
  }
  async deleteRouteCardLine(lineId: string, routeCardId?: string) {
    if (routeCardId !== undefined) await this.assertRouteLine(routeCardId, lineId);
    await this.prisma.routeCardLine.delete({ where: { id: lineId } });
    return { message: 'Line deleted' };
  }

  // ── PLM Templates ─────────────────────────────────────────────────────────────
  // Header fields reused as-is from the dto (plain scalar FK columns — departmentId/customerId/
  // styleCardId/styleDepartmentId — Prisma accepts these directly on create/update, no nested
  // connect needed). `lines` is stripped out here and only ever written via upsertTemplateLines,
  // the same split createTemplate/upsertStudyTemplateLines already use for Study Templates.
  private readonly templateLineInclude = {
    sampleType: { select: { id: true, code: true, name: true } },
    activityType: {
      select: {
        id: true, code: true, name: true, explanation: true, specialCode: true, durationDay: true,
        process: { select: { id: true, code: true, name: true } },
      },
    },
    resourceEmployee: { select: { id: true, employeeNumber: true, name: true } },
  } as const;
  private readonly templateInclude = {
    department: { select: { id: true, code: true, name: true } },
    styleDepartment: { select: { id: true, code: true, name: true } },
    customer: { select: { id: true, name: true } },
    styleCard: { select: { id: true, styleNumber: true, title: true } },
    lines: { include: this.templateLineInclude, orderBy: { sequence: 'asc' } },
  } as const;

  // ── Company scope for PLM Templates ──
  // PlmTemplate has no companyId — only a nullable branchId (Branch belongs to a Company) and createdBy.
  // A template is the company's when its branch is one of the company's branches, or (saved by a user
  // without a branch) when it has no branch and its creator is one of the company's users. Another
  // company's templates are never listed, opened, changed or deleted.
  // Also used by the Sampling Flow template picker (sample-flow.service.ts) — the same company rule.
  async templateCompanyScope(companyId: string): Promise<Prisma.PlmTemplateWhereInput> {
    const [branches, users] = await Promise.all([
      this.prisma.branch.findMany({ where: { companyId }, select: { id: true } }),
      this.prisma.user.findMany({ where: { companyId }, select: { id: true } }),
    ]);
    return { OR: [{ branchId: { in: branches.map((b) => b.id) } }, { branchId: null, createdBy: { in: users.map((u) => u.id) } }] };
  }

  /** The template, if it belongs to the user's company — else 404 (never reveals another company's). */
  async assertTemplateInCompany(id: string, user: { companyId: string }) {
    const found = await this.prisma.plmTemplate.findFirst({ where: { id, ...(await this.templateCompanyScope(user.companyId)) }, select: { id: true } });
    if (!found) throw new NotFoundException('PlmTemplate not found');
  }

  /**
   * Saved templates the user may see. As before, a user with a branch sees their branch's templates —
   * plus their company's templates saved without a branch (by a branchless user), which no branch filter
   * could ever match. A user without a branch sees the company's templates (was: every company's). A
   * requested `branchId` is honoured only for a branch of the user's own company.
   */
  async listTemplates(user: { companyId: string; branchId?: string | null }, requestedBranchId?: string, type?: string) {
    const company = await this.templateCompanyScope(user.companyId);
    let scope: Prisma.PlmTemplateWhereInput = company;
    const branchId = requestedBranchId || user.branchId || null;
    if (branchId) {
      const own = await this.prisma.branch.findFirst({ where: { id: branchId, companyId: user.companyId }, select: { id: true } });
      if (!own) throw new ForbiddenException('That branch is not one of your company\'s branches.');
      const branchless = (company.OR as Prisma.PlmTemplateWhereInput[])[1];
      scope = { OR: [{ branchId }, branchless] };
    }
    return this.prisma.plmTemplate.findMany({
      where: { AND: [scope, { isActive: true }, ...(type ? [{ type }] : [])] },
      orderBy: { name: 'asc' },
    });
  }
  /** `branchId` is the signed-in user's own branch (server-side), never one sent by the browser. */
  async createTemplate(dto: any, createdBy: string, branchId?: string | null) {
    const { lines, branchId: _ignored, ...data } = dto;
    try {
      return await this.prisma.plmTemplate.create({ data: { ...data, branchId: branchId ?? null, createdBy }, include: this.templateInclude });
    } catch (e: any) {
      return rethrowFriendlyUniqueError(e, `Template No "${data.code}" is already in use.`);
    }
  }
  async getTemplate(id: string) {
    const r = await this.prisma.plmTemplate.findUnique({ where: { id }, include: this.templateInclude });
    if (!r) throw new NotFoundException('PlmTemplate not found');
    return this.withLineProduction(await this.withLineResources(await this.withLineProcesses(r)));
  }
  /** Each line's Sample Production Unit (MD_UnitSetItem) and inspection flag, once migration 20261210000000_sample_production is applied. */
  private async withLineProduction<T extends { lines?: any[] }>(t: T): Promise<T> {
    const lines = (t.lines || []) as any[];
    const cols = await readProductionColumns(this.prisma, 'PlmTemplateLine', lines.map((l) => l.id));
    for (const l of lines) { const c = cols.get(l.id); l.unitId = c?.unitId ?? null; l.unitCode = c?.unitCode ?? null; l.inspectionRequired = c?.inspectionRequired ?? false; }
    // The editor shows the Unit / QC columns only when they can be saved.
    (t as any).sampleProduction = await sampleProductionReady(this.prisma);
    return t;
  }
  /** Each line's Resource Card (resourceId → MA_Resource), once the link column exists (plm-resource-link.ts). */
  private async withLineResources<T extends { lines?: any[] }>(t: T): Promise<T> {
    const lines = (t.lines || []) as any[];
    const links = await readResourceLinks(this.prisma, 'PlmTemplateLine', lines.map((l) => l.id));
    for (const l of lines) { const r = links.get(l.id); l.resourceId = r?.id ?? null; l.resourceCard = r ?? null; }
    return t;
  }

  // ── Detail line Process (PlmTemplateLine.processId → ProcessCard) ──
  // Read / written through raw SQL behind plmLineProcessReady — see plm-template-line-process.ts (a
  // database the migration has not reached yet degrades safely). Each line gains `processId` and `process` ({ id, code, name } of
  // its ProcessCard, or null); without the column every line reads as "no process of its own".
  /** Whether template lines (and flow tasks) can keep a Resource Card — the staged link migration. */
  async templateResourceLinkStatus() {
    return { available: await plmResourceLinkReady(this.prisma) };
  }
  async templateLineProcessStatus() {
    return { available: await plmLineProcessReady(this.prisma) };
  }
  private async withLineProcesses<T extends { id: string; lines?: any[] }>(t: T): Promise<T> {
    const lines = t.lines ?? [];
    const byLine = new Map<string, { processId: string; code: string | null; name: string | null }>();
    if (lines.length && (await plmLineProcessReady(this.prisma))) {
      const rows = await this.prisma.$queryRaw<{ id: string; processId: string; code: string | null; name: string | null }[]>(Prisma.sql`
        SELECT l."id", l."processId", p."code", p."name" FROM "PlmTemplateLine" l
        JOIN "ProcessCard" p ON p."id" = l."processId"
        WHERE l."templateId" = ${t.id}`);
      for (const r of rows) byLine.set(r.id, r);
    }
    return {
      ...t,
      lines: lines.map((l) => {
        const p = byLine.get(l.id);
        return { ...l, processId: p?.processId ?? null, process: p ? { id: p.processId, code: p.code, name: p.name } : null };
      }),
    };
  }
  /** Every submitted line process must be a real ProcessCard (and the column must exist), checked before anything is written. */
  private async assertLineProcesses(lines: any[]) {
    const ids = [...new Set(lines.map((l) => (l?.processId ? String(l.processId) : '')).filter(Boolean))];
    if (!ids.length) return;
    await assertPlmLineProcess(this.prisma);
    const found = await this.prisma.processCard.findMany({ where: { id: { in: ids } }, select: { id: true } });
    if (found.length !== ids.length) throw new BadRequestException('A selected Process no longer exists. Choose the Process again.');
  }
  async updateTemplate(id: string, dto: any) {
    await this.getTemplate(id);
    // A template keeps its own branch (company scope) — a branchId sent by the browser is ignored.
    const { lines, branchId: _branch, ...data } = dto;
    try {
      return await this.prisma.plmTemplate.update({ where: { id }, data, include: this.templateInclude });
    } catch (e: any) {
      return rethrowFriendlyUniqueError(e, `Template No "${data.code}" is already in use.`);
    }
  }
  async deleteTemplate(id: string) {
    await this.getTemplate(id);
    await this.prisma.plmTemplate.delete({ where: { id } });
    return { message: 'Deleted' };
  }
  async duplicateTemplate(id: string, createdBy: string) {
    const t = await this.getTemplate(id);
    const newIds = ((t as any).lines as any[]).map(() => randomUUID());
    const copy = await this.prisma.plmTemplate.create({
      data: {
        name: `${t.name} (Copy)`,
        code: null,
        type: t.type,
        description: t.description,
        structure: t.structure ?? {},
        isDefault: false,
        isActive: t.isActive,
        branchId: t.branchId,
        departmentId: t.departmentId,
        customerId: t.customerId,
        styleCardId: t.styleCardId,
        styleGroup: t.styleGroup,
        brand: t.brand,
        styleDepartmentId: t.styleDepartmentId,
        styleSpecialCode: t.styleSpecialCode,
        createdBy,
        lines: {
          create: (t as any).lines.map((l: any, i: number) => ({
            id: newIds[i],
            sequence: l.sequence,
            previousOrderNo: l.previousOrderNo,
            sampleTypeId: l.sampleTypeId,
            activityTypeId: l.activityTypeId,
            mandatory: l.mandatory,
            selectSampleType: l.selectSampleType,
            duration: l.duration,
            resourceEmployeeId: l.resourceEmployeeId,
            quantity: l.quantity,
            explanation: l.explanation,
            specialCode: l.specialCode,
            inUse: l.inUse,
          })),
        },
      },
      include: this.templateInclude,
    });
    // The copy keeps each line's own Process (only present once the column exists — see withLineProcesses).
    for (const [i, l] of ((t as any).lines as any[]).entries()) {
      if (l.processId) await this.prisma.$executeRaw(Prisma.sql`UPDATE "PlmTemplateLine" SET "processId" = ${l.processId} WHERE "id" = ${newIds[i]}`);
    }
    // …and its Resource Card.
    const links = ((t as any).lines as any[]).map((l, i) => ({ id: newIds[i], resourceId: l.resourceId ?? null })).filter((x) => x.resourceId != null);
    if (links.length) await writeResourceLinks(this.prisma, 'PlmTemplateLine', links);
    // …and its Sample Production Unit / inspection flag.
    if (await sampleProductionReady(this.prisma)) {
      for (const [i, l] of ((t as any).lines as any[]).entries()) {
        if (l.unitId != null || l.inspectionRequired) await this.prisma.$executeRaw(Prisma.sql`UPDATE "PlmTemplateLine" SET "unitId" = ${l.unitId ?? null}, "inspectionRequired" = ${!!l.inspectionRequired} WHERE "id" = ${newIds[i]}`);
      }
    }
    return this.getTemplate(copy.id);
  }

  // Detail grid — same replace-the-whole-set convention as Study Template lines
  // (upsertStudyTemplateLines above): delete all existing lines for this template, recreate from
  // the submitted array in order. `sequence` is set from array index so Item No always matches
  // the grid's current row order, even if the caller omitted it.
  async upsertTemplateLines(templateId: string, lines: any[]) {
    const before: any = await this.getTemplate(templateId);
    // Refuse a line process the database can't keep (or an unknown one) BEFORE touching the saved lines.
    await this.assertLineProcesses(lines);
    // Resource Cards: only once the link column exists; each must be this company's and (when newly chosen) in use.
    const resourceIds = lines.map((l) => (l?.resourceId == null || l.resourceId === '' ? null : Number(l.resourceId)));
    const linkReady = await plmResourceLinkReady(this.prisma);
    if (resourceIds.some((n) => n != null)) {
      await assertPlmResourceLink(this.prisma);
      const kept = new Set<number>((before.lines || []).map((l: any) => l.resourceId).filter((n: any) => n != null));
      await assertAssignableResources(this.prisma, resourceIds.filter((n): n is number => n != null), kept);
    }
    // Sample Production Unit / inspection flag per line (migration 20261210000000_sample_production). A line
    // that doesn't send them keeps its saved values (matched by its id), so an older client never clears them.
    const production = await sampleProductionReady(this.prisma);
    if (!production && lines.some((l) => (l?.unitId != null && l.unitId !== '') || l?.inspectionRequired === true)) {
      throw new ServiceUnavailableException(SAMPLE_PRODUCTION_MISSING);
    }
    const savedLine = new Map<string, any>((before.lines || []).map((l: any) => [l.id, l]));
    const lineProd: { unitId: number | null; inspectionRequired: boolean }[] = [];
    if (production) {
      for (const l of lines) {
        const saved = l?.id ? savedLine.get(String(l.id)) : undefined;
        const unit = l && l.unitId !== undefined ? await resolveLegacyUnit(this.prisma, l.unitId) : null;
        lineProd.push({
          unitId: l && l.unitId !== undefined ? unit?.id ?? null : saved?.unitId ?? null,
          inspectionRequired: l && l.inspectionRequired !== undefined ? l.inspectionRequired === true : !!saved?.inspectionRequired,
        });
      }
    }
    // Explicit ids, so each new line's process can be set right after createMany — one transaction:
    // the lines are never left replaced without their processes.
    const ids = lines.map(() => randomUUID());
    await this.prisma.$transaction(async (tx) => {
      await tx.plmTemplateLine.deleteMany({ where: { templateId } });
      if (!lines.length) return;
      await tx.plmTemplateLine.createMany({
        data: lines.map((l, i) => ({
          id: ids[i],
          templateId,
          sequence: l.sequence ?? i,
          previousOrderNo: l.previousOrderNo || null,
          sampleTypeId: l.sampleTypeId || null,
          activityTypeId: l.activityTypeId || null,
          mandatory: !!l.mandatory,
          selectSampleType: !!l.selectSampleType,
          duration: l.duration === '' || l.duration == null ? null : Number(l.duration),
          resourceEmployeeId: l.resourceEmployeeId || null,
          quantity: l.quantity === '' || l.quantity == null ? null : l.quantity,
          explanation: l.explanation || null,
          specialCode: l.specialCode || null,
          inUse: l.inUse ?? true,
        })),
      });
      for (const [i, l] of lines.entries()) {
        if (l?.processId) await tx.$executeRaw(Prisma.sql`UPDATE "PlmTemplateLine" SET "processId" = ${String(l.processId)} WHERE "id" = ${ids[i]}`);
      }
      if (linkReady) await writeResourceLinks(tx, 'PlmTemplateLine', ids.map((id, i) => ({ id, resourceId: resourceIds[i] })));
      for (const [i, p] of lineProd.entries()) {
        if (p.unitId != null || p.inspectionRequired) await tx.$executeRaw(Prisma.sql`UPDATE "PlmTemplateLine" SET "unitId" = ${p.unitId}, "inspectionRequired" = ${p.inspectionRequired} WHERE "id" = ${ids[i]}`);
      }
    });
    return this.getTemplate(templateId);
  }
  async deleteTemplateLine(templateId: string, lineId: string) {
    await this.prisma.plmTemplateLine.delete({ where: { id: lineId } });
    return { message: 'Line deleted' };
  }
}
