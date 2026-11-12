// Supplier/customer ledger backfill for invoice JVs posted before the subledger existed.
//
//   DRY RUN (default — reads only, inside a READ ONLY transaction where possible, writes nothing):
//     npx ts-node -T scripts/backfill-party-ledger.ts --company=1
//   APPLY (explicit; only the confirmed voucher numbers; needs the staged migration applied):
//     npx ts-node -T scripts/backfill-party-ledger.ts --company=1 --apply --confirm=00000003
//
// Prints every proposed insert with its source, every rejected voucher with the reason, and the
// reconciliation of the supplier/customer ledger against the GL before (and, when applying, after).
// Idempotent: the UNIQUE key on the GL line means a re-run inserts nothing twice.
// Never changes an existing voucher, line or mapping. See src/modules/legacy-erp/party-ledger-backfill.ts.
import { PrismaService } from '../src/prisma/prisma.service';
import { planPartyLedgerBackfill, applyPartyLedgerBackfill } from '../src/modules/legacy-erp/party-ledger-backfill';
import { AccountingReconciliationService } from '../src/modules/legacy-erp/accounting-reconciliation.service';
import { GlBalanceService } from '../src/modules/legacy-erp/gl-balance.service';
import { runAsLegacyCompany, setNonHttpLegacyCompanyDefault } from '../src/modules/legacy-erp/legacy-company-scope';

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=') ?? null;
const flag = (name: string) => process.argv.includes(`--${name}`);

async function main() {
  const companyId = Number(arg('company'));
  if (!Number.isInteger(companyId) || companyId <= 0) throw new Error('--company=<legacy company id> is required');
  const apply = flag('apply');
  const confirm = (arg('confirm') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (apply && !confirm.length) throw new Error('--apply needs --confirm=<voucher no>[,<voucher no>...] — every backfilled voucher must be confirmed explicitly');

  const prisma = new PrismaService();
  setNonHttpLegacyCompanyDefault(null);
  const ctx = { companyId: '', legacyCompanyId: companyId, workplaceId: 1 };
  const reconcile = () => runAsLegacyCompany(ctx as any, () => new AccountingReconciliationService(prisma, new GlBalanceService(prisma)).run());
  try {
    const plan = await prisma.$transaction(async (tx) => {
      if (!apply) await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
      return planPartyLedgerBackfill(tx as unknown as PrismaService, companyId);
    });
    const before = await reconcile();
    const report: Record<string, unknown> = {
      mode: apply ? 'apply' : 'dry-run', companyId, subledgerInstalled: plan.subledgerInstalled,
      proposedInserts: plan.proposals.map((p) => ({
        table: 'FI_PartyLedgerEntry', voucher: p.voucherNo, invoice: p.invoiceNo, party: p.partyCode, role: p.role,
        glLine: p.glReceiptItemId, glAccount: p.accountCode, date: p.entryDate, debit: p.debit, credit: p.credit,
        needsConfirmation: true,
      })),
      rejected: plan.rejected, alreadyRecorded: plan.skippedAlreadyRecorded,
      reconciliationBefore: before.checks.filter((c) => ['gl-balanced', 'vouchers-balanced', 'subledger-gl', 'drafts'].includes(c.key)),
    };
    if (apply) {
      report.result = await applyPartyLedgerBackfill(prisma, companyId, confirm);
      const after = await reconcile();
      report.reconciliationAfter = after.checks.filter((c) => ['gl-balanced', 'vouchers-balanced', 'subledger-gl', 'drafts'].includes(c.key));
    }
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e?.message ?? e);
  process.exit(1);
});
