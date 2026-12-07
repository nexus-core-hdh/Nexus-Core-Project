// Company ownership of the remaining PLM modules, through the REAL controllers and services on the throwaway test
// database: Mood Boards, Swatch Cards, PLM Documents, Docket Management (dockets, items, uploaded documents, share
// links, document types, templates, approval workflows), the branch-filtered General Definitions masters (colours,
// departments, employees, route cards, measurement charts, ...) and the Report Builder's related-record columns.
// Company A works normally with its own records; Company B's ids answer exactly like missing ids (same 404) with
// nothing written; another company's branch can neither be listed nor used; shared unbranched records stay readable
// and usable (never changeable from one company); an older cross-company link never shows the other company's values
// in a report preview, a saved report run or its export.
// Run: npm run test:plm-cards
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import 'reflect-metadata';
import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../src/prisma/prisma.service';
import { runAsLegacyCompany } from '../../src/modules/legacy-erp/legacy-company-scope';
import { PlmCardsService } from '../../src/modules/plm/plm-cards.service';
import { PlmCardsController } from '../../src/modules/plm/plm-cards.controller';
import { PlmOperationsService } from '../../src/modules/plm/plm-operations.service';
import { PlmOperationsController } from '../../src/modules/plm/plm-operations.controller';
import { PlmDefinitionsService } from '../../src/modules/plm/plm-definitions.service';
import { PlmDefinitionsController } from '../../src/modules/plm/plm-definitions.controller';
import { DocketsService } from '../../src/modules/docket-management/dockets.service';
import { DocketsController } from '../../src/modules/docket-management/dockets.controller';
import { DocketManagementService } from '../../src/modules/docket-management/docket-management.service';
import { DocketManagementController } from '../../src/modules/docket-management/docket-management.controller';
import { SharingService } from '../../src/modules/docket-management/sharing.service';
import { SharingController } from '../../src/modules/docket-management/sharing.controller';
import { ReportBuilderService } from '../../src/modules/reports/report-builder.service';
import { ReportExportService } from '../../src/modules/reports/report-export.service';

let prisma: PrismaService;
let cards: PlmCardsController; let ops: PlmOperationsController; let defs: PlmDefinitionsController;
let dockets: DocketsController; let setup: DocketManagementController; let sharing: SharingController;
let reports: ReportBuilderService;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}${RUN}${++seq}`.slice(0, 30);
const one = async (q: Prisma.Sql) => Number((await prisma.$queryRaw<{ id: bigint }[]>(q))[0].id);
const NO_SUCH = '00000000-0000-0000-0000-000000000000';
let process_: string; let sampleTypeId: string; let sharedChart: string; let sharedDocType: string; let sharedTemplate: string; let sharedWorkflow: string;

type Co = {
  ctx: any; user: any; branch: string;
  mood: string; swatch: string; style: string; sample: string; product: string; doc: string;
  docType: string; template: string; templateItem: string; workflow: string;
  docket: string; item: string; ddoc: string; link: string; token: string;
  dept: string; emp: string; color: string; route: string; routeLine: string; chart: string;
  brand: string; season: string; gender: string; size: string; taskType: string; activity: string; resource: string;
};
let A: Co; let B: Co;
const as = <T>(co: Co, fn: () => Promise<T> | T): Promise<T> => runAsLegacyCompany(co.ctx, async () => fn());

async function company(): Promise<Co> {
  const legacy = await one(Prisma.sql`INSERT INTO "MD_Company" ("CompanyCode", "CompanyName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('C')}, 'PLM remaining test', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const companyId = (await prisma.company.create({ data: { name: uniq('Co'), legacyCompanyId: legacy } })).id;
  const branch = (await prisma.branch.create({ data: { companyId, name: uniq('HQ') } })).id;
  const user = { id: (await prisma.user.create({ data: { companyId, branchId: branch, name: 'u', email: `${uniq('u')}@test.invalid`.toLowerCase(), password: 'x' } })).id, companyId, branchId: branch };
  const co = { ctx: { companyId, legacyCompanyId: legacy, workplaceId: null }, user, branch } as Co;
  const u = user;
  // Created through the real routes (as each screen does).
  co.mood = (await as(co, () => cards.createMoodBoard({ title: 'Spring' }, u))).id;
  co.swatch = (await as(co, () => cards.createSwatchCard({ colorName: 'Navy' }, u))).id;
  co.style = (await as(co, () => cards.createStyleCard({ title: 'Jogger', moodBoardId: co.mood }, u))).id;
  co.sample = (await as(co, () => cards.createSampleCard({ title: 'Jogger sample', sampleTypeId, styleCardId: co.style }, u))).id;
  co.product = (await as(co, () => cards.createProductCard({ title: 'Jogger product', styleCardId: co.style }, u))).id;
  co.doc = (await as(co, () => ops.createDocument({ title: 'Tech pack', entityType: 'style_card', entityId: co.style, category: 'tech', fileUrl: '/f/a.pdf', fileName: 'a.pdf', fileType: 'pdf' }, u))).id;
  co.docType = (await as(co, () => setup.createDocumentType({ name: 'Lab test', code: uniq('DT'), category: 'Quality', allowedFormats: [], requiresApproval: true }, u))).id;
  const tpl: any = await as(co, () => setup.createTemplate({ name: 'Style docs', code: uniq('TPL'), entityType: 'style_card', items: [{ documentTypeCardId: co.docType, sequence: 1 }] }, u));
  co.template = tpl.id; co.templateItem = tpl.items[0].id;
  co.workflow = (await as(co, () => setup.createWorkflow({ name: 'Two step', entityType: 'docket', steps: [] }, u))).id;
  const dk: any = await as(co, () => dockets.createDocket({ entityType: 'swatch_card', entityId: co.swatch, templateId: co.template, title: 'Swatch docket' }, u));
  co.docket = dk.id; co.item = dk.items[0].id;
  co.ddoc = (await as(co, () => dockets.uploadDocument(co.item, { fileName: 'lab.pdf', fileUrl: `/f/${uniq('lab')}.pdf`, fileType: 'pdf', fileSizeMb: 1 }, u))).id;
  await as(co, () => dockets.approveItem(co.item, { comments: 'ok' }, u));
  const link: any = await as(co, () => sharing.createShareLink(co.docket, { title: 'Buyer' }, u));
  co.link = link.id; co.token = link.token;
  // Masters (General Definitions), sent with the user's own branch as the screens do.
  co.dept = (await as(co, () => defs.createDepartment({ name: 'Cutting', code: uniq('D'), branchId: co.branch }, u))).id;
  co.emp = (await as(co, () => defs.createEmployee({ name: 'Ali', employeeNumber: uniq('E'), departmentId: co.dept, branchId: co.branch }, u))).id;
  co.color = (await as(co, () => defs.createColor({ name: 'Navy', code: uniq('CL'), color: '#000080', branchId: co.branch }, u))).id;
  co.route = (await as(co, () => defs.createRouteCard({ name: 'Std', code: uniq('R'), branchId: co.branch }, u))).id;
  co.routeLine = (await as(co, () => defs.addRouteCardLine(co.route, { processId: process_, sequence: 1 }, u))).id;
  co.chart = (await as(co, () => defs.createMeasurementChart({ name: uniq('Chart'), sizes: [], branchId: co.branch }, u))).id;
  co.brand = (await as(co, () => defs.createBrand({ name: 'B', code: uniq('BR'), branchId: co.branch }, u))).id;
  co.season = (await as(co, () => defs.createSeason({ name: 'S', code: uniq('SE'), branchId: co.branch }, u))).id;
  co.gender = (await as(co, () => defs.createGender({ name: 'G', code: uniq('GE'), branchId: co.branch }, u))).id;
  co.size = (await as(co, () => defs.createSize({ name: 'M', code: uniq('SZ'), branchId: co.branch }, u))).id;
  co.taskType = (await as(co, () => defs.createSampleTaskType({ name: 'Cut', code: uniq('TT'), branchId: co.branch }, u))).id;
  co.resource = (await as(co, () => defs.createResource({ name: 'Machine', code: uniq('RS'), type: 'machine', branchId: co.branch }, u))).id;
  co.activity = (await as(co, () => defs.createActivityType({ name: 'Sew', code: uniq('AT'), departmentId: co.dept, resourceId: co.resource, branchId: co.branch }, u))).id;
  return co;
}

