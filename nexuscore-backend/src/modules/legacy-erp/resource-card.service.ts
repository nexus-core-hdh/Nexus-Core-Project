import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { companyRowScopeSql, currentLegacyCompany } from './legacy-company-scope';
import { sanitizeRawRow } from './raw-row.util';
import { ListPaging, runLegacyList } from './list-paging.util';

// Resource Cards — the legacy ERP's own resource master, MA_Resource (2026-12-01; the user chose it over the
// small PLM ResourceCard model). No new table or column: every field on the reference screen already has its
// MA_Resource column, its Work Days are MA_Resource columns too, and Attributes use the existing
// MA_ResourceAttributeSet / MA_ResourceAttributeSetItem / MA_ResourceAttribute tables.
//
//   Code → ResourceCode · Resource Explanation → Explanation · In Use → InUse · Access / Special Code
//   Employee → EmployeeCardId (EmployeeCard — the Employee Cards screen's records) · Department → DepartmentCardId
//   (DepartmentCard) — columns added by migration 20261202010000_resource_card_employee_department_cards, because
//   the legacy EmployeeId (HR_Employee) / DepartmentId (MD_Department) point at tables no screen maintains; those
//   legacy links are still read and shown when a row has them · Factory → WorkplaceId
//   (MD_Workplace) · Address → AddressId (FI_Address) · Daily Working Period → DailyWorkingTime (minutes)
//   Planning Group → PlanCapacityGroup (comma-separated) · Main Resource → ParentResourceId · Phone →
//   PhoneNumbers · Resource Type → ResourceType · Vehicle → VehicleId (IM_Vehicle) · Capacity (machines)
//   Work Days → WorkDays (weekday bitmask) + ShiftStartTime / ShiftEndTime.
// "Efficiency %" has no MA_Resource column, so it is not offered (no invented column).
//
// Codes confirmed by the user 2026-12-01 (nothing in the project documented them):
//   ResourceType 1 = Employee, 2 = Vehicle, 3 = Machine.
//   WorkDays = weekday bitmask Mon 1, Tue 2, Wed 4, Thu 8, Fri 16, Sat 32, Sun 64 (Mon–Sat = 63).
// Every row is the caller's legacy company's (CompanyId); legacy shared rows (CompanyId NULL) are read-only.
// Each linked record must be a live record of the same company.

export const RESOURCE_TYPES: Record<number, string> = { 1: 'Employee', 2: 'Vehicle', 3: 'Machine' };
export const WEEKDAY_BITS = [['mon', 1], ['tue', 2], ['wed', 4], ['thu', 8], ['fri', 16], ['sat', 32], ['sun', 64]] as const;

const has = (o: Record<string, any>, k: string) => Object.prototype.hasOwnProperty.call(o ?? {}, k);
const text = (v: unknown): string | null => {
  const s = v == null ? '' : String(v).trim();
  return s === '' ? null : s;
};
const flag = (v: unknown) => (v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0);

