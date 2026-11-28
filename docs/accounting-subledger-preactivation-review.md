# Accounting subledger — final pre-activation review

Review date: 12 Nov 2026 · Code reviewed: commit `37eefbe` · Read-only: nothing moved, edited, applied or written. Companion to [accounting-subledger-activation.md](accounting-subledger-activation.md).

> **Status update — 15 Nov 2026:** the migration was renamed to **`20261116000000_accounting_subledger`**, promoted into `prisma/migrations/` with the three Prisma models, and applied to the **development database only** after a verified backup. Details are in the status update of [accounting-subledger-activation.md](accounting-subledger-activation.md). The backfill and the accountant decisions in §5 are still pending.

## Verdict

- **Promoting the migration: GO (technical)** — after an approved, test-restored backup and with the Prisma models written in the same change. The SQL is additive and compatible with the development database.
- **Real posting and backfill: NO-GO** until the accountant decisions below are made.
- Signed-in browser verification has not been done.

## 1. What the migration creates

`prisma/staged-migrations/20261114000000_accounting_subledger/migration.sql` (now `prisma/migrations/20261116000000_accounting_subledger/migration.sql`)

- **Tables:** `FI_PartyLedgerEntry` (posted supplier/customer entries), `GL_ReceiptItemParty` (party chosen on a draft manual line), `GL_ReceiptReversal` (which voucher reverses which).
- **Unique:** `FI_PartyLedgerEntry.glReceiptItemId`, `FI_PartyLedgerEntry.reversesEntryId`, `GL_ReceiptItemParty.glReceiptItemId`, `GL_ReceiptReversal.originalGlReceiptId`, `GL_ReceiptReversal.reversalGlReceiptId`.
- **Indexes:** party + date, company + account, voucher (on `FI_PartyLedgerEntry`).
- **Foreign keys:** 8 into legacy tables (`FI_Account`, `GL_Receipt`, `GL_ReceiptItem`, `GL_Account`), all `NOT VALID` (existing rows not scanned, new rows checked); 1 self-reference (`reversesEntryId`), fully validated.
- **Destructive operations:** none — no DROP / DELETE / UPDATE / TRUNCATE; `ALTER TABLE` only adds constraints to the new tables. Everything is `IF NOT EXISTS` or name-checked.

## 2. Compatibility with the development database (read-only checks)

- The four referenced tables have primary keys on `RecId`; no table, index or constraint name clashes.
- `_prisma_migrations`: no failed or rolled-back rows; last applied `20261113000000`. It holds 52 rows: the 50 folders plus 2 old ones whose folders are not in the repository (`20260822072209_init`, `20260827110842_add_plm_masters`) — pre-existing, and later deploys succeeded, so not a blocker.
- **No Prisma models exist yet** for the three tables, so model-vs-SQL matching can't be verified. When written they need `BigInt @id @default(autoincrement())`, `@db.Date` for `entryDate` / `dueDate`, `@db.Decimal(28,8)` for `debit` / `credit`, `@db.VarChar(10/30/50/100)`, and `@unique` on the unique columns. CHECK constraints and FKs into unmodelled legacy tables can't be expressed in Prisma, so `prisma migrate dev` would still report some drift (as it does for the existing invoice-line and snapshot tables).

## 3. When `db:deploy` applies it

`db:deploy`, `prestart:dev`, `prestart:debug` and root `npm run dev` run `prisma migrate deploy`, which reads only `prisma/migrations/`. Only `test/packing-list/prepare-test-db.ts` reads `staged-migrations` (test database only). **The migration is applied only after its folder is moved into `prisma/migrations/`** — then on the next backend start.

## 4. Blocked until the migration is applied

- **Refused (HTTP 503 "subledger isn't installed"):** create invoice JV, reverse invoice JV, post / reverse manual GL voucher, set a party on a draft GL line, post / reverse Financial Receipt, party statement.
- **Shown as unavailable:** Current Accounts balances ("—") and card monthly tabs; reconciliation subledger checks; ledger-based reports (refused with HTTP 400 and a message).
- **Still working:** Chart of Accounts, GL balances, Trial Balance, Account Ledger.

## 5. Minimum accountant decisions before real posting

