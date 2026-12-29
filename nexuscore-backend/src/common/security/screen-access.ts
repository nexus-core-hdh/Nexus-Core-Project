// Screen-level access (Users & Roles, user decision 2026-12-28) — the pure part: no I/O.
//
// Three gates: Module → Sub-module → Screen. A module / sub-module node holds the single action "access"; a closed
// gate hides everything under it. A screen holds its own actions; without "view" it holds nothing. An open module
// does NOT open its screens — each screen is ticked on its own, and a screen nobody ticked is closed.
// Per-user overrides: "grant" adds an action, "deny" removes it — deny always wins.
//
// Backend routes keep their existing module:action guards (RolesGuard, @Permissions / @PermissionModule). For a
// role managed by this matrix those grants are DERIVED from its screens with SCREEN_RULES below: e.g. Edit on
// Line-wise TNA gives line-tna:update. A screen without a rule only controls the menu and the page itself.

export const GATE_ACTION = 'access';
export const STANDARD_ACTIONS = ['view', 'create', 'edit', 'delete', 'approve', 'unapprove', 'print', 'export'] as const;
export type StandardAction = (typeof STANDARD_ACTIONS)[number];
export const ACTION_LABEL: Record<string, string> = {
  view: 'View', create: 'Create', edit: 'Edit', delete: 'Delete', approve: 'Approve', unapprove: 'Unapprove', print: 'Print', export: 'Export',
};

export type NodeKind = 'module' | 'submodule' | 'screen';
export interface AccessNodeRow { key: string; kind: NodeKind; parentKey: string | null; title: string; href: string | null; actions: string[] }
export interface ExtraAction { key: string; label: string; grants: string[] }
export interface Override { nodeKey: string; action: string; effect: 'grant' | 'deny' }

/** A screen's backend binding: href path prefixes → backend permission modules (+ screen-specific actions). */
export interface ScreenRule {
  prefixes: string[];
  modules: string[];
  /** Standard actions offered on the screen (default: by kind — see defaultActions). */
  actions?: StandardAction[];
  extras?: ExtraAction[];
  /** Backend actions a screen action gives on every bound module (default: ACTION_GRANTS). */
  grants?: Partial<Record<StandardAction, string[]>>;
}

/** What a screen action gives on its bound backend modules. */
export const ACTION_GRANTS: Record<StandardAction, string[]> = {
  view: ['read', 'view'], create: ['create'], edit: ['update'], delete: ['delete'],
  approve: ['approve', 'reject'], unapprove: [], print: [], export: ['export'],
};

const REPORT_ACTIONS: StandardAction[] = ['view', 'print', 'export'];
const ENTRY_ACTIONS: StandardAction[] = ['view', 'create', 'edit', 'delete', 'print', 'export'];
const APPROVAL_ACTIONS: StandardAction[] = ['view', 'create', 'edit', 'delete', 'approve', 'unapprove', 'print', 'export'];