/** Every table a refused request could have written to, counted, plus B's own rows as they are. */
async function state() {
  const t = ['MoodBoard', 'SwatchCard', 'ProductCardSwatch', 'PlmDocument', 'Docket', 'DocketItem', 'DocketDocument', 'DocketItemApproval', 'DocketShareLink',
    'ExternalReviewRequest', 'DocketAuditLog', 'DocumentTypeCard', 'DocketTemplate', 'DocketTemplateItem', 'ApprovalWorkflow', 'DepartmentCard', 'EmployeeCard',
    'ColorCard', 'RouteCard', 'RouteCardLine', 'MeasurementChart', 'MeasurementChartLine', 'BrandCard', 'SeasonCard', 'GenderCard', 'SizeCard', 'SampleTaskType',
    'ResourceCard', 'ActivityTypeCard', 'ShareLinkAccessLog'];
  const counts = await Promise.all(t.map((x) => prisma.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int n FROM ${Prisma.raw(`"${x}"`)}`).then((r) => r[0].n)));
  const rows = await Promise.all([
    prisma.moodBoard.findUnique({ where: { id: B.mood } }), prisma.swatchCard.findUnique({ where: { id: B.swatch } }), prisma.plmDocument.findUnique({ where: { id: B.doc } }),
    prisma.docket.findUnique({ where: { id: B.docket } }), prisma.docketItem.findUnique({ where: { id: B.item } }), prisma.docketDocument.findUnique({ where: { id: B.ddoc } }),
    prisma.docketShareLink.findUnique({ where: { id: B.link } }), prisma.documentTypeCard.findUnique({ where: { id: B.docType } }),
    prisma.docketTemplate.findUnique({ where: { id: B.template } }), prisma.docketTemplateItem.findUnique({ where: { id: B.templateItem } }),
    prisma.approvalWorkflow.findUnique({ where: { id: B.workflow } }), prisma.departmentCard.findUnique({ where: { id: B.dept } }),
    prisma.employeeCard.findUnique({ where: { id: B.emp } }), prisma.colorCard.findUnique({ where: { id: B.color } }), prisma.routeCard.findUnique({ where: { id: B.route } }),
    prisma.routeCardLine.findUnique({ where: { id: B.routeLine } }), prisma.measurementChart.findUnique({ where: { id: B.chart } }),
    prisma.measurementChart.findUnique({ where: { id: sharedChart } }), prisma.documentTypeCard.findUnique({ where: { id: sharedDocType } }),
    prisma.docketTemplate.findUnique({ where: { id: sharedTemplate } }), prisma.approvalWorkflow.findUnique({ where: { id: sharedWorkflow } }),
  ]);
  return JSON.stringify({ counts, rows });
}
const status = (n: number, re?: RegExp) => (e: any) => e?.getStatus?.() === n && (!re || re.test(e.message));
const notFound = status(404);

/** The response a missing id gets vs the one another company's id gets: identical (status and message). */
async function sameAsMissing(label: string, call: (id: string) => Promise<unknown>, foreignId: string) {
  const outcome = async (id: string) => { try { await call(id); return 'ok'; } catch (e: any) { return `${e?.getStatus?.()} ${e?.message}`; } };
  const missing = await outcome(NO_SUCH);
  const foreign = await outcome(foreignId);
  assert.match(missing, /^404 /, `${label}: a missing id answers 404 (${missing})`);
  assert.equal(foreign, missing, `${label}: another company's id answers exactly like a missing one`);
}

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  const audit = { record: async () => {}, recordSafe: async () => {} } as any;
  const messaging = { publish: async () => {} } as any;
  cards = new PlmCardsController(new PlmCardsService(prisma, messaging, { assertDeletable: async () => {} } as any, audit));
  ops = new PlmOperationsController(new PlmOperationsService(prisma, messaging, audit), null as any);
  defs = new PlmDefinitionsController(new PlmDefinitionsService(prisma));
  dockets = new DocketsController(new DocketsService(prisma, messaging));
  setup = new DocketManagementController(new DocketManagementService(prisma));
  sharing = new SharingController(new SharingService(prisma));
  reports = new ReportBuilderService(prisma as any, audit);
  sampleTypeId = (await prisma.styleSampleType.create({ data: { code: uniq('ST'), name: 'Proto', sequence: 1 } })).id;
  process_ = (await prisma.processCard.create({ data: { name: 'Sewing', code: uniq('PR') } })).id;
  // Shared masters: no branch — every company may read and use them.
  sharedChart = (await prisma.measurementChart.create({ data: { name: uniq('Shared chart'), sizes: [] } as any })).id;
  sharedDocType = (await prisma.documentTypeCard.create({ data: { name: 'Shared type', code: uniq('SDT'), category: 'General', allowedFormats: [] } })).id;
  sharedTemplate = (await prisma.docketTemplate.create({ data: { name: 'Shared tpl', code: uniq('STPL'), entityType: 'sample_card', createdBy: 'seed' } })).id;
  sharedWorkflow = (await prisma.approvalWorkflow.create({ data: { name: 'Shared flow', entityType: 'docket', steps: [] } })).id;
  A = await company();
  B = await company();
});
after(async () => { await prisma.$disconnect(); });

