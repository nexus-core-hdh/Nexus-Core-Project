"use client";

// Administration → Users & Access Control: the ERP-wide screen access matrix (user decisions 2026-12-28).
//   Roles & Permissions  roles list · the role's Module → Sub-module → Screen matrix · role information + quick actions.
//                        A module / sub-module is a gate (closed = nothing under it); an open gate does NOT open its
//                        screens — each screen's actions are ticked on their own (other actions need View).
//   Users                roles per user, then the user's own matrix: each box shows what the roles give; a click grants or
//                        denies that one action for this user only (deny wins). One Save for roles + exceptions.
//   Approval Matrix      per approval screen: required, self-approval, amount bands → levels → approver roles.
//   Access Audit Log     every role / matrix / user-access change made here (audit log, screen /administration/users-roles).
// The catalog is the live menu this browser builds (the same merged tree the sidebar shows), synced to the server
// each time the screen opens. Backend: modules/access, common/security/screen-access.ts.
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  BarChart3, Check, GitBranch, CheckCircle2, ChevronDown, ChevronRight, Copy, Crown, Download, Eye, History, Info, KeyRound, LayoutGrid, Loader2,
  Monitor, Pencil, Plus, PlusCircle, Printer, RotateCcw, Save, Search, ShieldCheck, Sparkles, Trash2, UserCog, Users, Layers, X, XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useScreenIndexStore } from "@/lib/store/screen-index-store";
import type { NavGroup, NavItem } from "@/components/layout/sidebar/nav-main";
import { accessApi, auditApi, type AccessNode, type AccessOverride, type AccessRole, type AuditLogRow } from "@/lib/nexuscore-api";
import { screenKey, useAccessStore } from "@/lib/access/access";
import { cn } from "@/lib/utils";
import { ApprovalMatrixTab } from "@/components/access/approval-matrix-tab";

const STD = ["view", "create", "edit", "delete", "approve", "unapprove", "print", "export"] as const;
const GATE = "access";
const ACTION_ICON: Record<string, typeof Eye> = { view: Eye, create: PlusCircle, edit: Pencil, delete: Trash2, approve: CheckCircle2, unapprove: XCircle, print: Printer, export: Download };
const AUDIT_SCREEN = "/administration/users-roles";

export interface TreeNode { key: string; kind: "module" | "submodule" | "screen"; parentKey: string | null; title: string; href: string | null; sortOrder: number }

/**
 * The live menu → Module (sidebar group) → Sub-module (a top item with children) → Screen (anything with a link).
 * Deeper levels are flattened into their sub-module; the same link listed twice keeps its first place.
 */
export function buildCatalog(groups: NavGroup[]): TreeNode[] {
  const out: TreeNode[] = [];
  const seen = new Set<string>();
  const push = (n: Omit<TreeNode, "sortOrder">) => { if (seen.has(n.key)) return; seen.add(n.key); out.push({ ...n, sortOrder: out.length }); };
  const screensOf = (items: NavItem[], parentKey: string) => {
    for (const it of items) {
      // A heading that links to "/" (Authentication, Error Pages …) is not a screen: its key would be empty.
      const routed = !!it.href && it.href !== "#" && !it.href.startsWith("http") && !!it.href.split(/[?#]/)[0].replace(/\/+$/, "");
      const key = routed ? screenKey(it.href!) : "";
      if (key) push({ key, kind: "screen", parentKey, title: it.title?.trim() || it.href!, href: it.href! });
      if (it.items?.length) screensOf(it.items, parentKey);
    }
  };
  for (const g of groups) {
    if (!g.title?.trim()) continue;
    const mod = `mod:${g.title}`;
    push({ key: mod, kind: "module", parentKey: null, title: g.title, href: null });
    for (const it of g.items) {
      if (it.items?.length && it.title?.trim()) {
        const sub = `sub:${g.title}/${it.title}`;
        push({ key: sub, kind: "submodule", parentKey: mod, title: it.title, href: null });
        screensOf([{ ...it, items: undefined }, ...it.items], sub);
      } else screensOf([it], mod);
    }
  }
  // A gate with nothing under it is dropped.
  const hasChild = new Set(out.map((n) => n.parentKey));
  return out.filter((n) => n.kind === "screen" || hasChild.has(n.key));
}

type Grants = Record<string, string[]>;
const norm = (g: Grants) => JSON.stringify(Object.keys(g).filter((k) => g[k]?.length).sort().map((k) => [k, [...g[k]].sort()]));

const th = "sticky top-0 z-10 border-b bg-muted/80 px-2 py-2 text-[11px] font-semibold uppercase tracking-wide text-foreground/80 backdrop-blur";
const card = "rounded-xl border bg-card shadow-xs";

function RoleKind({ r }: { r: Pick<AccessRole, "isSystem" | "managed"> }) {
  if (r.isSystem) return <span className="rounded-full bg-violet-100 px-2 py-0.5 text-[11px] font-medium text-violet-700 dark:bg-violet-950 dark:text-violet-300">System · full access</span>;
  if (r.managed) return <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">Screen matrix</span>;
  return <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:bg-amber-950 dark:text-amber-300" title="Not managed by the matrix yet: keeps its old permissions and the full menu">Legacy</span>;
}

function Stat({ icon: Icon, value, label, tone }: { icon: typeof Eye; value: number | string; label: string; tone: string }) {
  return (
    <div className={cn(card, "flex items-center gap-3 px-4 py-3")} data-stat={label}>
      <div className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-lg", tone)}><Icon className="h-5 w-5" /></div>
      <div className="min-w-0">
        <div className="text-xl font-semibold leading-tight tabular-nums">{value}</div>
        <div className="truncate text-xs text-muted-foreground">{label}</div>
      </div>
    </div>
  );
}

type MainTab = "roles" | "users" | "approvals" | "audit";

export function UsersRolesScreen() {
  const loadRaw = useScreenIndexStore((s) => s.loadRaw);
  const rawGroups = useScreenIndexStore((s) => s.rawGroups);
  const rawLoaded = useScreenIndexStore((s) => s.rawLoaded);
  const [tree, setTree] = useState<TreeNode[]>([]);
  const [server, setServer] = useState<Map<string, AccessNode>>(new Map());
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [canManage, setCanManage] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [roles, setRoles] = useState<AccessRole[]>([]);
  const [users, setUsers] = useState<any[] | null>(null);
  const [tab, setTab] = useState<MainTab>("roles");
  const [roleId, setRoleId] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);

  useEffect(() => { void loadRaw(); }, [loadRaw]);

  // Sync the catalog from the live menu (needs roles:manage; with roles:read only the stored catalog is shown).
  useEffect(() => {
    if (!rawLoaded) return;
    const nodes = buildCatalog(rawGroups);
    setTree(nodes);
    let live = true;
    (async () => {
      try {
        const r = await accessApi.syncCatalog(nodes).then((x) => { setCanManage(true); return x; })
          .catch(async (e: any) => { if (e?.status === 403) return accessApi.catalog(); throw e; });
        if (!live) return;
        setServer(new Map(r.nodes.map((n) => [n.key, n])));
        setLabels(r.labels);
        setRoles(await accessApi.roles());
      } catch (e: any) {
        if (live) setError(e?.status === 403 ? "You need the roles: read permission to open Users & Roles." : e?.message ?? "Couldn't load Users & Roles");
      }
    })();
    return () => { live = false; };
  }, [rawLoaded, rawGroups]);

  const reloadRoles = useCallback(async () => setRoles(await accessApi.roles()), []);
  const reloadUsers = useCallback(async () => setUsers(await accessApi.users()), []);
  useEffect(() => { if (server.size) void reloadUsers().catch((e: any) => toast.error(e?.message ?? "Couldn't load the users")); }, [server.size, reloadUsers]);
  useEffect(() => { if (!roleId && roles.length) setRoleId((roles.find((r) => !r.isSystem) ?? roles[0]).id); }, [roles, roleId]);

  if (error) return <div className="p-6 text-sm text-destructive" role="alert">{error}</div>;
  const loading = !rawLoaded || !server.size;
  const nodes = [...server.values()];
  const stats = {
    users: users?.length ?? "…",
    roles: roles.length,
    screens: nodes.filter((n) => n.kind === "screen").length,
    modules: nodes.filter((n) => n.kind === "module").length,
    granted: roles.reduce((s, r) => s + (r.managed && !r.isSystem ? r.grants : 0), 0),
  };
  const tabs: { id: MainTab; label: string; icon: typeof Eye }[] = [
    { id: "roles", label: "Roles & Permissions", icon: ShieldCheck },
    { id: "users", label: "Users", icon: Users },
    { id: "approvals", label: "Approval Matrix", icon: GitBranch },
    { id: "audit", label: "Access Audit Log", icon: History },
  ];

  return (
    <div className="space-y-4 p-4 md:p-6" data-users-roles>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600/15 to-blue-600/5 ring-1 ring-blue-600/15"><ShieldCheck className="h-5 w-5 text-blue-700 dark:text-blue-300" /></div>
          <div>
            <h1 className="text-lg font-semibold leading-tight">Users &amp; Access Control</h1>
            <p className="text-xs text-muted-foreground">Manage users, roles and screen access across the whole ERP</p>
          </div>
        </div>
        {!canManage && !loading && <span className="rounded-md border bg-muted px-2 py-1 text-xs text-muted-foreground">Read only — you need roles: manage to change anything</span>}
      </div>

      {loading ? <Skeleton className="h-96 w-full rounded-xl" /> : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
            <Stat icon={Users} value={stats.users} label="Users" tone="bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300" />
            <Stat icon={Layers} value={stats.roles} label="Roles" tone="bg-indigo-50 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300" />
            <Stat icon={Monitor} value={stats.screens} label="Screens" tone="bg-sky-50 text-sky-700 dark:bg-sky-950 dark:text-sky-300" />
            <Stat icon={LayoutGrid} value={stats.modules} label="Modules" tone="bg-cyan-50 text-cyan-700 dark:bg-cyan-950 dark:text-cyan-300" />
            <Stat icon={KeyRound} value={stats.granted} label="Granted screens (all roles)" tone="bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300" />
          </div>

          <div className="flex flex-wrap gap-1 border-b" role="tablist">
            {tabs.map((x) => (
              <button key={x.id} type="button" role="tab" aria-selected={tab === x.id} data-main-tab={x.id} onClick={() => setTab(x.id)}
                className={cn("-mb-px inline-flex items-center gap-2 rounded-t-lg border-b-2 px-4 py-2 text-sm font-medium transition-colors",
                  tab === x.id ? "border-primary bg-primary text-primary-foreground" : "border-transparent text-muted-foreground hover:bg-muted hover:text-foreground")}>
                <x.icon className="h-4 w-4" />{x.label}
              </button>
            ))}
          </div>

          {tab === "roles" && (
            <RolesPermissions tree={tree} server={server} labels={labels} roles={roles} users={users ?? []} roleId={roleId} setRoleId={setRoleId}
              canManage={canManage} reloadRoles={reloadRoles} openUser={(id) => { setUserId(id); setTab("users"); }} />
          )}
          {tab === "users" && (
            <UsersTab tree={tree} server={server} labels={labels} roles={roles} users={users} reload={async () => { await Promise.all([reloadUsers(), reloadRoles()]); }} canManage={canManage} selId={userId} setSelId={setUserId} />
          )}
          {tab === "approvals" && <ApprovalMatrixTab canManage={canManage} />}
          {tab === "audit" && <AuditTab />}
        </>
      )}
    </div>
  );
}