// Most specific prefixes first (the first matching rule wins).
export const SCREEN_RULES: ScreenRule[] = [
  // Production TNA / Line-wise TNA (Production Tracking section).
  { prefixes: ['/production-tracking/line-tna'], modules: ['line-tna'], actions: APPROVAL_ACTIONS,
    extras: [{ key: 'x:reallocate', label: 'Reallocate', grants: ['line-tna:approve'] }] },
  { prefixes: ['/production-tracking/line-daily', '/production-tracking/line-handovers'], modules: ['line-tna'], actions: ENTRY_ACTIONS,
    extras: [{ key: 'x:post-production', label: 'Post production', grants: ['order-manufacturing:update'] }] },
  { prefixes: ['/production-tracking/lines', '/production-tracking/teams'], modules: ['line-tna'], actions: ENTRY_ACTIONS },
  { prefixes: ['/production-tracking/line-gantt', '/production-tracking/line-reports', '/production-tracking/tna-dashboard'], modules: ['line-tna'], actions: REPORT_ACTIONS },
  // Task Center (2026-12-28): View = My Tasks; the two scopes are rights of their own.
  { prefixes: ['/production-tracking/task-center'], modules: ['task-center'], actions: REPORT_ACTIONS,
    extras: [
      { key: 'x:department-tasks', label: 'Department tasks', grants: ['task-center:department'] },
      { key: 'x:company-tasks', label: 'Company tasks', grants: ['task-center:company'] },
    ] },
  { prefixes: ['/production-tracking/tna'], modules: ['production-tna'], actions: ENTRY_ACTIONS },
  { prefixes: ['/production-tracking'], modules: ['production-tracking'], actions: ['view', 'edit', 'print', 'export'] },
  // PLM.
  { prefixes: ['/plm/sample-production'], modules: ['sample-production'], actions: ['view', 'print', 'export'],
    extras: [
      { key: 'x:plan', label: 'Plan', grants: ['sample-production:plan'] },
      { key: 'x:entry', label: 'Production entry', grants: ['sample-production:entry'] },
      { key: 'x:inspect', label: 'Inspect', grants: ['sample-production:inspect'] },
      { key: 'x:handover', label: 'Handover', grants: ['sample-production:handover'] },
      { key: 'x:complete', label: 'Complete', grants: ['sample-production:complete'] },
      { key: 'x:correct', label: 'Correct', grants: ['sample-production:correct'] },
    ] },
  { prefixes: ['/plm/costing-sheets'], modules: ['costing', 'plm'], actions: ENTRY_ACTIONS,
    extras: [{ key: 'x:lock', label: 'Lock', grants: ['costing:lock'] }, { key: 'x:unlock', label: 'Unlock', grants: ['costing:unlock'] }] },
  { prefixes: ['/plm/reports'], modules: ['plm-reports'], actions: REPORT_ACTIONS },
  { prefixes: ['/plm'], modules: ['plm'] },
  // Legacy ERP.
  { prefixes: ['/legacy-erp/reports'], modules: ['legacy-erp-reports'], actions: REPORT_ACTIONS },
  { prefixes: ['/legacy-erp/contracts-list'], modules: ['contracts'] },
  { prefixes: ['/legacy-erp/current-accounts-list'], modules: ['current-accounts'] },
  { prefixes: ['/legacy-erp/cutting-card'], modules: ['cutting-cards', 'cutting'] },
  { prefixes: ['/legacy-erp/fabric-cards-list'], modules: ['fabric-cards'] },
  { prefixes: ['/legacy-erp/yarn-cards-list'], modules: ['yarn-cards'] },
  { prefixes: ['/legacy-erp/trim-cards'], modules: ['trim-cards'] },
  { prefixes: ['/legacy-erp/trim-inventory-cards-list'], modules: ['trim-inventory-cards'] },
  { prefixes: ['/legacy-erp/fabric-planning', '/legacy-erp/trim-planning', '/legacy-erp/yarn-planning', '/legacy-erp/fabric-yarn-requirements'], modules: ['requirements'],
    extras: [{ key: 'x:lock', label: 'Lock', grants: ['requirements:lock'] }, { key: 'x:unlock', label: 'Unlock', grants: ['requirements:unlock'] }] },
  { prefixes: ['/legacy-erp/financial-receipt-master-data'], modules: ['financial-receipts'] },
  { prefixes: ['/legacy-erp/inventory-receipts-list'], modules: ['inventory-receipts', 'serial-cards'], actions: APPROVAL_ACTIONS },
  { prefixes: ['/legacy-erp/serial-cards'], modules: ['serial-cards'] },
  { prefixes: ['/legacy-erp/receipt-invoices-list'], modules: ['invoices'] },
  { prefixes: ['/legacy-erp/receipt-master-data', '/legacy-erp/subcontract-receipts-list'], modules: ['receipts'] },
  { prefixes: ['/legacy-erp/subcontract-orders-list'], modules: ['orders'] },
  { prefixes: ['/legacy-erp/order-manufacturing-entry'], modules: ['order-manufacturing'] },
  { prefixes: ['/legacy-erp/packing-lists-list'], modules: ['packing-lists'] },
  { prefixes: ['/legacy-erp/purchase-orders-list'], modules: ['purchase-orders'] },
  { prefixes: ['/legacy-erp/work-orders-list'], modules: ['work-orders', 'item-allocation'] },
  { prefixes: ['/legacy-erp/warehouses', '/legacy-erp/warehouse-parameters'], modules: ['warehouses'] },
  { prefixes: ['/legacy-erp/master-lookup', '/legacy-erp/sizes-list', '/legacy-erp/unit-sets-list'], modules: ['master-data'] },
  { prefixes: ['/legacy-erp/general-settings'], modules: ['general-settings'], actions: ['view', 'edit'],
    grants: { view: ['view-approval-configuration'], edit: ['manage-approval-configuration', 'manage-screen-parameters'] } },
  { prefixes: ['/legacy-erp/item-statement'], modules: [], actions: REPORT_ACTIONS },
  // Dockets, CRM, BPM, collaboration, administration.
  { prefixes: ['/dockets/reports'], modules: ['docket-reports'], actions: REPORT_ACTIONS },
  { prefixes: ['/dockets'], modules: ['dockets'] },
  { prefixes: ['/crm/settings'], modules: ['crm-settings'] },
  { prefixes: ['/crm'], modules: ['crm'] },
  { prefixes: ['/bpm'], modules: ['bpm'] },
  { prefixes: ['/collaboration'], modules: ['collaboration'] },
  { prefixes: ['/communication', '/apps/mail'], modules: ['communication', 'email-accounts'] },
  { prefixes: ['/administration/log-tracking'], modules: ['logs'], actions: ['view', 'delete', 'export'] },
  { prefixes: ['/administration/users-roles', '/pages/users', '/pages/user-roles'], modules: ['users', 'roles'], actions: ['view', 'create', 'edit', 'delete'],
    grants: { view: ['read'], edit: ['update', 'manage'] } },
  { prefixes: ['/pages/companies'], modules: ['companies', 'company'] },
];

