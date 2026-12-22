# Line-wise Production TNA: audit and implementation map

Status: Phases A, B and C are complete, plus line entries without a plan and the price per piece / Production Expense report (see §6). §1–§5 are the audit of 19 Dec 2026, kept as written.
Audit date: 19 Dec 2026, against the development database and branch `feature/sample-production-tracking`.

## 1. What already exists and will be reused

| Brief entity | Existing implementation | Rows in dev | Reuse |
|---|---|---|---|
| TNA Template (Template No, Explanation, Customer, Style, Style Group, Brand, Style Department, In Use) | `ProductionTna`, from migration 20261212 | yes | Upgraded in place; no second template table |
| Template process grid (Item No, Previous Order No, Sample Type, Process, Activity, Duration, Resource, Capacity, Special Code, In Use) | `ProductionTnaLine` | yes | New columns are added to it. Previous Order No is a single-value `VARCHAR(20)` today (`parsePreviousOrderNo` accepts one number) |
| Order TNA | `WorkOrderTna` + `WorkOrderTnaLine` (a snapshot of the template, with planned dates and On Hold) | yes | Becomes the order-level TNA; line-wise records hang below it |
| Order ("Sales Order" in the brief) | `MA_WorkOrder` / `MA_WorkOrderItem`, the Production Order that Production Tracking already uses | yes | Used as the order. The Work Order has no Sales Order link in this schema |
| Plan per process | `MA_WorkOrderPlan` (WorkOrderItem × Process: Quantity, Start, End, EmployeeId, ResourceId) | 24 | Remains the plan source for Production Tracking; one row per line × process |
| Actual production | `MA_WorkOrderProduction`, written by Order Manufacturing Entry (OUT = sent, IN = received, Repair flows, quality type) | 15 | The single source of actual production (see decision 2) |
| Production line master | Legacy `MA_Line` (LineCode, LineName, Department, Workplace) + `MA_LineItem` (resources on the line) | 0, no screen | Reused as the Production Line master; a screen is added |
| Process master | `MA_Process` + PLM Process Card (sets the process order) | yes | Reused |
| Resource / machine | `MA_Resource` (Capacity, DailyWorkingTime, WorkDays, shift times) | 1 | Reused for capacity |
| Department / Employee / Supervisor | PLM `DepartmentCard`, `EmployeeCard` | yes | Supervisor = an Employee Card. **No Team master exists** |
| Working calendar | `SystemSetting company.workingDays` + `computeSchedule` (`sample-flow-schedule.ts`) | yes | Extended with lag/lead, SS/FF/SF and capacity-based duration |
| Shifts | `Shift` (global, without a company) | 3 | Reused for the shift field |
| Holidays | none | — | Not present; see the known limitations |
| Handover pattern | `SampleHandover` (Sample Production) | 0 | Same rules, in a new table for production orders |
| Reports | Production Tracking (8 pages), TNA vs Actual, TNA Sheet, Gantt, Excel/PDF export | — | Extended with a Line dimension, not duplicated |

## 2. What is missing (to build)

1. **Dependencies:** a normalized `ProductionTnaDependency` table with predecessor Item No, FS/SS/FF/SF, AND/OR, and lag/lead days.
   - Previous Order No stays the input field, for example `5, 6`.
   - It is parsed, validated (self, circular, missing or inactive predecessor) and saved into the table.
   - The text column is kept in sync for display.
2. **Template line additions:** parallel group, duration rule (fixed, quantity ÷ capacity), unit, daily capacity, department, supervisor, team, and mandatory/optional.
3. **Production Lines screen** on `MA_Line` / `MA_LineItem`, plus Teams (no master exists; see decision 3).
4. **Line allocation:** order × line quantity, optionally colour/size, with history. Over-allocation is blocked inside a transaction.
5. **Line-wise process instances:**
   - One record per line × process.
   - Dependencies are copied within each line only.
   - Each instance has its own plan dates, capacity, supervisor, team and status.
   - Each instance is linked to its `MA_WorkOrderPlan` row.
6. **Scheduling engine:**
   - Calculates ES/EF, float, the critical path and capacity warnings.
   - Uses working days and the duration = quantity ÷ daily capacity rule.