/** [dto key, column, label, max length] — MA_Resource varchar lengths. */
const TEXT: Array<[string, string, string, number]> = [
  ['explanation', 'Explanation', 'Resource Explanation', 100], ['accessCode', 'AccessCode', 'Access Code', 15],
  ['specialCode', 'SpecialCode', 'Special Code', 15], ['phone', 'PhoneNumbers', 'Phone', 100], ['planningGroup', 'PlanCapacityGroup', 'Planning Group', 100],
];
/** [dto key, column, table, label] — each must be a live record of the caller's company. */
const REFS: Array<[string, string, string, string]> = [
  ['employeeId', 'EmployeeId', 'HR_Employee', 'Employee'], ['departmentId', 'DepartmentId', 'MD_Department', 'Department'],
  ['workplaceId', 'WorkplaceId', 'MD_Workplace', 'Factory'], ['addressId', 'AddressId', 'FI_Address', 'Address'],
  ['vehicleId', 'VehicleId', 'IM_Vehicle', 'Vehicle'], ['parentResourceId', 'ParentResourceId', 'MA_Resource', 'Main Resource'],
];
/** Tables whose live rows point at a resource — a resource they use can't be deleted. */
const REFERRERS: Array<[string, string, string]> = [
  ['MA_Resource', 'ParentResourceId', 'Resource (as Main Resource)'], ['MA_WorkOrder', 'ResourceId', 'Work Order'], ['MA_WorkOrderItem', 'ResourceId', 'Work Order line'],
  ['MA_WorkOrderPlan', 'ResourceId', 'Work Order plan'], ['MA_WorkOrderProduction', 'ResourceId', 'Work Order production'],
  ['MA_WorkOrderQCTestItem', 'ResourceId', 'Work Order QC test'], ['MA_ProcessResource', 'ResourceId', 'Process resource'],
  ['MA_ProductivityTransactions', 'ResourceId', 'Productivity transaction'], ['MA_Cell', 'ResourceId', 'Cell'], ['MA_CellItem', 'ResourceId', 'Cell item'],
  ['MA_CellItemTransaction', 'ResourceId', 'Cell transaction'], ['MA_LineItem', 'ResourceId', 'Line item'], ['MA_QCTemplateItem', 'ResourceId', 'QC template'],
  ['IM_Item', 'ResourceId', 'Inventory item'], ['IM_ItemWorkStudy', 'ResourceId', 'Work study'], ['IM_OrderReceiptItem', 'ResourceId', 'Order receipt line'],
  ['IM_ReceiptItem', 'ResourceId', 'Receipt line'], ['IM_SerialCard', 'ResourceId', 'Serial card'], ['MD_DepartmentProcess', 'ResourceId', 'Department process'],
  ['HR_EmployeeTimeAttandance', 'ResourceId', 'Time attendance'], ['SM_BookingItem', 'ResourceId', 'Booking'], ['CR_Lead', 'ResourceId', 'Lead'],
  ['CR_CustomerTransactionActivity', 'ResourceId', 'Customer activity'], ['CR_CustomerTransactionResource', 'ResourceId', 'Customer transaction'],
  ['CR_MarketingActivityResource', 'ResourceId', 'Marketing activity'], ['CR_TransactionFlowItem', 'ResourceId', 'Transaction flow'],
  ['CR_TransactionFlowResource', 'ResourceId', 'Transaction flow'], ['CR_TransactionType', 'ResourceId', 'Transaction type'],
  ['MD_ParameterPosPrinter', 'ResourceId', 'POS printer'],
  // PLM Template lines / Sampling Flow tasks (columns added by migration 20261202000000_plm_resource_card_link).
  ['PlmTemplateLine', 'resourceId', 'PLM Template line'], ['SampleFlowTask', 'resourceId', 'Sampling Flow task'],
];

const SELECT = Prisma.sql`
  r."RecId"::int as id, r."CompanyId" as "companyId", r."ResourceCode" as code, r."Explanation" as explanation, r."ResourceType"::int as "resourceType",
  COALESCE(r."InUse", 0)::int as "inUse", r."AccessCode" as "accessCode", r."SpecialCode" as "specialCode",
  r."EmployeeId"::int as "employeeId", e."EmployeeCode" as "employeeCode", e."EmployeeName" as "employeeName",
  r."DepartmentId"::int as "departmentId", d."DepartmentCode" as "departmentCode", d."DepartmentName" as "departmentName",
  r."EmployeeCardId" as "employeeCardId", ec."employeeNumber" as "employeeCardCode", ec."name" as "employeeCardName",
  r."DepartmentCardId" as "departmentCardId", dc."code" as "departmentCardCode", dc."name" as "departmentCardName",
  r."WorkplaceId"::int as "workplaceId", w."WorkplaceCode" as "workplaceCode", w."WorkplaceName" as "workplaceName",
  r."AddressId"::int as "addressId", a."AddressCode" as "addressCode", a."Explanation" as "addressName",
  r."VehicleId"::int as "vehicleId", v."VehicleCode" as "vehicleCode", v."VehicleName" as "vehicleName",
  r."ParentResourceId"::int as "parentResourceId", p."ResourceCode" as "parentResourceCode", p."Explanation" as "parentResourceName",
  r."DailyWorkingTime" as "dailyWorkingTime", r."PlanCapacityGroup" as "planningGroup", r."PhoneNumbers" as phone, r."Capacity"::float8 as capacity,
  r."WorkDays"::int as "workDays", to_char(r."ShiftStartTime", 'HH24:MI') as "shiftStart", to_char(r."ShiftEndTime", 'HH24:MI') as "shiftEnd"`;