describe('Company A — its own Mood Boards, Swatches, Documents, Dockets and masters', () => {
  test('open, save, list, status changes and detail lines all work', async () => {
    const u = A.user;
    // Mood Board + Swatch
    assert.deepEqual((await as(A, () => cards.getMoodBoard(A.mood, u))).styleCards.map((s: any) => s.id), [A.style]);
    await as(A, () => cards.updateMoodBoard(A.mood, { theme: 'Sea', branchId: A.branch }, u));
    await as(A, () => cards.addImages(A.mood, ['/img/1.png'], u));
    assert.deepEqual((await as(A, () => cards.listMoodBoards(u, {}))).map((m: any) => m.id), [A.mood]);
    assert.equal((await as(A, () => cards.getSwatchCard(A.swatch, u))).colorName, 'Navy');
    await as(A, () => cards.updateSwatchCard(A.swatch, { colorCode: 'NV' }, u));
    await as(A, () => cards.linkToProduct(A.swatch, { productCardId: A.product }, u));
    assert.deepEqual((await as(A, () => cards.getProductSwatches(A.product, u))).map((s: any) => s.swatchCardId), [A.swatch]);
    assert.deepEqual((await as(A, () => cards.listSwatchCards(u, {}))).data.map((s: any) => s.id), [A.swatch]);
    // PLM Document
    assert.equal((await as(A, () => ops.getDocument(A.doc, u))).title, 'Tech pack');
    const v2: any = await as(A, () => ops.newDocumentVersion(A.doc, { fileUrl: '/f/a2.pdf', fileName: 'a2.pdf', fileType: 'pdf' }, u));
    assert.equal(v2.version, '1.1');
    assert.equal((await as(A, () => ops.getDocumentVersions(v2.id, u))).length, 2);
    assert.deepEqual((await as(A, () => ops.listDocuments(u, { entityId: A.style }))).map((d: any) => d.id), [v2.id]);
    // Docket, items, documents, history, share links
    assert.equal((await as(A, () => dockets.getDocket(A.docket, u))).id, A.docket);
    assert.equal((await as(A, () => dockets.getDocketByEntity('swatch_card', A.swatch, u))).id, A.docket);
    assert.equal((await as(A, () => dockets.getDocketItems(A.docket, u)))[0].items[0].id, A.item);
    assert.equal((await as(A, () => dockets.getDocketItem(A.item, u))).status, 'approved');
    assert.equal((await as(A, () => dockets.getDocketItemHistory(A.item, u))).length, 1);
    assert.equal((await as(A, () => dockets.getItemDocuments(A.item, u))).length, 1);
    assert.equal((await as(A, () => dockets.getDocument(A.ddoc, u))).id, A.ddoc);
    assert.ok((await as(A, () => dockets.downloadDocument(A.ddoc, u))).downloadUrl);
    await as(A, () => dockets.updateDocketItem(A.item, { notes: 'checked' }, u));
    await as(A, () => dockets.recalculate(A.docket, u));
    await as(A, () => dockets.updateDocketStatus(A.docket, { status: 'in_progress' }, u));
    const extra: any = await as(A, () => dockets.addDocketItem(A.docket, { documentTypeCardId: sharedDocType, title: 'Shared slot' }, u));
    await as(A, () => dockets.deleteDocketItem(extra.id, u));
    assert.equal((await as(A, () => sharing.listShareLinks(A.docket, u))).length, 1);
    await as(A, () => sharing.updateShareLink(A.link, { accessType: 'download' }, u));
    assert.equal((await as(A, () => sharing.getBuyerAccessLog(A.docket, u))).length, 0);
    await as(A, () => sharing.createExternalReview(A.docket, { reviewerEmail: 'r@test.invalid' }, u));
    const listed = (await as(A, () => dockets.listDockets(u, { limit: '100' }))).data.map((d: any) => d.id);
    assert.ok(listed.includes(A.docket) && !listed.includes(B.docket));
    // Docket setup
    assert.equal((await as(A, () => setup.getDocumentType(A.docType, u))).id, A.docType);
    await as(A, () => setup.updateDocumentType(A.docType, { description: 'x' }, u));
    await as(A, () => setup.toggleDocumentType(A.docType, u));
    await as(A, () => setup.toggleDocumentType(A.docType, u));
    assert.equal((await as(A, () => setup.getTemplate(A.template, u))).items.length, 1);
    await as(A, () => setup.updateTemplateItem(A.template, A.templateItem, { isRequired: false }, u));
    await as(A, () => setup.setDefaultTemplate(A.template, u));
    const copy: any = await as(A, () => setup.duplicateTemplate(A.template, { code: uniq('CP') }, u));
    assert.equal(copy.branchId, A.branch);
    await as(A, () => setup.updateWorkflow(A.workflow, { name: 'Three step' }, u));
    assert.equal((await as(A, () => setup.getWorkflow(A.workflow, u))).name, 'Three step');
    // Masters
    assert.equal((await as(A, () => defs.getDepartment(A.dept, u))).employees.length, 1);
    assert.deepEqual((await as(A, () => defs.getDeptEmployees(A.dept, u))).map((e: any) => e.id), [A.emp]);
    await as(A, () => defs.updateEmployee(A.emp, { name: 'Ali K', departmentId: A.dept }, u));
    await as(A, () => defs.updateColor(A.color, { name: 'Navy 2', branchId: A.branch }, u));
    await as(A, () => defs.updateRouteCardLine(A.route, A.routeLine, { sequence: 2 }, u));
    await as(A, () => defs.updateActivityType(A.activity, { name: 'Sew 2', resourceId: A.resource }, u));
    await as(A, () => defs.upsertChartLines(A.chart, [], u));
    assert.deepEqual((await as(A, () => defs.listColors(u, A.branch))).map((c: any) => c.id), [A.color]);
    assert.deepEqual((await as(A, () => defs.listDepartments(u))).map((c: any) => c.id), [A.dept]);
    assert.deepEqual((await as(A, () => defs.listEmployees(u, A.branch))).map((c: any) => c.id), [A.emp]);
    assert.deepEqual((await as(A, () => defs.listRouteCards(u, A.branch))).map((c: any) => c.id), [A.route]);
    assert.deepEqual((await as(A, () => defs.listMeasurementCharts(u, A.branch))).map((c: any) => c.id), [A.chart]);
  });
});