7. **Multi-line Gantt chart:** Order / Line / Department / Process views, planned vs actual bars, dependency arrows, critical path, and day/week/month zoom.
8. **Daily Production Plan** table and screen, with a duplicate guard and an audit trail.
9. **Daily Actual workbench:**
   - Uses the Line, Employee, Shift, Resource, Downtime and Delay reason fields.
   - Records good, rejected and rework quantities (decision 2).
10. **Handover** between processes and lines: partial or full, receive, accept or reject, approval.
11. **Reports A–I:** Production Tracking gains a Line dimension, plus the new pages for line efficiency, delays and team performance.
12. A **Production TNA** sidebar section and permissions.

## 3. Proposed phases

- **Phase A:**
  - Template upgrade, Previous Order No dependencies and the flow view.
  - Production Lines and Teams.
  - Line allocation and line-wise TNA generation.
  - Scheduling engine and the multi-line Gantt.
- **Phase B:** daily plan, daily actual, assignments, handover and reallocation.
- **Phase C:**
  - Integrating the Production Tracking reports (A–I).
  - The dashboard and analytics.
  - The sidebar section.

Each phase brings an additive migration (new tables and nullable columns only).
- Before it is approved, the migration lives in `prisma/staged-migrations`.
- On approval, it is applied to dev after a `pg_dump` backup.
- No existing row is rewritten.

Rollback means dropping the new tables and columns, because existing data is untouched.

## 4. Decisions needed

1. **Production Line master:** reuse the legacy `MA_Line`, or create a new table.
2. **Where actual production lives:**
   - **Option A:** extend Order Manufacturing Entry (`MA_WorkOrderProduction`) with a line-wise detail record. Existing reports keep working.
   - **Option B:** a separate line-wise production table.
   - Today's model is Sent / Received plus a quality type; the brief asks for Good / Rejected / Rework.
3. **Team:** a new Team master (name, supervisor, members), or a free-text team name.
4. **Phase order and scope** (§3).

## 5. Known limitations (as found)

- There is no holiday calendar.
  - Scheduling uses the company's working days.
  - A holiday master would be a separate addition.
- `Shift` has no company, so it is shared by all companies.
- Machine and employee availability are limited to `MA_Resource` working days, shift and capacity.
  - Leave and downtime calendars do not exist.

## 6. Status

**Decisions (2026-12-19):** reuse `MA_Line`; extend Order Manufacturing Entry (option A); new Team master; phases A, B, C in order.

**Phase A: complete.** Migration `20261219000000_line_wise_tna` (additive).

| Function | Screen | Code |
|---|---|---|
| Several predecessors, type, lag / lead, AND / OR, parallel groups, duration rules, Process Flow view | Production Tracking → Production TNA | `line-tna-schedule.ts`, `production-tna.calc.ts`, `components/production-tracking/tna/` |
| Line and team masters | Production Lines, Production Teams | `line-tna.service.ts`, `components/production-tracking/line-tna/` |
| Allocation drafts, schedule preview, approval, cancellation | Line-wise TNA | same |
| Multi-line Gantt chart, Excel and PDF export | Line-wise Gantt | `line-tna-export.service.ts`, `grand-gantt.tsx` |

- Permissions: module `line-tna` with read, create, update, delete and approve. The catalog picks them up at backend startup and grants them to the system "Full access" role; other roles need them granted.
- Tests: `npm run test:line-tna` (backend), `npm run test:line-tna-browser` (frontend).

**Limits that Phase A had** (both lifted by Phase B):
- Actual progress on the Gantt chart was the whole order's figure, not the line's.
- An approved allocation could not be cancelled or moved once the order had production entries for its processes.

**Phase B: complete (2026-12-21).** Migration `20261221000000_line_tna_daily` (additive: four new tables, no existing row changed). It was applied to dev after a `pg_dump` backup.