const FROM = Prisma.sql`
  FROM "MA_Resource" r
  LEFT JOIN "HR_Employee" e ON e."RecId" = r."EmployeeId"
  LEFT JOIN "MD_Department" d ON d."RecId" = r."DepartmentId"
  LEFT JOIN "EmployeeCard" ec ON ec."id" = r."EmployeeCardId"
  LEFT JOIN "DepartmentCard" dc ON dc."id" = r."DepartmentCardId"
  LEFT JOIN "MD_Workplace" w ON w."RecId" = r."WorkplaceId"
  LEFT JOIN "FI_Address" a ON a."RecId" = r."AddressId"
  LEFT JOIN "IM_Vehicle" v ON v."RecId" = r."VehicleId"
  LEFT JOIN "MA_Resource" p ON p."RecId" = r."ParentResourceId"`;

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

@Injectable()
export class ResourceCardService {
  constructor(private readonly prisma: PrismaService) {}

  private async cid() {
    return (await currentLegacyCompany(this.prisma)).legacyCompanyId;
  }
  /** The company's own resources plus legacy shared (NULL-company) ones, which are read-only here. */
  private scope(cid: number, alias = 'r') {
    const a = Prisma.raw(`"${alias}"`);
    return Prisma.sql`COALESCE(${a}."IsDeleted", 0) = 0 AND (${a}."CompanyId" = ${cid} OR ${a}."CompanyId" IS NULL)`;
  }
  private shape(row: any, cid: number) {
    const r = sanitizeRawRow(row);
    const workDays = r.workDays == null ? null : Number(r.workDays);
    return {
      ...r,
      inUse: !!r.inUse,
      resourceTypeName: RESOURCE_TYPES[r.resourceType] ?? null,
      weekdays: workDays == null ? null : Object.fromEntries(WEEKDAY_BITS.map(([k, bit]) => [k, (workDays & bit) !== 0])),
      readOnly: r.companyId == null || Number(r.companyId) !== cid,
    };
  }

  // ── list / read ──
  async list(search?: string, paging: ListPaging | null = null, opts: { type?: string; inUse?: string } = {}) {
    const cid = await this.cid();
    const term = text(search);
    const filters: Prisma.Sql[] = [];
    if (term) filters.push(Prisma.sql`AND (r."ResourceCode" ILIKE ${`%${term}%`} OR r."Explanation" ILIKE ${`%${term}%`})`);
    const type = Number(opts.type);
    if (opts.type && RESOURCE_TYPES[type]) filters.push(Prisma.sql`AND r."ResourceType" = ${type}`);
    if (opts.inUse === '1' || opts.inUse === 'true') filters.push(Prisma.sql`AND COALESCE(r."InUse", 0) = 1`);
    return runLegacyList(this.prisma, {
      select: SELECT,
      from: Prisma.sql`${FROM} WHERE ${this.scope(cid)} ${Prisma.join(filters, ' ')}`,
      sortable: {
        code: Prisma.sql`r."ResourceCode"`, explanation: Prisma.sql`r."Explanation"`, resourceType: Prisma.sql`r."ResourceType"`,
        employee: Prisma.sql`COALESCE(ec."name", e."EmployeeName")`, department: Prisma.sql`COALESCE(dc."name", d."DepartmentName")`, inUse: Prisma.sql`r."InUse"`,
      },
      defaultSortBy: 'code', defaultSortDir: 'asc', tiebreak: Prisma.sql`r."RecId"`, legacyLimit: 500,
    }, paging, (rows) => rows.map((r) => this.shape(r, cid)));
  }

