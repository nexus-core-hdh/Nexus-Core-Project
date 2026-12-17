import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { flowsWithProduction } from './sample-production-schema';
import { readCustomerAccounts, resolveCustomerAccountChoice, searchCustomerAccounts, writeCustomerAccount, type CardTable } from './plm-customer-account';
import { assertBranchChangeInCompany, assertBranchRowInCompany, assertCardInCompany, branchForCreate, listBranchWhere, assertCardLinksInCompany, assertCardRefsInCompany, cardRefFields, docketTemplateScopeForBranch, DOCKET_TEMPLATE_OWN_FIRST, hideForeignCards, inCompanyBranches, ownStyleCardId, type ScopeUser } from './plm-card-scope';
import { PrismaService } from '../../prisma/prisma.service';
import { MessagingService } from '../../messaging/messaging.service';
import { DeleteDependencyService } from '../legacy-erp/delete-dependency.service';
import { AuditService, AUDIT_ACTIONS } from '../audit/audit.service';

@Injectable()
export class PlmCardsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly messaging: MessagingService,
    private readonly deleteGuard: DeleteDependencyService,
    private readonly audit: AuditService,
  ) {}

  private async nextNumber(prefix: string, model: any, field: string): Promise<string> {
    const year = new Date().getFullYear();
    const last = await (this.prisma as any)[model].findFirst({
      where: { [field]: { startsWith: `${prefix}-${year}-` } },
      orderBy: { [field]: 'desc' },
      select: { [field]: true },
    });
    const seq = last ? parseInt(last[field].split('-').pop()!) + 1 : 1;
    return `${prefix}-${year}-${String(seq).padStart(3, '0')}`;
  }

  // ── Mood Boards ───────────────────────────────────────────────────────────────
  // Mood Boards belong to the company of their branch (plm-card-scope.ts). `user` is always passed by the controller.
  async assertMoodBoardInCompany(id: string, user: ScopeUser) { await assertBranchRowInCompany(this.prisma, 'moodBoard', id, user, 'MoodBoard not found'); }
  async listMoodBoards(branchId: string, q?: Record<string, string>, user?: ScopeUser & { branchId?: string | null }) {
    return this.prisma.moodBoard.findMany({
      where: { ...(user ? await listBranchWhere(this.prisma, user) : { branchId }), ...(q?.status ? { status: q.status } : {}) },
      include: { _count: { select: { styleCards: true } } },
      orderBy: { createdAt: 'desc' },
    });
  }
  async createMoodBoard(dto: any, branchId: string, createdBy: string, user?: ScopeUser & { branchId?: string | null }) {
    const { id: _id, ...data } = dto ?? {};
    const branch = user ? await branchForCreate(this.prisma, user, branchId) : branchId;
    return this.prisma.moodBoard.create({ data: { ...data, branchId: branch, createdBy } });
  }
  /** `user`: the board's Style Cards are listed only when they are the user's company's. */
  async getMoodBoard(id: string, user?: ScopeUser) {
    const r = await this.prisma.moodBoard.findUnique({
      where: { id },
      include: { styleCards: { where: user ? await inCompanyBranches(this.prisma, user.companyId) : undefined, select: { id: true, styleNumber: true, title: true, status: true } } },
    });
    if (!r) throw new NotFoundException('MoodBoard not found');
    return r;
  }
  async updateMoodBoard(id: string, dto: any, user?: ScopeUser) {
    const saved = await this.getMoodBoard(id);
    const { id: _id, styleCards: _sc, ...data } = dto ?? {};
    if (user) await assertBranchChangeInCompany(this.prisma, data, user, saved.branchId);
    return this.prisma.moodBoard.update({ where: { id }, data });
  }
  async deleteMoodBoard(id: string) {
    await this.getMoodBoard(id);
    await this.prisma.moodBoard.delete({ where: { id } });
    return { message: 'Deleted' };
  }
  async addMoodBoardImages(id: string, images: string[]) {
    const board = await this.getMoodBoard(id);
    const existing = (board.images as string[]) || [];
    return this.prisma.moodBoard.update({ where: { id }, data: { images: [...existing, ...images] } });
  }

  // ── Style Cards ───────────────────────────────────────────────────────────────
  async listStyleCards(branchId: string, q?: Record<string, string>) {
    const where: any = { branchId };
    if (q?.status) where.status = q.status;
    if (q?.season) where.season = q.season;
    if (q?.category) where.category = q.category;
    // Searches both Style Code (styleNumber) and Style Name (title) — was Name-only, the one
    // inconsistency with every other master lookup in this codebase (Fabric/Trim/Yarn Card,
    // Current Account, ...), all of which already search by Code or Name. Matters for this
    // becoming a reusable Style lookup for other modules (Work Order, etc. — not wired up in
    // this change), which need to find a style by its Code, not just its free-text Name.
    if (q?.search) {
      where.OR = [
        { title: { contains: q.search, mode: 'insensitive' } },
        { styleNumber: { contains: q.search, mode: 'insensitive' } },
      ];
    }

    const page = parseInt(q?.page || '1');
    const limit = parseInt(q?.limit || '20');
    const [data, total] = await Promise.all([
      this.prisma.styleCard.findMany({
        where,
        include: {
          moodBoard: { select: { id: true, title: true } },
          // The selected Route's master code — the Work Order's Style lookup takes its Route Code
          // from a row of this list (bomRouteCode, else this code).
          bomRouteCard: { select: { id: true, name: true, code: true } },
          _count: { select: { sampleCards: true, productCards: true, plmOrders: true } },
          // Department / Customer names for the list's List and Card views.
          department: { select: { id: true, name: true, code: true } },
          customer: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.styleCard.count({ where }),
    ]);
    return { data, meta: { total, page, limit, pages: Math.ceil(total / limit) } };
  }

  /** Company ownership (plm-card-scope.ts): 404 for another company's card — called by every by-id route. */
  async assertStyleCardInCompany(id: string, user: ScopeUser) { await assertCardInCompany(this.prisma, 'styleCard', id, user); }
  async assertSampleCardInCompany(id: string, user: ScopeUser) { await assertCardInCompany(this.prisma, 'sampleCard', id, user); }

  /** The card's saved link values, so an unchanged link isn't re-checked on save. */
  private async savedRefs(model: 'styleCard' | 'sampleCard', id: string): Promise<Record<string, unknown>> {
    const select = Object.fromEntries(cardRefFields(model).map((f) => [f, true]));
    const row = model === 'styleCard'
      ? await this.prisma.styleCard.findUnique({ where: { id }, select: select as any })
      : await this.prisma.sampleCard.findUnique({ where: { id }, select: select as any });
    return (row as Record<string, unknown>) ?? {};
  }

  /** `user` (the signed-in user — always passed by the controller): links must be its company's records. */
  async createStyleCard(dto: any, branchId: string, createdBy: string, user?: ScopeUser) {
    // Sample Card Master screen ("Code must be visible and read-only when creating records and
    // unique per entity") — switched from Math.random() to the same nextNumber() helper already
    // used for SampleCard/ProductCard numbering in this file, so styleNumber is sequential and
    // genuinely collision-safe, and can be previewed server-side before Save (see
    // previewNextStyleNumber() below). Same "SC-YYYY-NNN" format, so no visible change for the
    // existing style-cards screen beyond becoming reliably unique.
    // Customer = a Current Account (plm-customer-account.ts): validated before anything is written.
    const { currentAccountId, currentAccount: _shown, ...fields } = dto ?? {};
    if (user) await assertCardRefsInCompany(this.prisma, 'styleCard', { ...fields, branchId: undefined }, user); // branchId: always the user's own (below)
    const account = await resolveCustomerAccountChoice(this.prisma, 'StyleCard', null, currentAccountId);
    const styleNumber = await this.nextNumber('SC', 'styleCard', 'styleNumber');
    const card = await this.prisma.$transaction(async (tx) => {
      const c = await tx.styleCard.create({
        data: { ...fields, styleNumber, branchId, createdBy },
        include: { moodBoard: { select: { id: true, title: true } } },
      });
      if (account != null) await writeCustomerAccount(tx, 'StyleCard', c.id, account);
      return c;
    });
    await this.autoCreateDocket('style_card', card.id, `Docket — ${card.styleNumber}`, branchId, createdBy);
    return this.withCustomerAccount('StyleCard', card);
  }

  // Read-only preview for the Sample Card Master screen's Code field, mirroring
  // yarn-card.service.ts's previewNextCode() convention — generates nothing, just shows what
  // createStyleCard() would assign.
  async previewNextStyleNumber(): Promise<string> {
    return this.nextNumber('SC', 'styleCard', 'styleNumber');
  }

  /** `user` (always passed by the controller): the nested samples / product cards / study templates are only
   *  that company's — an older link from another company's record to this card is never shown. */
  async getStyleCard(id: string, user?: ScopeUser) {
    const own = user ? await inCompanyBranches(this.prisma, user.companyId) : undefined;
    const r = await this.prisma.styleCard.findUnique({
      where: { id },
      include: {
        moodBoard: true,
        measurementChart: true,
        department: true,
        customer: true,
        productionMerchandiser: true,
        productMerchandiser: true,
        designer: true,
        representative: true,
        // BOM tab "Route" picker — name-only display, id stored on bomRouteCardId; its master
        // `code` is the Route Code a blank bomRouteCode falls back to (Style Card BOM header, Work
        // Order Style Info). Deliberately no RouteCardLine/process include here — Route Processes
        // are a separate future task.
        bomRouteCard: { select: { id: true, name: true, code: true } },
        washCare: true,
        details: { include: { designDetailType: true } },
        sampleCards: { where: own, select: { id: true, sampleNumber: true, title: true, status: true } },
        productCards: { where: own, select: { id: true, productNumber: true, title: true, status: true } },
        criticalPath: { include: { tasks: { orderBy: { sequence: 'asc' } } } },
        studyTemplates: { where: own, select: { id: true, name: true } },
      },
    });
    if (!r) throw new NotFoundException('StyleCard not found');
    return this.withCustomerAccount('StyleCard', r);
  }

  /** Style Card → Samples / Products tabs: only the company's own records linked to this card. */
  async getStyleCardSamples(id: string, user: ScopeUser) {
    return this.prisma.sampleCard.findMany({ where: { styleCardId: id, ...(await inCompanyBranches(this.prisma, user.companyId)) }, include: { sampleType: true } });
  }
  async getStyleCardProducts(id: string, user: ScopeUser) {
    return this.prisma.productCard.findMany({ where: { styleCardId: id, ...(await inCompanyBranches(this.prisma, user.companyId)) } });
  }

  async getStyleCardOrders(id: string, user?: ScopeUser) {
    return this.prisma.plmOrder.findMany({
      where: { styleCardId: id, ...(user ? await inCompanyBranches(this.prisma, user.companyId) : {}) },
      include: { sampleType: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  async updateStyleCard(id: string, dto: any, user?: ScopeUser) {
    await this.getStyleCard(id);
    const { currentAccountId, currentAccount: _shown, ...fields } = dto ?? {};
    if (user) await assertCardRefsInCompany(this.prisma, 'styleCard', fields, user, await this.savedRefs('styleCard', id));
    const account = await resolveCustomerAccountChoice(this.prisma, 'StyleCard', id, currentAccountId);
    const card = await this.prisma.$transaction(async (tx) => {
      const c = await tx.styleCard.update({
        where: { id },
        data: fields,
        include: { moodBoard: { select: { id: true, title: true } }, bomRouteCard: { select: { id: true, name: true, code: true } } },
      });
      if (account !== undefined) await writeCustomerAccount(tx, 'StyleCard', id, account);
      return c;
    });
    return this.withCustomerAccount('StyleCard', card);
  }

  /** The card with its Customer (Current Account) as saved — `currentAccount`: { id, code, name, type, eligible } | null. */
  private async withCustomerAccount<T extends { id: string }>(table: CardTable, card: T): Promise<T & { currentAccount: Awaited<ReturnType<typeof readCustomerAccounts>> extends Map<string, infer V> ? V : never }> {
    const links = await readCustomerAccounts(this.prisma, table, [card.id]);
    return { ...card, currentAccount: links.get(card.id) ?? null };
  }

  /** Customer lookup for Style / Sample Cards: the company's eligible Current Accounts. */
  async customerAccounts(search?: string) {
    return searchCustomerAccounts(this.prisma, search);
  }

  async deleteStyleCard(id: string) {
    await this.getStyleCard(id);
    await this.deleteGuard.assertDeletable('StyleCard', id);
    await this.prisma.styleCard.delete({ where: { id } });
    return { message: 'Deleted' };
  }

  async updateStyleCardStatus(id: string, status: string, changedBy: string, companyId?: string) {
    const before = await this.getStyleCard(id);
    const updated = await this.prisma.styleCard.update({ where: { id }, data: { status } });
    await this.messaging.publish('nexuscore.plm.style_card.status_changed', { styleCardId: id, status, changedBy });
    if (companyId) {
      await this.audit.recordSafe({
        userId: changedBy,
        companyId,
        screenKey: '/plm/style-cards',
        entityType: 'StyleCard',
        entityId: id,
        action: AUDIT_ACTIONS.UPDATE,
        documentNo: (before as any)?.styleNumber,
        before: { status: (before as any)?.status },
        after: { status },
      });
    }
    return updated;
  }

  async getStyleCardDetails(id: string) {
    return this.prisma.styleCardDetail.findMany({
      where: { styleCardId: id },
      include: { designDetailType: true },
    });
  }

  async addStyleCardDetail(id: string, dto: any, changedBy: string) {
    await this.getStyleCard(id);
    return this.prisma.styleCardDetail.create({
      data: { ...dto, styleCardId: id },
      include: { designDetailType: true },
    });
  }

  async upsertStyleCardDetails(id: string, details: any[], changedBy: string) {
    await this.getStyleCard(id);
    await this.prisma.styleCardDetail.deleteMany({ where: { styleCardId: id } });
    return this.prisma.styleCardDetail.createMany({
      data: details.map((d) => ({ ...d, styleCardId: id })),
    });
  }

  async duplicateStyleCard(id: string, createdBy: string) {
    const sc = await this.getStyleCard(id);
    const styleNumber = `SC-${new Date().getFullYear()}-${String(Math.floor(Math.random() * 9000) + 1000)}`;
    return this.prisma.styleCard.create({
      data: {
        styleNumber,
        title: `${sc.title} (Copy)`,
        season: sc.season,
        year: sc.year,
        gender: sc.gender,
        category: sc.category,
        description: sc.description,
        branchId: sc.branchId,
        createdBy,
        status: 'concept',
      },
    });
  }

  // ── Sample Cards ──────────────────────────────────────────────────────────────
  async listSampleCards(branchId: string, q?: Record<string, string>, user?: ScopeUser) {
    const where: any = { branchId };
    if (q?.status) where.status = q.status;
    if (q?.sampleTypeId) where.sampleTypeId = q.sampleTypeId;
    if (q?.season) where.season = q.season;
    if (q?.assignedTo) where.assignedTo = q.assignedTo;
    if (q?.styleCardId) where.styleCardId = q.styleCardId;
    if (q?.search) where.title = { contains: q.search, mode: 'insensitive' };

    const page = parseInt(q?.page || '1');
    const limit = parseInt(q?.limit || '20');
    const [data, total] = await Promise.all([
      this.prisma.sampleCard.findMany({
        where,
        include: {
          sampleType: { select: { id: true, name: true, code: true } },
          styleCard: { select: { id: true, styleNumber: true, title: true } },
          // Department / Customer names for the list's List and Card views.
          department: { select: { id: true, name: true, code: true } },
          customer: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.sampleCard.count({ where }),
    ]);
    // Another company's Style Card (an older link) is never shown in the list.
    return { data: user ? await hideForeignCards(this.prisma, user.companyId, data, 'styleCard') : data, meta: { total, page, limit, pages: Math.ceil(total / limit) } };
  }

  async createSampleCard(dto: any, branchId: string, createdBy: string, user?: ScopeUser) {
    const { currentAccountId, currentAccount: _shown, ...fields } = dto ?? {};
    if (user) await assertCardRefsInCompany(this.prisma, 'sampleCard', { ...fields, branchId: undefined }, user); // branchId: always the user's own (below)
    const account = await resolveCustomerAccountChoice(this.prisma, 'SampleCard', null, currentAccountId);
    const sampleNumber = await this.nextNumber('SC', 'sampleCard', 'sampleNumber');
    const card = await this.prisma.$transaction(async (tx) => { const c = await tx.sampleCard.create({
      data: { ...fields, sampleNumber, branchId, createdBy },
      include: {
        sampleType: { select: { id: true, name: true, code: true } },
        styleCard: { select: { id: true, styleNumber: true, title: true } },
        routeCard: { select: { id: true, name: true } },
        department: true, customer: true, designer: true, representative: true,
      },
    });
      if (account != null) await writeCustomerAccount(tx, 'SampleCard', c.id, account);
      return c;
    });
    await this.autoCreateDocket('sample_card', card.id, `Docket — ${card.sampleNumber}`, branchId, createdBy);
    return this.withCustomerAccount('SampleCard', card);
  }

  /** `user` (always passed by the controller): another company's Style Card (an older link) is shown as none. */
  async getSampleCard(id: string, user?: ScopeUser) {
    const r = await this.prisma.sampleCard.findUnique({
      where: { id },
      include: {
        sampleType: true,
        styleCard: { select: { id: true, styleNumber: true, title: true } },
        // "Route" picker — name-only display, id stored on routeCardId. Deliberately no
        // RouteCardLine/process include here — Route Processes are a separate future task.
        routeCard: { select: { id: true, name: true } },
        // Measurement Chart tab — link-only, same convention as StyleCard's own getStyleCard
        // (the chart itself is a shared master, not owned by SampleCard).
        measurementChart: true,
        // General tab parity with Style Card's own getStyleCard include.
        department: true, customer: true, designer: true, representative: true,
        history: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!r) throw new NotFoundException('SampleCard not found');
    return this.withCustomerAccount('SampleCard', user ? (await hideForeignCards(this.prisma, user.companyId, [r], 'styleCard'))[0] : r);
  }

  async updateSampleCard(id: string, dto: any, user?: ScopeUser) {
    await this.getSampleCard(id);
    const { currentAccountId, currentAccount: _shown, ...fields } = dto ?? {};
    if (user) await assertCardRefsInCompany(this.prisma, 'sampleCard', fields, user, await this.savedRefs('sampleCard', id));
    const account = await resolveCustomerAccountChoice(this.prisma, 'SampleCard', id, currentAccountId);
    const card = await this.prisma.$transaction(async (tx) => { const c = await tx.sampleCard.update({
      where: { id },
      data: fields,
      include: {
        sampleType: true,
        styleCard: { select: { id: true, styleNumber: true, title: true } },
        routeCard: { select: { id: true, name: true } },
        measurementChart: true,
        department: true, customer: true, designer: true, representative: true,
      },
    });
      if (account !== undefined) await writeCustomerAccount(tx, 'SampleCard', id, account);
      return c;
    });
    return this.withCustomerAccount('SampleCard', user ? (await hideForeignCards(this.prisma, user.companyId, [card], 'styleCard'))[0] : card);
  }

  async deleteSampleCard(id: string) {
    await this.getSampleCard(id);
    // Sample Production records (entries, handovers, inspections) are kept: a card whose flows have them can't be
    // deleted (its flows would cascade into them; the database refuses that too — ON DELETE RESTRICT).
    if ((await flowsWithProduction(this.prisma, { sampleCardId: id })).size) {
      throw new ConflictException('This Sample Card has Sample Production records (entries, handovers or inspections), so it cannot be deleted.');
    }
    await this.prisma.sampleCard.delete({ where: { id } });
    return { message: 'Deleted' };
  }

  async updateSampleCardStatus(id: string, status: string, notes: string, changedBy: string, companyId?: string) {
    const sc = await this.getSampleCard(id);
    const updated = await this.prisma.sampleCard.update({ where: { id }, data: { status } });
    // SampleCardHistory stays — it's the Sample Card timeline UI's own source (see
    // getSampleCardHistory below), a deliberately separate table, not being migrated here.
    await this.prisma.sampleCardHistory.create({
      data: { sampleCardId: id, action: 'status_changed', fromStatus: sc.status, toStatus: status, changedBy, notes },
    });
    await this.messaging.publish('nexuscore.plm.sample.status_changed', { sampleCardId: id, status, changedBy });
    if (companyId) {
      await this.audit.recordSafe({
        userId: changedBy,
        companyId,
        screenKey: '/plm/sample-cards',
        entityType: 'SampleCard',
        entityId: id,
        action: AUDIT_ACTIONS.UPDATE,
        documentNo: (sc as any)?.sampleNumber,
        before: { status: (sc as any)?.status },
        after: { status, notes },
      });
    }
    return updated;
  }

  async getSampleCardHistory(id: string) {
    return this.prisma.sampleCardHistory.findMany({
      where: { sampleCardId: id },
      orderBy: { createdAt: 'desc' },
    });
  }

  // Attributes tab — exact mirror of getStyleCardDetails/upsertStyleCardDetails above, own
  // SampleCardDetail table, same global DesignDetailType lookup, same delete-all-then-createMany
  // convention (no per-row id preserved across saves, same as the Style Card equivalent).
  async getSampleCardDetails(id: string) {
    return this.prisma.sampleCardDetail.findMany({
      where: { sampleCardId: id },
      include: { designDetailType: true },
    });
  }

  async upsertSampleCardDetails(id: string, details: any[]) {
    await this.getSampleCard(id);
    await this.prisma.sampleCardDetail.deleteMany({ where: { sampleCardId: id } });
    return this.prisma.sampleCardDetail.createMany({
      data: details.map((d) => ({ ...d, sampleCardId: id })),
    });
  }

  // Order Info tab — exact mirror of getStyleCardOrders above. Orders created against a Sample
  // Card set sampleCardId (not styleCardId) — see PlmOperationsService.createOrder, unchanged;
  // the DTO's own sampleCardId/styleCardId key decides which this row belongs to.
  async getSampleCardOrders(id: string, user?: ScopeUser) {
    return this.prisma.plmOrder.findMany({
      where: { sampleCardId: id, ...(user ? await inCompanyBranches(this.prisma, user.companyId) : {}) },
      include: { sampleType: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  async duplicateSampleCard(id: string, createdBy: string, user?: ScopeUser) {
    const sc = await this.getSampleCard(id);
    // The copy never carries an older link to another company's Style Card.
    const styleCardId = user ? await ownStyleCardId(this.prisma, user.companyId, sc.styleCardId) : sc.styleCardId;
    const sampleNumber = await this.nextNumber('SC', 'sampleCard', 'sampleNumber');
    return this.prisma.sampleCard.create({
      data: {
        sampleNumber,
        styleCardId,
        sampleTypeId: sc.sampleTypeId,
        title: `${sc.title} (Copy)`,
        description: sc.description,
        season: sc.season,
        year: sc.year,
        fabricTypeId: sc.fabricTypeId,
        colorway: sc.colorway,
        size: sc.size,
        currency: sc.currency,
        branchId: sc.branchId,
        createdBy,
        status: 'draft',
      },
    });
  }

  // "Create Style Card" from a Sample Card — creates a genuinely NEW, independent StyleCard
  // (fresh id, fresh nextNumber()-generated styleNumber — the SAME generator createStyleCard()
  // already uses, never the Sample's own sampleNumber). sampleCard.styleCardId is deliberately
  // never written by this method, so repeated calls always produce another independent new
  // Style Card and the source Sample Card's own fields are provably unchanged afterward.
  //
  // Source is EXCLUSIVELY the Sample Card's OWN columns — confirmed by an exhaustive audit of
  // every Prisma model AND raw legacy table in this database (schema.prisma + a live
  // information_schema search for anything sample-related) that SampleCard has NO bomLines/
  // washCare/expenseLines/measurementChart/marker relations or columns anywhere, on any table.
  // An EARLIER version of this method fell back to reading sample.styleCardId's LINKED
  // StyleCard's own BOM/WashCare/ExpenseLines when present — that was wrong: styleCardId is an
  // existing, preserved field with its own historical/workflow meaning (which pre-existing
  // Style Card this sample happens to reference), but treating its target's data as if it were
  // the Sample's own would silently copy unrelated Style Card data into "the sample's copy" and
  // violates the requested ownership model. Removed; not used as a data source here anymore.
  //
  // Field mapping (only genuine SampleCard-owned columns — nothing invented, nothing borrowed
  // from a linked Style Card):
  //   Sample.title            -> StyleCard.title
  //   Sample.description      -> StyleCard.description
  //   Sample.season           -> StyleCard.season
  //   Sample.year             -> StyleCard.year
  //   Sample.size (1 string)  -> StyleCard.sizes (Json array, best-effort single-element wrap)
  //   Sample.colorway (1 str) -> StyleCard.colorways (Json array, best-effort single-element wrap)
  //   Sample.attachments      -> StyleCard.attachments (same Json shape on both models; a Postgres
  //                              Json column copy is already an independent value, not a shared
  //                              reference, so no separate attachment-ownership model is needed)
  // Categories with NO EXISTING SAMPLE STORAGE anywhere in this database (verified, not
  // assumed) — left unmapped, no schema invented: BOM (Fabric/Trim/Ornament/Process), Marker
  // Length/Width/Weight, Wash & Care, Expenses/Costing, Measurements, Route, Customer,
  // Department, Brand, Master Size, Gender, Category, Access/Special Code, Garment Wash/Dye.
  async createStyleCardFromSample(sampleCardId: string, createdBy: string) {
    const sample = await this.prisma.sampleCard.findUnique({ where: { id: sampleCardId } });
    if (!sample) throw new NotFoundException('SampleCard not found');

    const styleNumber = await this.nextNumber('SC', 'styleCard', 'styleNumber');

    const newStyle = await this.prisma.styleCard.create({
      data: {
        styleNumber,
        title: sample.title,
        description: sample.description ?? undefined,
        season: sample.season ?? undefined,
        year: sample.year ?? undefined,
        sizes: sample.size ? [sample.size] : undefined,
        colorways: sample.colorway ? [{ name: sample.colorway }] : undefined,
        attachments: (sample.attachments as any) ?? undefined,
        branchId: sample.branchId,
        createdBy,
      },
    });

    await this.autoCreateDocket('style_card', newStyle.id, `Docket — ${newStyle.styleNumber}`, sample.branchId, createdBy);
    return this.getStyleCard(newStyle.id);
  }

  // ── Swatch Cards ──────────────────────────────────────────────────────────────
  // Swatch Cards belong to the company of their branch (plm-card-scope.ts). `user` is always passed by the controller.
  async assertSwatchCardInCompany(id: string, user: ScopeUser) { await assertBranchRowInCompany(this.prisma, 'swatchCard', id, user, 'SwatchCard not found'); }
  async listSwatchCards(branchId: string, q?: Record<string, string>, user?: ScopeUser & { branchId?: string | null }) {
    const where: any = user ? await listBranchWhere(this.prisma, user) : { branchId };
    if (q?.status) where.status = q.status;
    if (q?.search) where.colorName = { contains: q.search, mode: 'insensitive' };
    const page = parseInt(q?.page || '1');
    const limit = parseInt(q?.limit || '20');
    const [data, total] = await Promise.all([
      this.prisma.swatchCard.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit }),
      this.prisma.swatchCard.count({ where }),
    ]);
    return { data, meta: { total, page, limit, pages: Math.ceil(total / limit) } };
  }

  async createSwatchCard(dto: any, branchId: string, user?: ScopeUser & { branchId?: string | null }) {
    if (user) branchId = await branchForCreate(this.prisma, user, branchId);
    const { id: _id, ...rest } = dto ?? {};
    dto = rest;
    const swatchNumber = `SW-${new Date().getFullYear()}-${String(Math.floor(Math.random() * 9000) + 1000)}`;
    return this.prisma.swatchCard.create({ data: { ...dto, swatchNumber, branchId } });
  }

  async getSwatchCard(id: string) {
    const r = await this.prisma.swatchCard.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('SwatchCard not found');
    return r;
  }

  async updateSwatchCard(id: string, dto: any, user?: ScopeUser) {
    const saved = await this.getSwatchCard(id);
    const { id: _id, productCards: _pc, ...data } = dto ?? {};
    if (user) await assertBranchChangeInCompany(this.prisma, data, user, saved.branchId);
    return this.prisma.swatchCard.update({ where: { id }, data });
  }

  async deleteSwatchCard(id: string) {
    await this.getSwatchCard(id);
    await this.prisma.swatchCard.delete({ where: { id } });
    return { message: 'Deleted' };
  }

  /** `user` (always passed by the controller): both the swatch and the product card must be its company's. */
  async linkSwatchToProduct(swatchId: string, productCardId: string, isPrimary = false, user?: ScopeUser) {
    if (user) await assertCardLinksInCompany(this.prisma, { swatchCardId: String(swatchId ?? ''), productCardId: String(productCardId ?? '') }, user);
    return this.prisma.productCardSwatch.upsert({
      where: { productCardId_swatchCardId: { productCardId, swatchCardId: swatchId } },
      create: { productCardId, swatchCardId: swatchId, isPrimary },
      update: { isPrimary },
    });
  }

  // ── Product Cards ─────────────────────────────────────────────────────────────
  async listProductCards(branchId: string, q?: Record<string, string>) {
    const where: any = { branchId };
    if (q?.status) where.status = q.status;
    if (q?.styleCardId) where.styleCardId = q.styleCardId;
    if (q?.search) where.title = { contains: q.search, mode: 'insensitive' };
    const page = parseInt(q?.page || '1');
    const limit = parseInt(q?.limit || '20');
    const [data, total] = await Promise.all([
      this.prisma.productCard.findMany({
        where,
        include: { styleCard: { select: { id: true, styleNumber: true, title: true } } },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.productCard.count({ where }),
    ]);
    return { data, meta: { total, page, limit, pages: Math.ceil(total / limit) } };
  }

  // Product Cards belong to the company of their branch (plm-card-scope.ts): the controller checks it on every
  // by-id route; a product's Style Card / swatches must be the company's own; its related samples are only the company's.
  async assertProductCardInCompany(id: string, user: ScopeUser) { await assertBranchRowInCompany(this.prisma, 'productCard', id, user, 'ProductCard not found'); }

  async createProductCard(dto: any, branchId: string, createdBy: string, user?: ScopeUser) {
    if (user) await assertCardLinksInCompany(this.prisma, { ...dto, branchId: undefined }, user);
    const productNumber = await this.nextNumber('PC', 'productCard', 'productNumber');
    const card = await this.prisma.productCard.create({
      data: { ...dto, productNumber, branchId, createdBy },
      include: { styleCard: { select: { id: true, styleNumber: true, title: true } } },
    });
    await this.autoCreateDocket('product_card', card.id, `Docket — ${card.productNumber}`, branchId, createdBy);
    return card;
  }

  async getProductCard(id: string, user?: ScopeUser) {
    const r = await this.prisma.productCard.findUnique({
      where: { id },
      include: {
        styleCard: { select: { id: true, styleNumber: true, title: true } },
        swatches: { include: { swatchCard: true } },
        measurements: { include: { measurementDefinition: true } },
      },
    });
    if (!r) throw new NotFoundException('ProductCard not found');
    return user ? (await hideForeignCards(this.prisma, user.companyId, [r], 'styleCard'))[0] : r;
  }

  async updateProductCard(id: string, dto: any, user?: ScopeUser) {
    const saved = await this.getProductCard(id);
    if (user) await assertCardLinksInCompany(this.prisma, dto, user, saved);
    return this.prisma.productCard.update({ where: { id }, data: dto });
  }

  async deleteProductCard(id: string) {
    await this.getProductCard(id);
    await this.prisma.productCard.delete({ where: { id } });
    return { message: 'Deleted' };
  }

  async updateProductCardStatus(id: string, status: string, changedBy: string) {
    await this.getProductCard(id);
    const updated = await this.prisma.productCard.update({ where: { id }, data: { status } });
    await this.messaging.publish('nexuscore.plm.product_card.status_changed', { productCardId: id, status, changedBy });
    return updated;
  }

  async getProductMeasurements(id: string) {
    return this.prisma.productMeasurement.findMany({
      where: { productCardId: id },
      include: { measurementDefinition: true },
    });
  }

  async addProductMeasurement(id: string, dto: any) {
    await this.getProductCard(id);
    const { measurementDefinitionId, size, value } = dto;
    const existing = await this.prisma.productMeasurement.findFirst({ where: { productCardId: id, measurementDefinitionId, size } });
    if (existing) {
      return this.prisma.productMeasurement.update({ where: { id: existing.id }, data: { value: Number(value) } });
    }
    return this.prisma.productMeasurement.create({ data: { productCardId: id, measurementDefinitionId, size, value: Number(value) } });
  }

  async upsertProductMeasurements(id: string, measurements: any[]) {
    await this.getProductCard(id);
    await this.prisma.productMeasurement.deleteMany({ where: { productCardId: id } });
    return this.prisma.productMeasurement.createMany({
      data: measurements.map((m) => ({ ...m, productCardId: id })),
    });
  }

  /** `user`: another company's swatch (an older link) is not listed. */
  async getProductSwatches(id: string, user?: ScopeUser) {
    return this.prisma.productCardSwatch.findMany({
      where: { productCardId: id, ...(user ? { swatchCard: await inCompanyBranches(this.prisma, user.companyId) } : {}) },
      include: { swatchCard: true },
    });
  }

  async addProductSwatch(id: string, swatchCardId: string, isPrimary: boolean, user?: ScopeUser) {
    if (user) await assertCardLinksInCompany(this.prisma, { swatchCardId: String(swatchCardId ?? '') }, user);
    return this.prisma.productCardSwatch.upsert({
      where: { productCardId_swatchCardId: { productCardId: id, swatchCardId } },
      create: { productCardId: id, swatchCardId, isPrimary },
      update: { isPrimary },
    });
  }

  async removeProductSwatch(productCardId: string, swatchCardId: string) {
    await this.prisma.productCardSwatch.delete({
      where: { productCardId_swatchCardId: { productCardId, swatchCardId } },
    });
    return { message: 'Swatch removed' };
  }

  async getProductSamples(id: string, user?: ScopeUser) {
    return this.prisma.sampleCard.findMany({
      where: { styleCard: { productCards: { some: { id } } }, ...(user ? await inCompanyBranches(this.prisma, user.companyId) : {}) },
      include: { sampleType: { select: { id: true, name: true, code: true } } },
    });
  }

  async duplicateProductCard(id: string, createdBy: string, user?: ScopeUser) {
    const pc = await this.getProductCard(id);
    const styleCardId = user ? await ownStyleCardId(this.prisma, user.companyId, pc.styleCardId) : pc.styleCardId; // never another company's
    const productNumber = await this.nextNumber('PC', 'productCard', 'productNumber');
    return this.prisma.productCard.create({
      data: {
        productNumber,
        styleCardId,
        title: `${pc.title} (Copy)`,
        category: pc.category,
        subCategory: pc.subCategory,
        gender: pc.gender,
        season: pc.season,
        year: pc.year,
        description: pc.description,
        currency: pc.currency,
        branchId: pc.branchId,
        createdBy,
        status: 'draft',
      },
    });
  }

  private async autoCreateDocket(
    entityType: string,
    entityId: string,
    title: string,
    branchId: string,
    createdBy: string,
    templateCode?: string,
  ) {
    try {
      // Only the card's company's own templates, or shared ones (never another company's).
      const template = await (this.prisma as any).docketTemplate.findFirst({
        where: {
          AND: [await docketTemplateScopeForBranch(this.prisma, branchId), templateCode ? { code: templateCode, isActive: true } : { entityType, isDefault: true, isActive: true }],
        },
        orderBy: DOCKET_TEMPLATE_OWN_FIRST,
        include: { items: { include: { documentTypeCard: true }, orderBy: { sequence: 'asc' } } },
      });

      const year = new Date().getFullYear();
      const last = await (this.prisma as any).docket.findFirst({
        where: { docketNumber: { startsWith: `DCK-${year}-` } },
        orderBy: { docketNumber: 'desc' },
        select: { docketNumber: true },
      });
      const seq = last ? parseInt(last.docketNumber.split('-').pop()!) + 1 : 1;
      const docketNumber = `DCK-${year}-${String(seq).padStart(3, '0')}`;

      const docket = await (this.prisma as any).docket.create({
        data: {
          docketNumber,
          entityType,
          entityId,
          templateId: template?.id ?? null,
          title,
          status: 'incomplete',
          completeness: 0,
          totalItems: 0,
          approvedItems: 0,
          pendingItems: 0,
          missingItems: 0,
          branchId,
          createdBy,
        },
      });

      if (template?.items?.length) {
        for (const item of template.items) {
          await (this.prisma as any).docketItem.create({
            data: {
              docketId: docket.id,
              documentTypeCardId: item.documentTypeCardId,
              title: item.documentTypeCard.name,
              isRequired: item.isRequired,
              sequence: item.sequence,
              status: 'missing',
            },
          });
        }
        const totalItems = template.items.length;
        await (this.prisma as any).docket.update({
          where: { id: docket.id },
          data: { totalItems, missingItems: totalItems },
        });
      }

      await (this.prisma as any).docketAuditLog.create({
        data: { docketId: docket.id, action: 'docket_created', changedBy: createdBy, newValues: { entityType, entityId, auto: true } },
      });
    } catch (err) {
      console.error(`[PLM] Failed to auto-create docket for ${entityType}/${entityId}:`, err);
    }
  }
}