| Function | Screen | Code |
|---|---|---|
| Daily plan per line process, day and shift; generate plans for empty working days (never overwrites) | Line Daily Production | `line-tna-daily.service.ts`, `daily-screen.tsx` |
| Daily actual (good by size, rejected, rework, downtime, shift, employee, machine, delay reason) | Line Daily Production → Actual | same, plus `order-manufacturing.service.ts` (`receiptTarget`, `writeReceipt`, `deleteReceipt`) |
| Handover from one line process to its successor; receive (accepted / rejected) or cancel | Line Handovers, Line Daily Production → Handovers | `line-tna-daily.service.ts`, `handover-screen.tsx`, `handover-dialogs.tsx` |
| Reallocation of an approved allocation's unstarted quantity to another line, with history | Line-wise TNA → Reallocate | `line-tna-daily.service.ts`, `allocation-screen.tsx` |
| Line-level progress and status on the Gantt chart and in its exports | Line-wise Gantt | `line-tna-progress.ts`, `line-tna.service.ts`, `line-tna-export.service.ts` |

Rules:
- A daily actual **is** an Order Manufacturing Entry: it writes the normal `MA_WorkOrderProduction` received row and its size rows, plus one linked `WorkOrderLineActual` detail row. Production Tracking keeps counting the same rows; nothing is posted twice. Good quantity is always read live from the size rows, so an edit made in Order Manufacturing Entry flows through.
- Posting, correcting and deleting run in one transaction with a row lock and an idempotency key (a retried request does not post twice). A future date, a colour or size outside the allocation, a closed order and a process outside the order's route are refused.
- A deleted actual needs a reason; it soft-deletes the production row. Good cannot drop below what was already handed over.
- A handover goes only to a line process of the same order whose dependency names the giver; quantity ≤ good − already handed over. Received accepted + rejected ≤ handed-over quantity (database CHECK too).
- Reallocation moves at most quantity − started quantity, to another In Use line. History quantities are never changed; the target is a draft that still needs approval. A full move cancels the source (refused when it has handovers). Cross-line dependencies are not created automatically.
- Cancelling an allocation with its own actuals or handovers is refused (use Reallocate).

Permissions:
- Read: `line-tna:read`. Plans and handovers: `line-tna:update`. Reallocate: `line-tna:approve`.
- Posting or changing an actual also needs `order-manufacturing:update`, because it is an Order Manufacturing Entry. Deleting one needs `line-tna:delete` plus `order-manufacturing:update`.

Tests: `npm run test:line-tna` (backend, now both `line-tna-db.test.ts` and `line-tna-daily.test.ts`), `npm run test:line-tna-browser` (frontend, 10 tests).

**Limits after Phase B:**
- A shift is optional; `Shift` stays shared by all companies (§5).
- Line progress counts piece-based processes only; a process measured in another unit shows the order's stage status on the Gantt chart.
- Daily plan generation splits the remaining quantity over empty working days; it does not model machine leave or downtime calendars (they do not exist).

**Phase C: complete (2026-12-21).** No migration: every report reads the records of Phases A and B.

| Brief report | Where | Code |
|---|---|---|
| A. Order Production Tracking | Production Tracking → Order Lifecycle Details (existing), with a new Production lines panel | `order-lifecycle.tsx`, `line-tna/order-lines.tsx` |
| B. Multi-Order Production Tracking | Production Tracking → Multi-Order Progress (existing), with a new Production Lines column | `multi-order-report.tsx` |
| C. Line-wise Production Tracking | Production TNA → Production Tracking Reports → Line-wise Tracking (with order and line totals) | `line-tna-reports.service.ts`, `line-tna/line-reports-screen.tsx` |
| D. Process-wise Production Detail | same screen → Process Detail | same |
| E. Planned vs Actual Production | same screen → Planned vs Actual | same |
| F. Order-to-Dispatch Performance | Production Tracking → Dispatch Tracking (existing), with a new Production Lines column (planned line finish against the dispatch target) | `dispatch-report.tsx` |
| G. Production Delay and Bottleneck | Production Tracking Reports → Delays & Bottlenecks | `line-tna-reports.service.ts` |
| H. Line Efficiency | Production Tracking Reports → Line Efficiency | same |
| I. Employee and Team Performance | Production Tracking Reports → Employee & Team | same |
| TNA Dashboard and analytics | Production TNA → TNA Dashboard | `line-tna/tna-dashboard.tsx` |

Every line report has an Excel export of the same rows.

