# Accounting subledger — deployment readiness and activation plan

Review date: 12 Nov 2026 · Commit reviewed: `41ba15f` (branch `erp-dashboard-units-grid-colors`) · Read-only review: no migration applied, no business data written.

> **Status update — 15 Nov 2026: migration applied to the development database only** (`nexuscore_db` on `localhost:5432`).
> - Renamed `20261114000000_accounting_subledger` → **`20261116000000_accounting_subledger`** before promotion, because `20261115000000_vat_defaults` had been applied first. No database's history ever held the old name.
> - Moved from `prisma/staged-migrations/` into `prisma/migrations/`; the Prisma models `FI_PartyLedgerEntry`, `GL_ReceiptItemParty` and `GL_ReceiptReversal` were added to `schema.prisma` in the same change (no extra migration).
> - Backup first: `C:\Users\Abubakar Amin\NexusCore-Backups\nexuscore_db_dev_pre-subledger_20261115-152728.dump`, restored into `nexuscore_db_restore_check_subledger` — 737 tables / 6,872 rows and all object counts identical.
> - Applied with `npm run db:deploy`. History row finished without errors; the three tables, 16 constraints and 11 indexes are present; every existing table's row count is unchanged.
> - **Still not done:** historical backfill, the accountant decisions below, and signed-in posting with a test voucher. The 503 posting refusal is gone on this database. Production is unchanged.

## Verdict

| Area | Status |
|---|---|
| Code and tests (isolated test database) | **Ready** — all suites pass, both type checks pass |
| Migration SQL (additive, idempotent) | **Ready to promote** after approval and a backup |
| Posting real business data / backfill | **No-go** until the accountant decisions below are made |
| Signed-in browser verification | **Not done** — required before production |

**Important current state:** the code is committed but the migration is not applied to the development database. Until it is, the backend refuses (HTTP 503, "subledger isn't installed") every posting path: **creating or reversing an invoice JV**, posting/reversing manual GL vouchers and Financial Receipts. Current Accounts show "—" instead of balances and ledger-based reports refuse to run. Reads of GL balances, Chart of Accounts and Trial Balance work.

## What was inspected

- `git status` / `git log`: only `.claude/settings.local.json` and dev-server logs are uncommitted (deliberately excluded).
- `nexuscore-backend/package.json`: `prestart:dev` and `prestart:debug` run `prisma migrate deploy`; root `npm run dev` (`scripts/dev-all.mjs`) runs `start:dev`; `db:deploy` = `prisma migrate deploy`; `prisma:migrate` = `prisma migrate dev`.
- `prisma/schema.prisma` (datasource `NEXUSCORE_DATABASE_URL`, no custom migrations path), `prisma/migrations/` (last: `20261113000000_gl_vat_account_setting`), `migration_lock.toml`, `prisma/staged-migrations/20261114000000_accounting_subledger/migration.sql`.
- `test/packing-list/prepare-test-db.ts` — the only code that reads `staged-migrations` (applies it to the `_test` database only, statement by statement).
- Services: `accounting-schema.ts`, `gl-balance.service.ts`, `party-ledger.service.ts`, `gl-receipt.service.ts` (post/reverse/party), `invoice-journal.service.ts`, `fi-receipt-posting.service.ts`, `fi-receipt.service.ts`, `accounting-reconciliation.service.ts`, `party-ledger-backfill.ts`, `scripts/backfill-party-ledger.ts`, `delete-dependency.service.ts`, `account.service.ts`, `report-builder.service.ts`, `legacy-report-sources.ts`, controllers.
- Development database (read-only transactions): `_prisma_migrations` (50 applied, 0 failed or rolled back), the three new tables/constraints/indexes (none exist), voucher links (2 invoices linked to JVs, 0 posted Financial Receipts, 0 orphan GL lines), size 57 MB, role permissions.

## How staged migrations are handled (verified)

