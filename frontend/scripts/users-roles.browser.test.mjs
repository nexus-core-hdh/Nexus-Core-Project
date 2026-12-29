// Users & Roles (ERP-wide screen access): the REAL screen in the REAL workspace tab system with the app's CSS, in
// React.StrictMode, and the page guard (ScreenGate) every workspace tab is wrapped in. The REAL lib/nexuscore-api.ts and
// lib/access/access.ts run; only window.fetch is replaced by an in-memory backend shaped like modules/access
// (window.__srv), recording every request in window.__req. The live menu comes from a stand-in screen index store.
//   Run: node --test scripts/users-roles.browser.test.mjs      Screenshots: UR_SHOT_DIR=<folder>
import assert from "node:assert/strict";
import path from "node:path";
import { afterEach, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";
import { compileAppCss } from "./grid-scroll-probe.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const UR = "/administration/users-roles";

const STUBS = {
  "next/navigation": `
    const React = require("react");
    const L = (window.__loc = window.__loc || { path: "/", search: "" });
    const subs = new Set();
    const set = (url) => { const u = new URL(String(url), "http://app.local"); L.path = u.pathname; L.search = u.search.replace(/^\\?/, ""); subs.forEach((f) => f()); };
    window.history.replaceState = (_s, _t, url) => set(url);
    window.history.pushState = (_s, _t, url) => set(url);
    const snap = () => L.path + "?" + L.search;
    const useLoc = () => React.useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb); }, snap);
    exports.usePathname = () => { useLoc(); return L.path; };
    exports.useSearchParams = () => { const s = useLoc(); return React.useMemo(() => new URLSearchParams(L.search), [s]); };
    exports.useRouter = () => window.__router;
    exports.useParams = () => ({});
    exports.redirect = () => {}; exports.notFound = () => {};`,
  "@/lib/company-path": `
    const L = () => window.__loc || { path: "/", search: "" };
    exports.APP_HOME_PATH = "/default";
    exports.toBrowserPath = (p) => p; exports.stripCompanySlug = (p) => p; exports.withCompanySlug = (p) => p;
    exports.slugFromPathname = () => null; exports.getClientCompanySlug = () => null; exports.isAppPath = () => true;
    exports.currentAppPath = (s = true) => L().path + (s && L().search ? "?" + L().search : "");`,
  "./registry.generated": `
    exports.GENERATED_WORKSPACE_MODULES = [{ path: "${UR}", Component: require("@/app/[company]/(auth)/administration/users-roles/page").default }];
    exports.GENERATED_RECORD_ROUTES = [];`,
  // The live menu (what the sidebar shows) — the screen builds its catalog from it.
  "@/lib/store/screen-index-store": `
    const st = () => ({ rawGroups: window.__groups, rawLoaded: true, loadRaw: async () => {} });
    exports.useScreenIndexStore = (sel) => sel(st());`,
  "next/link": `const React = require("react"); module.exports = React.forwardRef(({ href, children, prefetch, ...p }, ref) => React.createElement("a", { ...p, ref, href: typeof href === "string" ? href : "#" }, children)); module.exports.default = module.exports;`,
  "@/lib/api": `const deep = (p) => new Proxy(function () {}, { get: (_t, k) => (k === "then" ? undefined : deep(p + "." + String(k))), apply: () => Promise.resolve([]) });
    exports.settingsApi = { getCurrentSettings: async () => ({ tablePreferences: {} }), updateCurrentSettings: async () => ({}) };
    exports.uploadApi = deep("uploadApi"); exports.api = deep("api"); exports.API_BASE_URL = "/api/v1";`,
  "@/lib/auth": `exports.getAuthToken = () => "test"; exports.getCurrentUser = () => ({ id: "u-admin", branchId: "b1" });`,
  sonner: `const t = (kind) => (m) => (window.__toasts = window.__toasts || []).push([kind, String(m)]);
    exports.toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning") }); exports.Toaster = () => null;`,
};

const SERVER = String.raw`
const err = (status, message) => ({ __error: message, status });
const actionsOf = (n) => n.kind !== "screen" ? ["access"]
  : n.href.includes("line-tna") ? ["view", "create", "edit", "delete", "approve", "unapprove", "print", "export", "x:reallocate"]
  : n.href.includes("report") ? ["view", "print", "export"] : ["view", "create", "edit", "delete", "print", "export"];
const LABELS = { access: "Access", view: "View", create: "Create", edit: "Edit", delete: "Delete", approve: "Approve", unapprove: "Unapprove", print: "Print", export: "Export", "x:reallocate": "Reallocate" };
window.__srv = (method, full, body) => {
  const s = window.__state, [p] = full.split("?"); let x;
  if (p === "/access/me") return s.me;
  if (p === "/approval-matrix" && method === "GET") return { screens: s.approvalScreens || [], roles: s.roles.map((r) => ({ id: r.id, name: r.name, isSystem: r.isSystem })) };
  if (p === "/approval-matrix" && method === "PUT") {
    const sc = s.approvalScreens.find((x) => x.screenKey === body.screenKey);
    Object.assign(sc, { approvalRequired: body.approvalRequired, selfApprovalAllowed: body.selfApprovalAllowed, bands: body.bands.map((b, i) => ({ ...b, id: b.id || "b" + i })) });
    return sc;
  }
  if (p === "/access/catalog/sync" && method === "POST") {
    if (s.readOnly) return err(403, "Insufficient permissions");
    s.catalog = body.nodes.map((n) => ({ ...n, actions: actionsOf(n), backend: n.href && n.href.includes("line-tna") ? ["line-tna"] : [] }));
    return { nodes: s.catalog, labels: LABELS };
  }
  if (p === "/access/catalog") return { nodes: s.catalog, labels: LABELS };
  if (p === "/access/roles" && method === "GET") return s.roles;
  if (p === "/access/roles" && method === "POST") { const r = { id: "r" + (s.roles.length + 1), name: body.name, description: body.description, isSystem: false, managed: true, users: 0, grants: 0, legacyPermissions: 0 }; s.roles.push(r); s.grants[r.id] = body.copyFromRoleId ? { ...s.grants[body.copyFromRoleId] } : {}; return r; }
  if ((x = p.match(/^\/access\/roles\/([^/]+)\/matrix$/))) {
    const r = s.roles.find((y) => y.id === x[1]);
    if (method === "PUT") { s.grants[r.id] = body.grants; r.managed = true; }
    return { role: { id: r.id, name: r.name, isSystem: r.isSystem, managed: r.managed }, grants: s.grants[r.id] || {} };
  }
  if (p === "/access/users") return s.users;
  if ((x = p.match(/^\/access\/users\/([^/]+)\/roles$/))) { const u = s.users.find((y) => y.id === x[1]); u.roles = s.roles.filter((r) => body.roleIds.includes(r.id)).map((r) => ({ id: r.id, name: r.name, isSystem: r.isSystem })); return u; }
  if ((x = p.match(/^\/access\/users\/([^/]+)\/overrides$/))) { if (method === "PUT") s.overrides[x[1]] = body.overrides; return s.overrides[x[1]] || []; }
  if ((x = p.match(/^\/access\/users\/([^/]+)\/effective$/))) return s.effective;
  return err(404, "Unexpected " + method + " " + full);
};
window.fetch = (url, init = {}) => new Promise((resolve) => setTimeout(() => {
  const full = String(url).replace(/^.*\/api\/v1/, ""), method = init.method || "GET", body = init.body ? JSON.parse(init.body) : undefined;
  (window.__req = window.__req || []).push({ method, path: full, body });
  const out = window.__srv(method, full, body), bad = out && out.__error;
  resolve(new Response(JSON.stringify(bad ? { success: false, message: out.__error } : { success: true, data: out === undefined ? null : out }), { status: bad ? out.status : 200, headers: { "Content-Type": "application/json" } }));
}, 5));
window.confirm = () => true;`;

// Module "Production" → sub-module "Production TNA" (Line-wise TNA, TNA Reports) + a screen directly under it; module "Finance".
const GROUPS = [
  { title: "Production", items: [
    { title: "Production TNA", href: "#", items: [{ title: "Line-wise TNA", href: "/production-tracking/line-tna" }, { title: "TNA Reports", href: "/production-tracking/line-reports" }] },
    { title: "Production Overview", href: "/production-tracking" },
  ] },
  { title: "Finance", items: [{ title: "Vendor Bills", href: "/finance-erp/payable/vendor-bills-list" }] },
  { title: "Administration", items: [{ title: "Users & Roles", href: UR }] },
];
const ADMIN_ME = { ready: true, admin: true, legacy: false, screens: {}, governed: [] };
const role = (id, name, extra = {}) => ({ id, name, description: null, isSystem: false, managed: true, users: 1, grants: 0, legacyPermissions: 0, ...extra });
const fixture = (extra = {}) => ({
  me: ADMIN_ME, catalog: [], grants: {}, overrides: {},
  roles: [role("r0", "Admin", { isSystem: true, managed: false }), role("r1", "Store Keeper"), role("r2", "Old Clerk", { managed: false, legacyPermissions: 12 })],
  users: [{ id: "u2", name: "Sara Store", email: "sara@test", isActive: true, department: null, branch: "Main", roles: [{ id: "r1", name: "Store Keeper", isSystem: false }], overrides: 0 }],
  effective: { user: { id: "u2", name: "Sara Store" }, admin: false, legacy: false, roles: [], labels: { view: "View", edit: "Edit" }, backendPermissions: [],
    screens: [
      { key: "production-tracking.line-tna", title: "Line-wise TNA", href: "/production-tracking/line-tna", parentKey: "sub:Production/Production TNA", closedBy: null, actions: { view: { allowed: true, via: ["Store Keeper"], denied: false }, edit: { allowed: false, via: [], denied: true } } },
      { key: "production-tracking", title: "Production Overview", href: "/production-tracking", parentKey: "mod:Production", closedBy: "View not given", actions: { view: { allowed: false, via: [], denied: false } } },
    ] },
  ...extra,
});

describe("Users & Roles (browser, StrictMode)", { skip: !findBrowser() && "no Chrome / Edge found" }, () => {
  let css; let js; let page = null;
  before(async () => { css = await compileAppCss(FRONTEND); });
  afterEach(async () => {
    if (!page) return;
    const errors = page.consoleErrors;
    await page.close(); page = null;
    assert.deepEqual(errors, [], "no page errors");
  });
  const boot = async (state) => {
    js ??= bundle(path.join(FRONTEND, "scripts", "fixtures", "plm-templates-workspace.harness.tsx"), { stubs: STUBS });
    page = await openPage(`<!doctype html><meta charset="utf-8"><style>${css.replace(/<\/style/g, "<\\/style")}</style><body><div id="ws-root"></div><script>sessionStorage.clear();window.__groups = ${JSON.stringify(GROUPS)};window.__state = ${JSON.stringify(state)};${SERVER}</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`, { width: 1600, height: 1000 });
    await page.waitFor(`!!window.__ws && window.__ws.hydrated()`, { timeout: 30000, label: "workspace hydrated" });
    await page.evaluate(`window.__ws.open(${JSON.stringify(UR)})`);
  };
  const shot = async (name) => { if (process.env.UR_SHOT_DIR) await page.screenshot(path.join(process.env.UR_SHOT_DIR, name)); };
  const reqs = (method, re) => page.evaluate(`(window.__req || []).filter((r) => r.method === ${JSON.stringify(method)} && new RegExp(${JSON.stringify(re)}).test(r.path))`);
  const label = (l) => `document.querySelector('[aria-label=${JSON.stringify(l)}]')`;
  const checked = (l) => page.evaluate(`${label(l)}.getAttribute('data-state') === 'checked'`);
  const set = (l, value) => page.evaluate(`(() => { const el = ${label(l)}; const proto = { TEXTAREA: HTMLTextAreaElement, SELECT: HTMLSelectElement }[el.tagName] || HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); })()`);
  const btn = (text) => `[...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === ${JSON.stringify(text)}).pop()`;
  const settled = () => page.waitFor(`document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity)`, { timeout: 5000, label: "animations finished" });
  const press = async (text) => {
    await settled();
    await page.waitFor(`(() => { const b = ${btn(text)}; return !!b && !b.disabled; })()`, { timeout: 8000, label: `button ${text} ready` });
    await page.click(btn(text));
  };
  const tab = async (name) => {
    const t = `[...document.querySelectorAll('[role="tab"]')].find((b) => b.textContent.trim() === ${JSON.stringify(name)})`;
    await page.waitFor(`!!(${t})`, { label: `tab ${name}` });
    await page.evaluate(`(() => { const t = ${t}; t.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); t.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })); t.click(); })()`);
  };
  const toast = (kind, re) => page.waitFor(`(window.__toasts || []).some(([k, m]) => k === ${JSON.stringify(kind)} && ${re}.test(m))`, { timeout: 5000, label: `toast ${re}` });

  it("1. the catalog is the live menu: Module → Sub-module → Screen, synced when the screen opens", async () => {
    await boot(fixture());
    await page.waitFor(`!!document.querySelector('[data-access-matrix]')`, { timeout: 20000, label: "matrix" });
    const [sync] = await reqs("POST", "/access/catalog/sync$");
    assert.deepEqual(sync.body.nodes.map((n) => [n.kind, n.key, n.parentKey]), [
      ["module", "mod:Production", null],
      ["submodule", "sub:Production/Production TNA", "mod:Production"],
      ["screen", "production-tracking.line-tna", "sub:Production/Production TNA"],
      ["screen", "production-tracking.line-reports", "sub:Production/Production TNA"],
      ["screen", "production-tracking", "mod:Production"],
      ["module", "mod:Finance", null],
      ["screen", "finance-erp.payable.vendor-bills-list", "mod:Finance"],
      ["module", "mod:Administration", null],
      ["screen", "administration.users-roles", "mod:Administration"],
    ]);
    // The first non-system role is open; modules start collapsed and closed.
    await page.waitFor(`document.querySelectorAll('[data-gate]').length === 3`, { label: "gate rows" });
    assert.equal(await page.evaluate(`document.querySelector('[data-role-item][aria-current="true"]').dataset.roleItem`), "Store Keeper");
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-stat]')].map((e) => e.innerText.replace(/\\s+/g, ' '))`),
      ["1 Users", "3 Roles", "5 Screens", "3 Modules", "0 Granted screens (all roles)"]);
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-gate]')].map((r) => r.dataset.gate)`), ["mod:Production", "mod:Finance", "mod:Administration"]);
    assert.equal(await checked("Production access"), false);
  });

  it("2. a role's matrix: gates, View needed for the rest, row / column select-all, report screens offer only their actions; Save sends the grants", async () => {
    await boot(fixture());
    await page.waitFor(`!!document.querySelector('[data-access-matrix]')`, { timeout: 20000, label: "matrix" });
    await press("Expand all");
    await page.waitFor(`!!${label("Line-wise TNA Edit")}`, { label: "screens shown" });
    await page.click(label("Production access"));
    await page.click(label("Production TNA access"));
    await page.click(label("Line-wise TNA Edit"));
    assert.equal(await checked("Line-wise TNA View"), true, "an action ticks View too");
    await page.click(label("Line-wise TNA Reallocate"));
    assert.equal(await page.evaluate(`!!${label("TNA Reports Edit")}`), false, "a report screen has no Edit");
    await page.click(label("All shown screens Export"));
    assert.equal(await checked("Vendor Bills Export"), true);
    assert.equal(await checked("Vendor Bills View"), true);
    await page.click(label("Vendor Bills View"));
    assert.equal(await checked("Vendor Bills Export"), false, "taking View clears the row");
    assert.doesNotMatch(await page.evaluate(`document.querySelector('[data-screen="production-tracking"]').className`), /opacity/, "no dim: Production is open");
    await shot("users-roles-matrix.png");
    await press("Save Changes");
    await toast("success", "/Store Keeper: access saved/");
    const [save] = await reqs("PUT", "/access/roles/r1/matrix$");
    const g = save.body.grants;
    assert.deepEqual(Object.keys(g).sort(), ["administration.users-roles", "mod:Production", "production-tracking", "production-tracking.line-reports", "production-tracking.line-tna", "sub:Production/Production TNA"]);
    assert.deepEqual([...g["production-tracking.line-tna"]].sort(), ["edit", "export", "view", "x:reallocate"]);
    assert.deepEqual(g["mod:Production"], ["access"]);
    assert.equal(g["mod:Finance"], undefined, "Finance stays closed");
  });

  it("3. a closed module dims its screens; the system role is read-only; roles are created from a copy", async () => {
    await boot(fixture({ grants: { r1: { "production-tracking": ["view"] } } }));
    await page.waitFor(`!!document.querySelector('[data-access-matrix]')`, { timeout: 20000, label: "matrix" });
    await press("Expand all");
    await page.waitFor(`!!document.querySelector('[data-screen="production-tracking"]')`, { label: "screen" });
    assert.match(await page.evaluate(`document.querySelector('[data-screen="production-tracking"]').className`), /opacity-55/, "Production closed → its screen dimmed");
    await page.click(`document.querySelector('[data-role-item="Admin"]')`);
    await page.waitFor(`!!document.body.innerText.match(/always has full access to every module/)`, { label: "system note" });
    assert.equal(await page.evaluate(`${label("Production access")}.disabled`), true);
    assert.equal(await page.evaluate(`!${btn("Save Changes")}`), true, "no Save for the system role");
    assert.match(await page.evaluate(`document.querySelector('[data-role-item="Old Clerk"]').innerText`), /Legacy/);
    await page.click(`document.querySelector('[data-role-item="Store Keeper"]')`);
    await page.waitFor(`document.querySelector('[data-role-title]')?.textContent === "Store Keeper"`, { label: "Store Keeper open" });
    await press("Duplicate");
    await page.waitFor(`!!${label("Role name")}`, { label: "dialog" });
    assert.equal(await page.evaluate(`${label("Role name")}.value`), "Store Keeper (copy)");
    await set("Role name", "Store Supervisor");
    await press("Save");
    await toast("success", "/Role created/");
    const [created] = await reqs("POST", "/access/roles$");
    assert.deepEqual(created.body, { name: "Store Supervisor", description: null, copyFromRoleId: "r1" });
  });

  it("4. a user's own matrix: boxes show what the roles give; one click grants / denies for that user only; one Save", async () => {
    await boot(fixture({ grants: { r1: { "mod:Production": ["access"], "sub:Production/Production TNA": ["access"], "production-tracking.line-tna": ["view", "edit"] } } }));
    await page.waitFor(`!!document.querySelector('[data-access-matrix]')`, { timeout: 20000, label: "matrix" });
    await tab("Users");
    await page.waitFor(`!!document.querySelector('[data-user-row="sara@test"]')`, { label: "users" });
    await page.click(`document.querySelector('[data-user-row="sara@test"]')`);
    await page.waitFor(`!!document.querySelector('[data-user-matrix]')`, { label: "user matrix" });
    await press("Expand all");
    await page.waitFor(`!!${label("Line-wise TNA Edit")}`, { label: "screens shown" });
    const cell = (l) => page.evaluate(`${label(l)}.dataset.cell`);
    assert.equal(await cell("Line-wise TNA View"), "role");
    assert.equal(await cell("Line-wise TNA Edit"), "role");
    assert.equal(await cell("Line-wise TNA Approve"), "off");
    assert.equal(await cell("Finance access"), "off");
    assert.match(await page.evaluate(`${label("Line-wise TNA Edit")}.title`), /from Store Keeper — click to deny it for Sara Store only/);
    await page.click(label("Line-wise TNA Edit"));
    await page.click(label("Line-wise TNA Approve"));
    await page.click(label("Production Overview Export")); // an action ticks View too
    assert.equal(await cell("Line-wise TNA Edit"), "deny");
    assert.equal(await cell("Line-wise TNA Approve"), "grant");
    assert.equal(await cell("Production Overview View"), "grant");
    assert.match(await page.evaluate(`document.querySelector('[data-user-summary]').innerText`), /opens 2 of 5 screens · 4 exceptions/);
    await page.click(label("Line-wise TNA Approve")); // again → back to the role
    assert.equal(await cell("Line-wise TNA Approve"), "off");
    // A legacy role hides the matrix (the user sees the full menu); Admin can't be limited.
    await page.click(label("Role Old Clerk"));
    await page.waitFor(`!!document.querySelector('[data-user-note="legacy"]')`, { label: "legacy note" });
    await page.click(label("Role Old Clerk"));
    await page.click(label("Role Admin"));
    await page.waitFor(`!!document.querySelector('[data-user-note="admin"]')`, { label: "admin note" });
    await page.click(label("Role Admin"));
    await page.waitFor(`!!document.querySelector('[data-user-matrix]')`, { label: "matrix back" });
    await press("Save");
    await toast("success", "/Sara Store: access saved/");
    assert.equal((await reqs("PUT", "/access/users/u2/roles$")).length, 0, "roles unchanged → not sent");
    const [ov] = await reqs("PUT", "/access/users/u2/overrides$");
    assert.deepEqual(ov.body.overrides.map((o) => `${o.nodeKey}|${o.action}|${o.effect}`).sort(),
      ["production-tracking.line-tna|edit|deny", "production-tracking|export|grant", "production-tracking|view|grant"]);
    await page.click(label("Role Old Clerk"));
    await press("Save");
    await page.waitFor(`(window.__req || []).some((r) => r.method === "PUT" && /\\/roles$/.test(r.path))`, { label: "roles saved" });
    const [roles] = await reqs("PUT", "/access/users/u2/roles$");
    assert.deepEqual(roles.body.roleIds.sort(), ["r1", "r2"]);
  });

  it("6. Approval Matrix: a screen's amount bands, levels in order and the roles that approve each; Save sends them", async () => {
    const scr = (screenKey, screenName, group, extra = {}) => ({ screenKey, screenName, group, approvalRequired: false, selfApprovalAllowed: false, updatedAt: null, bands: [], pending: 0, ...extra });
    await boot(fixture({ approvalScreens: [
      scr("/legacy-erp/purchase-orders-list", "Purchase Orders", "Purchase", { pending: 2 }),
      scr("/legacy-erp/inventory-receipts-list", "Purchase Receipt", "Inventory Receipts", { approvalRequired: true }),
    ] }));
    await page.waitFor(`!!document.querySelector('[data-access-matrix]')`, { timeout: 20000, label: "matrix" });
    await page.click(`document.querySelector('[data-main-tab="approvals"]')`);
    await page.waitFor(`!!document.querySelector('[data-approval-screen="Purchase Orders"]')`, { label: "approval screens" });
    assert.match(await page.evaluate(`document.querySelector('[data-approval-screen="Purchase Orders"]').innerText`), /No approval[\s\S]*2 pending/);
    assert.match(await page.evaluate(`document.querySelector('[data-approval-screen="Purchase Receipt"]').innerText`), /Single step/);
    await page.click(label("Approval required"));
    await press("Set up levels");
    await page.waitFor(`!!document.querySelector('[data-band="1"]')`, { label: "band 1" });
    const addRole = async (lvl, name) => {
      await page.click(label(`Add approver to band ${lvl}`));
      await page.waitFor(`!!document.querySelector('[data-role-option="${name}"]')`, { label: `role option ${name}` });
      await page.click(`document.querySelector('[data-role-option="${name}"]')`);
      await page.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      await page.waitFor(`!document.querySelector('[data-role-option]')`, { label: "picker closed" });
    };
    assert.match(await page.evaluate(`document.querySelector('[data-problems]').innerText`), /choose who approves it/);
    await addRole("1 level 1", "Store Keeper");
    await page.click(label("Add level to band 1"));
    await addRole("1 level 2", "Admin");
    await press("Add amount band");
    await page.waitFor(`!!document.querySelector('[data-band="2"]')`, { label: "band 2" });
    await set("Band 1 up to", "500000");
    await page.click(label("Remove band 1 level 2")); // small amounts: Store Keeper only
    assert.equal(await page.evaluate(`!!document.querySelector('[data-problems]')`), false, "nothing missing");
    await set("Try an amount", "750000");
    assert.match(await page.evaluate(`document.querySelector('[data-route]').innerText`), /L1: Store Keeper[\s\S]*L2: Admin[\s\S]*Approved/);
    await set("Try an amount", "1000");
    assert.doesNotMatch(await page.evaluate(`document.querySelector('[data-route]').innerText`), /L2/);
    await press("Save Changes");
    await toast("success", "/Purchase Orders: approval saved/");
    const [put] = await reqs("PUT", "/approval-matrix$");
    assert.deepEqual(put.body, { screenKey: "/legacy-erp/purchase-orders-list", approvalRequired: true, selfApprovalAllowed: false, bands: [
      { upToAmount: 500000, levels: [{ level: 1, roleIds: ["r1"] }] },
      { upToAmount: null, levels: [{ level: 1, roleIds: ["r1"] }, { level: 2, roleIds: ["r0"] }] },
    ] });
    assert.match(await page.evaluate(`document.querySelector('[data-approval-screen="Purchase Orders"]').innerText`), /2 amount bands · up to 2 levels/);
    await shot("approval-matrix.png");
  });

  it("5. page guard: a managed user without View on the screen gets 'no access'; with View the screen opens", async () => {
    await boot(fixture({ me: { ready: true, admin: false, legacy: false, screens: { "production-tracking": ["view"] }, governed: ["/production-tracking", UR] } }));
    await page.waitFor(`!!document.querySelector('[data-no-screen-access]')`, { timeout: 20000, label: "no access" });
    assert.equal((await reqs("POST", "/access/catalog/sync$")).length, 0, "the screen never mounted");
    await page.close(); page = null;
    await boot(fixture({ readOnly: true, me: { ready: true, admin: false, legacy: false, screens: { "administration.users-roles": ["view"] }, governed: [UR] },
      catalog: [{ key: "mod:Administration", kind: "module", parentKey: null, title: "Administration", href: null, actions: ["access"], backend: [] },
        { key: "administration.users-roles", kind: "screen", parentKey: "mod:Administration", title: "Users & Roles", href: UR, actions: ["view"], backend: [] }] }));
    await page.waitFor(`!!document.body.innerText.match(/Read only/)`, { timeout: 20000, label: "read-only screen" });
    assert.ok((await reqs("GET", "/access/catalog$")).length >= 1, "without roles:manage the stored catalog is shown");
  });
});