// ─────────────────────────────── Roles & Permissions ───────────────────────────────

interface MatrixProps { tree: TreeNode[]; server: Map<string, AccessNode>; labels: Record<string, string> }

/** The tree in display order with each node's children and the actions the server allows on it. */
function useTree(tree: TreeNode[], server: Map<string, AccessNode>) {
  return useMemo(() => {
    const nodes = tree.filter((n) => server.has(n.key)).map((n) => ({ ...n, actions: server.get(n.key)!.actions, backend: server.get(n.key)!.backend }));
    const children = new Map<string | null, typeof nodes>();
    for (const n of nodes) { const k = n.parentKey; if (!children.has(k)) children.set(k, []); children.get(k)!.push(n); }
    const screensUnder = (key: string): typeof nodes => (children.get(key) ?? []).flatMap((c) => (c.kind === "screen" ? [c] : screensUnder(c.key)));
    return { nodes, children, screensUnder, byKey: new Map(nodes.map((n) => [n.key, n])) };
  }, [tree, server]);
}

type RoleEdit = { id: string | null; name: string; description: string; copyFromRoleId: string };

function RolesPermissions({ tree, server, labels, roles, users, roleId, setRoleId, canManage, reloadRoles, openUser }: MatrixProps & {
  roles: AccessRole[]; users: any[]; roleId: string | null; setRoleId: (id: string) => void; canManage: boolean; reloadRoles: () => Promise<void>; openUser: (id: string) => void;
}) {
  const t = useTree(tree, server);
  const [grants, setGrants] = useState<Grants>({});
  const [baseline, setBaseline] = useState("[]");
  const [role, setRole] = useState<{ id: string; name: string; isSystem: boolean; managed: boolean } | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [roleSearch, setRoleSearch] = useState("");
  const [search, setSearch] = useState("");
  const [moduleFilter, setModuleFilter] = useState("");
  const [onlyGranted, setOnlyGranted] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [sub, setSub] = useState<"screens" | "users">("screens");
  const [edit, setEdit] = useState<RoleEdit | null>(null);
  const [copyFrom, setCopyFrom] = useState("");
  const dirty = norm(grants) !== baseline;
  const current = roles.find((r) => r.id === roleId) ?? null;

  useEffect(() => {
    if (!roleId) return;
    let live = true;
    setLoading(true);
    accessApi.matrix(roleId).then((m) => {
      if (!live) return;
      setRole(m.role); setGrants(m.grants); setBaseline(norm(m.grants));
    }).catch((e: any) => toast.error(e?.message ?? "Couldn't load the role")).finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [roleId]);

  const pick = (id: string) => {
    if (id === roleId) return;
    if (dirty && !window.confirm("Discard the unsaved changes of this role?")) return;
    setRoleId(id); setSub("screens");
  };
  const readOnly = !canManage || !!role?.isSystem;
  const has = (key: string, a: string) => !!grants[key]?.includes(a);
  const setActs = (key: string, acts: string[]) => setGrants((g) => ({ ...g, [key]: acts }));
  const toggle = (key: string, a: string, on: boolean) => setGrants((g) => {
    const node = t.byKey.get(key);
    if (!node) return g;
    let acts = new Set(g[key] ?? []);
    if (node.kind !== "screen") acts = on ? new Set([GATE]) : new Set();
    else if (a === "view" && !on) acts = new Set();
    else if (on) { acts.add(a); acts.add("view"); } else acts.delete(a);
    return { ...g, [key]: [...acts] };
  });
  /** Everything under a gate (the gate itself, sub-gates, every screen action) on or off. */
  const setAllUnder = (key: string, on: boolean) => setGrants((g) => {
    const next = { ...g };
    const walk = (k: string) => {
      const n = t.byKey.get(k);
      if (!n) return;
      next[k] = on ? (n.kind === "screen" ? [...n.actions] : [GATE]) : [];
      for (const c of t.children.get(k) ?? []) walk(c.key);
    };
    walk(key);
    return next;
  });
  const gateClosed = (key: string | null): string | null => {
    let k = key;
    while (k) { const n = t.byKey.get(k); if (!n) return null; if (!has(k, GATE)) return n.title; k = n.parentKey; }
    return null;
  };
  const moduleOf = (key: string | null): string | null => { let k = key, last: string | null = null; while (k) { last = k; k = t.byKey.get(k)?.parentKey ?? null; } return last; };
  const q = search.trim().toLowerCase();
  const visibleScreen = (n: { key: string; title: string; href: string | null; parentKey: string | null }) =>
    (!moduleFilter || moduleOf(n.parentKey) === moduleFilter)
    && (!q || n.title.toLowerCase().includes(q) || (n.href ?? "").toLowerCase().includes(q)) && (!onlyGranted || !!grants[n.key]?.length);
  const visibleGate = (key: string) => t.screensUnder(key).some(visibleScreen);
  const isOpen = (key: string) => open.has(key) || !!q || onlyGranted;
  const flip = (key: string) => setOpen((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  function* ancestors(key: string | null) { let k = key; while (k) { yield k; k = t.byKey.get(k)?.parentKey ?? null; } }
  const shownScreens = t.nodes.filter((n) => n.kind === "screen" && visibleScreen(n) && (!!q || onlyGranted || [...ancestors(n.parentKey)].every((k) => open.has(k))));
  /** A column over a set of screens: all / some / none ticked (screens that offer the action). */
  const colState = (screens: typeof t.nodes, a: string): boolean | "indeterminate" | null => {
    const rows = screens.filter((n) => n.actions.includes(a));
    if (!rows.length) return null;
    const on = rows.filter((n) => has(n.key, a)).length;
    return on === rows.length ? true : on ? "indeterminate" : false;
  };
  const setCol = (screens: typeof t.nodes, a: string, on: boolean) => { for (const n of screens) if (n.actions.includes(a)) toggle(n.key, a, on); };

  const save = async () => {
    if (!role || busy) return;
    if (!role.managed && !window.confirm(`${role.name} is a legacy role. Once saved, its old permissions stop counting and its users see only what this matrix gives. Continue?`)) return;
    setBusy(true);
    try {
      const clean = Object.fromEntries(Object.entries(grants).filter(([k, v]) => v.length && server.has(k)));
      const m = await accessApi.saveMatrix(role.id, clean);
      setRole(m.role); setGrants(m.grants); setBaseline(norm(m.grants));
      toast.success(`${role.name}: access saved`);
      await reloadRoles();
      void useAccessStore.getState().load(true);
    } catch (e: any) { toast.error(e?.message ?? "Couldn't save the access"); } finally { setBusy(false); }
  };
  const saveRole = async () => {
    if (!edit || busy) return;
    if (!edit.name.trim()) { toast.error("Enter the role name"); return; }
    setBusy(true);
    try {
      if (edit.id) { await accessApi.updateRole(edit.id, { name: edit.name.trim(), description: edit.description.trim() || null }); toast.success("Role saved"); }
      else {
        const r = await accessApi.createRole({ name: edit.name.trim(), description: edit.description.trim() || null, copyFromRoleId: edit.copyFromRoleId || null });
        toast.success("Role created");
        if (r?.id) setRoleId(r.id);
      }
      setEdit(null);
      await reloadRoles();
    } catch (e: any) { toast.error(e?.message ?? "Couldn't save the role"); } finally { setBusy(false); }
  };
  const remove = async (r: AccessRole) => {
    if (!window.confirm(`Delete the role ${r.name}?`)) return;
    try {
      await accessApi.deleteRole(r.id); toast.success("Role deleted");
      setRoleId((roles.find((x) => x.id !== r.id && !x.isSystem) ?? roles.find((x) => x.id !== r.id))?.id ?? "");
      await reloadRoles();
    } catch (e: any) { toast.error(e?.message ?? "Couldn't delete the role"); }
  };
  /** Quick action: take another role's ticks into this one (not saved until Save Changes). */
  const copyAccess = async () => {
    if (!copyFrom) return;
    try {
      const m = await accessApi.matrix(copyFrom);
      setGrants(m.grants);
      toast.success(`Copied the access of ${m.role.name} — check it, then Save Changes`);
      setCopyFrom("");
    } catch (e: any) { toast.error(e?.message ?? "Couldn't copy the access"); }
  };

  const rq = roleSearch.trim().toLowerCase();
  const shownRoles = roles.filter((r) => !rq || `${r.name} ${r.description ?? ""}`.toLowerCase().includes(rq));
  const modules = (t.children.get(null) ?? []).filter((m) => visibleGate(m.key));
  const allScreens = t.nodes.filter((n) => n.kind === "screen");
  const roleUsers = users.filter((u) => u.roles?.some((r: any) => r.id === roleId));
  const summary = {
    modules: (t.children.get(null) ?? []).filter((m) => has(m.key, GATE)).length,
    modulesAll: (t.children.get(null) ?? []).length,
    screens: allScreens.filter((n) => has(n.key, "view") && !gateClosed(n.parentKey)).length,
    actions: allScreens.reduce((s, n) => s + (gateClosed(n.parentKey) ? 0 : (grants[n.key]?.length ?? 0)), 0),
    approve: allScreens.filter((n) => has(n.key, "approve") && !gateClosed(n.parentKey)).length,
  };

  const headCell = (screens: typeof t.nodes, a: string, label: string, kind: "column" | "group") => {
    const st = colState(screens, a);
    if (st === null) return <span className="text-muted-foreground/40">—</span>;
    return <Checkbox className="data-[state=indeterminate]:border-primary data-[state=indeterminate]:bg-primary/25" checked={st} disabled={readOnly}
      aria-label={kind === "column" ? `All shown screens ${label}` : label} onCheckedChange={(v) => setCol(screens, a, v === true)} />;
  };
  const gateRow = (n: (typeof t.nodes)[number], depth: number) => {
    const closedAbove = gateClosed(n.parentKey);
    const screens = t.screensUnder(n.key);
    return (
      <tr key={n.key} className={cn("border-b", n.kind === "module" ? "bg-primary/[0.06] font-semibold" : "bg-muted/30 font-medium", closedAbove && "opacity-55")} data-gate={n.key}>
        <td className="px-2 py-1.5" style={{ paddingLeft: 8 + depth * 18 }}>
          <span className="flex items-center gap-1.5">
            <button type="button" className="rounded p-0.5 hover:bg-muted" aria-label={`${isOpen(n.key) ? "Collapse" : "Expand"} ${n.title}`} onClick={() => flip(n.key)}>
              {isOpen(n.key) ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            </button>
            <Checkbox checked={has(n.key, GATE)} disabled={readOnly} aria-label={`${n.title} access`} onCheckedChange={(v) => toggle(n.key, GATE, v === true)} />
            <span className={cn(!has(n.key, GATE) && "text-muted-foreground")}>{n.title}</span>
            <span className="text-[11px] font-normal text-muted-foreground">({screens.filter((s) => has(s.key, "view")).length}/{screens.length} screens)</span>
            {!has(n.key, GATE) && <span className="rounded bg-muted px-1 text-[10px] font-normal text-muted-foreground">closed</span>}
            {closedAbove && <span className="rounded bg-amber-100 px-1 text-[10px] font-normal text-amber-700 dark:bg-amber-950 dark:text-amber-300">{closedAbove} closed</span>}
          </span>
        </td>
        {STD.map((a) => <td key={a} className="px-1 py-1 text-center">{headCell(screens, a, `All in ${n.title} ${labels[a] ?? a}`, "group")}</td>)}
        <td className="whitespace-nowrap px-2 py-1 text-right">
          {!readOnly && (
            <span className="flex justify-end gap-1">
              <button type="button" className="rounded px-1.5 text-[11px] font-normal text-primary hover:underline" onClick={() => setAllUnder(n.key, true)}>All</button>
              <button type="button" className="rounded px-1.5 text-[11px] font-normal text-primary hover:underline" onClick={() => setAllUnder(n.key, false)}>None</button>
            </span>
          )}
        </td>
      </tr>
    );
  };
  const screenRow = (n: (typeof t.nodes)[number], depth: number) => {
    const closed = gateClosed(n.parentKey);
    const rowAll = n.actions.every((a) => has(n.key, a)) ? true : grants[n.key]?.length ? "indeterminate" : false;
    const extras = n.actions.filter((a) => a.startsWith("x:"));
    return (
      <tr key={n.key} className={cn("border-b hover:bg-muted/30", closed && "opacity-55")} data-screen={n.key}>
        <td className="px-2 py-1" style={{ paddingLeft: 30 + depth * 18 }}>
          <span className="flex items-center gap-2">
            <Checkbox className="data-[state=indeterminate]:border-primary data-[state=indeterminate]:bg-primary/25" checked={rowAll} disabled={readOnly}
              aria-label={`${n.title} all actions`} onCheckedChange={(v) => setActs(n.key, v === true ? [...n.actions] : [])} />
            <span className="block truncate" title={`${n.href}${n.backend.length ? ` · backend: ${n.backend.join(", ")}` : " · controls the menu and the page only"}`}>{n.title}</span>
          </span>
        </td>
        {STD.map((a) => (
          <td key={a} className="px-1 py-1 text-center">
            {n.actions.includes(a)
              ? <Checkbox checked={has(n.key, a)} disabled={readOnly} aria-label={`${n.title} ${labels[a] ?? a}`} onCheckedChange={(v) => toggle(n.key, a, v === true)} />
              : <span className="text-muted-foreground/40">—</span>}
          </td>
        ))}
        <td className="px-1 py-1">
          <span className="flex flex-wrap justify-end gap-1">
            {extras.map((a) => (
              <label key={a} className={cn("inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px]", has(n.key, a) && "border-primary bg-primary/5")}>
                <Checkbox className="h-3 w-3" checked={has(n.key, a)} disabled={readOnly} aria-label={`${n.title} ${labels[a] ?? a}`} onCheckedChange={(v) => toggle(n.key, a, v === true)} />
                {labels[a] ?? a.slice(2)}
              </label>
            ))}
          </span>
        </td>
      </tr>
    );
  };
  const renderUnder = (key: string, depth: number): React.ReactNode[] => (t.children.get(key) ?? []).flatMap((c) => {
    if (c.kind === "screen") return visibleScreen(c) ? [screenRow(c, depth)] : [];
    if (!visibleGate(c.key)) return [];
    return [gateRow(c, depth), ...(isOpen(c.key) ? renderUnder(c.key, depth + 1) : [])];
  });

  return (
    <div className="grid gap-4 xl:grid-cols-[260px_minmax(0,1fr)] 2xl:grid-cols-[260px_minmax(0,1fr)_270px]">
      {/* ── roles list ── */}
      <section className={cn(card, "flex flex-col p-3 xl:max-h-[calc(100vh-280px)]")} data-roles-list>
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="text-[15px] font-semibold">Roles ({roles.length})</h2>
          {canManage && <Button size="sm" onClick={() => setEdit({ id: null, name: "", description: "", copyFromRoleId: "" })}><Plus className="mr-1 h-3.5 w-3.5" />Add Role</Button>}
        </div>
        <div className="relative mb-2">
          <Search className="absolute left-2 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <Input className="h-9 pl-7" placeholder="Search role by name…" value={roleSearch} aria-label="Search roles" onChange={(e) => setRoleSearch(e.target.value)} />
        </div>
        <div className="-mx-1 min-h-0 flex-1 space-y-1 overflow-auto px-1">
          {shownRoles.map((r) => {
            const Icon = r.isSystem ? Crown : Users;
            const sel = r.id === roleId;
            return (
              <button key={r.id} type="button" onClick={() => pick(r.id)} aria-current={sel} data-role-item={r.name}
                className={cn("flex w-full items-start gap-2.5 rounded-lg border px-2.5 py-2 text-left transition-colors",
                  sel ? "border-primary/40 bg-primary/[0.07] ring-1 ring-primary/20" : "border-transparent hover:bg-muted/60")}>
                <span className={cn("mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg", r.isSystem ? "bg-amber-100 text-amber-600 dark:bg-amber-950" : "bg-primary/10 text-primary")}><Icon className="h-4 w-4" /></span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-semibold">{r.name}</span>
                    {r.isSystem && <span className="rounded bg-violet-100 px-1 text-[10px] font-medium text-violet-700 dark:bg-violet-950 dark:text-violet-300">System</span>}
                    {!r.isSystem && !r.managed && <span className="rounded bg-amber-100 px-1 text-[10px] font-medium text-amber-700 dark:bg-amber-950 dark:text-amber-300">Legacy</span>}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">{r.description || (r.isSystem ? "Full system access" : "No description")}</span>
                </span>
                <span className="mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground" title={`${r.users} user(s)`}><Users className="h-3 w-3" />{r.users}</span>
              </button>
            );
          })}
          {!shownRoles.length && <p className="px-2 py-6 text-center text-xs text-muted-foreground">No role matches.</p>}
        </div>
      </section>

      {/* ── the role ── */}
      <section className={cn(card, "flex min-w-0 flex-col")}>
        {current && (
          <div className="flex flex-wrap items-start gap-3 border-b p-4">
            <span className={cn("flex h-11 w-11 shrink-0 items-center justify-center rounded-xl", current.isSystem ? "bg-amber-100 text-amber-600 dark:bg-amber-950" : "bg-primary/10 text-primary")}>
              {current.isSystem ? <Crown className="h-5 w-5" /> : <Users className="h-5 w-5" />}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2"><h2 className="text-lg font-semibold leading-tight" data-role-title>{current.name}</h2><RoleKind r={current} /></div>
              <p className="mt-0.5 text-xs text-muted-foreground">{current.description || (current.isSystem ? "Always has full access to every module and screen." : "No description")}</p>
            </div>
            {canManage && !current.isSystem && (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => setEdit({ id: null, name: `${current.name} (copy)`, description: current.description ?? "", copyFromRoleId: current.id })}><Copy className="mr-1 h-3.5 w-3.5" />Duplicate</Button>
                <Button size="sm" variant="outline" onClick={() => setEdit({ id: current.id, name: current.name, description: current.description ?? "", copyFromRoleId: "" })}><Pencil className="mr-1 h-3.5 w-3.5" />Edit</Button>
                <Button size="sm" variant="outline" className="border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={() => void remove(current)}><Trash2 className="mr-1 h-3.5 w-3.5" />Delete</Button>
              </div>
            )}
          </div>
        )}

        <div className="flex gap-1 border-b px-4">
          {([["screens", "Screen Permissions", Monitor], ["users", `Users in Role (${roleUsers.length})`, Users]] as const).map(([id, label, Icon]) => (
            <button key={id} type="button" onClick={() => setSub(id)} data-sub-tab={id}
              className={cn("-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm font-medium", sub === id ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground")}>
              <Icon className="h-4 w-4" />{label}
            </button>
          ))}
        </div>

        {sub === "users" ? (
          <div className="p-4" data-role-users>
            {!roleUsers.length ? <p className="py-8 text-center text-sm text-muted-foreground">No user has this role yet. Give it to a user on the Users tab.</p> : (
              <div className="overflow-auto rounded-lg border">
                <table className="w-full text-sm">
                  <thead><tr className="text-left"><th className={th}>User</th><th className={th}>Branch</th><th className={th}>Other roles</th><th className={th} /></tr></thead>
                  <tbody>
                    {roleUsers.map((u) => (
                      <tr key={u.id} className="border-b last:border-0">
                        <td className="px-2 py-2"><div className="font-medium">{u.name}</div><div className="text-xs text-muted-foreground">{u.email}</div></td>
                        <td className="px-2 py-2 text-xs">{u.branch ?? "—"}</td>
                        <td className="px-2 py-2 text-xs text-muted-foreground">{u.roles.filter((r: any) => r.id !== roleId).map((r: any) => r.name).join(", ") || "—"}</td>
                        <td className="px-2 py-2 text-right"><Button size="sm" variant="ghost" className="h-7" onClick={() => openUser(u.id)}><UserCog className="mr-1 h-3.5 w-3.5" />Open</Button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : (
          <div className="flex min-h-0 flex-col p-4">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <div className="relative w-52">
                <Search className="absolute left-2 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                <Input className="h-9 pl-7" placeholder="Search module or screen…" value={search} aria-label="Search screens" onChange={(e) => setSearch(e.target.value)} />
              </div>
              <select className="h-9 rounded-md border bg-background px-2 text-sm" value={moduleFilter} aria-label="Module filter" onChange={(e) => setModuleFilter(e.target.value)}>
                <option value="">All Modules</option>
                {(t.children.get(null) ?? []).map((m) => <option key={m.key} value={m.key}>{m.title}</option>)}
              </select>
              <label className="flex items-center gap-1.5 text-xs"><Checkbox checked={onlyGranted} aria-label="Only granted" onCheckedChange={(v) => setOnlyGranted(v === true)} />Only granted</label>
              <Button size="sm" variant="outline" onClick={() => setOpen(new Set(t.nodes.filter((n) => n.kind !== "screen").map((n) => n.key)))}>Expand all</Button>
              <Button size="sm" variant="outline" onClick={() => setOpen(new Set())}>Collapse</Button>
              <span className="ml-auto flex items-center gap-2">
                {dirty && <span className="text-xs font-medium text-amber-600">● Unsaved changes</span>}
                {!readOnly && (
                  <Button size="sm" onClick={() => void save()} disabled={!dirty || busy}>
                    {busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Save className="mr-1 h-3.5 w-3.5" />}Save Changes
                  </Button>
                )}
              </span>
            </div>
            {role?.isSystem && <p className="mb-2 rounded-md border border-violet-300 bg-violet-50 px-3 py-2 text-xs text-violet-800 dark:bg-violet-950/40 dark:text-violet-200">The system role always has full access to every module and screen — it is not edited here.</p>}
            {role && !role.isSystem && !role.managed && <p className="mb-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">Legacy role: its users still have their old permissions and the full menu. Saving this matrix moves the role to screen-level access.</p>}
            {loading ? <Skeleton className="h-72 w-full" /> : (
              <div className="max-h-[calc(100vh-430px)] min-h-64 overflow-auto rounded-lg border">
                <table className="w-full min-w-[700px] table-fixed border-separate border-spacing-0 text-xs" data-access-matrix>
                  <thead>
                    <tr>
                      <th className={cn(th, "min-w-52 text-left text-xs normal-case")}>Module / Screen</th>
                      {STD.map((a) => {
                        const Icon = ACTION_ICON[a];
                        return (
                          <th key={a} className={cn(th, "w-[54px] px-0.5 text-center normal-case")}>
                            <span className="flex flex-col items-center gap-1">
                              <Icon className={cn("h-4 w-4", a === "delete" ? "text-destructive" : "text-foreground/70")} />
                              <span className="text-[10px] font-semibold">{labels[a] ?? a}</span>
                              {!readOnly && headCell(shownScreens, a, labels[a] ?? a, "column")}
                            </span>
                          </th>
                        );
                      })}
                      <th className={cn(th, "w-24 text-right normal-case")}><span className="inline-flex flex-col items-end gap-1"><Sparkles className="h-4 w-4 text-foreground/70" /><span className="text-[11px] font-semibold">Special</span></span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {modules.map((m) => <Fragment key={m.key}>{gateRow(m, 0)}{isOpen(m.key) && renderUnder(m.key, 1)}</Fragment>)}
                    {!modules.length && <tr><td colSpan={STD.length + 2} className="px-3 py-8 text-center text-muted-foreground">No screen matches.</td></tr>}
                  </tbody>
                </table>
              </div>
            )}
            <p className="mt-2 text-[11px] text-muted-foreground">
              A closed module or sub-module hides everything under it. Opening it does not open its screens — tick each screen&apos;s View (other actions need View). New screens start closed.
            </p>
          </div>
        )}
      </section>

      {/* ── role information + quick actions ── */}
      {current && (
        <aside className="space-y-4 xl:col-span-2 2xl:col-span-1" data-role-info>
          <section className={cn(card, "p-4")}>
            <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold"><Info className="h-4 w-4 text-primary" />Role Information</h3>
            <dl className="space-y-2 text-xs">
              <div><dt className="text-muted-foreground">Role name</dt><dd className="font-medium">{current.name}</dd></div>
              <div><dt className="text-muted-foreground">Description</dt><dd>{current.description || "—"}</dd></div>
              <div><dt className="text-muted-foreground">Type</dt><dd className="mt-0.5"><RoleKind r={current} /></dd></div>
              <div><dt className="text-muted-foreground">Users</dt><dd className="font-medium">{current.users}</dd></div>
            </dl>
          </section>
          {!current.isSystem && (
            <section className={cn(card, "p-4")} data-permission-summary>
              <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold"><BarChart3 className="h-4 w-4 text-primary" />Permission Summary</h3>
              <ul className="space-y-1.5 text-xs">
                <li className="flex justify-between"><span className="text-muted-foreground">Modules open</span><b className="tabular-nums">{summary.modules} / {summary.modulesAll}</b></li>
                <li className="flex justify-between"><span className="text-muted-foreground">Screens visible</span><b className="tabular-nums">{summary.screens} / {allScreens.length}</b></li>
                <li className="flex justify-between"><span className="text-muted-foreground">Actions given</span><b className="tabular-nums">{summary.actions}</b></li>
                <li className="flex justify-between"><span className="text-muted-foreground">Screens it can approve on</span><b className="tabular-nums">{summary.approve}</b></li>
              </ul>
              {dirty && <p className="mt-2 text-[11px] text-amber-600">Includes unsaved changes.</p>}
            </section>
          )}
          {canManage && !current.isSystem && (
            <section className={cn(card, "space-y-2 p-4")} data-quick-actions>
              <h3 className="mb-1 text-sm font-semibold">Quick Actions</h3>
              <div className="flex gap-2">
                <select className="h-9 min-w-0 flex-1 rounded-md border bg-background px-2 text-xs" value={copyFrom} aria-label="Copy permissions from" onChange={(e) => setCopyFrom(e.target.value)}>
                  <option value="">Copy permissions from…</option>
                  {roles.filter((r) => r.id !== current.id && !r.isSystem && r.managed).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select>
                <Button size="sm" variant="outline" className="h-9" disabled={!copyFrom} onClick={() => void copyAccess()}><Copy className="mr-1 h-3.5 w-3.5" />Copy</Button>
              </div>
              <Button size="sm" variant="outline" className="w-full justify-start" disabled={!dirty} onClick={() => setGrants(JSON.parse(baseline).reduce((g: Grants, [k, v]: [string, string[]]) => ({ ...g, [k]: v }), {}))}>
                <RotateCcw className="mr-2 h-3.5 w-3.5" />Undo unsaved changes
              </Button>
              <Button size="sm" variant="outline" className="w-full justify-start" onClick={() => { if (window.confirm(`Remove every tick of ${current.name}? (Not saved until Save Changes.)`)) setGrants({}); }}>
                <X className="mr-2 h-3.5 w-3.5" />Clear all access
              </Button>
            </section>
          )}
        </aside>
      )}

      <Dialog open={!!edit} onOpenChange={(o) => !o && setEdit(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{edit?.id ? "Edit role" : edit?.copyFromRoleId ? "Duplicate role" : "Add role"}</DialogTitle>
            <DialogDescription>{edit?.id ? "The role's access stays as it is." : edit?.copyFromRoleId ? "The new role starts with the same screen access." : "A new role starts with no access: open modules and tick screens, then Save Changes."}</DialogDescription>
          </DialogHeader>
          {edit && (
            <div className="space-y-3">
              <label className="block text-xs font-medium">Name<Input className="mt-1" value={edit.name} maxLength={100} aria-label="Role name" onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
              <label className="block text-xs font-medium">Description<Textarea className="mt-1" value={edit.description} maxLength={500} aria-label="Role description" onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></label>
              {!edit.id && (
                <label className="block text-xs font-medium">Copy access from
                  <select className="mt-1 h-9 w-full rounded-md border bg-background px-2 text-sm" value={edit.copyFromRoleId} aria-label="Copy access from" onChange={(e) => setEdit({ ...edit, copyFromRoleId: e.target.value })}>
                    <option value="">— start empty —</option>
                    {roles.filter((r) => !r.isSystem && r.managed).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                  </select>
                </label>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEdit(null)}>Cancel</Button>
            <Button onClick={() => void saveRole()} disabled={busy}>{busy && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ─────────────────────────────── Access audit log ───────────────────────────────

const AUDIT_WHAT: Record<string, string> = { Role: "Role", RoleAccess: "Role access", UserRole: "User roles", UserAccessOverride: "User exceptions", AccessNode: "Screen catalog" };

function AuditTab() {
  const [rows, setRows] = useState<AuditLogRow[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    auditApi.list({ screenKey: AUDIT_SCREEN, take: 100, sortDir: "desc" } as any).then((r) => setRows(r.rows)).catch((e: any) => setFailed(e?.message ?? "Couldn't load the audit log"));
  }, []);
  const detail = (r: AuditLogRow) => {
    const v: any = r.newValues ?? r.oldValues;
    if (!v || typeof v !== "object") return "";
    if (Array.isArray(v.changed)) return `${v.changed.length} screen / module row(s) changed`;
    return Object.entries(v).filter(([, x]) => x != null && typeof x !== "object").map(([k, x]) => `${k}: ${x}`).join(" · ");
  };
  return (
    <section className={cn(card, "p-4")} data-audit>
      <h2 className="mb-3 flex items-center gap-2 text-[15px] font-semibold"><History className="h-4 w-4 text-primary" />Access Audit Log</h2>
      {failed ? <p className="text-sm text-destructive">{failed}</p> : !rows ? <Skeleton className="h-48" /> : !rows.length ? (
        <p className="py-8 text-center text-sm text-muted-foreground">No access change has been made yet.</p>
      ) : (
        <div className="max-h-[calc(100vh-360px)] overflow-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead><tr className="text-left"><th className={th}>When</th><th className={th}>By</th><th className={th}>Action</th><th className={th}>What</th><th className={th}>Details</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b last:border-0 align-top">
                  <td className="whitespace-nowrap px-2 py-1.5 text-xs tabular-nums">{new Date(r.createdAt).toLocaleString()}</td>
                  <td className="px-2 py-1.5 text-xs">{r.user?.name ?? r.user?.email ?? "—"}</td>
                  <td className="px-2 py-1.5 text-xs capitalize">{r.action}</td>
                  <td className="px-2 py-1.5 text-xs"><span className="font-medium">{r.documentNo ?? ""}</span> <span className="text-muted-foreground">{AUDIT_WHAT[r.entityType] ?? r.entityType}</span></td>
                  <td className="px-2 py-1.5 text-xs text-muted-foreground">{detail(r)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ─────────────────────────────── Users ───────────────────────────────

function UsersTab({ tree, server, labels, roles, users, reload, canManage, selId, setSelId }: MatrixProps & {
  roles: AccessRole[]; users: any[] | null; reload: () => Promise<void>; canManage: boolean; selId: string | null; setSelId: (id: string | null) => void;
}) {
  const t = useTree(tree, server);
  const [search, setSearch] = useState("");
  const sel = users?.find((u) => u.id === selId) ?? null;
  const q = search.trim().toLowerCase();
  const shown = (users ?? []).filter((u) => !q || `${u.name} ${u.email} ${u.roles.map((r: any) => r.name).join(" ")}`.toLowerCase().includes(q));
  return (
    <div className={cn("grid gap-4", sel ? "xl:grid-cols-[320px_minmax(0,1fr)]" : "xl:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]")}>
      <section className={cn(card, "p-4")}>
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="text-[15px] font-semibold">Users ({users?.length ?? 0})</h2>
          <Input className="h-9 w-48" placeholder="Search users…" value={search} aria-label="Search users" onChange={(e) => setSearch(e.target.value)} />
        </div>
        {!users ? <Skeleton className="h-48" /> : (
          <div className="max-h-[calc(100vh-360px)] overflow-auto rounded-lg border">
            <table className="w-full text-sm" data-users-table>
              <thead><tr className="text-left"><th className={th}>User</th><th className={th}>Roles</th><th className={cn(th, "text-right")}>Exceptions</th></tr></thead>
              <tbody>
                {shown.map((u) => (
                  <tr key={u.id} className={cn("cursor-pointer border-b last:border-0 hover:bg-muted/40", sel?.id === u.id && "bg-primary/5")} onClick={() => setSelId(u.id)} data-user-row={u.email}>
                    <td className="px-2 py-2"><div className="font-medium">{u.name}</div><div className="text-xs text-muted-foreground">{u.email}{u.branch ? ` · ${u.branch}` : ""}{!u.isActive ? " · inactive" : ""}</div></td>
                    <td className="px-2 py-2"><span className="flex flex-wrap gap-1">{u.roles.length ? u.roles.map((r: any) => <span key={r.id} className="rounded bg-muted px-1.5 py-0.5 text-[11px]">{r.name}</span>) : <span className="text-xs text-muted-foreground">No role</span>}</span></td>
                    <td className="px-2 py-2 text-right tabular-nums">{u.overrides || ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {sel ? <UserPanel key={sel.id} user={sel} t={t} labels={labels} roles={roles} canManage={canManage} onChanged={reload} onClose={() => setSelId(null)} />
        : <section className={cn(card, "flex items-center justify-center border-dashed p-10 text-sm text-muted-foreground")}><UserCog className="mr-2 h-4 w-4" />Select a user to see their roles and access.</section>}
    </div>
  );
}

type CellState = "role" | "grant" | "deny" | "off";

/** One action box of a user's matrix: blue = from a role, green + = granted for this user, red × = denied for this user. */
function UserCell({ state, inert, label, hint, disabled, onClick }: {
  state: CellState; inert: boolean; label: string; hint: string; disabled: boolean; onClick: () => void;
}) {
  const on = state === "role" || state === "grant";
  return (
    <button type="button" role="checkbox" aria-checked={on} aria-label={label} title={hint} disabled={disabled} onClick={onClick} data-cell={state}
      className={cn("inline-flex h-5 w-5 items-center justify-center rounded border disabled:cursor-not-allowed",
        state === "role" && "border-primary bg-primary text-primary-foreground",
        state === "grant" && "border-emerald-600 bg-emerald-600 text-white",
        state === "deny" && "border-destructive bg-destructive/10 text-destructive",
        state === "off" && "border-input bg-background hover:border-primary",
        inert && "opacity-35")}>
      {state === "role" && <Check className="h-3.5 w-3.5" />}
      {state === "grant" && <Plus className="h-3.5 w-3.5" />}
      {state === "deny" && <X className="h-3.5 w-3.5" />}
    </button>
  );
}

function UserPanel({ user, t, labels, roles, canManage, onChanged, onClose }: {
  user: any; t: ReturnType<typeof useTree>; labels: Record<string, string>; roles: AccessRole[]; canManage: boolean; onChanged: () => Promise<void>; onClose: () => void;
}) {
  const savedRoleIds: string[] = user.roles.map((r: any) => r.id);
  const [roleIds, setRoleIds] = useState<string[]>(savedRoleIds);
  const [overrides, setOverrides] = useState<AccessOverride[] | null>(null);
  const [baseOv, setBaseOv] = useState("[]");
  const [roleGrants, setRoleGrants] = useState<Record<string, Grants>>({});
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [onlyOpen, setOnlyOpen] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());

  useEffect(() => {
    let live = true;
    accessApi.overrides(user.id).then((ov) => { if (live) { setOverrides(ov); setBaseOv(ovKey(ov)); } })
      .catch((e: any) => toast.error(e?.message ?? "Couldn't load the user"));
    return () => { live = false; };
  }, [user.id]);

  const picked = roles.filter((r) => roleIds.includes(r.id));
  // What each matrix role gives (loaded once per role).
  useEffect(() => {
    for (const r of picked) {
      if (r.isSystem || !r.managed || roleGrants[r.id]) continue;
      accessApi.matrix(r.id).then((m) => setRoleGrants((g) => ({ ...g, [r.id]: m.grants }))).catch((e: any) => toast.error(e?.message ?? `Couldn't load ${r.name}`));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roleIds.join("|"), roles]);

  const admin = picked.some((r) => r.isSystem);
  const legacyRoles = admin ? [] : picked.filter((r) => !r.managed);
  const noRole = !picked.length;
  const ready = !!overrides && picked.every((r) => r.isSystem || !r.managed || roleGrants[r.id]);

  const rolesDirty = JSON.stringify([...roleIds].sort()) !== JSON.stringify([...savedRoleIds].sort());
  const ovDirty = overrides != null && ovKey(overrides) !== baseOv;
  const dirty = rolesDirty || ovDirty;

  // ── access as the server works it out: gates need Access, a screen needs View, deny wins ──
  const viaRoles = (key: string, a: string) => picked.filter((r) => roleGrants[r.id]?.[key]?.includes(a)).map((r) => r.name);
  const ovOf = (key: string, a: string) => overrides?.find((o) => o.nodeKey === key && o.action === a)?.effect;
  const raw = (key: string, a: string) => { const o = ovOf(key, a); return o === "deny" ? false : o === "grant" ? true : viaRoles(key, a).length > 0; };
  const stateOf = (key: string, a: string): CellState => { const o = ovOf(key, a); return o ?? (viaRoles(key, a).length ? "role" : "off"); };
  const closedBy = (key: string | null): string | null => {
    let k = key;
    while (k) { const n = t.byKey.get(k); if (!n) return null; if (!raw(k, GATE)) return n.title; k = n.parentKey; }
    return null;
  };
  const opens = (n: { key: string; parentKey: string | null }) => !closedBy(n.parentKey) && raw(n.key, "view");

  /** Set one action for this user: the same as the roles → no exception; otherwise a grant / deny. */
  const setCell = (key: string, a: string, on: boolean) => setOverrides((ov) => {
    const rest = (ov ?? []).filter((o) => !(o.nodeKey === key && o.action === a));
    const base = viaRoles(key, a).length > 0;
    return on === base ? rest : [...rest, { nodeKey: key, action: a, effect: on ? "grant" : "deny" }];
  });
  const click = (n: (typeof t.nodes)[number], a: string) => {
    const on = !raw(n.key, a);
    setCell(n.key, a, on);
    if (n.kind === "screen" && on && a !== "view" && !raw(n.key, "view")) setCell(n.key, "view", true); // an action needs View
  };
  const hint = (n: { key: string; parentKey: string | null }, a: string, label: string) => {
    const s = stateOf(n.key, a);
    const via = viaRoles(n.key, a);
    const why = s === "role" ? `${label}: from ${via.join(", ")} — click to deny it for ${user.name} only`
      : s === "grant" ? `${label}: granted for ${user.name} only — click to undo`
      : s === "deny" ? `${label}: denied for ${user.name}${via.length ? ` (${via.join(", ")} gives it)` : ""} — click to undo`
      : `${label}: not given — click to grant it for ${user.name} only`;
    const closed = closedBy(n.parentKey);
    return closed ? `${why}. ${closed} is closed, so this screen is hidden anyway.` : why;
  };

  const q = search.trim().toLowerCase();
  const visibleScreen = (n: { key: string; title: string; href: string | null; parentKey: string | null }) =>
    (!q || n.title.toLowerCase().includes(q) || (n.href ?? "").toLowerCase().includes(q)) && (!onlyOpen || opens(n));
  const visibleGate = (key: string) => t.screensUnder(key).some(visibleScreen);
  const isOpen = (key: string) => open.has(key) || !!q || onlyOpen;
  const flip = (key: string) => setOpen((s) => { const x = new Set(s); if (x.has(key)) x.delete(key); else x.add(key); return x; });
  const allScreens = t.nodes.filter((n) => n.kind === "screen");
  const openCount = ready ? allScreens.filter(opens).length : 0;
  const pathOf = (key: string | null) => { const parts: string[] = []; let k = key; while (k) { const n = t.byKey.get(k); if (!n) break; parts.unshift(n.title); k = n.parentKey; } return parts.join(" › "); };
  const editable = canManage && !admin && !legacyRoles.length && !noRole;

  const save = async () => {
    if (!overrides || busy) return;
    setBusy(true);
    try {
      if (rolesDirty) await accessApi.setUserRoles(user.id, roleIds);
      if (ovDirty) { const r = await accessApi.saveOverrides(user.id, overrides); setOverrides(r); setBaseOv(ovKey(r)); }
      toast.success(`${user.name}: access saved`);
      await onChanged();
      void useAccessStore.getState().load(true);
    } catch (e: any) { toast.error(e?.message ?? "Couldn't save"); } finally { setBusy(false); }
  };
  const discard = () => { setRoleIds(savedRoleIds); void accessApi.overrides(user.id).then((ov) => { setOverrides(ov); setBaseOv(ovKey(ov)); }); };

  const gateRow = (n: (typeof t.nodes)[number], depth: number) => {
    const s = t.screensUnder(n.key);
    return (
      <tr key={n.key} className={cn("border-b", n.kind === "module" ? "bg-muted/50 font-semibold" : "bg-muted/20 font-medium")} data-gate={n.key}>
        <td className="px-2 py-1.5" style={{ paddingLeft: 8 + depth * 18 }}>
          <span className="flex items-center gap-1.5">
            <button type="button" className="rounded p-0.5 hover:bg-muted" aria-label={`${isOpen(n.key) ? "Collapse" : "Expand"} ${n.title}`} onClick={() => flip(n.key)}>
              {isOpen(n.key) ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            </button>
            <UserCell state={stateOf(n.key, GATE)} inert={!!closedBy(n.parentKey)} label={`${n.title} access`} hint={hint(n, GATE, "Access")} disabled={!editable} onClick={() => click(n, GATE)} />
            <span className={cn(!raw(n.key, GATE) && "text-muted-foreground line-through decoration-muted-foreground/40")}>{n.title}</span>
            <span className="text-[11px] font-normal text-muted-foreground">· opens {s.filter(opens).length}/{s.length}</span>
          </span>
        </td>
        <td colSpan={STD.length + 1} />
      </tr>
    );
  };
  const screenRow = (n: (typeof t.nodes)[number], depth: number) => {
    const inert = !!closedBy(n.parentKey);
    const noView = !raw(n.key, "view");
    return (
      <tr key={n.key} className={cn("border-b hover:bg-muted/30", (inert || noView) && "text-muted-foreground")} data-screen={n.key}>
        <td className="px-2 py-1" style={{ paddingLeft: 30 + depth * 18 }}><span className="block truncate" title={n.href ?? ""}>{n.title}</span></td>
        {STD.map((a) => (
          <td key={a} className="px-1 py-1 text-center">
            {n.actions.includes(a)
              ? <UserCell state={stateOf(n.key, a)} inert={inert || (a !== "view" && noView)} label={`${n.title} ${labels[a] ?? a}`} hint={hint(n, a, labels[a] ?? a)} disabled={!editable} onClick={() => click(n, a)} />
              : <span className="text-muted-foreground/40">—</span>}
          </td>
        ))}
        <td className="px-1 py-1">
          <span className="flex flex-wrap gap-1.5">
            {n.actions.filter((a) => a.startsWith("x:")).map((a) => (
              <span key={a} className="inline-flex items-center gap-1 text-[11px]">
                <UserCell state={stateOf(n.key, a)} inert={inert || noView} label={`${n.title} ${labels[a] ?? a}`} hint={hint(n, a, labels[a] ?? a)} disabled={!editable} onClick={() => click(n, a)} />
                {labels[a] ?? a.slice(2)}
              </span>
            ))}
          </span>
        </td>
      </tr>
    );
  };
  const renderUnder = (key: string, depth: number): React.ReactNode[] => (t.children.get(key) ?? []).flatMap((c) => {
    if (c.kind === "screen") return visibleScreen(c) ? [screenRow(c, depth)] : [];
    if (!visibleGate(c.key)) return [];
    return [gateRow(c, depth), ...(isOpen(c.key) ? renderUnder(c.key, depth + 1) : [])];
  });
  const modules = (t.children.get(null) ?? []).filter((m) => visibleGate(m.key));
  const exceptions = overrides ?? [];

  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4 shadow-xs" data-user-panel={user.email}>
      {/* who + one Save for everything */}
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-semibold">{user.name}</h2>
          <p className="text-xs text-muted-foreground">{user.email}{user.branch ? ` · ${user.branch}` : ""}</p>
        </div>
        {canManage && dirty && <span className="self-center text-xs font-medium text-amber-600">● Unsaved changes</span>}
        {canManage && <Button size="sm" variant="outline" disabled={!dirty || busy} onClick={discard}>Discard</Button>}
        {canManage && (
          <Button size="sm" disabled={!dirty || busy} onClick={() => void save()}>
            {busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Save className="mr-1 h-3.5 w-3.5" />}Save
          </Button>
        )}
        <button type="button" className="rounded p-1 text-muted-foreground hover:bg-muted" aria-label="Close user" onClick={onClose}><X className="h-4 w-4" /></button>
      </div>

      {/* step 1: roles */}
      <div className="rounded-lg border p-3">
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">1 · Roles <span className="font-normal normal-case">— what this user gets by default</span></h3>
        <div className="flex flex-wrap gap-2">
          {roles.map((r) => (
            <label key={r.id} className={cn("inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-xs", roleIds.includes(r.id) && "border-primary bg-primary/5")}>
              <Checkbox checked={roleIds.includes(r.id)} disabled={!canManage} aria-label={`Role ${r.name}`}
                onCheckedChange={(v) => setRoleIds((ids) => (v === true ? [...ids, r.id] : ids.filter((x) => x !== r.id)))} />
              {r.name}
              {r.isSystem && <span className="text-[10px] text-violet-600">full access</span>}
              {!r.isSystem && !r.managed && <span className="text-[10px] text-amber-600">legacy</span>}
            </label>
          ))}
        </div>
      </div>

      {/* step 2: this user's own access */}
      <div className="flex min-h-0 flex-col rounded-lg border p-3">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">2 · Access of {user.name}</h3>
          {editable && ready && <span className="text-xs text-muted-foreground" data-user-summary>opens {openCount} of {allScreens.length} screens · {exceptions.length} exception{exceptions.length === 1 ? "" : "s"}</span>}
        </div>

        {!overrides || (!ready && !admin && !legacyRoles.length && !noRole) ? <Skeleton className="h-48" /> : admin ? (
          <div className="rounded-md border border-violet-300 bg-violet-50 px-3 py-2 text-xs text-violet-800 dark:bg-violet-950/40 dark:text-violet-200" data-user-note="admin">
            <p className="font-medium">Admin has full access to every module and screen — nothing can be limited for this user.</p>
            <p className="mt-1">To limit {user.name}: untick <b>{picked.find((r) => r.isSystem)?.name}</b> above, tick a normal role, then adjust the boxes here.</p>
            {exceptions.length > 0 && (
              <p className="mt-1">{exceptions.length} saved exception{exceptions.length === 1 ? " is" : "s are"} not used while this user is Admin.{" "}
                {canManage && <button type="button" className="font-semibold underline" onClick={() => setOverrides([])}>Remove {exceptions.length === 1 ? "it" : "them"}</button>}
              </p>
            )}
          </div>
        ) : noRole ? (
          <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200" data-user-note="no-role">
            No role yet. Tick a role above — the user then gets that role&apos;s screens, and you can adjust them here.
          </p>
        ) : legacyRoles.length ? (
          <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200" data-user-note="legacy">
            {legacyRoles.map((r) => r.name).join(", ")} {legacyRoles.length === 1 ? "is" : "are"} not on the screen matrix yet, so this user still sees the full menu.
            Set {legacyRoles.length === 1 ? "that role" : "those roles"} up in the Permissions tab first; then you can adjust this user here.
          </p>
        ) : (
          <>
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <div className="relative w-56">
                <Search className="absolute left-2 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                <Input className="h-8 pl-7 text-xs" placeholder="Search screens…" value={search} aria-label="Search user screens" onChange={(e) => setSearch(e.target.value)} />
              </div>
              <label className="flex items-center gap-1.5 text-xs"><Checkbox checked={onlyOpen} aria-label="Only open screens" onCheckedChange={(v) => setOnlyOpen(v === true)} />Only screens they can open</label>
              <Button size="sm" variant="outline" className="h-8" onClick={() => setOpen(new Set(t.nodes.filter((n) => n.kind !== "screen").map((n) => n.key)))}>Expand all</Button>
              <Button size="sm" variant="outline" className="h-8" onClick={() => setOpen(new Set())}>Collapse</Button>
              <span className="ml-auto flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground" data-legend>
                <span className="inline-flex items-center gap-1"><span className="inline-flex h-4 w-4 items-center justify-center rounded border border-primary bg-primary text-primary-foreground"><Check className="h-3 w-3" /></span>from role</span>
                <span className="inline-flex items-center gap-1"><span className="inline-flex h-4 w-4 items-center justify-center rounded bg-emerald-600 text-white"><Plus className="h-3 w-3" /></span>given to this user</span>
                <span className="inline-flex items-center gap-1"><span className="inline-flex h-4 w-4 items-center justify-center rounded border border-destructive bg-destructive/10 text-destructive"><X className="h-3 w-3" /></span>taken from this user</span>
              </span>
            </div>
            <p className="mb-2 text-[11px] text-muted-foreground">Click a box to change it for {user.name} only; click it again to go back to the role. The role itself is not changed.</p>
            <div className="max-h-[calc(100vh-420px)] min-h-48 overflow-auto rounded-lg border">
              <table className="w-full min-w-[900px] border-separate border-spacing-0 text-xs" data-user-matrix>
                <thead>
                  <tr>
                    <th className={cn(th, "w-72 text-left")}>Module / Screen</th>
                    {STD.map((a) => <th key={a} className={cn(th, "w-16 text-center")}>{labels[a] ?? a}</th>)}
                    <th className={cn(th, "text-left")}>Special</th>
                  </tr>
                </thead>
                <tbody>
                  {modules.map((m) => <Fragment key={m.key}>{gateRow(m, 0)}{isOpen(m.key) && renderUnder(m.key, 1)}</Fragment>)}
                  {!modules.length && <tr><td colSpan={STD.length + 2} className="px-3 py-8 text-center text-muted-foreground">No screen matches.</td></tr>}
                </tbody>
              </table>
            </div>
            {exceptions.length > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]" data-overrides>
                <span className="text-muted-foreground">Exceptions:</span>
                {exceptions.map((o) => {
                  const n = t.byKey.get(o.nodeKey);
                  return (
                    <span key={`${o.nodeKey}|${o.action}`} data-override={`${o.nodeKey}|${o.action}|${o.effect}`}
                      className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5", o.effect === "deny" ? "bg-destructive/10 text-destructive" : "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300")}
                      title={n ? pathOf(n.parentKey) : o.nodeKey}>
                      {o.effect === "deny" ? "−" : "+"} {n?.title ?? o.nodeKey} · {labels[o.action] ?? o.action}
                      {canManage && <button type="button" className="rounded-full hover:bg-black/10" aria-label={`Undo ${n?.title ?? o.nodeKey} ${labels[o.action] ?? o.action}`} onClick={() => setCell(o.nodeKey, o.action, viaRoles(o.nodeKey, o.action).length > 0)}><X className="h-3 w-3" /></button>}
                    </span>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

const ovKey = (ov: AccessOverride[]) => JSON.stringify([...ov].map((o) => `${o.nodeKey}|${o.action}|${o.effect}`).sort());