- `prisma migrate deploy` reads only `prisma/migrations/`. Nothing in the scripts reads `prisma/staged-migrations/`, so **the staged migration is never applied to development or production** by `start:dev`, `npm run dev` or `db:deploy`.
- Moving the folder into `prisma/migrations/` **is** the activation step: the next `start:dev` / `npm run dev` / `db:deploy` applies it automatically.
- The test database gets it from `prepare-test-db.ts` as raw SQL (not recorded in `_prisma_migrations`). After promotion, `migrate deploy` on the test database re-runs it; every statement is `IF NOT EXISTS` / name-checked, so that is a no-op.

## Migration review

**What it does:** creates three new tables only — `FI_PartyLedgerEntry` (posted supplier/customer entries), `GL_ReceiptItemParty` (party chosen on a draft manual line), `GL_ReceiptReversal` (which voucher reverses which) — with check constraints, unique indexes and foreign keys. No existing table, column or row is changed.

| Risk | Assessment |
|---|---|
| Ordering / naming | Originally `20261114000000`; renamed to `20261116000000` on promotion because `20261115000000_vat_defaults` was applied first (see status update). |
| History loss | None — existing folders are untouched; `migrate deploy` only appends. Do not edit the SQL after promotion (Prisma checksums it). |
| Drift | *(Resolved 15 Nov: models added.)* **The three tables had no Prisma models in `schema.prisma`** (the code uses raw SQL). `migrate deploy` doesn't care, but the documented dev workflow `prisma migrate dev` diffs the schema and would propose dropping them. Add matching models in the same change that promotes the migration. |
| Foreign keys | Into legacy tables (`FI_Account`, `GL_Receipt`, `GL_ReceiptItem`, `GL_Account`) as `NOT VALID` (project convention): existing rows aren't scanned, new rows are checked. Self-reference `reversesEntryId` is fully validated (new table). Adding them takes a brief lock on those four tables — negligible at 57 MB; run outside working hours in production. |
| Unique keys | `glReceiptItemId` (a GL line counts once), `reversesEntryId` (an entry is reversed once), `GL_ReceiptReversal` original and reversal (a voucher is reversed once / a reversal reverses one). Tables start empty, so they cannot fail on existing data. |
| Existing data | Nothing is inserted by the migration. Historical JVs get entries only through the backfill (below). |
| Rollback | No down migration (Prisma has none). Manual rollback = `DROP TABLE "FI_PartyLedgerEntry", "GL_ReceiptItemParty", "GL_ReceiptReversal" CASCADE;` + delete the `_prisma_migrations` row + **restart the backend** (it caches "installed" once true). Entries written after activation are lost by a drop — after go-live, prefer restoring the backup or reversing vouchers instead. |

## Backfill (historical invoice JVs)

- **Dry run** (default): planning runs inside a `READ ONLY` transaction; the reconciliation step only runs `SELECT`s. It was run against development during implementation and wrote nothing.
- **Apply**: requires both `--apply` and `--confirm=<voucher nos>`; refuses if the tables don't exist; re-plans before writing; one transaction per voucher; `ON CONFLICT DO NOTHING` on the GL line, so re-runs are no-ops. (Minor: the "applied" list names a confirmed voucher even if a concurrent run already recorded it.)
- **Rejects** (never guesses): vouchers not linked from exactly one live invoice, unposted/unbalanced vouchers, no single party line equal to the invoice total, party account shared with other lines (self-cancelling), and party accounts that no longer match the current mapping.
- **Current development plan:** `00000003` / INV2-00000002 → proposal (CS-001, credit 2,238,988 on account 9 `02-01`) — needs confirmation; `00000002` / INV2-00000001 → rejected (self-cancelling on account 6). Voucher `00000001` was soft-deleted by a user on 12 Nov and is not considered.

## Controls verified in code and tests