describe('Company A cannot reach Company B’s records by id', () => {
  test('open / save / delete / status / detail lines / share links: the same 404 as a missing id, nothing written', async () => {
    const u = A.user;
    const before = await state();
    const calls: [string, (id: string) => Promise<unknown>, string][] = [
      ['mood board open', (id) => cards.getMoodBoard(id, u), B.mood],
      ['mood board save', (id) => cards.updateMoodBoard(id, { title: 'x' }, u), B.mood],
      ['mood board delete', (id) => cards.deleteMoodBoard(id, u), B.mood],
      ['mood board images', (id) => cards.addImages(id, ['/x.png'], u), B.mood],
      ['swatch open', (id) => cards.getSwatchCard(id, u), B.swatch],
      ['swatch save', (id) => cards.updateSwatchCard(id, { colorName: 'x' }, u), B.swatch],
      ['swatch delete', (id) => cards.deleteSwatchCard(id, u), B.swatch],
      ['swatch link to product', (id) => cards.linkToProduct(id, { productCardId: A.product }, u), B.swatch],
      ['document open', (id) => ops.getDocument(id, u), B.doc],
      ['document delete', (id) => ops.deleteDocument(id, u), B.doc],
      ['document new version', (id) => ops.newDocumentVersion(id, { fileUrl: '/x', fileName: 'x', fileType: 'pdf' }, u), B.doc],
      ['document versions', (id) => ops.getDocumentVersions(id, u), B.doc],
      ['docket open', (id) => dockets.getDocket(id, u), B.docket],
      ['docket status', (id) => dockets.updateDocketStatus(id, { status: 'locked' }, u), B.docket],
      ['docket recalculate', (id) => dockets.recalculate(id, u), B.docket],
      ['docket delete', (id) => dockets.deleteDocket(id, u), B.docket],
      ['docket items', (id) => dockets.getDocketItems(id, u), B.docket],
      ['docket add item', (id) => dockets.addDocketItem(id, { documentTypeCardId: sharedDocType, title: 'x' }, u), B.docket],
      ['docket item open', (id) => dockets.getDocketItem(id, u), B.item],
      ['docket item save', (id) => dockets.updateDocketItem(id, { notes: 'x' }, u), B.item],
      ['docket item delete', (id) => dockets.deleteDocketItem(id, u), B.item],
      ['docket item history', (id) => dockets.getDocketItemHistory(id, u), B.item],
      ['docket item approve', (id) => dockets.approveItem(id, {}, u), B.item],
      ['docket item reject', (id) => dockets.rejectItem(id, { reason: 'x' }, u), B.item],
      ['docket item revision', (id) => dockets.requestRevision(id, {}, u), B.item],
      ['docket item upload', (id) => dockets.uploadDocument(id, { fileName: 'x.pdf', fileUrl: '/x', fileType: 'pdf', fileSizeMb: 1 }, u), B.item],
      ['docket item documents', (id) => dockets.getItemDocuments(id, u), B.item],
      ['docket document open', (id) => dockets.getDocument(id, u), B.ddoc],
      ['docket document delete', (id) => dockets.deleteDocument(id, u), B.ddoc],
      ['docket document download', (id) => dockets.downloadDocument(id, u), B.ddoc],
      ['share link create', (id) => sharing.createShareLink(id, {}, u), B.docket],
      ['share links list', (id) => sharing.listShareLinks(id, u), B.docket],
      ['buyer access log', (id) => sharing.getBuyerAccessLog(id, u), B.docket],
      ['external review', (id) => sharing.createExternalReview(id, { reviewerEmail: 'x@test.invalid' }, u), B.docket],
      ['share link deactivate', (id) => sharing.deactivateShareLink(id, u), B.link],
      ['share link update', (id) => sharing.updateShareLink(id, { accessType: 'download' }, u), B.link],
      ['document type open', (id) => setup.getDocumentType(id, u), B.docType],
      ['document type save', (id) => setup.updateDocumentType(id, { name: 'x' }, u), B.docType],
      ['document type delete', (id) => setup.deleteDocumentType(id, u), B.docType],
      ['document type toggle', (id) => setup.toggleDocumentType(id, u), B.docType],
      ['template open', (id) => setup.getTemplate(id, u), B.template],
      ['template save', (id) => setup.updateTemplate(id, { name: 'x' }, u), B.template],
      ['template delete', (id) => setup.deleteTemplate(id, u), B.template],
      ['template add item', (id) => setup.addTemplateItem(id, { documentTypeCardId: A.docType }, u), B.template],
      ['template item save', (id) => setup.updateTemplateItem(id, B.templateItem, { isRequired: false }, u), B.template],
      ['template item delete', (id) => setup.deleteTemplateItem(id, B.templateItem, u), B.template],
      ['template duplicate', (id) => setup.duplicateTemplate(id, { code: uniq('X') }, u), B.template],
      ['template set default', (id) => setup.setDefaultTemplate(id, u), B.template],
      ['workflow open', (id) => setup.getWorkflow(id, u), B.workflow],
      ['workflow save', (id) => setup.updateWorkflow(id, { name: 'x' }, u), B.workflow],
      ['workflow delete', (id) => setup.deleteWorkflow(id, u), B.workflow],
      ['department open', (id) => defs.getDepartment(id, u), B.dept],
      ['department save', (id) => defs.updateDepartment(id, { name: 'x' }, u), B.dept],
      ['department delete', (id) => defs.deleteDepartment(id, u), B.dept],
      ['department employees', (id) => defs.getDeptEmployees(id, u), B.dept],
      ['employee open', (id) => defs.getEmployee(id, u), B.emp],
      ['employee save', (id) => defs.updateEmployee(id, { name: 'x' }, u), B.emp],
      ['employee delete', (id) => defs.deleteEmployee(id, u), B.emp],
      ['colour open', (id) => defs.getColor(id, u), B.color],
      ['colour save', (id) => defs.updateColor(id, { name: 'x' }, u), B.color],
      ['colour delete', (id) => defs.deleteColor(id, u), B.color],
      ['route open', (id) => defs.getRouteCard(id, u), B.route],
      ['route save', (id) => defs.updateRouteCard(id, { name: 'x' }, u), B.route],
      ['route delete', (id) => defs.deleteRouteCard(id, u), B.route],
      ['route add line', (id) => defs.addRouteCardLine(id, { processId: process_ }, u), B.route],
      ['route line save', (id) => defs.updateRouteCardLine(id, B.routeLine, { sequence: 9 }, u), B.route],
      ['route line delete', (id) => defs.deleteRouteCardLine(id, B.routeLine, u), B.route],
      ['chart open', (id) => defs.getMeasurementChart(id, u), B.chart],
      ['chart save', (id) => defs.updateMeasurementChart(id, { name: 'x' }, u), B.chart],
      ['chart delete', (id) => defs.deleteMeasurementChart(id, u), B.chart],
      ['chart lines', (id) => defs.upsertChartLines(id, [], u), B.chart],
      ['brand open', (id) => defs.getBrand(id, u), B.brand],
      ['brand save', (id) => defs.updateBrand(id, { name: 'x' }, u), B.brand],
      ['season delete', (id) => defs.deleteSeason(id, u), B.season],
      ['gender save', (id) => defs.updateGender(id, { name: 'x' }, u), B.gender],
      ['size open', (id) => defs.getSize(id, u), B.size],
      ['sample task type delete', (id) => defs.deleteSampleTaskType(id, u), B.taskType],
      ['resource save', (id) => defs.updateResource(id, { name: 'x' }, u), B.resource],
      ['activity type open', (id) => defs.getActivityType(id, u), B.activity],
      ['activity type delete', (id) => defs.deleteActivityType(id, u), B.activity],
    ];
    for (const [label, call, id] of calls) await as(A, () => sameAsMissing(label, call, id));
    // A line of B's route through A's own route address: not found either.
    await assert.rejects(as(A, () => defs.updateRouteCardLine(A.route, B.routeLine, { sequence: 9 }, u)), status(404, /Route line not found/));
    await assert.rejects(as(A, () => defs.deleteRouteCardLine(A.route, B.routeLine, u)), status(404, /Route line not found/));
    assert.equal(await state(), before, 'nothing of B (and nothing at all) was written');
  });

  test('another company\'s docket is never found through its card, and the public link only serves its own docket\'s files', async () => {
    await assert.rejects(as(A, () => dockets.getDocketByEntity('swatch_card', B.swatch, A.user)), notFound);
    // A's buyer link cannot download B's document by guessing its id.
    await assert.rejects(sharing.publicDownloadDocument(A.token, B.ddoc, { ip: '1.1.1.1', headers: {} } as any), status(404, /Document not found/));
    assert.ok((await sharing.publicDownloadDocument(A.token, A.ddoc, { ip: '1.1.1.1', headers: {} } as any)).downloadUrl);
  });
});