/** The href's path, lower-cased, without query / hash / trailing slash. */
export function hrefPath(href: string): string {
  const p = href.split(/[?#]/)[0].trim().toLowerCase().replace(/\/+$/, '');
  return p.startsWith('/') ? p : `/${p}`;
}

/** The key a screen is stored and checked under: the same normalisation the frontend's permission check uses. */
export function screenKey(href: string): string {
  return href.startsWith('/') ? href.replace('/', '').replace(/\//g, '.') : href.replace(/\//g, '.');
}

export function ruleFor(href: string | null | undefined): ScreenRule | null {
  if (!href) return null;
  const path = hrefPath(href);
  return SCREEN_RULES.find((r) => r.prefixes.some((p) => path === p || path.startsWith(`${p}/`))) ?? null;
}

const REPORT_LIKE = /(^|\/)(reports?|dashboards?|dashboard)(\/|$)|statement|aging|ledger|trial-balance|balance-sheet|profit-loss|cash-flow|analytics|gantt|overview/;

/** The actions a screen offers: its rule's, else by kind (report-like screens: view / print / export). */
export function screenActions(href: string | null | undefined): string[] {
  const rule = ruleFor(href);
  const std = rule?.actions ?? (href && REPORT_LIKE.test(hrefPath(href)) ? REPORT_ACTIONS : ENTRY_ACTIONS);
  return [...std, ...(rule?.extras ?? []).map((x) => x.key)];
}

export function extraActions(href: string | null | undefined): ExtraAction[] { return ruleFor(href)?.extras ?? []; }

/** A user's screens after gates, role grants and overrides: screen key → actions (always with "view"). */
export function effectiveScreens(nodes: Map<string, AccessNodeRow>, roleGrants: Map<string, Set<string>>, overrides: Override[]): Map<string, Set<string>> {
  const deny = new Set(overrides.filter((o) => o.effect === 'deny').map((o) => `${o.nodeKey}|${o.action}`));
  const grant = new Map<string, Set<string>>();
  for (const o of overrides) if (o.effect === 'grant') { if (!grant.has(o.nodeKey)) grant.set(o.nodeKey, new Set()); grant.get(o.nodeKey)!.add(o.action); }
  const holds = (key: string, action: string) => !deny.has(`${key}|${action}`) && (!!roleGrants.get(key)?.has(action) || !!grant.get(key)?.has(action));
  const gateOpen = new Map<string, boolean>();
  const open = (key: string | null, depth = 0): boolean => {
    if (!key) return true;
    const cached = gateOpen.get(key);
    if (cached !== undefined) return cached;
    const n = nodes.get(key);
    const ok = !!n && n.kind !== 'screen' && depth < 10 && holds(key, GATE_ACTION) && open(n.parentKey, depth + 1);
    gateOpen.set(key, ok);
    return ok;
  };
  const out = new Map<string, Set<string>>();
  for (const n of nodes.values()) {
    if (n.kind !== 'screen' || !open(n.parentKey)) continue;
    if (!holds(n.key, 'view')) continue;
    const acts = new Set<string>(n.actions.filter((a) => holds(n.key, a)));
    acts.add('view');
    out.set(n.key, acts);
  }
  return out;
}

/** The backend module:action grants a user's screens give (via SCREEN_RULES). */
export function derivedPermissions(nodes: Map<string, AccessNodeRow>, screens: Map<string, Set<string>>): Set<string> {
  const out = new Set<string>();
  for (const [key, acts] of screens) {
    const href = nodes.get(key)?.href;
    const rule = ruleFor(href);
    if (!rule) continue;
    for (const a of acts) {
      if (a.startsWith('x:')) { for (const g of rule.extras?.find((x) => x.key === a)?.grants ?? []) out.add(g); continue; }
      const backend = rule.grants?.[a as StandardAction] ?? ACTION_GRANTS[a as StandardAction] ?? [];
      for (const m of rule.modules) for (const b of backend) out.add(`${m}:${b}`);
    }
  }
  return out;
}