  private async find(where: Prisma.Sql) {
    const cid = await this.cid();
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT ${SELECT} ${FROM} WHERE ${this.scope(cid)} AND ${where}`);
    if (!rows.length) throw new NotFoundException('Resource card not found');
    return this.shape(rows[0], cid);
  }
  get(id: number) { return this.find(Prisma.sql`r."RecId" = ${id}`); }
  getByCode(code: string) { return this.find(Prisma.sql`LOWER(r."ResourceCode") = LOWER(${String(code).trim()})`); }

  /** The caller's company's branches (Employee / Department Cards belong to a branch of a company). */
  private async companyBranchIds() {
    const ctx = await currentLegacyCompany(this.prisma);
    return (await this.prisma.branch.findMany({ where: { companyId: ctx.companyId }, select: { id: true } })).map((b) => b.id);
  }

  /** Employee / Department pickers: the Employee Cards / Department Cards screens' own records (EmployeeCard /
   *  DepartmentCard) — the caller's company's, active ones only. Same source as those screens' lists. */
  private async cardRefs(kind: 'employee-card' | 'department-card', search?: string) {
    const term = text(search);
    const branchId = { in: await this.companyBranchIds() };
    if (kind === 'employee-card') {
      const rows = await this.prisma.employeeCard.findMany({
        where: { branchId, isActive: true, ...(term ? { OR: [{ employeeNumber: { contains: term, mode: 'insensitive' } }, { name: { contains: term, mode: 'insensitive' } }] } : {}) },
        select: { id: true, employeeNumber: true, name: true, designation: true, department: { select: { id: true, code: true, name: true } } },
        orderBy: [{ employeeNumber: 'asc' }], take: 200,
      });
      return rows.map((e) => ({ id: e.id, code: e.employeeNumber, name: e.name, designation: e.designation, department: e.department }));
    }
    const rows = await this.prisma.departmentCard.findMany({
      where: { branchId, isActive: true, ...(term ? { OR: [{ code: { contains: term, mode: 'insensitive' } }, { name: { contains: term, mode: 'insensitive' } }] } : {}) },
      select: { id: true, code: true, name: true }, orderBy: [{ code: 'asc' }], take: 200,
    });
    return rows;
  }

  /** A newly chosen Employee / Department Card must be the company's and active; one the card already had stays valid. */
  private async assertCard(kind: 'employee' | 'department', id: string | null, keep: string | null) {
    if (id == null) return;
    const branchId = { in: await this.companyBranchIds() };
    const found = kind === 'employee'
      ? await this.prisma.employeeCard.findFirst({ where: { id, branchId }, select: { isActive: true } })
      : await this.prisma.departmentCard.findFirst({ where: { id, branchId }, select: { isActive: true } });
    const label = kind === 'employee' ? 'Employee' : 'Department';
    if (!found) throw new BadRequestException(`${label} not found`);
    if (!found.isActive && id !== keep) throw new BadRequestException(`That ${label.toLowerCase()} is not active and can't be newly assigned`);
  }