- **Posting rule:** posted = locked, not cancelled, live lines balanced (Σ debit = Σ credit > 0). Locked-but-unbalanced vouchers are excluded and reported. Drafts never count.
- **Duplicate posting:** header row locked `FOR UPDATE`; second/parallel post → 409 (tested with 5 parallel requests; invoice JV with 4 parallel requests → one entry).
- **Permissions:** post = `financial-receipts:update` + `approval:approve`; reverse = `approval:approve` + `financial-receipts:create` (both manual GL and Financial Receipts). In development only the **Admin** role (6 users) holds all three.
- **Company isolation:** every read and write is scoped to the request's legacy company; tested with two fresh companies.

## Not yet tested

1. Signed-in browser use of every changed screen (GL Receipt Post/Reverse/party picker, Financial Receipt post dialog, Chart of Accounts balances, Ledger / Trial Balance, Current Accounts and card tabs).
2. Permission guards over real HTTP (only decorator metadata is tested).
3. Promotion through an actual `prisma migrate deploy` (tests apply the same SQL directly).
4. Standard reports (Account Statement, Transactions, Payments Due) running on the ledger source — the report builder suite passes, but not with ledger rows.
5. The 503 "not installed" behaviour over HTTP (tested at service level with a stub).
6. A Financial Receipt line edit racing a posting (protected by the same row lock; not exercised).

## Decisions that block correct activation

1. **Account 9 `02-01` "meezan saving account"** — is it CS-001's payables/receivables control account, or a bank account? Decides whether `00000003` is backfilled or reversed and reposted.
2. **Voucher `00000002` (INV2-00000001)** — self-cancelling on account 6; approve reversing and reposting with correct accounts.
3. **Control accounts** — which accounts are supplier/customer control accounts; may several parties share one (CS-001 uses 9 for both roles; CS-002 uses 10)?
4. **Cash / bank mapping** — keep choosing the cash/bank GL account at each Financial Receipt posting, or define a stored mapping?
5. **Posting policy** — confirm "locked and balanced" = posted, the permission set above, and who besides Admin may post/reverse.
6. **VAT accounts** — Input and Output VAT are both account 7; confirm.
7. **Periods** — fiscal year, opening-balance date and method (none exist).
8. **Aging / allocation** — open-item or balance-forward (no allocation model exists).

## Activation sequence (each step needs approval)

1. **Prerequisites:** decisions 1–5 recorded; stop the backend; confirm `git status` is clean on the deployed commit.
2. **Backup:** `pg_dump -Fc` of the target database; verify the file restores to a scratch database.
3. **Promote:** move `prisma/staged-migrations/20261114000000_accounting_subledger` to `prisma/migrations/20261116000000_accounting_subledger` (done 15 Nov, development only); add Prisma models for the three tables; `npx prisma validate`; commit.
4. **Migrate:** `npm run db:deploy` (or start the backend, which runs `migrate deploy`); confirm `_prisma_migrations` shows the row finished and the three tables exist.
5. **Reconcile before backfill:** open Ledger / Trial Balance › Reconciliation (or run the backfill dry run) and save the output.
6. **Backfill dry run:** `npx ts-node -T scripts/backfill-party-ledger.ts --company=<id>`; review every proposal and rejection with the accountant.
7. **Backfill apply (only confirmed vouchers):** `npx ts-node -T scripts/backfill-party-ledger.ts --company=<id> --apply --confirm=<voucher nos>`; re-run the dry run to confirm "already recorded".
8. **Corrections:** reverse and repost vouchers the accountant rejected (e.g. `00000002`) through the application, not SQL.
9. **Verify signed in:** the screens listed under "Not yet tested"; reconciliation shows no failures; Trial Balance balanced; CS-001/CS-002 balances agree with the accountant's figures.
10. **Rollback (if needed before go-live):** restore the backup (preferred) or drop the three tables + delete the migration row; restart the backend; move the migration back to `staged-migrations`.
