"use client";

// Production TNA → Task Center (user decisions 2026-12-28, backend legacy-erp/task-center.service.ts).
//   • A task is an existing record: an Order TNA process or an approved Line-wise TNA process. Nothing is copied.
//   • Status and progress are read, never set here: production entries (Order Manufacturing Entry / line daily
//     actuals), TNA Sheet milestones and On Hold — the same figures as TNA vs Actual and Line-wise Gantt.
//   • My Tasks = the user's Employee Card (its "Login User") is the supervisor, in the team, or the resource's employee.
//     Department / Company Tasks each need their own right (Users & Access Control → Task Center).
//   • Row actions reuse the existing screens and routes: open the TNA / Line-wise TNA / Line Daily Production, put a
//     process On Hold or release it, record a milestone (production-tna: update).
//   • "Production Entry" (user decision 2026-12-29) opens Order Manufacturing Entry on the task's order + process (the
//     colour is picked there); a line task's "Line Daily Production" opens on its line + order and the right day.
//     Double-clicking a task opens its main entry screen (order task → Production Entry, line task → Line Daily).
//   • "Materials & Subcontract" (2026-12-29, phase 1): Fabric / Yarn / Trim Requirements on the task's order, and the
//     Subcontract / Purchase Order and Receipt lists filtered to it (?wo=). Phase 2 shows only the section that fits the
//     process (in-house / subcontract / purchase, set on the Process master) and takes subcontract / purchase progress
//     from those receipts.
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "@/lib/app-navigation";
import { navigateOrOpenTab } from "@/lib/workspace/navigate";
import { toast } from "sonner";
import {
  AlertTriangle, Building2, CalendarCheck, CalendarDays, CheckCircle2, ChevronLeft, ChevronRight, ClipboardCheck, ClipboardList, Clock3, Columns3,
  Boxes, Factory, Flag, GanttChartSquare, List, Loader2, Lock, MoreHorizontal, PackageCheck, PauseCircle, PlayCircle, PlusCircle, RefreshCw, Search,
  ShoppingCart, User, UserX, Users, Waypoints,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSub,
  DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { productionTnaApi, taskCenterApi, type TaskCenterAccess, type TaskItem, type TaskList, type TaskScope, type TaskStatus } from "@/lib/nexuscore-api";
import { fmtDate } from "@/lib/production-tracking/types";
import type { TnaTrackingLine, TnaTrackingOrder } from "@/lib/production-tna/types";
import { cn } from "@/lib/utils";
import { MilestoneDialog } from "../tna/tna-sheet";

export const STATUS_LABEL: Record<TaskStatus, string> = {
  "not-started": "Not Started", "in-progress": "In Progress", completed: "Completed", overdue: "Overdue", "on-hold": "On Hold",
};
const STATUS_ORDER: TaskStatus[] = ["not-started", "in-progress", "on-hold", "completed", "overdue"];
const STATUS_TONE: Record<TaskStatus, { badge: string; bar: string; dot: string }> = {
  "not-started": { badge: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200", bar: "bg-slate-400", dot: "bg-slate-400" },
  "in-progress": { badge: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300", bar: "bg-blue-600", dot: "bg-emerald-500" },
  completed: { badge: "bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300", bar: "bg-blue-600", dot: "bg-blue-600" },
  overdue: { badge: "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300", bar: "bg-red-500", dot: "bg-red-500" },
  "on-hold": { badge: "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300", bar: "bg-amber-500", dot: "bg-amber-500" },
};
const ORDER_COLORS = ["bg-blue-600", "bg-orange-500", "bg-green-600", "bg-violet-600", "bg-rose-600", "bg-cyan-600", "bg-amber-500", "bg-fuchsia-600", "bg-teal-600", "bg-slate-500"];
const orderColor = (id: number) => ORDER_COLORS[Math.abs(id) % ORDER_COLORS.length];

const SCOPES: { key: TaskScope; label: string; icon: typeof User }[] = [
  { key: "my", label: "My Tasks", icon: User },
  { key: "department", label: "Department Tasks", icon: Users },
  { key: "company", label: "Company Tasks", icon: Building2 },
];
type View = "list" | "timeline" | "calendar" | "kanban";
const VIEWS: { key: View; label: string; icon: typeof List }[] = [
  { key: "list", label: "List View", icon: List },
  { key: "timeline", label: "Timeline (Gantt)", icon: GanttChartSquare },
  { key: "calendar", label: "Calendar", icon: CalendarDays },
  { key: "kanban", label: "Kanban", icon: Columns3 },
];
type Period = "all" | "today" | "week" | "month" | "next7";
const PERIODS: { key: Period; label: string }[] = [
  { key: "all", label: "All dates" }, { key: "today", label: "Today" }, { key: "week", label: "This Week" },
  { key: "month", label: "This Month" }, { key: "next7", label: "Next 7 days" },
];

// ── dates (ISO yyyy-mm-dd, local calendar) ──
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const parse = (s: string) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (s: string, n: number) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
const dayDiff = (a: string, b: string) => Math.round((parse(b).getTime() - parse(a).getTime()) / 86400000);
const fmtQty = (n: number | null) => (n == null ? "—" : n.toLocaleString("en-US", { maximumFractionDigits: 2 }));
const shortDate = (s: string | null) => { if (!s) return "—"; const d = parse(s); return `${d.getDate()} ${d.toLocaleString("en-GB", { month: "short" })}`; };
export function periodRange(p: Period, today: string): [string, string] | null {
  if (p === "all") return null;
  if (p === "today") return [today, today];
  if (p === "next7") return [today, addDays(today, 6)];
  const d = parse(today);
  if (p === "week") { const from = addDays(today, -((d.getDay() + 6) % 7)); return [from, addDays(from, 6)]; }
  return [iso(new Date(d.getFullYear(), d.getMonth(), 1)), iso(new Date(d.getFullYear(), d.getMonth() + 1, 0))];
}
const overlaps = (t: TaskItem, r: [string, string]) => !!t.plannedStart && !!t.plannedEnd && t.plannedStart <= r[1] && t.plannedEnd >= r[0];

export const assigneeLabel = (t: TaskItem) => {
  const line = t.line ? (t.line.name ?? t.line.code ?? "Line") : null;
  const names = t.assignees.map((a) => a.name);
  return [line, ...names].filter(Boolean).join(" · ") || "—";
};
const orderStyle = (t: TaskItem) => [t.style.code, t.style.name].filter(Boolean).join(" | ") || t.customer || "";

// ── where a task's entry happens ──
/** Order Manufacturing Entry on the task's order + process (that screen reads ?id= & ?processId=; MA_Process ids). */
export const productionEntryHref = (t: TaskItem) => `/legacy-erp/order-manufacturing-entry?id=${t.workOrderId}&processId=${t.processId}`;
/** The day Line Daily Production opens on: today while the task is in its window or overdue (an unfinished overdue
 *  process is listed on today's board); a task that has not reached its window yet opens on its planned start. */
export function lineDailyDate(t: TaskItem, today: string) {
  if (t.plannedStart && today < t.plannedStart) return t.plannedStart;
  return today;
}
export function lineDailyHref(t: TaskItem, today: string) {
  const q = new URLSearchParams({ date: lineDailyDate(t, today), wo: String(t.workOrderId), lp: String(t.id) });
  if (t.workOrderNo) q.set("woNo", t.workOrderNo);
  if (t.line) { q.set("lineId", String(t.line.id)); q.set("line", [t.line.code, t.line.name].filter(Boolean).join(" — ")); }
  return `/production-tracking/line-daily?${q.toString()}`;
}
/** Materials & Subcontract screens of the task's Work Order: requirements (?id=&type=) and the order / receipt lists
 *  filtered to it (?wo=&woNo=, components/legacy-erp/work-order-link-filter.tsx). */
export function materialLinks(t: TaskItem) {
  const wo = new URLSearchParams({ wo: String(t.workOrderId) });
  if (t.workOrderNo) wo.set("woNo", t.workOrderNo);
  const req = (type: "fabric" | "yarn" | "trim" | "ornament") => `/legacy-erp/fabric-yarn-requirements?id=${t.workOrderId}&type=${type}`;
  return {
    requirements: [
      { key: "fabric", label: "Fabric Requirements", href: req("fabric") },
      { key: "yarn", label: "Yarn Requirements", href: req("yarn") },
      { key: "trim", label: "Trim Requirements", href: req("trim") },
      { key: "ornament", label: "Ornament Requirements", href: req("ornament") },
    ],
    subcontract: [
      { key: "subcontract-orders", label: "Subcontract Orders", href: `/legacy-erp/subcontract-orders-list?${wo}` },
      { key: "subcontract-receipts", label: "Subcontract Receipts", href: `/legacy-erp/subcontract-receipts-list?${wo}` },
    ],
    purchase: [
      { key: "purchase-orders", label: "Purchase Orders", href: `/legacy-erp/purchase-orders-list?${wo}` },
      { key: "purchase-receipts", label: "Purchase Receipts", href: `/legacy-erp/inventory-receipts-list?receiptType=2&${wo}` },
    ],
  };
}

/** A subcontract / purchase task's own screens (Process Card "Work done by"): receipts first (they are its progress),
 *  then the orders, then the card's requirement. Null for in-house / not set. */
export function documentLinks(t: TaskItem) {
  if (t.kind !== "order" || (t.workMode !== "subcontract" && t.workMode !== "purchase")) return null;
  const m = materialLinks(t);
  const by = (list: { key: string; label: string; href: string }[], key: string) => list.find((x) => x.key === key)!;
  const req = t.requirementType ? m.requirements.find((r) => r.key === t.requirementType) ?? null : null;
  return t.workMode === "subcontract"
    ? { title: `Subcontract${t.subcontractType?.name ? ` · ${t.subcontractType.name}` : ""}`, main: by(m.subcontract, "subcontract-receipts"), others: [by(m.subcontract, "subcontract-orders"), ...(req ? [req] : [])] }
    : { title: `Purchase${req ? ` · ${req.label.replace(" Requirements", "")}` : ""}`, main: by(m.purchase, "purchase-receipts"), others: [by(m.purchase, "purchase-orders"), ...(req ? [req] : [])] };
}

/** The main entry screen of a task (double-click): order task → Production Entry (subcontract → Subcontract Receipts,
 *  purchase → Purchase Receipts of its order), line task → Line Daily Production. */
export function mainEntryHref(t: TaskItem, access: TaskCenterAccess, today: string): string | null {
  const docs = documentLinks(t);
  if (docs) return docs.main.href;
  if (t.kind === "line") return access.openLineDaily ? lineDailyHref(t, today) : access.productionEntry ? productionEntryHref(t) : null;
  return access.productionEntry ? productionEntryHref(t) : null;
}

/** The TNA Sheet milestone dialog takes TNA vs Actual's line shape — built from the task (order tasks only). */
function asTrackingLine(t: TaskItem): TnaTrackingLine {
  return {
    id: t.id, tnaLineId: null, itemNo: t.itemNo, previousOrderNo: null, processId: t.processId, processCode: t.processCode, processName: t.processName,
    activityExplanation: t.activity, sampleTypeName: null, resourceCode: null, resourceName: t.assignees.find((a) => a.kind === "resource")?.name ?? null,
    plannedStart: t.plannedStart, plannedEnd: t.plannedEnd, inPlan: true, tnaStart: t.plannedStart, tnaEnd: t.plannedEnd, plannedDuration: 0,
    plannedQty: t.plannedQty, completedQty: t.completedQty ?? 0, unit: t.unit,
    status: t.status === "overdue" ? "delayed" : t.status, due: false, actualStart: t.actualStart, actualEnd: t.actualEnd, actualDuration: null,
    delayDays: t.delayDays, completion: t.progress, onHold: t.onHold, holdReason: t.holdReason,
    source: t.hasProduction ? "production" : t.milestone?.status ? "milestone" : null, hasProduction: t.hasProduction,
    milestone: (t.milestone ?? { status: null, round: null, label: null, submittedAt: null, doneAt: null, remarks: null }) as TnaTrackingLine["milestone"],
  };
}

export function TaskCenterScreen() {
  const [access, setAccess] = useState<TaskCenterAccess | null>(null);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [scope, setScope] = useState<TaskScope>("my");
  const [data, setData] = useState<TaskList | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>("list");
  const [period, setPeriod] = useState<Period>("all");
  const [statuses, setStatuses] = useState<Set<TaskStatus>>(new Set());
  const [dept, setDept] = useState("");
  const [proc, setProc] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [hold, setHold] = useState<TaskItem | null>(null);
  // The task the user clicked stays highlighted (List and Kanban), also across view switches.
  const [selected, setSelected] = useState<string | null>(null);
  const [milestone, setMilestone] = useState<TaskItem | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let live = true;
    taskCenterApi.access().then((a) => { if (live) setAccess(a); }).catch((e) => { if (live) setAccessError(e?.message ?? "Couldn't load your access"); });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (!access?.read) return;
    let live = true;
    setLoading(true); setError(null);
    taskCenterApi.tasks(scope)
      .then((d) => { if (live) setData(d); })
      .catch((e) => { if (live) { setError(e?.message ?? "Couldn't load the tasks"); setData(null); } })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [access?.read, scope, reloadKey]);
  const reload = useCallback(() => setReloadKey((k) => k + 1), []);
  useEffect(() => { setPage(1); }, [scope, statuses, dept, proc, search, period]);

  const today = data?.today ?? iso(new Date());
  const router = useRouter();
  const openEntry = (t: TaskItem) => {
    setSelected(t.key);
    const href = access ? mainEntryHref(t, access, today) : null;
    if (href) navigateOrOpenTab(router, href);
    else toast.info("You don't have the right to enter production for this task");
  };
  // The list of another scope (still loading the new one) is never shown under this scope's title.
  const fresh = data?.scope === scope;
  const tasks = fresh ? data!.tasks : [];
  // Filters except status — so the status counts show what each status would add.
  const base = useMemo(() => {
    const r = periodRange(period, today);
    const q = search.trim().toLowerCase();
    return tasks.filter((t) => (!r || overlaps(t, r))
      && (!dept || (dept === "-" ? !t.department : t.department?.id === dept))
      && (!proc || String(t.processId) === proc)
      && (!q || [t.workOrderNo, t.style.code, t.style.name, t.customer, t.tnaNo, t.processName, t.activity, assigneeLabel(t)].some((v) => v?.toLowerCase().includes(q))));
  }, [tasks, period, today, dept, proc, search]);
  const shown = useMemo(() => (statuses.size ? base.filter((t) => statuses.has(t.status)) : base), [base, statuses]);
  const statusCount = (s: TaskStatus) => base.filter((t) => t.status === s).length;
  const departments = useMemo(() => {
    const m = new Map<string, string>();
    for (const t of tasks) if (t.department) m.set(t.department.id, t.department.name);
    return [...m].sort((a, b) => a[1].localeCompare(b[1]));
  }, [tasks]);
  const processes = useMemo(() => {
    const m = new Map<number, string>();
    for (const t of tasks) m.set(t.processId, t.processName);
    return [...m].sort((a, b) => a[1].localeCompare(b[1]));
  }, [tasks]);
  const pages = Math.max(1, Math.ceil(shown.length / pageSize));
  const pageRows = shown.slice((Math.min(page, pages) - 1) * pageSize, Math.min(page, pages) * pageSize);
  const resetFilters = () => { setStatuses(new Set()); setDept(""); setProc(""); setSearch(""); setPeriod("all"); };

  if (accessError) return <Message icon={AlertTriangle} title="Task Center couldn't open" text={accessError} />;
  if (!access) return <div className="space-y-3 p-6"><Skeleton className="h-16 w-full" /><Skeleton className="h-28 w-full" /><Skeleton className="h-96 w-full" /></div>;
  if (!access.read) return <Message icon={Lock} title="You don't have access to Task Center" text="Ask an administrator to give your role View on Production TNA → Task Center (Users & Access Control)." />;

  const allowed = (s: TaskScope) => s === "my" || access[s];
  const c = data?.counts ?? {};
  const cur = c[scope];
  const scopeLabel = SCOPES.find((s) => s.key === scope)!.label;

  return (
    <div className="space-y-4 p-4 md:p-6" data-task-center>
      {/* Header + scope switch */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-blue-600/10 ring-1 ring-blue-600/15"><ClipboardCheck className="h-6 w-6 text-blue-700 dark:text-blue-300" /></div>
          <div>
            <h1 className="text-xl font-semibold leading-tight">Task Center – TNA</h1>
            <p className="text-xs text-muted-foreground">View and manage tasks assigned to you, your department and company-wide.</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Task scope">
          {SCOPES.map((s) => (
            <Button key={s.key} role="tab" aria-selected={scope === s.key} data-scope={s.key} variant={scope === s.key ? "default" : "outline"}
              disabled={!allowed(s.key)} title={allowed(s.key) ? undefined : `Needs the “${s.key === "department" ? "Department tasks" : "Company tasks"}” right on Task Center`}
              onClick={() => setScope(s.key)} className="min-w-[150px]">
              {allowed(s.key) ? <s.icon className="mr-1.5 h-4 w-4" /> : <Lock className="mr-1.5 h-4 w-4" />}{s.label}
            </Button>
          ))}
        </div>
      </div>

      {!access.employee && (
        <div className="flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200" data-no-employee>
          <UserX className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-medium">Your login isn&apos;t linked to an Employee Card</p>
            <p className="text-xs">My Tasks and Department Tasks follow your Employee Card. Ask an administrator to set <b>Login User</b> on your card in{" "}
              <Link href="/plm/general-definitions/employee-cards" className="underline">PLM → Employee Cards</Link>.</p>
          </div>
        </div>
      )}

      {/* KPI cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5" data-kpis>
        <Kpi icon={User} tone="blue" label="My Tasks" value={c.my?.total} sub={c.my ? `${c.my.inProgress} In Progress` : ""} onClick={() => setScope("my")} active={scope === "my"} />
        <Kpi icon={Users} tone="violet" label="Department Tasks" value={access.department ? c.department?.total : null} sub={access.department ? (c.department ? `${c.department.inProgress} In Progress` : "") : "No access"} onClick={access.department ? () => setScope("department") : undefined} active={scope === "department"} />
        <Kpi icon={Building2} tone="sky" label="Company Tasks" value={access.company ? c.company?.total : null} sub={access.company ? (c.company ? `${c.company.inProgress} In Progress` : "") : "No access"} onClick={access.company ? () => setScope("company") : undefined} active={scope === "company"} />
        <Kpi icon={CheckCircle2} tone="green" label="Completed (Today)" value={cur?.completedToday} sub={cur ? `${cur.completed} completed in ${scopeLabel}` : ""} />
        <Kpi icon={Clock3} tone="red" label="Overdue" value={cur?.overdue} sub={cur ? `in ${scopeLabel}` : ""} onClick={() => setStatuses(new Set(["overdue"]))} />
      </div>

      {/* View switch + period */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card p-1.5">
        <div className="flex flex-wrap gap-1" role="tablist" aria-label="View">
          {VIEWS.map((v) => (
            <button key={v.key} type="button" role="tab" aria-selected={view === v.key} data-view={v.key} onClick={() => setView(v.key)}
              className={cn("inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium", view === v.key ? "bg-blue-600 text-white" : "text-foreground hover:bg-muted")}>
              <v.icon className="h-4 w-4" />{v.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="icon" onClick={reload} disabled={loading} aria-label="Refresh"><RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} /></Button>
          <label className="relative">
            <CalendarDays className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <select className="h-9 rounded-md border bg-background pl-8 pr-2 text-sm" value={period} onChange={(e) => setPeriod(e.target.value as Period)} aria-label="Period">
              {PERIODS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
            </select>
          </label>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[250px_1fr]">
        {/* Filters */}
        <aside className="space-y-4 rounded-xl border bg-card p-4 text-sm" data-filters>
          <div className="flex items-center justify-between"><h2 className="font-semibold">Filters</h2><button type="button" className="text-xs font-medium text-blue-700 hover:underline dark:text-blue-300" onClick={resetFilters}>Reset</button></div>
          <fieldset className="space-y-1.5">
            <legend className="mb-1 text-xs font-semibold text-muted-foreground">Scope</legend>
            {SCOPES.map((s) => (
              <label key={s.key} className={cn("flex items-center gap-2", !allowed(s.key) && "opacity-50")}>
                <input type="radio" name="tc-scope" checked={scope === s.key} disabled={!allowed(s.key)} onChange={() => setScope(s.key)} />
                {s.label.replace(" Tasks", "")}{c[s.key] ? ` (${c[s.key]!.total})` : ""}
              </label>
            ))}
          </fieldset>
          <fieldset className="space-y-1.5 border-t pt-3">
            <legend className="mb-1 text-xs font-semibold text-muted-foreground">Status</legend>
            {STATUS_ORDER.map((s) => (
              <label key={s} className="flex items-center gap-2" data-status-filter={s}>
                <input type="checkbox" checked={statuses.has(s)} onChange={(e) => setStatuses((p) => { const n = new Set(p); if (e.target.checked) n.add(s); else n.delete(s); return n; })} />
                {STATUS_LABEL[s]} ({statusCount(s)})
              </label>
            ))}
          </fieldset>
          <label className="block space-y-1 border-t pt-3">
            <span className="text-xs font-semibold text-muted-foreground">Department</span>
            <select className="h-9 w-full rounded-md border bg-background px-2" value={dept} onChange={(e) => setDept(e.target.value)} aria-label="Department filter">
              <option value="">All Departments</option>
              {departments.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              <option value="-">No department</option>
            </select>
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-semibold text-muted-foreground">Process</span>
            <select className="h-9 w-full rounded-md border bg-background px-2" value={proc} onChange={(e) => setProc(e.target.value)} aria-label="Process filter">
              <option value="">All Processes</option>
              {processes.map(([id, name]) => <option key={id} value={String(id)}>{name}</option>)}
            </select>
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-semibold text-muted-foreground">Order / Style</span>
            <span className="relative block">
              <Input className="h-9 pr-8" placeholder="Search Order or Style…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search Order or Style" />
              <Search className="pointer-events-none absolute right-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            </span>
          </label>
        </aside>

        {/* Tasks */}
        <section className="min-w-0 rounded-xl border bg-card" data-tasks>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
            <h2 className="text-base font-semibold" data-tasks-title>Tasks ({fresh ? shown.length : "…"}) – {scopeLabel}</h2>
            {data?.truncated && <span className="text-xs text-amber-700">Only the latest orders are included — narrow the filters.</span>}
          </div>
          {error ? (
            <div className="m-4 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive" role="alert">{error}</div>
          ) : (loading && !fresh) || !fresh ? (
            <div className="space-y-2 p-4">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
          ) : !shown.length ? (
            <div className="p-10 text-center text-sm text-muted-foreground" data-empty>
              {tasks.length ? "No task matches the filters." : scope === "my" && !access.employee ? "Link your login to an Employee Card to see your tasks." : `No tasks in ${scopeLabel}.`}
            </div>
          ) : view === "list" ? (
            <ListView rows={pageRows} offset={(Math.min(page, pages) - 1) * pageSize} selected={selected} onSelect={setSelected} onOpen={openEntry} today={today} access={access} onHold={setHold} onMilestone={setMilestone} onRelease={(t) => void release(t, reload)} />
          ) : view === "kanban" ? (
            <KanbanView rows={shown} selected={selected} onSelect={setSelected} onOpen={openEntry} />
          ) : view === "timeline" ? (
            <TimelineView rows={pageRows} today={today} />
          ) : (
            <CalendarView rows={shown} today={today} />
          )}
          {!!shown.length && (view === "list" || view === "timeline") && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-sm">
              <span className="text-muted-foreground" data-showing>Showing {(Math.min(page, pages) - 1) * pageSize + 1} – {Math.min(Math.min(page, pages) * pageSize, shown.length)} of {shown.length} tasks</span>
              <Pager page={Math.min(page, pages)} pages={pages} onPage={setPage} />
              <label className="flex items-center gap-2 text-muted-foreground">Rows per page
                <select className="h-8 rounded-md border bg-background px-2 text-foreground" value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }} aria-label="Rows per page">
                  {[10, 25, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
            </div>
          )}
        </section>
      </div>

      <HoldDialog task={hold} onClose={() => setHold(null)} onSaved={() => { setHold(null); reload(); }} />
      {milestone && (
        <MilestoneDialog key={milestone.key} order={{ workOrderNo: milestone.workOrderNo, tnaNo: milestone.tnaNo ?? "", customer: milestone.customer } as TnaTrackingOrder}
          line={asTrackingLine(milestone)} today={today} canUpdate={access.holdAndMilestone} onClose={() => setMilestone(null)} onSaved={() => { setMilestone(null); reload(); }} />
      )}
    </div>
  );
}

async function release(t: TaskItem, done: () => void) {
  try {
    await productionTnaApi.hold(t.id, { onHold: false });
    toast.success(`${t.processName} released`);
    done();
  } catch (e: any) { toast.error(e?.message ?? "Couldn't release the process"); }
}

function Message({ icon: Icon, title, text }: { icon: typeof Lock; title: string; text: string }) {
  return (
    <div className="m-6 flex flex-col items-center justify-center gap-2 rounded-xl border bg-card p-10 text-center" role="alert" data-task-center-message>
      <Icon className="h-6 w-6 text-muted-foreground" />
      <p className="text-sm font-medium">{title}</p>
      <p className="max-w-md text-xs text-muted-foreground">{text}</p>
    </div>
  );
}

const KPI_TONE: Record<string, string> = {
  blue: "bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300", violet: "bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300",
  sky: "bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300", green: "bg-green-100 text-green-700 dark:bg-green-950 dark:text-green-300",
  red: "bg-red-100 text-red-600 dark:bg-red-950 dark:text-red-300",
};
function Kpi({ icon: Icon, tone, label, value, sub, onClick, active }: { icon: typeof User; tone: string; label: string; value: number | null | undefined; sub: string; onClick?: () => void; active?: boolean }) {
  const body = (
    <>
      <div className={cn("flex h-12 w-12 shrink-0 items-center justify-center rounded-xl", KPI_TONE[tone])}><Icon className="h-6 w-6" /></div>
      <div className="min-w-0 text-left">
        <p className="truncate text-sm font-medium">{label}</p>
        <p className="text-2xl font-bold tabular-nums">{value == null ? "—" : value}</p>
        <p className="truncate text-xs text-muted-foreground">{sub}</p>
      </div>
    </>
  );
  const cls = cn("flex items-center gap-3 rounded-xl border bg-card p-4", active && "ring-2 ring-blue-600/40");
  return onClick
    ? <button type="button" className={cn(cls, "hover:bg-muted/40")} onClick={onClick} data-kpi={label}>{body}</button>
    : <div className={cls} data-kpi={label}>{body}</div>;
}

function StatusBadge({ s }: { s: TaskStatus }) {
  return <span className={cn("inline-flex whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-semibold", STATUS_TONE[s].badge)} data-status={s}>{STATUS_LABEL[s]}</span>;
}

function Progress({ t }: { t: TaskItem }) {
  const pct = t.progress;
  return (
    <div className="flex items-center gap-2" title={t.plannedQty != null ? `${t.completedQty ?? 0} of ${t.plannedQty}${t.unit ? ` ${t.unit}` : ""}` : undefined}>
      <div className="h-2 w-24 overflow-hidden rounded-full bg-muted"><div className={cn("h-full rounded-full", STATUS_TONE[t.status].bar)} style={{ width: `${pct ?? 0}%` }} /></div>
      <span className="w-10 text-right text-xs tabular-nums">{pct == null ? "—" : `${pct}%`}</span>
    </div>
  );
}

const sectionLabel = "px-2 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground";
function LockedItem({ icon: Icon, label }: { icon: typeof Lock; label: string }) {
  return (
    <DropdownMenuItem disabled className="justify-between" title="You don't have the right to use this screen">
      <span className="flex items-center gap-2"><Icon className="h-4 w-4" />{label}</span>
      <span className="flex items-center gap-1 text-[10px]"><Lock className="h-3 w-3" />No access</span>
    </DropdownMenuItem>
  );
}

function LinkSub({ icon: Icon, label, items, hint }: { icon: typeof Lock; label: string; items: { key: string; label: string; href: string }[]; hint?: string }) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger data-sub={label}><Icon className="mr-2 h-4 w-4" />{label}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-56">
        {items.map((i) => (
          <DropdownMenuItem key={i.key} asChild>
            <Link href={i.href} data-action={i.key}><PackageCheck className="mr-2 h-4 w-4 opacity-60" />{i.label}{hint && <span className="ml-auto text-[10px] text-muted-foreground">{hint}</span>}</Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

function TaskActions({ t, access, today, onHold, onMilestone, onRelease }: {
  t: TaskItem; access: TaskCenterAccess; today: string; onHold: (t: TaskItem) => void; onMilestone: (t: TaskItem) => void; onRelease: (t: TaskItem) => void;
}) {
  const isOrder = t.kind === "order";
  const canUpdateTask = isOrder; // milestone / hold belong to the Order TNA process (Production TNA routes)
  const docs = documentLinks(t);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="icon" className="h-8 w-8" aria-label={`Actions for ${t.workOrderNo ?? ""} ${t.processName}`} onDoubleClick={(e) => e.stopPropagation()}><MoreHorizontal className="h-4 w-4" /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64" data-task-menu>
        <div className="px-2 py-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-xs font-semibold">{t.workOrderNo} · {t.processName}</span>
            <StatusBadge s={t.status} />
          </div>
          <p className="mt-0.5 text-[11px] tabular-nums text-muted-foreground">
            Plan {fmtQty(t.plannedQty)} · Actual {fmtQty(t.completedQty ?? (t.plannedQty != null ? 0 : null))}{t.unit ? ` ${t.unit}` : ""}
            {t.line ? ` · ${t.line.code ?? t.line.name ?? "Line"}` : ""}
          </p>
        </div>
        <DropdownMenuSeparator />

        {docs ? (
          <DropdownMenuGroup data-work-mode={t.workMode}>
            <DropdownMenuLabel className={sectionLabel}>{docs.title}</DropdownMenuLabel>
            <DropdownMenuItem asChild className="bg-blue-50 font-medium text-blue-700 focus:bg-blue-100 dark:bg-blue-950/50 dark:text-blue-300">
              <Link href={docs.main.href} data-action={docs.main.key}><PlusCircle className="mr-2 h-4 w-4" />{docs.main.label}</Link>
            </DropdownMenuItem>
            {docs.others.map((i) => (
              <DropdownMenuItem key={i.key} asChild>
                <Link href={i.href} data-action={i.key}><PackageCheck className="mr-2 h-4 w-4 opacity-60" />{i.label}</Link>
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        ) : (<>
        <DropdownMenuGroup>
          <DropdownMenuLabel className={sectionLabel}>Enter production</DropdownMenuLabel>
          {access.productionEntry
            ? <DropdownMenuItem asChild className={cn(isOrder && "bg-blue-50 font-medium text-blue-700 focus:bg-blue-100 dark:bg-blue-950/50 dark:text-blue-300")}>
                <Link href={productionEntryHref(t)} data-action="production-entry"><PlusCircle className="mr-2 h-4 w-4" />Production Entry</Link>
              </DropdownMenuItem>
            : <LockedItem icon={PlusCircle} label="Production Entry" />}
          {!isOrder && (access.openLineDaily
            ? <DropdownMenuItem asChild className="bg-blue-50 font-medium text-blue-700 focus:bg-blue-100 dark:bg-blue-950/50 dark:text-blue-300">
                <Link href={lineDailyHref(t, today)} data-action="line-daily"><CalendarCheck className="mr-2 h-4 w-4" />Line Daily Production</Link>
              </DropdownMenuItem>
            : <LockedItem icon={CalendarCheck} label="Line Daily Production" />)}
        </DropdownMenuGroup>

        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel className={sectionLabel}>Materials &amp; subcontract</DropdownMenuLabel>
          <LinkSub icon={Boxes} label="Requirements" items={materialLinks(t).requirements} />
          <LinkSub icon={Factory} label="Subcontract" items={materialLinks(t).subcontract} hint="this order" />
          <LinkSub icon={ShoppingCart} label="Purchase" items={materialLinks(t).purchase} hint="this order" />
        </DropdownMenuGroup>
        </>)}

        {canUpdateTask && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel className={sectionLabel}>Update task</DropdownMenuLabel>
              {/* A subcontract / purchase task's status comes from its receipts, so it has no milestone to record. */}
              {!docs && <DropdownMenuItem onSelect={() => onMilestone(t)} data-action="milestone">
                <Flag className="mr-2 h-4 w-4" />{t.hasProduction ? "View production figures" : access.holdAndMilestone ? "Record milestone" : "View milestone"}
              </DropdownMenuItem>}
              {access.holdAndMilestone && t.status !== "completed" && (t.onHold
                ? <DropdownMenuItem onSelect={() => onRelease(t)} data-action="release"><PlayCircle className="mr-2 h-4 w-4" />Release</DropdownMenuItem>
                : <DropdownMenuItem onSelect={() => onHold(t)} data-action="hold"><PauseCircle className="mr-2 h-4 w-4" />Put on hold</DropdownMenuItem>)}
            </DropdownMenuGroup>
          </>
        )}

        {((access.openTna && t.tnaId != null) || access.openLineDaily) && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel className={sectionLabel}>Open</DropdownMenuLabel>
              {access.openTna && t.tnaId != null && <DropdownMenuItem asChild><Link href={`/production-tracking/tna?id=${t.tnaId}`} data-action="open-tna"><ClipboardList className="mr-2 h-4 w-4" />Production TNA (this order)</Link></DropdownMenuItem>}
              {access.openLineDaily && <DropdownMenuItem asChild><Link href={`/production-tracking/line-tna?wo=${t.workOrderId}`} data-action="open-line-tna"><Waypoints className="mr-2 h-4 w-4" />Line-wise TNA (this order)</Link></DropdownMenuItem>}
            </DropdownMenuGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ListView({ rows, offset, selected, onSelect, onOpen, today, access, onHold, onMilestone, onRelease }: {
  rows: TaskItem[]; offset: number; selected: string | null; onSelect: (key: string) => void; onOpen: (t: TaskItem) => void; today: string; access: TaskCenterAccess; onHold: (t: TaskItem) => void; onMilestone: (t: TaskItem) => void; onRelease: (t: TaskItem) => void;
}) {
  const th = "whitespace-nowrap px-3 py-2.5 text-left text-xs font-semibold";
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[1140px] text-sm" data-task-table>
        <thead className="border-b bg-muted/30">
          <tr>
            <th className={cn(th, "w-10 text-center")}>#</th><th className={th}>Order / Style</th><th className={th}>Process / Activity</th><th className={th}>Department</th>
            <th className={th}>Resource / Assignee</th><th className={th}>Planned</th><th className={cn(th, "text-right")}>Planned Qty</th><th className={cn(th, "text-right")}>Actual Qty</th><th className={th}>Progress</th><th className={th}>Status</th><th className={cn(th, "text-center")}>Actions</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t, i) => (
            <tr key={t.key} onClick={() => onSelect(t.key)} onDoubleClick={() => onOpen(t)} aria-selected={selected === t.key}
              title="Double-click to open its entry screen"
              className={cn("cursor-pointer border-b transition-colors last:border-0",
                selected === t.key ? "bg-blue-50 hover:bg-blue-100/70 dark:bg-blue-950/50 dark:hover:bg-blue-950/70" : "hover:bg-muted/60")}
              data-task={t.key} data-selected={selected === t.key || undefined}>
              <td className={cn("px-3 py-2.5 text-center tabular-nums", selected === t.key && "shadow-[inset_3px_0_0_0_rgb(37,99,235)]")}>{offset + i + 1}</td>
              <td className="px-3 py-2.5">
                <div className="flex items-stretch gap-2.5">
                  <span className={cn("w-1 shrink-0 rounded-full", orderColor(t.workOrderId))} />
                  <div className="min-w-0">
                    <p className="font-semibold text-blue-700 dark:text-blue-300">{t.workOrderNo}</p>
                    <p className="truncate text-xs text-muted-foreground">{orderStyle(t) || "—"}</p>
                  </div>
                </div>
              </td>
              <td className="px-3 py-2.5">
                <p className="font-medium">{t.processName}</p>
                <p className="text-xs text-muted-foreground">{t.activity && t.activity !== t.processName ? t.activity : t.kind === "line" ? "Line-wise process" : "Order TNA process"}</p>
                {t.onHold && t.holdReason && <p className="text-[11px] text-amber-700">On hold: {t.holdReason}</p>}
              </td>
              <td className="px-3 py-2.5" data-department>
                {t.department?.name
                  ? <span className="block max-w-[160px] truncate" title={t.department.name}>{t.department.name}</span>
                  : <span className="text-muted-foreground">—</span>}
              </td>
              <td className="px-3 py-2.5">
                <div className="flex items-center gap-2">
                  {t.kind === "line" ? <Users className="h-4 w-4 shrink-0 text-muted-foreground" /> : <User className="h-4 w-4 shrink-0 text-muted-foreground" />}
                  <span className="max-w-[200px] truncate" title={assigneeLabel(t)}>{assigneeLabel(t)}</span>
                  {t.mine && <span className="rounded bg-blue-50 px-1.5 text-[10px] font-semibold text-blue-700 dark:bg-blue-950 dark:text-blue-300" data-mine>You</span>}
                </div>
              </td>
              <td className="whitespace-nowrap px-3 py-2.5 tabular-nums" title={`${fmtDate(t.plannedStart)} → ${fmtDate(t.plannedEnd)}`}>
                {shortDate(t.plannedStart)} – {shortDate(t.plannedEnd)}
                {t.status === "overdue" && t.delayDays > 0 && <p className="text-[11px] text-red-600">{t.delayDays} day{t.delayDays === 1 ? "" : "s"} late</p>}
              </td>
              <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums" data-planned-qty>{fmtQty(t.plannedQty)}{t.plannedQty != null && t.unit ? <span className="text-xs text-muted-foreground"> {t.unit}</span> : null}</td>
              <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums" data-actual-qty>{fmtQty(t.completedQty ?? (t.plannedQty != null ? 0 : null))}{t.plannedQty != null && t.unit ? <span className="text-xs text-muted-foreground"> {t.unit}</span> : null}</td>
              <td className="px-3 py-2.5"><Progress t={t} /></td>
              <td className="px-3 py-2.5"><StatusBadge s={t.status} /></td>
              <td className="px-3 py-2.5 text-center"><TaskActions t={t} access={access} today={today} onHold={onHold} onMilestone={onMilestone} onRelease={onRelease} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function KanbanView({ rows, selected, onSelect, onOpen }: { rows: TaskItem[]; selected: string | null; onSelect: (key: string) => void; onOpen: (t: TaskItem) => void }) {
  return (
    <div className="grid gap-3 overflow-x-auto p-3 md:grid-cols-5" data-kanban>
      {STATUS_ORDER.map((s) => {
        const col = rows.filter((t) => t.status === s);
        return (
          <div key={s} className="min-w-[200px] rounded-lg bg-muted/40 p-2" data-kanban-column={s}>
            <div className="mb-2 flex items-center justify-between px-1">
              <span className="flex items-center gap-1.5 text-sm font-semibold"><span className={cn("h-2 w-2 rounded-full", STATUS_TONE[s].dot)} />{STATUS_LABEL[s]}</span>
              <span className="text-xs text-muted-foreground">{col.length}</span>
            </div>
            <div className="space-y-2">
              {col.slice(0, 50).map((t) => (
                <div key={t.key} onClick={() => onSelect(t.key)} onDoubleClick={() => onOpen(t)} aria-selected={selected === t.key} title="Double-click to open its entry screen"
                  className={cn("cursor-pointer rounded-md border bg-card p-2.5 text-xs shadow-sm transition-colors hover:border-blue-300",
                    selected === t.key && "border-blue-600 bg-blue-50 ring-2 ring-blue-600/30 dark:bg-blue-950/50")}
                  data-kanban-card={t.key} data-selected={selected === t.key || undefined}>
                  <div className="flex items-center gap-1.5"><span className={cn("h-3 w-1 rounded-full", orderColor(t.workOrderId))} /><span className="font-semibold text-blue-700 dark:text-blue-300">{t.workOrderNo}</span></div>
                  <p className="mt-1 text-sm font-medium">{t.processName}</p>
                  <p className="truncate text-muted-foreground">{assigneeLabel(t)}</p>
                  <div className="mt-1.5 flex items-center justify-between gap-2">
                    <span className="tabular-nums text-muted-foreground">{shortDate(t.plannedStart)} – {shortDate(t.plannedEnd)}</span>
                    <span className="tabular-nums">{t.progress == null ? "" : `${t.progress}%`}</span>
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-2 tabular-nums" data-kanban-qty>
                    <span><span className="text-muted-foreground">Plan </span>{fmtQty(t.plannedQty)}</span>
                    <span><span className="text-muted-foreground">Actual </span>{fmtQty(t.completedQty ?? (t.plannedQty != null ? 0 : null))}{t.unit ? <span className="text-muted-foreground"> {t.unit}</span> : null}</span>
                  </div>
                </div>
              ))}
              {col.length > 50 && <p className="px-1 text-xs text-muted-foreground">+{col.length - 50} more — use the filters</p>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function TimelineView({ rows, today }: { rows: TaskItem[]; today: string }) {
  const dated = rows.filter((t) => t.plannedStart && t.plannedEnd);
  if (!dated.length) return <p className="p-6 text-center text-sm text-muted-foreground">These tasks have no planned dates.</p>;
  let from = dated.reduce((m, t) => (t.plannedStart! < m ? t.plannedStart! : m), dated[0].plannedStart!);
  let to = dated.reduce((m, t) => (t.plannedEnd! > m ? t.plannedEnd! : m), dated[0].plannedEnd!);
  if (today < from) from = today; if (today > to && dayDiff(to, today) < 14) to = today;
  const span = Math.min(dayDiff(from, to) + 1, 120);
  const days = Array.from({ length: span }, (_, i) => addDays(from, i));
  const W = 28;
  return (
    <div className="overflow-x-auto" data-timeline>
      <div style={{ minWidth: 260 + span * W }}>
        <div className="flex border-b bg-muted/30 text-[10px]">
          <div className="w-[260px] shrink-0 px-3 py-2 text-xs font-semibold">Task</div>
          {days.map((d) => <div key={d} style={{ width: W }} className={cn("shrink-0 py-2 text-center", d === today && "bg-blue-100 font-bold text-blue-700 dark:bg-blue-950 dark:text-blue-300")}>{parse(d).getDate()}</div>)}
        </div>
        {dated.map((t) => {
          const s = Math.max(0, dayDiff(from, t.plannedStart!));
          const len = Math.max(1, Math.min(span - s, dayDiff(t.plannedStart!, t.plannedEnd!) + 1));
          return (
            <div key={t.key} className="relative flex items-center border-b last:border-0" data-timeline-row={t.key}>
              <div className="w-[260px] shrink-0 truncate px-3 py-2 text-xs"><b>{t.workOrderNo}</b> · {t.processName}{t.line ? ` · ${t.line.name ?? t.line.code}` : ""}</div>
              <div className="relative h-8" style={{ width: span * W }}>
                {days.indexOf(today) >= 0 && <div className="absolute inset-y-0 w-px bg-blue-500" style={{ left: days.indexOf(today) * W + W / 2 }} />}
                <div className={cn("absolute top-1.5 h-5 overflow-hidden rounded", STATUS_TONE[t.status].bar, "opacity-90")} style={{ left: s * W + 2, width: len * W - 4 }}
                  title={`${t.processName}: ${fmtDate(t.plannedStart)} → ${fmtDate(t.plannedEnd)} · ${STATUS_LABEL[t.status]}`}>
                  {t.progress != null && <div className="h-full bg-black/20" style={{ width: `${t.progress}%` }} />}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <p className="border-t px-3 py-2 text-[11px] text-muted-foreground">Bars = planned window, coloured by status; the darker part is the progress. Blue line = today.</p>
    </div>
  );
}

function CalendarView({ rows, today }: { rows: TaskItem[]; today: string }) {
  const [month, setMonth] = useState(today.slice(0, 7));
  const first = parse(`${month}-01`);
  const lead = (first.getDay() + 6) % 7;
  const daysIn = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const cells = Array.from({ length: Math.ceil((lead + daysIn) / 7) * 7 }, (_, i) => (i < lead || i >= lead + daysIn ? null : iso(new Date(first.getFullYear(), first.getMonth(), i - lead + 1))));
  const due = new Map<string, TaskItem[]>();
  for (const t of rows) if (t.plannedEnd?.startsWith(month)) due.set(t.plannedEnd, [...(due.get(t.plannedEnd) ?? []), t]);
  const shift = (n: number) => { const d = new Date(first.getFullYear(), first.getMonth() + n, 1); setMonth(iso(d).slice(0, 7)); };
  return (
    <div className="p-3" data-calendar>
      <div className="mb-2 flex items-center justify-between">
        <Button variant="ghost" size="icon" onClick={() => shift(-1)} aria-label="Previous month"><ChevronLeft className="h-4 w-4" /></Button>
        <span className="text-sm font-semibold" data-calendar-month>{first.toLocaleString("en-GB", { month: "long", year: "numeric" })}</span>
        <Button variant="ghost" size="icon" onClick={() => shift(1)} aria-label="Next month"><ChevronRight className="h-4 w-4" /></Button>
      </div>
      <div className="grid grid-cols-7 gap-px overflow-hidden rounded-lg border bg-border text-xs">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div key={d} className="bg-muted/40 py-1.5 text-center font-semibold">{d}</div>)}
        {cells.map((d, i) => {
          const list = d ? due.get(d) ?? [] : [];
          return (
            <div key={i} className={cn("min-h-[92px] bg-card p-1", !d && "bg-muted/20")} data-calendar-day={d ?? undefined}>
              {d && <div className={cn("mb-1 text-right text-[11px]", d === today && "font-bold text-blue-700")}>{parse(d).getDate()}</div>}
              {list.slice(0, 3).map((t) => (
                <div key={t.key} className={cn("mb-0.5 truncate rounded px-1 py-0.5 text-[10px] text-white", STATUS_TONE[t.status].bar)} title={`${t.workOrderNo} · ${t.processName} · ${STATUS_LABEL[t.status]}`}>
                  {t.workOrderNo} · {t.processName}
                </div>
              ))}
              {list.length > 3 && <div className="text-[10px] text-muted-foreground">+{list.length - 3} more</div>}
            </div>
          );
        })}
      </div>
      <p className="mt-2 text-[11px] text-muted-foreground">Each task is shown on its planned finish date.</p>
    </div>
  );
}

function Pager({ page, pages, onPage }: { page: number; pages: number; onPage: (p: number) => void }) {
  const near = [...new Set([1, page - 1, page, page + 1, pages])].filter((p) => p >= 1 && p <= pages).sort((a, b) => a - b);
  return (
    <div className="flex items-center gap-1" data-pager>
      <Button variant="ghost" size="icon" className="h-8 w-8" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page"><ChevronLeft className="h-4 w-4" /></Button>
      {near.map((p, i) => (
        <span key={p} className="flex items-center">
          {i > 0 && p - near[i - 1] > 1 && <span className="px-1 text-muted-foreground">…</span>}
          <Button variant={p === page ? "default" : "ghost"} size="sm" className="h-8 min-w-8" onClick={() => onPage(p)} aria-current={p === page ? "page" : undefined}>{p}</Button>
        </span>
      ))}
      <Button variant="ghost" size="icon" className="h-8 w-8" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page"><ChevronRight className="h-4 w-4" /></Button>
    </div>
  );
}

function HoldDialog({ task, onClose, onSaved }: { task: TaskItem | null; onClose: () => void; onSaved: () => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { setReason(""); }, [task?.key]);
  const save = async () => {
    if (!task) return;
    setBusy(true);
    try {
      await productionTnaApi.hold(task.id, { onHold: true, reason: reason.trim() });
      toast.success(`${task.processName} put on hold`);
      onSaved();
    } catch (e: any) { toast.error(e?.message ?? "Couldn't put the process on hold"); } finally { setBusy(false); }
  };
  return (
    <Dialog open={!!task} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-md" data-hold-dialog>
        <DialogHeader>
          <DialogTitle>Put {task?.processName} on hold</DialogTitle>
          <DialogDescription>{task?.workOrderNo} — it shows On Hold here and in TNA vs Actual until released. Production entries are not affected.</DialogDescription>
        </DialogHeader>
        <Textarea autoFocus placeholder="Reason (required)" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} aria-label="Reason" />
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={() => void save()} disabled={busy || !reason.trim()}>{busy && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}Put on hold</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