1. Account 9 `02-01` "meezan saving account" — CS-001's control account, or a bank account?
2. Voucher 00000002 (INV2-00000001, self-cancelling) — approve reversal and repost.
3. Control accounts — CS-001 uses 9 for both roles, CS-002 uses 10 ("Meezan current Account") for both; correct, and may parties share one?
4. Posting policy — "locked and balanced = posted"; Admin-only (6 users) post and reverse?
5. VAT — Input and Output both account 7 (before posting VAT invoices).
6. Financial Receipt cash/bank account — chosen per posting or a stored mapping (before using Financial Receipt posting).

## 6a. Signed-in browser checklist

- [ ] Chart of Accounts: Debit / Credit / Balance show posted totals; "*" and hover show drafts; BT blank.
- [ ] GL Receipt draft: Post refuses unbalanced, one-sided, inactive-account and zero-amount vouchers, listing every reason.
- [ ] A line on account 9 or 10 requires its party; picker and role work; Post succeeds; status "Posted".
- [ ] Posted voucher is read-only (Save / Delete / line edits refused); Reverse creates a posted reversal; second Reverse refused; generated vouchers show no Reverse.
- [ ] Balance panel shows "Balance (posted)" and an "Unposted" line when drafts exist.
- [ ] Invoice JV writes a party entry (visible in Current Accounts and the statement); reversing the JV mirrors it.
- [ ] Financial Receipt: Post requires the cash / bank account; dual-role parties require a role; posted receipt read-only; Reverse reopens it.
- [ ] Current Accounts: amounts for posted parties, "—" for others, BT "—"; monthly tab months correct.
- [ ] Ledger / Trial Balance: totals balance; opening with a start date; ledger running balances; Reconciliation tab.
- [ ] A non-Admin user is refused Post / Reverse; company 2 sees none of company 1's data.
- [ ] Account Statement and Transactions reports run; "Paid" shown as not tracked.

## 6b. Ledger reconciliation checklist

- [ ] Before backfill: posted debits = credits; no unbalanced locked vouchers; output saved.
- [ ] Backfill dry run: only 00000003 proposed, 00000002 rejected; nothing written.
- [ ] After apply (confirmed vouchers only): account 9 GL balance = CS-001 ledger balance; second dry run reports "already recorded".
- [ ] After corrections: every reversal nets to zero; no duplicates; isolation "ok".
- [ ] Accountant signs off CS-001 / CS-002 balances and the Trial Balance.

## 7. Must remain untouched pending explicit approval

- Vouchers `00000002`, `00000003` (locked) and `00000001` (soft-deleted).
- Invoice links: INV2-00000001 → voucher 2, INV2-00000002 → voucher 5; INV2-00000002's own invoice lines.
- CS-001 Supplier / Customer GL = 9 / 9; CS-002 = 10 / 10.
- VAT setting 7 / 7; GL accounts 6, 7, 8, 9, 10.
- Role permissions (Admin only holds `approval:approve` + `financial-receipts:create/update`).

## 8. Discrepancies with `accounting-subledger-activation.md` (minor; code consistent)

1. Its blocked list omits draft-line party selection and the party statement.
2. It implies adding Prisma models removes drift; they reduce it (CHECK constraints and legacy FKs remain outside Prisma).
3. It says 50 migrations are applied; the history table holds 52 rows (including 2 with missing folders).
4. It says ledger reports "refuse"; the code returns HTTP 400 with a message, not 503.

## Files inspected

`docs/accounting-subledger-activation.md`; `nexuscore-backend/package.json`, `prisma/schema.prisma`, `prisma/migrations/` (50 folders + `migration_lock.toml`), `prisma/staged-migrations/20261114000000_accounting_subledger/migration.sql`, `test/packing-list/prepare-test-db.ts`; root `package.json`, `scripts/dev-all.mjs`; `src/modules/legacy-erp/` — `accounting-schema.ts`, `gl-balance.service.ts`, `party-ledger.service.ts`, `party-ledger-backfill.ts`, `gl-receipt.service.ts`, `invoice-journal.service.ts`, `fi-receipt-posting.service.ts`, `fi-receipt.service.ts`, `account.service.ts`, `account-satellites.service.ts`, `delete-dependency.service.ts`, `accounting-reconciliation.service.ts`; `src/modules/reports/report-builder.service.ts`, `legacy-report-sources.ts`; `scripts/backfill-party-ledger.ts`; `git status`; read-only development database queries.

## Safest next action

Obtain decisions 1–4, take and test-restore a `pg_dump` backup, then approve one change: write the three Prisma models and move the migration folder into `prisma/migrations/`, deploy, and run the backfill dry run. No posting or backfill apply until the reconciliation checklist passes.