  /** Lookups for the form's pickers — live, in-use rows of the caller's company only. */
  async refs(kind: string, search?: string) {
    if (kind === 'employee-card' || kind === 'department-card') return this.cardRefs(kind, search);
    const cfg: Record<string, [string, string, string]> = {
      employee: ['HR_Employee', 'EmployeeCode', 'EmployeeName'], department: ['MD_Department', 'DepartmentCode', 'DepartmentName'],
      workplace: ['MD_Workplace', 'WorkplaceCode', 'WorkplaceName'], address: ['FI_Address', 'AddressCode', 'Explanation'],
      vehicle: ['IM_Vehicle', 'VehicleCode', 'VehicleName'], resource: ['MA_Resource', 'ResourceCode', 'Explanation'],
    };
    const c = cfg[kind];
    if (!c) throw new BadRequestException(`Unknown lookup "${kind}"`);
    const [table, code, name] = c;
    const term = text(search);
    const scope = await companyRowScopeSql(this.prisma, table, 't');
    const inUse = (await this.columns(table)).has('InUse') ? Prisma.sql`AND COALESCE(t."InUse", 1) = 1` : Prisma.empty;
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT t."RecId"::int as id, t.${Prisma.raw(`"${code}"`)} as code, t.${Prisma.raw(`"${name}"`)} as name
      FROM ${Prisma.raw(`"${table}"`)} t
      WHERE COALESCE(t."IsDeleted", 0) = 0 ${inUse} ${scope}
        ${term ? Prisma.sql`AND (t.${Prisma.raw(`"${code}"`)} ILIKE ${`%${term}%`} OR t.${Prisma.raw(`"${name}"`)} ILIKE ${`%${term}%`})` : Prisma.empty}
      ORDER BY 2 NULLS LAST, 1 LIMIT 200`);
    return sanitizeRawRow(rows);
  }

  private static cols = new Map<string, Set<string>>();
  private async columns(table: string) {
    let s = ResourceCardService.cols.get(table);
    if (!s) {
      s = new Set((await this.prisma.$queryRaw<{ c: string }[]>(Prisma.sql`
        SELECT column_name as c FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ${table}`)).map((r) => r.c));
      ResourceCardService.cols.set(table, s);
    }
    return s;
  }

  // ── validation ──
  private id(v: unknown, label: string): number | null {
    if (v == null || v === '') return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) throw new BadRequestException(`Invalid ${label}`);
    return n;
  }
  /** A linked record must be live and the caller's company's (another company's id is "not found"). */
  private async assertRef(table: string, id: number | null, label: string) {
    if (id == null) return;
    const scope = await companyRowScopeSql(this.prisma, table, 't');
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT 1 FROM ${Prisma.raw(`"${table}"`)} t WHERE t."RecId" = ${id} AND COALESCE(t."IsDeleted", 0) = 0 ${scope}`);
    if (!rows.length) throw new BadRequestException(`${label} not found`);
  }

  private async values(dto: Record<string, any>, creating: boolean, selfId?: number, current?: any) {
    const v: Record<string, unknown> = {};
    if (creating || has(dto, 'code')) {
      const code = text(dto.code);
      if (!code) throw new BadRequestException('Code is required');
      if (code.length > 25) throw new BadRequestException(`Code is ${code.length} characters — at most 25`);
      v.ResourceCode = code;
    }
    for (const [key, col, label, max] of TEXT) {
      if (!has(dto, key)) continue;
      const s = text(dto[key]);
      if (s && s.length > max) throw new BadRequestException(`${label} is ${s.length} characters — at most ${max}`);
      v[col] = key === 'planningGroup' && s ? s.split(',').map((g) => g.trim()).filter(Boolean).join(', ') : s;
    }
    if ((creating || has(dto, 'explanation')) && !v.Explanation) throw new BadRequestException('Resource Explanation is required');
    if (creating || has(dto, 'resourceType')) {
      const t = Number(dto.resourceType);
      if (!RESOURCE_TYPES[t]) throw new BadRequestException('Resource Type must be Employee, Vehicle or Machine');
      v.ResourceType = t;
    }
    if (has(dto, 'inUse') || creating) v.InUse = has(dto, 'inUse') ? flag(dto.inUse) : 1;
    if (has(dto, 'dailyWorkingTime')) {
      const n = dto.dailyWorkingTime == null || dto.dailyWorkingTime === '' ? null : Number(dto.dailyWorkingTime);
      if (n != null && (!Number.isInteger(n) || n < 0 || n > 1440)) throw new BadRequestException('Daily Working Period must be whole minutes between 0 and 1440');
      v.DailyWorkingTime = n;
    }
    if (has(dto, 'capacity')) {
      const n = dto.capacity == null || dto.capacity === '' ? null : Number(dto.capacity);
      if (n != null && (!Number.isFinite(n) || n < 0)) throw new BadRequestException('Capacity must be a number of 0 or more');
      v.Capacity = n;
    }
    for (const [key, col, table, label] of REFS) {
      if (!has(dto, key)) continue;
      v[col] = this.id(dto[key], label);
      await this.assertRef(table, v[col] as number | null, label);
    }
    if (v.ParentResourceId != null && selfId != null) await this.assertNoCycle(selfId, v.ParentResourceId as number);
    // Employee / Department Cards (TEXT ids of the Employee Cards / Department Cards screens' records).
    for (const [key, col, kind] of [['employeeCardId', 'EmployeeCardId', 'employee'], ['departmentCardId', 'DepartmentCardId', 'department']] as const) {
      if (!has(dto, key)) continue;
      const id = text(dto[key]);
      await this.assertCard(kind, id, kind === 'employee' ? current?.employeeCardId ?? null : current?.departmentCardId ?? null);
      v[col] = id;
    }
    // The type's own link is required: an Employee resource names its Employee, a Vehicle resource its Vehicle.
    const type = (v.ResourceType ?? current?.resourceType) as number | undefined;
    const employeeCard = has(v, 'EmployeeCardId') ? v.EmployeeCardId : current?.employeeCardId;
    const employee = (has(v, 'EmployeeId') ? v.EmployeeId : current?.employeeId) ?? employeeCard;
    const vehicle = has(v, 'VehicleId') ? v.VehicleId : current?.vehicleId;
    if (type === 1 && employee == null) throw new BadRequestException('An Employee resource needs its Employee');
    if (type === 2 && vehicle == null) throw new BadRequestException('A Vehicle resource needs its Vehicle');
    return v;
  }

  /** Main Resource can't be the resource itself, or any resource below it. */
  private async assertNoCycle(selfId: number, parentId: number) {
    let cur: number | null = parentId;
    for (let i = 0; cur != null && i < 100; i++) {
      if (cur === selfId) throw new BadRequestException('Main Resource can\'t be this resource or one of its own sub-resources');
      const rows: any[] = await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT "ParentResourceId"::int as p FROM "MA_Resource" WHERE "RecId" = ${cur}`);
      cur = rows[0]?.p ?? null;
    }
  }

  private async assertCodeFree(code: string, cid: number, excludeId?: number) {
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT 1 FROM "MA_Resource" WHERE COALESCE("IsDeleted", 0) = 0 AND "CompanyId" = ${cid} AND LOWER("ResourceCode") = LOWER(${code})
        ${excludeId ? Prisma.sql`AND "RecId" <> ${excludeId}` : Prisma.empty}`);
    if (rows.length) throw new ConflictException(`A resource with code ${code} already exists`);
  }

  private async own(id: number) {
    const r = await this.get(id);
    if (r.readOnly) throw new ConflictException(`Resource ${r.code} is shared legacy data and can't be changed here`);
    return r;
  }

  private sqlValue(col: string, value: unknown): Prisma.Sql {
    if (value == null) return Prisma.sql`NULL`;
    if (col === 'Capacity') return Prisma.sql`${String(value)}::numeric`;
    return Prisma.sql`${value}`;
  }

  // ── write ──
  async create(dto: Record<string, any>, userId: number) {
    const ctx = await currentLegacyCompany(this.prisma);
    const v = await this.values(dto ?? {}, true);
    await this.assertCodeFree(v.ResourceCode as string, ctx.legacyCompanyId);
    const cols = Object.keys(v);
    try {
      const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
        INSERT INTO "MA_Resource" ("CompanyId", ${Prisma.raw(cols.map((c) => `"${c}"`).join(', '))}, "InsertedAt", "InsertedBy", "IsDeleted", "UUID")
        VALUES (${ctx.legacyCompanyId}, ${Prisma.join(cols.map((c) => this.sqlValue(c, v[c])))}, now(), ${userId}, 0, gen_random_uuid())
        RETURNING "RecId"::int as id`);
      return this.get(rows[0].id);
    } catch (e: any) {
      if (/duplicate key|unique/i.test(String(e?.message))) throw new ConflictException(`A resource with code ${v.ResourceCode} already exists`);
      throw e;
    }
  }

  /** General tab: only the fields sent are written — never Work Days or Attributes. */
  async update(id: number, dto: Record<string, any>, userId: number) {
    const current = await this.own(id);
    const general = Object.fromEntries(Object.entries(dto ?? {}).filter(([k]) => !['workDays', 'weekdays', 'shiftStart', 'shiftEnd', 'attributes'].includes(k)));
    const v = await this.values(general, false, id, current);
    if (v.ResourceCode !== undefined) await this.assertCodeFree(v.ResourceCode as string, await this.cid(), id);
    const cols = Object.keys(v);
    if (cols.length) {
      await this.prisma.$executeRaw(Prisma.sql`
        UPDATE "MA_Resource" SET ${Prisma.join(cols.map((c) => Prisma.sql`${Prisma.raw(`"${c}"`)} = ${this.sqlValue(c, v[c])}`))}, "UpdatedAt" = now(), "UpdatedBy" = ${userId}
        WHERE "RecId" = ${id}`);
    }
    return this.get(id);
  }

  /** Work Days tab: the weekdays (bitmask) and the shift start / end — nothing else. */
  async updateWorkDays(id: number, dto: Record<string, any>, userId: number) {
    await this.own(id);
    let mask: number | null = null;
    if (dto?.weekdays && typeof dto.weekdays === 'object') {
      mask = WEEKDAY_BITS.reduce((m, [k, bit]) => (dto.weekdays[k] ? m | bit : m), 0);
    } else if (dto?.workDays != null && dto.workDays !== '') {
      mask = Number(dto.workDays);
      if (!Number.isInteger(mask) || mask < 0 || mask > 127) throw new BadRequestException('Work Days must be a weekday set (0–127)');
    }
    const time = (v: unknown, label: string) => {
      const s = text(v);
      if (s == null) return null;
      if (!HHMM.test(s)) throw new BadRequestException(`${label} must be a time like 08:00`);
      return s;
    };
    const start = time(dto?.shiftStart, 'Shift Start');
    const end = time(dto?.shiftEnd, 'Shift End');
    const ts = (t: string | null) => (t ? Prisma.sql`${`1900-01-01 ${t}:00`}::timestamp` : Prisma.sql`NULL`);
    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE "MA_Resource" SET "WorkDays" = ${mask}, "ShiftStartTime" = ${ts(start)}, "ShiftEndTime" = ${ts(end)}, "UpdatedAt" = now(), "UpdatedBy" = ${userId}
      WHERE "RecId" = ${id}`);
    return this.get(id);
  }

  async remove(id: number, userId: number) {
    const r = await this.own(id);
    const found: string[] = [];
    const existing = new Map<string, Set<string>>();
    for (const row of await this.prisma.$queryRaw<{ t: string; c: string }[]>(Prisma.sql`
      SELECT table_name as t, column_name as c FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name IN (${Prisma.join([...new Set(REFERRERS.map(([t]) => t))])})`)) {
      if (!existing.has(row.t)) existing.set(row.t, new Set());
      existing.get(row.t)!.add(row.c);
    }
    for (const [t, col, label] of REFERRERS) {
      const cols = existing.get(t);
      if (!cols?.has(col)) continue; // e.g. the PLM link columns before their migration is applied
      const live = cols.has('IsDeleted') ? Prisma.sql`AND COALESCE("IsDeleted", 0) = 0` : Prisma.empty;
      const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT 1 FROM ${Prisma.raw(`"${t}"`)} WHERE ${Prisma.raw(`"${col}"`)} = ${id} ${live} LIMIT 1`);
      if (rows.length && !found.includes(label)) found.push(label);
    }
    if (found.length) throw new ConflictException(`Resource ${r.code} cannot be deleted because related ${found.join(', ')} records exist.`);
    await this.prisma.$executeRaw(Prisma.sql`UPDATE "MA_Resource" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${userId} WHERE "RecId" = ${id}`);
    return { message: 'Deleted' };
  }

  // ── Attributes tab (MA_ResourceAttributeSet → items; MA_ResourceAttribute = the resource's choices) ──
  async attributes(id: number) {
    const r = await this.get(id);
    const cid = await this.cid();
    const sets = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT s."RecId"::int as id, s."AttributeCode" as code, s."AttributeName" as name, s."ResourceType"::int as "resourceType"
      FROM "MA_ResourceAttributeSet" s
      WHERE COALESCE(s."IsDeleted", 0) = 0 AND COALESCE(s."InUse", 1) = 1 AND (s."CompanyId" = ${cid} OR s."CompanyId" IS NULL)
        AND (s."ResourceType" IS NULL OR s."ResourceType" = ${r.resourceType ?? -1})
      ORDER BY s."AttributeCode"`);
    const items = sets.length ? await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT i."RecId"::int as id, i."AttributeSetId"::int as "attributeSetId", i."AttributeItemCode" as code, i."AttributeItemName" as name
      FROM "MA_ResourceAttributeSetItem" i
      WHERE COALESCE(i."IsDeleted", 0) = 0 AND COALESCE(i."InUse", 1) = 1 AND i."AttributeSetId" IN (${Prisma.join(sets.map((s) => s.id))})
      ORDER BY i."AttributeItemCode"`) : [];
    const values = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT a."AttributeSetId"::int as "attributeSetId", a."AttributeSetItemId"::int as "attributeSetItemId"
      FROM "MA_ResourceAttribute" a WHERE a."ResourceId" = ${id} AND COALESCE(a."IsDeleted", 0) = 0`);
    return sanitizeRawRow({ sets: sets.map((s) => ({ ...s, items: items.filter((i) => i.attributeSetId === s.id) })), values });
  }

  /** Saves the resource's attribute choices (one item per attribute set) — nothing else on the resource. */
  async updateAttributes(id: number, list: Array<{ attributeSetId: number; attributeSetItemId: number | null }>, userId: number) {
    await this.own(id);
    const offered = await this.attributes(id);
    const chosen = new Map<number, number>();
    for (const a of Array.isArray(list) ? list : []) {
      const set = offered.sets.find((s: any) => s.id === Number(a.attributeSetId));
      if (!set) throw new BadRequestException('An attribute is not available for this resource');
      if (a.attributeSetItemId == null || a.attributeSetItemId === ('' as any)) continue;
      if (!set.items.some((i: any) => i.id === Number(a.attributeSetItemId))) throw new BadRequestException(`That value is not one of ${set.name}'s values`);
      if (chosen.has(set.id)) throw new BadRequestException(`${set.name} was given twice`);
      chosen.set(set.id, Number(a.attributeSetItemId));
    }
    await this.prisma.$transaction(async (tx) => {
      const current = await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT "RecId"::bigint as rid, "AttributeSetId"::int as s, "AttributeSetItemId"::int as i FROM "MA_ResourceAttribute"
        WHERE "ResourceId" = ${id} AND COALESCE("IsDeleted", 0) = 0`);
      for (const c of current) {
        if (chosen.get(c.s) === c.i) { chosen.delete(c.s); continue; } // unchanged: kept as it is
        await tx.$executeRaw(Prisma.sql`UPDATE "MA_ResourceAttribute" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${userId} WHERE "RecId" = ${c.rid}`);
      }
      for (const [s, i] of chosen) {
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO "MA_ResourceAttribute" ("ResourceId", "AttributeSetId", "AttributeSetItemId", "InUse", "InsertedAt", "InsertedBy", "IsDeleted", "UUID")
          VALUES (${id}, ${s}, ${i}, 1, now(), ${userId}, 0, gen_random_uuid())`);
      }
    });
    return this.attributes(id);
  }

  /** For PLM / Sampling Flow: a resource that may be newly assigned (live, in use, this company's). */
  async assertAssignable(id: number) {
    const cid = await this.cid();
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT COALESCE("InUse", 0)::int as "inUse" FROM "MA_Resource" r WHERE r."RecId" = ${id} AND ${this.scope(cid)}`);
    if (!rows.length) throw new BadRequestException('Resource not found');
    if (!rows[0].inUse) throw new BadRequestException('That resource is not in use');
  }
}