Sidebar: a new **Production TNA** section contains TNA Dashboard, Production TNA (template, process flow, dependencies, order assignment), Line-wise TNA, Line Daily Production, Line Handovers, Line-wise Gantt, Production Tracking Reports, Production Lines and Production Teams. The order reports stay under Production Tracking. The routes are unchanged.

Not separate pages:
- Process Flow Builder, Dependency Builder and Order TNA Planning are tabs and steps of the Production TNA screen.
- TNA Analytics is the TNA Dashboard together with reports G, H and I.

Definitions:
- **Planned to date:** the sum of a line process's daily plans up to the date. When it has no daily plans, its planned quantity is spread evenly over the working days of its planned window.
- **Efficiency:** good ÷ planned in the period. Only processes measured in pieces are counted; a process planned in kg or m is listed without efficiency.
- **Quality:** good ÷ (good + rejected).
- **Utilisation:** good per active day ÷ the process's daily capacity.
- **Behind plan:** inside its window, but short of its planned to date.
- **Delayed:** past its planned end and not completed.

Permissions: everything needs `line-tna:read`. The order reports show their line column and panel only to users who have it; without it, they work as before.

Tests: `npm run test:line-tna` (backend, now 41 tests including `line-tna-reports.test.ts`), `npm run test:line-tna-browser` (12 tests), `npm run test:production-tracking-browser` (14 tests).

**Line column in Order Manufacturing Entry (2026-12-21):** on Manufacturing IN, a Line column lists the order's approved lines for that process and colour. Picking one links the SAME entry to the line (one `WorkOrderLineActual` row per entry, written in the save's transaction), so an entry is made once, here or in Line Daily Production.
- The line is optional; a single approved line is preselected on new rows.
- Clearing it unlinks the entry; picking a line again brings the same link back.
- Existing unlinked entries get a line the same way.
- An allocation limited to one size accepts only that size.
- A save that would leave a line process with less good output than it already handed over is refused.
- The line is part of the entry's audit snapshot.
- Rejected and rework still come from Line Daily Production.

**Line without a TNA plan, and the price per piece (2026-12-22, user decision):** many orders are made without a line allocation in Line-wise TNA, so their entries must still be booked line-wise. Migration `20261222000000_line_entry_direct` (additive; applied to dev after a `pg_dump -Fc` backup):
- `WorkOrderLineActual."lineId"` (FK `MA_Line`) is new, and `"lineProcessId"` may be NULL.
- A CHECK keeps exactly one of the two: a planned line process, or a line named without a plan.
- There is still one row per production entry.

Order Manufacturing Entry, Manufacturing IN:
- The Line column lists the planned lines first (as before), then every other In Use line of the company marked "(without plan)".
- A line that is planned for every size of this order is offered only as its planned line. Its entries belong to that plan.
- Moving an entry between a planned line and a line without a plan keeps the same link row.

Price / Pc:
- The price is stored in the entry's own legacy column `MA_WorkOrderProduction."UnitPrice"`, which was unused until now. No new price column was added.
- Amount = pieces × price, shown per row and as a total.
- A new row is offered the last price used for this order, process and transaction kind. A blank row that carries only the offered price is not saved.
- Price is entered on every transaction kind (IN, OUT, Sent / Received Repair; extended 2026-12-22 at the user's request). The Line column stays Manufacturing IN only.
- Price and Amount are in the audit snapshot.

Reports:
- Entries without a plan count in D (Process Detail, marked "Without plan"), H (the line's good, "Good w/o Plan", Expense, Cost / Pc) and I (teams, using the line's own team).
- They never count in plan, balance, efficiency, delay, Gantt or the dashboard plan figures.
- A new report, **J. Production Expense**, lists every Order Manufacturing Entry in the period (IN, OUT and Repair, shown per entry as its Transaction) with its line (planned, without plan, or none), pieces, price and amount. It totals these per transaction, line, order and process. Entries without a price are counted as unpriced. It has an Excel export.

Tests: `test:line-tna` (43), `test:line-tna-browser` (13), `test:om-entry-line-browser` (2, new).

**Limits after Phase C:**
- The report and dashboard queries read at most 3,000 line processes (5,000 entries for Process Detail). When a result is cut, the screen says so.
- Planned vs Actual covers at most 92 days; the other reports at most 366 days.