describe('Branch ids from the request', () => {
  test('another company\'s branch cannot list, search or look up its masters and records', async () => {
    const u = A.user;
    const forbidden = status(403, /not one of your company's branches/);
    for (const [label, call] of [
      ['colours', () => defs.listColors(u, B.branch)], ['departments', () => defs.listDepartments(u, B.branch)],
      ['employees', () => defs.listEmployees(u, B.branch)], ['route cards', () => defs.listRouteCards(u, B.branch)],
      ['measurement charts', () => defs.listMeasurementCharts(u, B.branch)], ['brands', () => defs.listBrands(u, B.branch, 'B')],
      ['seasons', () => defs.listSeasons(u, B.branch)], ['genders', () => defs.listGenders(u, B.branch)], ['sizes', () => defs.listSizes(u, B.branch)],
      ['sample task types', () => defs.listSampleTaskTypes(u, B.branch)], ['resources', () => defs.listResources(u, B.branch)],
      ['activity types', () => defs.listActivityTypes(u, B.branch)], ['study templates', () => defs.listStudyTemplates(u, B.branch)],
      ['PLM templates', () => defs.listTemplates(u, B.branch)],
    ] as [string, () => Promise<unknown>][]) {
      await assert.rejects(as(A, call), forbidden, label);
    }
    // A user without a branch: the company's records (and shared ones), never every company's.
    const noBranch = { ...u, branchId: null };
    const ids = (rows: any[]) => rows.map((r) => r.id);
    const colours = ids(await as(A, () => defs.listColors(noBranch)));
    assert.ok(colours.includes(A.color) && !colours.includes(B.color));
    const charts = ids(await as(A, () => defs.listMeasurementCharts(noBranch)));
    assert.ok(charts.includes(A.chart) && charts.includes(sharedChart) && !charts.includes(B.chart), 'own + shared charts, not B\'s');
    const employees = ids(await as(A, () => defs.listEmployees(noBranch, undefined, B.dept)));
    assert.deepEqual(employees, [], 'B\'s department filter returns none of B\'s employees');
    assert.ok(!ids((await as(A, () => cards.listSwatchCards(noBranch, {}))).data).includes(B.swatch));
    assert.ok(!ids(await as(A, () => cards.listMoodBoards(noBranch, {}))).includes(B.mood));
    assert.ok(!ids(await as(A, () => ops.listDocuments(noBranch, {}))).includes(B.doc));
    assert.ok(!ids((await as(A, () => dockets.listDockets(noBranch, {}))).data).includes(B.docket));
    const types = ids((await as(A, () => setup.listDocumentTypes(noBranch, {}))).data);
    assert.ok(types.includes(A.docType) && types.includes(sharedDocType) && !types.includes(B.docType));
  });

  test('another company\'s branch (or record) cannot be used to create or update', async () => {
    const u = A.user;
    const before = await state();
    const branchRefused = status(400, /Branch: not found in your company/);
    for (const [label, call] of [
      ['colour create', () => defs.createColor({ name: 'x', code: uniq('X'), color: '#fff', branchId: B.branch }, u)],
      ['department create', () => defs.createDepartment({ name: 'x', code: uniq('X'), branchId: B.branch }, u)],
      ['route create', () => defs.createRouteCard({ name: 'x', code: uniq('X'), branchId: B.branch }, u)],
      ['chart create', () => defs.createMeasurementChart({ name: uniq('X'), sizes: [], branchId: B.branch }, u)],
      ['colour move', () => defs.updateColor(A.color, { branchId: B.branch }, u)],
      ['department move', () => defs.updateDepartment(A.dept, { branchId: B.branch }, u)],
      ['chart move', () => defs.updateMeasurementChart(A.chart, { branchId: B.branch }, u)],
      ['mood board move', () => cards.updateMoodBoard(A.mood, { branchId: B.branch }, u)],
      ['swatch move', () => cards.updateSwatchCard(A.swatch, { branchId: B.branch }, u)],
      ['document type move', () => setup.updateDocumentType(A.docType, { branchId: B.branch }, u)],
      ['template move', () => setup.updateTemplate(A.template, { branchId: B.branch }, u)],
      ['workflow move', () => setup.updateWorkflow(A.workflow, { branchId: B.branch }, u)],
    ] as [string, () => Promise<unknown>][]) {
      await assert.rejects(as(A, call), branchRefused, label);
    }
    await assert.rejects(as(A, () => defs.updateColor(A.color, { branchId: null }, u)), status(400, /Branch: is required/), 'clearing a branch would make it shared');
    for (const [label, call, re] of [
      ['employee in B\'s department', () => defs.createEmployee({ name: 'x', employeeNumber: uniq('E'), departmentId: B.dept, branchId: A.branch }, u), /Department: not found/],
      ['employee moved to B\'s department', () => defs.updateEmployee(A.emp, { departmentId: B.dept }, u), /Department: not found/],
      ['activity type on B\'s resource', () => defs.updateActivityType(A.activity, { resourceId: B.resource }, u), /Resource: not found/],
      ['document for B\'s style card', () => ops.createDocument({ title: 'x', entityType: 'style_card', entityId: B.style, category: 'c', fileUrl: '/x', fileName: 'x', fileType: 'pdf' }, u), /Style Card: not found/],
      ['docket for B\'s style card', () => dockets.createDocket({ entityType: 'style_card', entityId: B.style }, u), /Style Card: not found/],
      ['docket for B\'s swatch', () => dockets.createDocket({ entityType: 'swatch_card', entityId: B.swatch }, u), /Swatch Card: not found/],
      ['docket with B\'s template', () => dockets.createDocket({ entityType: 'swatch_card', entityId: A.swatch, templateId: B.template }, u), /Docket Template: not found/],
      ['docket item of B\'s document type', () => dockets.addDocketItem(A.docket, { documentTypeCardId: B.docType, title: 'x' }, u), /Document Type: not found/],
      ['docket item re-typed to B\'s', () => dockets.updateDocketItem(A.item, { documentTypeCardId: B.docType }, u), /Document Type: not found/],
      ['template item of B\'s document type', () => setup.addTemplateItem(A.template, { documentTypeCardId: B.docType }, u), /Document Type: not found/],
      ['template created with B\'s document type', () => setup.createTemplate({ name: 'x', code: uniq('X'), entityType: 'style_card', items: [{ documentTypeCardId: B.docType }] }, u), /Document Type: not found/],
      ['style card on B\'s mood board', () => cards.updateStyleCard(A.style, { moodBoardId: B.mood }, u), /Mood Board: not found/],
      ['swatch of B on A\'s product', () => cards.addProductSwatch(A.product, { swatchCardId: B.swatch }, u), /Swatch Card: not found/],
    ] as [string, () => Promise<unknown>, RegExp][]) {
      await assert.rejects(as(A, call), status(400, re), label);
    }
    // An item can never be moved onto another docket by its update.
    await as(A, () => dockets.updateDocketItem(A.item, { docketId: B.docket, notes: 'stay' }, u));
    assert.equal((await prisma.docketItem.findUnique({ where: { id: A.item } }))!.docketId, A.docket);
    await prisma.docketItem.update({ where: { id: A.item }, data: { notes: 'checked' } });
    assert.equal(await state(), before, 'nothing of B, and nothing new, was written');
  });
});

describe('Shared (unbranched) records', () => {
  test('readable and usable by every company, changeable by none', async () => {
    const u = A.user;
    assert.equal((await as(A, () => defs.getMeasurementChart(sharedChart, u))).id, sharedChart);
    assert.equal((await as(B, () => defs.getMeasurementChart(sharedChart, B.user))).id, sharedChart);
    await as(A, () => cards.updateStyleCard(A.style, { measurementChartId: sharedChart }, u));
    assert.equal((await prisma.styleCard.findUnique({ where: { id: A.style } }))!.measurementChartId, sharedChart);
    assert.equal((await as(A, () => setup.getDocumentType(sharedDocType, u))).id, sharedDocType);
    assert.equal((await as(A, () => setup.getTemplate(sharedTemplate, u))).id, sharedTemplate);
    assert.equal((await as(A, () => setup.getWorkflow(sharedWorkflow, u))).id, sharedWorkflow);
    const spare = (await prisma.swatchCard.create({ data: { swatchNumber: uniq('SW'), colorName: 'Spare', branchId: A.branch } })).id;
    const dk: any = await as(A, () => dockets.createDocket({ entityType: 'swatch_card', entityId: spare, templateId: sharedTemplate }, u));
    assert.equal(dk.templateId, sharedTemplate, 'a shared template can be used');
    await prisma.docket.delete({ where: { id: dk.id } });
    await prisma.swatchCard.delete({ where: { id: spare } });
    const before = await state();
    const readOnly = status(403, /shared record/);
    for (const call of <(() => Promise<unknown>)[]>[
      () => defs.updateMeasurementChart(sharedChart, { name: 'x' }, u), () => defs.deleteMeasurementChart(sharedChart, u), () => defs.upsertChartLines(sharedChart, [], u),
      () => setup.updateDocumentType(sharedDocType, { name: 'x' }, u), () => setup.deleteDocumentType(sharedDocType, u), () => setup.toggleDocumentType(sharedDocType, u),
      () => setup.updateTemplate(sharedTemplate, { name: 'x' }, u), () => setup.deleteTemplate(sharedTemplate, u), () => setup.setDefaultTemplate(sharedTemplate, u),
      () => setup.addTemplateItem(sharedTemplate, { documentTypeCardId: sharedDocType }, u),
      () => setup.updateWorkflow(sharedWorkflow, { name: 'x' }, u), () => setup.deleteWorkflow(sharedWorkflow, u),
    ]) await assert.rejects(as(A, call), readOnly);
    assert.equal(await state(), before);
  });
});

describe('Report Builder — related records of another company', () => {
  test('older cross-company links show nothing of the other company in preview, saved run and export', async () => {
    const u = { id: A.user.id, companyId: A.user.companyId, branchId: A.branch };
    // Older links (written directly — the screens refuse them now): A's sample → B's Style Card, A's Style Card → B's
    // department and mood board, A's docket → B's template, and a sample of B pointing at A's Style Card.
    const legacySample = await prisma.sampleCard.create({ data: { sampleNumber: uniq('SMP'), title: 'Legacy sample', branchId: A.branch, styleCardId: B.style, sampleTypeId, createdBy: 'seed' } as any });
    await prisma.styleCard.update({ where: { id: A.style }, data: { departmentId: B.dept, moodBoardId: B.mood } });
    await prisma.docket.update({ where: { id: A.docket }, data: { templateId: B.template } });
    const bSampleOnA = await prisma.sampleCard.create({ data: { sampleNumber: uniq('SMP'), title: 'B sample on A style', branchId: B.branch, styleCardId: A.style, sampleTypeId, createdBy: 'seed' } as any });
    const bStyle = (await prisma.styleCard.findUnique({ where: { id: B.style } }))!;
    const bDept = (await prisma.departmentCard.findUnique({ where: { id: B.dept } }))!;
    const bTemplate = (await prisma.docketTemplate.findUnique({ where: { id: B.template } }))!;
    const secrets = [bStyle.styleNumber, bDept.code, bTemplate.code, B.style, B.dept, B.mood, B.template];
    try {
      const sampleDef = {
        name: uniq('Samples'), dataSource: 'sample-cards',
        columns: [{ field: 'sampleNumber' }, { field: 'styleCard.styleNumber' }, { field: 'styleCard.title' }, { field: 'styleCard.status' }],
        filters: [{ id: 'f1', field: 'sampleNumber', operator: 'equals', value: legacySample.sampleNumber }],
      };
      const preview = await as(A, () => reports.preview('plm', sampleDef, {}, u));
      assert.equal(preview.rows.length, 1);
      assert.deepEqual(preview.rows[0], { sampleNumber: legacySample.sampleNumber, 'styleCard.styleNumber': null, 'styleCard.title': null, 'styleCard.status': null });
      // A filter never matches through B's card (no existence oracle); "is empty" treats it as no card.
      const byB = await as(A, () => reports.preview('plm', { ...sampleDef, filters: [{ id: 'f', field: 'styleCard.styleNumber', operator: 'equals', value: bStyle.styleNumber }] }, {}, u));
      assert.equal(byB.rows.length, 0);
      const empty = await as(A, () => reports.preview('plm', { ...sampleDef, filters: [...sampleDef.filters, { id: 'e', field: 'styleCard.styleNumber', operator: 'isEmpty' }] }, {}, u));
      assert.equal(empty.rows.length, 1);
      // A's Style Card: B's department / mood board hidden; its sample count leaves out B's sample.
      const styleDef = {
        name: uniq('Styles'), dataSource: 'style-cards',
        columns: [{ field: 'styleNumber' }, { field: 'department.code' }, { field: 'department.name' }, { field: 'moodBoard.title' }, { field: 'count.sampleCards' }],
        filters: [{ id: 'f1', field: 'title', operator: 'equals', value: 'Jogger' }],
      };
      const styles = await as(A, () => reports.preview('plm', styleDef, {}, u));
      assert.equal(styles.rows.length, 1);
      assert.equal(styles.rows[0]['department.code'], null);
      assert.equal(styles.rows[0]['moodBoard.title'], null);
      assert.equal(styles.rows[0]['count.sampleCards'], 1, 'only A\'s own sample is counted');
      // Docket report: B's template hidden.
      const docketDef = { name: uniq('Dockets'), dataSource: 'dockets', columns: [{ field: 'docketNumber' }, { field: 'template.code' }, { field: 'template.name' }] };
      const dk = await as(A, () => reports.preview('docket', docketDef, {}, u));
      assert.ok(dk.rows.length >= 1 && dk.rows.every((r: any) => r['template.code'] === null || r['template.code'] !== bTemplate.code));
      // Saved report run + export use the same rule.
      const saved: any = await as(A, () => reports.create('plm', sampleDef, u));
      const run = await as(A, () => reports.run('plm', saved.id, {}, u));
      const csv = (await new ReportExportService().export(run, 'csv', 'A')).buffer.toString('utf8');
      for (const payload of [JSON.stringify(preview), JSON.stringify(styles), JSON.stringify(dk), JSON.stringify(run), csv]) {
        for (const s of secrets) assert.ok(!payload.includes(s), `nothing of B's records is in the response (${s})`);
      }
      assert.ok(csv.includes(legacySample.sampleNumber), 'A\'s own row is exported');
      await prisma.reportDefinition.delete({ where: { id: saved.id } }).catch(() => undefined);
      // B's own report still shows B's own card (nothing hidden for the owner).
      const bView = await as(B, () => reports.preview('plm', { ...sampleDef, filters: [{ id: 'f', field: 'styleCard.styleNumber', operator: 'equals', value: bStyle.styleNumber }] }, {}, { id: B.user.id, companyId: B.user.companyId, branchId: B.branch }));
      assert.ok(bView.rows.length >= 1 && bView.rows.every((r: any) => r['styleCard.styleNumber'] === bStyle.styleNumber));
    } finally {
      await prisma.sampleCard.deleteMany({ where: { id: { in: [legacySample.id, bSampleOnA.id] } } });
      await prisma.styleCard.update({ where: { id: A.style }, data: { departmentId: null, moodBoardId: A.mood } });
      await prisma.docket.update({ where: { id: A.docket }, data: { templateId: A.template } });
    }
  });
});

describe('Company B is unaffected', () => {
  test('B still opens and lists its own records', async () => {
    const u = B.user;
    assert.equal((await as(B, () => cards.getMoodBoard(B.mood, u))).id, B.mood);
    assert.equal((await as(B, () => cards.getSwatchCard(B.swatch, u))).id, B.swatch);
    assert.equal((await as(B, () => ops.getDocument(B.doc, u))).id, B.doc);
    assert.equal((await as(B, () => dockets.getDocket(B.docket, u))).id, B.docket);
    assert.equal((await as(B, () => dockets.getDocketItem(B.item, u))).id, B.item);
    assert.equal((await as(B, () => setup.getTemplate(B.template, u))).id, B.template);
    assert.deepEqual((await as(B, () => defs.listColors(u, B.branch))).map((c: any) => c.id), [B.color]);
    assert.equal((await as(B, () => defs.getRouteCard(B.route, u))).lines.length, 1);
  });
});
