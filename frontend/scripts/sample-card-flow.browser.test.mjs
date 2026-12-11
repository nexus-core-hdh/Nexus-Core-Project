// Sample Card → Start Sampling Flow and the schedule sidebar, in the REAL Sample Card page (headless Chrome/Edge,
// React.StrictMode as `next dev` renders it) against a fake backend (window.__db) that keeps what is saved and
// schedules with the REAL shared scheduler (lib/plm/sample-flow-schedule.ts). What the SERVER enforces (Department
// + company filtering, recomputation, idempotency, transactions) is covered by the backend suite
// (nexuscore-backend: npm run test:sample-flow); this suite covers the screen: the dialog sequence, live dates,
// resources, delete rules, what is sent on OK, no writes before OK, retries, and the sidebar + its actions.
// Run: node --test scripts/sample-card-flow.browser.test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { bundle, findBrowser, openPage } from "./browser-harness.mjs";
import { compileAppCss } from "./grid-scroll-probe.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const browser = findBrowser();

const API_STUB = String.raw`
const db = () => window.__db;
const clone = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v));
const out = (v, ms = 5) => new Promise((r) => setTimeout(() => r(clone(v)), ms));
const fail = (m, ms = 5) => new Promise((_r, rej) => setTimeout(() => rej(new Error(m)), ms));
const log = (w) => { (window.__calls = window.__calls || []).push(clone(w)); };
const today = () => "2026-12-01";
// Builds the flow the server would save (same scheduler), in dependency order.
function buildFlow(cardId, d, prev) {
  const det = db().details[d.templateId];
  const choice = new Map((d.tasks || []).map((t) => [t.key, t]));
  const kept = det.lines.filter((l) => (l.sampleTypeId == null || d.sampleTypeIds.includes(l.sampleTypeId)) && !choice.get(l.key)?.deleted);
  const dur = (l) => { const c = choice.get(l.key); return c && c.duration !== undefined ? c.duration : l.duration; };
  // Previous Order No: the user's for this flow when sent (null / "" = none), else the template line's — as the server does.
  const prevOf = (l) => { const c = choice.get(l.key); return c && c.previousOrderNo !== undefined ? (String(c.previousOrderNo ?? "").trim() || null) : l.previousOrderNo; };
  const s = window.__computeSchedule(kept.map((l) => ({ key: l.key, itemNo: l.itemNo, previousOrderNo: prevOf(l), duration: dur(l), start: choice.get(l.key)?.start ?? null })), d.startDate, db().workingDays);
  if (s.errors.length) throw new Error(s.errors.join(" "));
  const byKey = new Map(kept.map((l) => [l.key, l]));
  const prevTasks = new Map(((prev && prev.tasks) || []).map((t) => [t.templateLineId, t]));
  return {
    id: "flow-" + (db().flows.length + 1) + (d.colorwayId ? "-" + d.colorwayId : ""), sampleCardId: cardId, version: prev ? prev.version + 1 : 1, status: "active", stage: "planned",
    template: { id: det.template.id, code: det.template.code, name: det.template.name },
    sampleTypes: det.sampleTypes.filter((t) => d.sampleTypeIds.includes(t.id)),
    startDate: d.startDate, deliveryDate: s.deliveryDate, sampleQuantity: d.sampleQuantity, currentTaskId: null,
    tasks: s.tasks.map((x) => { const l = byKey.get(x.key); const c = choice.get(l.key); const p = prevTasks.get(l.key);
      return { id: "t-" + l.key + "-" + (prev ? prev.version + 1 : 1), itemNo: l.itemNo, previousOrderNo: prevOf(l), previousItemNo: x.predecessorItemNo, templateLineId: l.key, sampleType: l.sampleType, process: l.process,
        explanation: l.explanation, resource: resourceFor(l, c),
        mandatory: l.mandatory, duration: dur(l), plannedStart: x.start, plannedEnd: x.end, status: p ? p.status : "planned", plmTask: null }; }),
  };
}
// The server's rule (sample-flow.service.ts): a chosen Resource Card wins, then a chosen Employee, else the template's.
function resourceFor(l, c) {
  if (c && c.resourceId != null) { const r = db().resourceCards.find((x) => x.id === c.resourceId); return { kind: "resource", id: r.id, code: r.code, name: r.explanation, resourceType: r.resourceType, inUse: true }; }
  if (c && c.resourceEmployeeId) { const e = db().employees.find((x) => x.id === c.resourceEmployeeId); return { kind: "employee", id: e.id, code: e.employeeNumber, name: e.name }; }
  if (c && (c.resourceId === null || c.resourceEmployeeId === null)) return null;
  return l.resource;
}
const refreshStage = (f) => { const cur = f.tasks.filter((t) => t.status === "started").pop(); f.currentTaskId = cur ? cur.id : null;
  f.progress = { completed: f.tasks.filter((t) => t.status === "completed").length, total: f.tasks.length };
  f.stage = f.tasks.every((t) => t.status === "completed") ? "completed" : f.tasks.some((t) => t.status !== "planned") ? "started" : "planned"; return f; };
const active = () => db().flows.find((f) => f.status === "active") || null;
// A flow action names its flow (with Colorway flows a card has several active ones).
const flowOf = (fid) => db().flows.find((f) => f.id === fid && f.status === "active");
// Colorway flows (db().colorwayFlows, the staged migration applied): like the server, every active flow, and the
// card's saved Colorways (identity = swatchCardId) each with its active flow's id.
const cardColorways = () => (db().card.colorways || []).map((c) => ({ id: c.swatchCardId, name: c.colorName || c.swatchCardId, pantoneCode: c.pantoneCode || null,
  flowId: (db().flows.find((f) => f.status === "active" && f.colorway && f.colorway.id === c.swatchCardId) || {}).id || null }));
const activeFlows = () => { const order = (f) => { const i = (db().card.colorways || []).findIndex((c) => f.colorway && c.swatchCardId === f.colorway.id); return f.colorway ? (i < 0 ? 1e5 : i) : 1e6; };
  return db().flows.filter((f) => f.status === "active").sort((a, b) => order(a) - order(b)); };
const sampleFlows = {
  forCard: (id) => { log(["forCard", id]); if (db().forCardError) return fail(db().forCardError);
    if (db().available === false) return out({ available: false, message: "The sampling flow isn't available yet: migration 20261201000000_sample_flow is not applied.", flow: null, versions: 0 });
    if (db().colorwayFlows) { const flows = activeFlows(); return out({ available: true, message: null, colorwayFlows: true, colorwayMessage: null, colorways: cardColorways(), flows, flow: flows[0] || null, versions: db().flows.length }); }
    return out({ available: true, message: null, flow: active(), versions: db().flows.length }); },
  templates: (id, search) => { log(["templates", id, search || ""]); if (db().templatesError) return fail(db().templatesError);
    if (db().templatesSessionExpired) return new Promise((_r, rej) => setTimeout(() => rej(Object.assign(new Error("Your session has expired. Sign in again to continue."), { status: 401, sessionExpired: true })), 5));
    const dep = db().card.departmentId; if (!dep) return out({ department: null, templates: [], message: "This Sample Card has no Department. Choose its Department and save the card, then start the sampling flow." });
    const q = (search || "").toLowerCase();
    return out({ department: db().departments.find((x) => x.id === dep), message: null, templates: db().templates.filter((t) => t.departmentId === dep && (!q || (t.code + " " + t.name).toLowerCase().includes(q))) }); },
  // Like the server: the template detail carries the company's Working Days, and Confirm schedules with them.
  template: (id, tid) => { log(["template", id, tid]); return out({ ...db().details[tid], workingDays: db().workingDays }); },
  create: (id, d) => { log(["create", id, d]); if (db().createError) return fail(db().createError, 50);
    const seen = db().flows.find((f) => f.requestKey === d.requestKey); if (seen) return out(seen, 50);
    let prev = null; let colorway = null;
    if (db().colorwayFlows) {
      if (d.previousFlowId) { prev = flowOf(d.previousFlowId); if (!prev) return fail("The flow being revised is no longer the active flow of this Sample Card.");
        colorway = prev.colorway || null; if (d.colorwayId && d.colorwayId !== (colorway && colorway.id)) return fail("A revision keeps its flow's Colorway; it can't be changed."); }
      else { const c = cardColorways().find((x) => x.id === d.colorwayId); if (!d.colorwayId) return fail("Select a Colorway."); if (!c) return fail("That Colorway is not on this Sample Card.");
        if (c.flowId) return fail("Colorway " + c.name + " already has an active sampling flow."); colorway = { id: c.id, name: c.name }; }
    } else if (d.previousFlowId) prev = active(); else if (active()) return fail("This Sample Card already has an active sampling flow.");
    try { const f = buildFlow(id, d, prev); if (prev) prev.status = "revised"; f.requestKey = d.requestKey; if (db().colorwayFlows) f.colorway = colorway; db().flows.push(f); return out(refreshStage(f), 50); } catch (e) { return fail(e.message); } },
  nextStep: (fid, day, mode) => { log(mode ? ["nextStep", fid, day, mode] : ["nextStep", fid, day]); const f = flowOf(fid); const s = f.tasks.filter((t) => t.status === "started").pop();
    if (s && mode !== "continue") s.status = mode === "cancel" ? "cancelled" : "completed";
    const n = f.tasks.find((t) => t.status === "planned"); if (n) n.status = "started"; return out(refreshStage(f)); },
  completeTask: (fid, tid, day) => { log(["completeTask", fid, tid, day]); const f = flowOf(fid); f.tasks.find((t) => t.id === tid).status = "completed"; return out(refreshStage(f)); },
  cancelTask: (fid, tid, day) => { log(["cancelTask", fid, tid, day]); const f = flowOf(fid); f.tasks.find((t) => t.id === tid).status = "cancelled"; return out(refreshStage(f)); },
  deleteTask: (fid, tid) => { log(["deleteTask", fid, tid]); const f = flowOf(fid); f.tasks = f.tasks.filter((t) => t.id !== tid); return out(refreshStage(f)); },
  setTaskStart: (fid, tid, start) => { log(["setTaskStart", fid, tid, start]); const f = flowOf(fid); f.tasks.find((t) => t.id === tid).plannedStart = start; return out(refreshStage(f)); },
  previousStep: (fid) => { log(["previousStep", fid]); const f = flowOf(fid); const s = f.tasks.find((t) => t.status === "started"); if (s) s.status = "planned";
    const c = f.tasks.filter((t) => t.status === "completed").pop(); if (c) c.status = "started"; return out(refreshStage(f)); },
  cancel: (fid) => { log(["cancel", fid]); flowOf(fid).status = "cancelled"; return out({ id: fid, status: "cancelled" }); },
  requestTask: (fid, tid) => { log(["requestTask", fid, tid]); const t = flowOf(fid).tasks.find((x) => x.id === tid); const was = !!t.plmTask; t.plmTask = t.plmTask || { id: "pt-" + tid, taskNumber: "TSK-2026-001", status: "pending" }; return out({ created: !was, plmTask: t.plmTask }); },
};
const known = {
  "plmApi.sampleCards.get": () => out(db().card),
  // Like the server: currentAccountId is stored as the link and returned as currentAccount.
  "plmApi.sampleCards.update": (id, d) => { log(["updateCard", id, d]); if (db().updateError) return fail(db().updateError); const { currentAccountId, ...rest } = d; Object.assign(db().card, rest);
    if (currentAccountId !== undefined) db().card.currentAccount = currentAccountId == null ? null : (db().accounts || []).find((a) => a.id === Number(currentAccountId)) || null; return out(db().card); },
  "plmApi.customerAccounts": (search) => out((db().accounts || []).filter((a) => !search || (a.code + " " + a.name).toLowerCase().includes(String(search).toLowerCase()))),
  "plmApi.sampleCards.createStyleCard": (id) => { log(["createStyleCard", id]); return out({ id: "style-1", styleNumber: "STY-1" }); },
  "plmApi.sampleTypes.list": () => out([{ id: "sct-1", name: "Proto" }]),
  "plmApi.departments.list": () => out(db().departments),
  "plmApi.employees.list": () => out(db().employees),
  "plmApi.templates.resourceLinkStatus": () => out({ available: !!db().resourceLink }),
  "legacyErpApi.resourceCards.list": (search, _paging, f) => { log(["resourceCards", search || "", f || {}]); const q = (search || "").toLowerCase();
    return out({ rows: db().resourceCards.filter((r) => (!f?.inUse || r.inUse) && (!q || (r.code + " " + r.explanation).toLowerCase().includes(q))), total: 0, pageCount: 1 }); },
};
const deep = (p) => new Proxy(function () {}, {
  get: (_t, k) => {
    if (k === "then") return undefined;
    if (p === "plmApi" && k === "sampleFlows") return sampleFlows;
    return deep(p + "." + String(k));
  },
  apply: (_t, _this, args) => (known[p] ? known[p](...args) : (/\.(create|update|upsert|delete|remove|save|duplicate)/i.test(p) && log(["unexpected", p]), out([]))),
});
module.exports = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? true : k === "plmApi" ? deep("plmApi") : deep(String(k))) });
`;
const STUBS = {
  "@/lib/nexuscore-api": API_STUB,
  "@/lib/api": `const out = (v) => Promise.resolve(v); const deep = (p) => new Proxy(function () {}, { get: (_t, k) => (k === "then" ? undefined : deep(p + "." + String(k))), apply: () => out([]) });
    module.exports = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? true : k === "API_BASE_URL" ? "/api/v1" : k === "settingsApi" ? { getCurrentSettings: async () => ({}), updateCurrentSettings: async () => ({}) } : deep(String(k))) });`,
  "@/lib/auth": `exports.getCurrentUser = () => ({ id: "u1", branchId: "b1" }); exports.getAuthToken = () => "t";`,
  "next/navigation": `exports.useSearchParams = () => new URLSearchParams(window.__search || ""); exports.usePathname = () => "/plm/sample-cards";
    exports.useRouter = () => ({ push() {}, replace() {}, back() {}, prefetch() {} }); exports.useParams = () => ({}); exports.redirect = () => {}; exports.notFound = () => {};`,
  "@/lib/workspace/navigate": `const nav = (k) => (_r, href) => (window.__nav = window.__nav || []).push([k, href]);
    exports.navigateOrOpenTab = nav("open"); exports.openListTab = nav("list"); exports.replaceWorkspaceUrl = () => {};`,
  "./registry.generated": `exports.GENERATED_WORKSPACE_MODULES = []; exports.GENERATED_RECORD_ROUTES = [];`,
  "next/link": `const React = require("react"); module.exports = React.forwardRef(({ href, children, prefetch, ...p }, ref) => React.createElement("a", { ...p, ref, href: typeof href === "string" ? href : "#" }, children)); module.exports.default = module.exports;`,
  "next/image": `const React = require("react"); module.exports = (p) => React.createElement("img", { src: p.src, alt: p.alt }); module.exports.default = module.exports;`,
  sonner: `const t = (k) => (m) => (window.__toasts = window.__toasts || []).push([k, String(m)]); exports.toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning") }); exports.Toaster = () => null;`,
};
const { builtinModules } = await import("node:module");
for (const m of builtinModules) if (!m.startsWith("_") && !(m in STUBS)) STUBS[m] = `module.exports = {};`;
for (const m of ["bufferutil", "utf-8-validate", "ws", "canvas", "encoding"]) STUBS[m] = `module.exports = {};`;

// ── data: a card of department 002, its templates; lines as the PLM Template keeps them ──
const ST = { init: { id: "st-1", code: "0001", name: "Initial Sample" }, lab: { id: "st-2", code: "0002", name: "Lab Dips" }, sob: { id: "st-3", code: "0003B", name: "Strike-Off - Embroidery" } };
const P = (id, code, name) => ({ id, code, name });
const emp = [{ id: "e1", employeeNumber: "13035", name: "Asim Ali" }, { id: "e2", employeeNumber: "11827", name: "Ans Munir" }];
const line = (itemNo, st, proc, duration, previousOrderNo = null, extra = {}) => ({ key: `L${itemNo}`, itemNo, previousOrderNo, sampleTypeId: st?.id ?? null, sampleType: st, process: proc, explanation: proc ? `${proc.name} work` : null, mandatory: false, duration, resource: null, ...extra });
const MAIN = {
  template: { id: "tpl-main", code: "40000001", name: "Initial Sample", department: { code: "002", name: "Development" } },
  sampleTypes: [{ ...ST.init, tasks: 4 }, { ...ST.lab, tasks: 1 }, { ...ST.sob, tasks: 1 }],
  lines: [
    line(1, ST.init, P("p8", "008", "YARN (IN HOUSE)"), 5, null, { mandatory: true, resource: { kind: "employee", id: "e1", code: "13035", name: "Asim Ali" } }),
    line(2, ST.init, P("p10", "010", "Yarn Dyeing"), 5, "1", { resource: { kind: "employee", id: "e2", code: "11827", name: "Ans Munir" } }),
    line(3, ST.init, P("p11", "011", "Knitting"), 5, "2"),
    line(4, ST.lab, P("p20", "020", "Lab Dip"), 3, null),
    line(5, null, P("p15", "015", "Cutting"), 2, "3"),
    line(6, ST.sob, P("p28", "028", "Embroidery"), 3, null),
    line(7, ST.init, P("p12", "012", "Washing"), 3, "2"),
  ],
};
const CYCLE = {
  template: { id: "tpl-cycle", code: "40000011", name: "Broken", department: { code: "002", name: "Development" } },
  sampleTypes: [{ ...ST.init, tasks: 2 }],
  lines: [line(1, ST.init, P("p8", "008", "YARN"), 1, "2"), line(2, ST.init, P("p10", "010", "Dyeing"), 1, "1")],
};
const freshDb = (extra = {}) => ({
  card: { id: "card-1", sampleNumber: "CA-00324", title: "NEW DEVELOPMENT PPC", sampleTypeId: "sct-1", status: "draft", departmentId: "d2", sizes: [], colorways: [], attachments: [], images: [] },
  departments: [{ id: "d2", code: "002", name: "Development" }, { id: "d9", code: "009", name: "Sales" }],
  employees: emp,
  // Resource Cards (MA_Resource) — offered by Assign Resource only once the link migration is applied (resourceLink).
  resourceLink: false,
  resourceCards: [
    { id: 501, code: "13035", explanation: "Asim Ali", resourceType: 1, resourceTypeName: "Employee", inUse: true },
    { id: 502, code: "M-07", explanation: "Knitting machine 7", resourceType: 3, resourceTypeName: "Machine", inUse: true },
    { id: 503, code: "OLD-1", explanation: "Retired machine", resourceType: 3, resourceTypeName: "Machine", inUse: false },
  ],
  templates: [
    { id: "tpl-main", code: "40000001", name: "Initial Sample", departmentId: "d2", department: { code: "002" } },
    { id: "tpl-cycle", code: "40000011", name: "Broken", departmentId: "d2", department: { code: "002" } },
    { id: "tpl-sales", code: "50000001", name: "Initial Sample", departmentId: "d9", department: { code: "009" } },
  ],
  details: { "tpl-main": MAIN, "tpl-cycle": CYCLE },
  flows: [],
  // Current Accounts eligible as Customer (what GET plm/customer-accounts returns for this company).
  accounts: [{ id: 11, code: "C-0001", name: "Acme Customer Ltd", type: 1, eligible: true }, { id: 12, code: "CS-0001", name: "Both Ways Traders", type: 0, eligible: true }],
  // The company's Working Days. These scenarios use every day (the calendar-day baseline); the Working Days
  // scenario sets Monday–Saturday.
  workingDays: [0, 1, 2, 3, 4, 5, 6],
  ...extra,
});

let js;
const pages = [];
after(async () => { for (const p of pages) await p.close().catch(() => {}); });
async function open(db, { css = "", search = "id=card-1&mode=edit" } = {}) {
  js ??= bundle(path.join(FRONTEND, "scripts", "fixtures", "sample-card-flow.harness.tsx"), { stubs: STUBS });
  const page = await openPage(`<!doctype html><meta charset="utf-8"><style>${css.replace(/<\/style/g, "<\\/style")}</style><body><div id="root"></div><script>window.__db = ${JSON.stringify(db)}; window.__search = ${JSON.stringify(search)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`, { width: 1600, height: 1000 });
  pages.push(page);
  await page.waitFor(`!!document.querySelector('[data-sampling-sidebar]') && document.querySelector('[data-sampling-sidebar]').dataset.sidebarState !== "loading"`, { timeout: 60000, label: "sample card + sidebar ready" });
  return page;
}
const calls = (page, kind) => page.evaluate(`(window.__calls || []).filter((c) => !${JSON.stringify(kind || "")} || c[0] === ${JSON.stringify(kind || "")})`);
const writes = async (page) => (await calls(page)).filter((c) => ["create", "nextStep", "previousStep", "cancel", "requestTask", "completeTask", "cancelTask", "deleteTask", "setTaskStart", "updateCard", "unexpected"].includes(c[0]));
const btn = (label, root = "document") => `[...${root}.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
const step = (name) => `document.querySelector('[data-flow-step="${name}"]')`;
const setInput = (page, selector, value) => page.evaluate(`(() => { const el = ${selector}; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const gridRows = (page) => page.evaluate(`[...document.querySelectorAll('[data-request-tasks] tbody tr')].map((tr) => ({ item: Number(tr.dataset.taskItem), process: tr.children[1].textContent.trim(), resCode: tr.children[2].textContent.trim(), resName: tr.children[3].textContent.trim(), start: ((i) => (i && i.hasAttribute('data-dependent-start') ? i.value.split('-').reverse().join('.') : i?.value))(tr.children[4].querySelector('input')) || tr.children[4].textContent.trim(), duration: tr.children[5].querySelector('input').value, deleted: tr.children[7].querySelector('button')?.getAttribute('aria-checked') === 'true', note: tr.children[11].textContent.trim() }))`);
const delivery = (page) => page.evaluate(`document.querySelector('[data-delivery-date]').textContent.trim()`);

/** Start Sampling Flow → Yes → pick template → tick types → OK: lands on the Request Tasks grid. */
async function toTasks(page, { template = "tpl-main", types = ["st-1"] } = {}) {
  await page.click(btn("Start Sampling Flow"));
  await page.waitFor(`!!${step("confirm")}`, { label: "confirm dialog" });
  await page.click(btn("Yes"));
  await page.waitFor(`!!document.querySelector('[data-flow-step="template"] tr[data-template-id="${template}"]')`, { timeout: 10000, label: "template picker" });
  await page.click(`document.querySelector('[data-flow-step="template"] tr[data-template-id="${template}"]')`);
  await page.waitFor(`!!${step("types")}`, { timeout: 10000, label: "sample types" });
  for (const t of types) await page.click(`document.querySelector('[data-sample-type="${t}"] button[role=checkbox]')`);
  await page.click(btn("OK", step("types")));
  await page.waitFor(`!!document.querySelector('[data-request-tasks]')`, { timeout: 10000, label: "request tasks" });
}

describe("Sample Card — Start Sampling Flow (real page, StrictMode)", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  it("the header toolbar offers Start Sampling Flow first (before List, New, Save, Create Style Card) and it opens the same wizard; hidden with an active flow, in View mode or without the flow tables", async () => {
    const toolbar = `document.querySelector('[data-header-start-flow]')?.parentElement`;
    const page = await open(freshDb());
    const labels = await page.evaluate(`[...${toolbar}.children].map((el) => el.textContent.trim())`);
    assert.deepEqual(labels.slice(0, 1), ["Start Sampling Flow"], "first in the toolbar");
    assert.ok(["List", "New", "Save", "Create Style Card"].every((l) => labels.includes(l)), "List / New / Save / Create Style Card unchanged: " + labels.join(", "));
    assert.ok(labels.indexOf("List") > 0, "List comes after it");
    await page.click(`document.querySelector('[data-header-start-flow]')`);
    await page.waitFor(`!!${step("confirm")}`, { label: "the wizard's confirmation" });
    await page.click(btn("Yes"));
    await page.waitFor(`!!document.querySelector('[data-flow-step="template"] tr[data-template-id="tpl-main"]')`, { timeout: 10000, label: "template picker" });
    assert.deepEqual((await calls(page, "templates")).map((c) => c[1]), ["card-1"], "the selected Sample Card's id is passed to the wizard");
    assert.deepEqual(await writes(page), [], "opening the wizard writes nothing");

    const hidden = async (pg, why) => assert.equal(await pg.evaluate(`!!document.querySelector('[data-header-start-flow]')`), false, why);
    const withFlow = await open(freshDb());
    await toTasks(withFlow);
    await withFlow.click(btn("OK", step("tasks")));
    await withFlow.waitFor(`document.querySelector('[data-sampling-sidebar]').dataset.sidebarState === "flow"`, { timeout: 10000, label: "flow saved" });
    await hidden(withFlow, "an active flow is revised, not started again");
    await hidden(await open(freshDb(), { search: "id=card-1&mode=view" }), "View mode (no edit rights)");
    await hidden(await open(freshDb({ available: false })), "the flow tables are not there yet");
  });

  it("no flow yet: the sidebar shows an empty state with Start Sampling Flow; No on the confirmation closes it and writes nothing", async () => {
    const page = await open(freshDb());
    assert.equal(await page.evaluate(`document.querySelector('[data-sampling-sidebar]').dataset.sidebarState`), "empty");
    await page.click(btn("Start Sampling Flow"));
    await page.waitFor(`!!${step("confirm")}`, { label: "confirm" });
    assert.match(await page.evaluate(`${step("confirm")}.textContent`), /Would you like to confirm transaction\?/);
    await page.click(btn("No"));
    await page.waitFor(`!${step("confirm")}`, { label: "closed" });
    assert.deepEqual(await calls(page, "templates"), [], "the picker was never opened");
    assert.deepEqual(await writes(page), []);
  });

  it("Yes opens the PLM Templates picker of the card's Department (Flow Code / Explanation / Department Code); search is sent; picking shows its Sample Types", async () => {
    const page = await open(freshDb());
    await page.click(btn("Start Sampling Flow"));
    await page.click(btn("Yes"));
    await page.waitFor(`document.querySelector('[data-picker-state]')?.dataset.pickerState === "ready" && !!document.querySelector('[data-flow-step="template"] tbody tr')`, { timeout: 10000, label: "picker" });
    const rows = await page.evaluate(`[...document.querySelectorAll('[data-flow-step="template"] tbody tr')].map((tr) => [...tr.children].map((td) => td.textContent.trim()))`);
    assert.deepEqual(rows, [["40000001", "Initial Sample", "002"], ["40000011", "Broken", "002"]], "only department 002's templates (not 009's)");
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-flow-step="template"] thead th')].map((t) => t.textContent.trim())`), ["Flow Code", "Explanation", "Department Code"]);
    await setInput(page, `document.querySelector('[data-flow-step="template"] input[aria-label="Search templates"]')`, "broken");
    await page.waitFor(`document.querySelectorAll('[data-flow-step="template"] tbody tr').length === 1`, { timeout: 5000, label: "searched" });
    assert.ok((await calls(page, "templates")).some((c) => c[2] === "broken"));
    await page.click(`document.querySelector('[data-flow-step="template"] tr[data-template-id="tpl-cycle"]')`);
    await page.waitFor(`!!${step("types")}`, { label: "types" });
    assert.deepEqual(await writes(page), []);
  });

  it("a card without a Department: the picker explains it (no templates); unsaved changes block starting", async () => {
    const page = await open(freshDb({ card: { ...freshDb().card, departmentId: null } }));
    await page.click(btn("Start Sampling Flow"));
    await page.click(btn("Yes"));
    await page.waitFor(`!!document.querySelector('[data-picker-empty]')`, { timeout: 10000, label: "message" });
    assert.match(await page.evaluate(`document.querySelector('[data-picker-empty]').textContent`), /no Department/);

    const dirty = await open(freshDb());
    await setInput(dirty, `[...document.querySelectorAll('input')].find((i) => i.value === "NEW DEVELOPMENT PPC")`, "Changed name");
    await dirty.click(btn("Start Sampling Flow"));
    await dirty.waitFor(`(window.__toasts || []).some(([k, m]) => k === "error" && /unsaved changes/.test(m))`, { label: "blocked" });
    assert.equal(await dirty.evaluate(`!!${step("confirm")}`), false);
  });

  it("Sample Types: the template's types are listed; none selected is refused; only the selected types' tasks (plus untyped ones) are generated", async () => {
    const page = await open(freshDb());
    await page.click(btn("Start Sampling Flow"));
    await page.click(btn("Yes"));
    await page.waitFor(`!!document.querySelector('tr[data-template-id="tpl-main"]')`, { timeout: 10000, label: "picker" });
    await page.click(`document.querySelector('tr[data-template-id="tpl-main"]')`);
    await page.waitFor(`!!${step("types")}`, { label: "types" });
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-sample-type]')].map((tr) => tr.children[0].textContent.trim())`), ["0001 - Initial Sample", "0002 - Lab Dips", "0003B - Strike-Off - Embroidery"]);
    await page.click(btn("OK", step("types")));
    await page.waitFor(`/Select at least one Sample Type/.test(${step("types")}.textContent)`, { label: "validation" });
    await page.click(`document.querySelector('[data-sample-type="st-1"] button[role=checkbox]')`);
    await page.click(`document.querySelector('[data-sample-type="st-2"] button[role=checkbox]')`);
    await page.click(btn("OK", step("types")));
    await page.waitFor(`!!document.querySelector('[data-request-tasks]')`, { label: "tasks" });
    assert.deepEqual((await gridRows(page)).map((r) => r.item), [1, 2, 3, 4, 5, 7], "Initial Sample + Lab Dips + untyped item 5, in the template's own order; Strike-Off (6) left out");
    assert.deepEqual(await writes(page), [], "nothing saved yet");
  });

  it("Request Tasks: template values, dependency dates (start + duration + 1, branches), live recalculation and Delivery Date", async () => {
    const page = await open(freshDb());
    await toTasks(page);
    let rows = await gridRows(page);
    const by = () => Object.fromEntries(rows.map((r) => [r.item, r]));
    assert.deepEqual(rows.map((r) => [r.item, r.process, r.resCode, r.resName, r.duration]), [
      [1, "008-YARN (IN HOUSE)", "13035", "Asim Ali", "5"], [2, "010-Yarn Dyeing", "11827", "Ans Munir", "5"],
      [3, "011-Knitting", "", "", "5"], [5, "015-Cutting", "", "", "2"], [7, "012-Washing", "", "", "3"]], "the template's order (Item No), not the dependency order");
    await setInput(page, `document.querySelector('input[aria-label="Start of item 1"]')`, "2026-12-01");
    await page.waitFor(`document.querySelector('[data-delivery-date]').textContent.trim() === "22.12.2026"`, { label: "delivery" });
    rows = await gridRows(page);
    assert.deepEqual([by()[1].start, by()[2].start, by()[3].start, by()[7].start, by()[5].start], ["2026-12-01", "07.12.2026", "13.12.2026", "13.12.2026", "19.12.2026"], "items 3 and 7 both follow item 2");
    // A Duration change moves everything after it.
    await setInput(page, `document.querySelector('input[aria-label="Duration of item 2"]')`, "8");
    await page.waitFor(`document.querySelector('input[aria-label="Start of item 3"]').value === "2026-12-16"`, { label: "duration recalculated" });
    rows = await gridRows(page);
    assert.deepEqual([by()[7].start, by()[5].start, await delivery(page)], ["16.12.2026", "22.12.2026", "25.12.2026"]);
    // The Start Date moves the whole chain.
    await setInput(page, `document.querySelector('input[aria-label="Start of item 1"]')`, "2027-01-04");
    await page.waitFor(`document.querySelector('input[aria-label="Start of item 2"]').value === "2027-01-10"`, { label: "start recalculated" });
    assert.equal(await delivery(page), "28.01.2027");
    assert.deepEqual(await writes(page), []);
  });

  it("Previous Order No: clearing or changing it re-dates that task and everything after it (live), keeps resources, blocks loops / missing items without losing edits, and is saved", async () => {
    const page = await open(freshDb());
    await toTasks(page);
    const prevInput = (item) => `document.querySelector('input[aria-label="Previous Order No of item ${item}"]')`;
    const starts = async () => Object.fromEntries((await gridRows(page)).map((r) => [r.item, r.start]));
    const deliveryIs = (text, label) => page.waitFor(`document.querySelector('[data-delivery-date]').textContent.trim() === ${JSON.stringify(text)}`, { label });
    await setInput(page, `document.querySelector('input[aria-label="Start of item 1"]')`, "2026-12-01");
    await deliveryIs("22.12.2026", "baseline");
    assert.deepEqual(await page.evaluate(`[1, 2, 3, 7, 5].map((i) => document.querySelector('input[aria-label="Previous Order No of item ' + i + '"]').value)`), ["", "1", "2", "2", "3"], "the template's Previous Order No, editable");

    // 1) Clear Item 2's: it becomes a root on the Start Date; its followers 3, 7 and 5 move; Item 1 doesn't.
    await setInput(page, prevInput(2), "");
    await deliveryIs("16.12.2026", "recalculated after clearing");
    assert.deepEqual(await starts(), { 1: "2026-12-01", 2: "2026-12-01", 3: "07.12.2026", 7: "07.12.2026", 5: "13.12.2026" });
    assert.equal((await gridRows(page)).find((r) => r.item === 2).resName, "Ans Munir", "the resource is kept");
    assert.equal(await page.evaluate(`document.querySelector('button[aria-label="Delete item 2"]').disabled`), false, "a followed row can be removed (its followers are shifted)");

    // 2) Item 3 now follows Item 7 instead: only that branch (3 → 5) moves.
    await setInput(page, prevInput(3), "7");
    await deliveryIs("20.12.2026", "recalculated after changing");
    assert.deepEqual(await starts(), { 1: "2026-12-01", 2: "2026-12-01", 7: "07.12.2026", 3: "11.12.2026", 5: "17.12.2026" });

    // 3) A loop (2 → 3 → 7 → 2) and a missing item: row errors, no Delivery Date, OK refused, edits kept.
    await setInput(page, prevInput(2), "3");
    await page.waitFor(`/Circular dependency/.test(document.querySelector('[data-task-item="2"] [data-row-error]').textContent)`, { label: "loop error" });
    assert.equal(await delivery(page), "—");
    await page.click(btn("OK", step("tasks")));
    await page.waitFor(`/Circular Previous Order No/.test(document.querySelector('[data-flow-step="tasks"] [data-flow-error]')?.textContent || "")`, { label: "OK refused" });
    assert.deepEqual(await writes(page), []);
    assert.deepEqual([await page.evaluate(`${prevInput(2)}.value`), await page.evaluate(`${prevInput(3)}.value`)], ["3", "7"], "the user's edits stay");
    assert.equal((await gridRows(page)).find((r) => r.item === 2).resName, "Ans Munir");
    await setInput(page, prevInput(2), "9");
    await page.waitFor(`/Follows Item 9, which is not part of this flow/.test(document.querySelector('[data-task-item="2"] [data-row-error]').textContent)`, { label: "missing item" });
    assert.equal(await delivery(page), "—");

    // 4) Valid again → OK saves the flow with these Previous Order Nos and the dates shown (the server uses the same scheduler).
    await setInput(page, prevInput(2), "");
    await deliveryIs("20.12.2026", "valid again");
    await page.click(btn("OK", step("tasks")));
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "create")`, { label: "saved" });
    const sent = (await calls(page, "create"))[0][2].tasks;
    assert.deepEqual(Object.fromEntries(sent.map((t) => [t.key, t.previousOrderNo])), { L1: null, L2: null, L3: "7", L5: "3", L7: "2" });
    const saved = await page.evaluate(`window.__db.flows[window.__db.flows.length - 1]`);
    assert.equal(saved.deliveryDate, "2026-12-20");
    assert.deepEqual(Object.fromEntries(saved.tasks.map((t) => [t.itemNo, [t.previousOrderNo, t.plannedStart]])),
      { 1: [null, "2026-12-01"], 2: [null, "2026-12-01"], 7: ["2", "2026-12-07"], 3: ["7", "2026-12-11"], 5: ["3", "2026-12-17"] });
  });

  it("Delete auto-shifts dependencies: followers of a removed task follow the nearest earlier kept row (O); un-ticking restores them; OK sends and saves the shifted values", async () => {
    const page = await open(freshDb());
    await toTasks(page);
    await setInput(page, `document.querySelector('input[aria-label="Start of item 1"]')`, "2026-12-01");
    const prevs = () => page.evaluate(`Object.fromEntries([2, 3, 5, 7].map((i) => [i, document.querySelector('input[aria-label="Previous Order No of item ' + i + '"]').value]))`);
    const shiftedRows = () => page.evaluate(`[...document.querySelectorAll('[data-shifted-from]')].map((td) => Number(td.closest('tr').dataset.taskItem)).sort((a, b) => a - b)`);
    const note = () => page.evaluate(`document.querySelector('[data-dependency-shifts]')?.textContent.trim() ?? null`);
    const toggle = (item) => page.click(`document.querySelector('button[aria-label="Delete item ${item}"]')`);
    assert.deepEqual(await prevs(), { 2: "1", 3: "2", 5: "3", 7: "2" }, "template: 1 → 2 → {3 → 5, 7}");

    // Remove Item 2 (P = 1): BOTH its followers (3 and 7) now follow Item 1 — no "not part of this flow" error.
    await toggle(2);
    await page.waitFor(`!!document.querySelector('[data-dependency-shifts]')`, { label: "shift note" });
    assert.deepEqual(await prevs(), { 2: "1", 3: "1", 5: "3", 7: "1" });
    assert.deepEqual(await shiftedRows(), [3, 7]);
    assert.equal(await note(), "2 dependencies were updated automatically because of removed tasks: Item 3 now follows Item 1 (was 2); Item 7 now follows Item 1 (was 2).");
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-request-tasks] [data-row-error]:not(:empty)').length`), 0, "no row errors");
    assert.notEqual(await delivery(page), "—", "still schedulable");

    // Also remove Item 3 (consecutive removed tasks): Item 5 follows 3 → 2 → 1.
    await toggle(3);
    await page.waitFor(`document.querySelector('input[aria-label="Previous Order No of item 5"]').value === "1"`, { label: "chain shift" });
    assert.deepEqual(await shiftedRows(), [5, 7]);

    // Un-tick Item 2: the rows get their own values back (5 now follows 2, the nearest kept row before 3; 7 follows 2 again).
    await toggle(2);
    await page.waitFor(`document.querySelector('input[aria-label="Previous Order No of item 7"]').value === "2"`, { label: "restored" });
    assert.deepEqual(await prevs(), { 2: "1", 3: "2", 5: "2", 7: "2" });
    assert.deepEqual(await shiftedRows(), [5]);
    assert.equal(await note(), "1 dependency was updated automatically because of removed tasks: Item 5 now follows Item 2 (was 3).");

    // Re-tick Item 2 (order of ticking doesn't matter) and save: the shifted values are sent and saved.
    await toggle(2);
    await page.waitFor(`document.querySelector('input[aria-label="Previous Order No of item 5"]').value === "1"`, { label: "shifted again" });
    const d = await delivery(page);
    await page.click(btn("OK", step("tasks")));
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "create")`, { label: "create sent" });
    const sent = (await calls(page, "create"))[0][2].tasks;
    assert.deepEqual(Object.fromEntries(sent.map((t) => [t.key, [t.previousOrderNo, !!t.deleted]])),
      { L1: [null, false], L2: ["1", true], L3: ["2", true], L5: ["1", false], L7: ["1", false] });
    const saved = await page.evaluate(`window.__db.flows[window.__db.flows.length - 1]`);
    assert.deepEqual(Object.fromEntries(saved.tasks.map((t) => [t.itemNo, t.previousOrderNo])), { 1: null, 5: "1", 7: "1" }, "saved without the removed tasks, with the shifted P");
    assert.equal(saved.deliveryDate.split("-").reverse().join("."), d, "the Delivery Date shown is the one saved");
  });

  it("a following task's Start can be set by hand: later tasks move with it; a date before its predecessor ends is refused; Auto restores the automatic date; OK saves it and Revise keeps it", async () => {
    const page = await open(freshDb());
    await toTasks(page);
    const startOf = (item) => `document.querySelector('input[aria-label="Start of item ${item}"]')`;
    const deliveryIs = (text, label) => page.waitFor(`document.querySelector('[data-delivery-date]').textContent.trim() === ${JSON.stringify(text)}`, { label });
    await setInput(page, startOf(1), "2026-12-01");
    await deliveryIs("22.12.2026", "baseline");
    assert.equal(await page.evaluate(`${startOf(3)}.value`), "2026-12-13", "automatic: the day after Item 2 ends");
    assert.equal(await page.evaluate(`${startOf(3)}.hasAttribute('data-manual-start')`), false);

    // A later date by hand: Item 3 and the task after it (5) move; the other branch (7) stays.
    await setInput(page, startOf(3), "2026-12-15");
    await deliveryIs("24.12.2026", "re-dated from the manual start");
    let rows = Object.fromEntries((await gridRows(page)).map((r) => [r.item, r.start]));
    assert.deepEqual([rows[3], rows[5], rows[7]], ["15.12.2026", "21.12.2026", "13.12.2026"]);
    assert.equal(await page.evaluate(`${startOf(3)}.dataset.manualStart`), "1");

    // Before Item 2 ends: an error on the row, no Delivery Date, OK refused.
    await setInput(page, startOf(3), "2026-12-10");
    await page.waitFor(`document.querySelector('[data-task-item="3"] [data-row-error]').textContent.includes("Start date 2026-12-10 is before Item 2 ends (2026-12-12); the earliest start is 2026-12-13.")`, { label: "too early" });
    assert.equal(await delivery(page), "—");
    await page.click(btn("OK", step("tasks")));
    await page.waitFor(`!!document.querySelector('[data-flow-step="tasks"] [data-flow-error]')`, { label: "refused" });
    assert.deepEqual(await writes(page), []);

    // Auto: back to the automatic date.
    await page.click(`document.querySelector('button[aria-label="Automatic start of item 3"]')`);
    await deliveryIs("22.12.2026", "automatic again");
    assert.equal(await page.evaluate(`${startOf(3)}.value`), "2026-12-13");

    // Set it again and save: the manual start is sent and saved; the dates are the server's (same scheduler).
    await setInput(page, startOf(3), "2026-12-15");
    await deliveryIs("24.12.2026", "manual again");
    await page.click(btn("OK", step("tasks")));
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "create")`, { label: "saved" });
    const sent = Object.fromEntries((await calls(page, "create"))[0][2].tasks.map((t) => [t.key, t.start]));
    assert.deepEqual([sent.L3, sent.L5, sent.L7], ["2026-12-15", undefined, undefined], "only Item 3 carries a start");
    const saved = await page.evaluate(`window.__db.flows[window.__db.flows.length - 1]`);
    assert.deepEqual(Object.fromEntries(saved.tasks.map((t) => [t.itemNo, t.plannedStart])), { 1: "2026-12-01", 2: "2026-12-07", 3: "2026-12-15", 7: "2026-12-13", 5: "2026-12-21" });

    // Revise: the saved manual start comes back as manual (later than Item 2 allowed); the others stay automatic.
    await page.waitFor(`!![...document.querySelectorAll('button')].find((b) => b.textContent.trim() === "Revise")`, { timeout: 10000, label: "sidebar" });
    await page.click(btn("Revise"));
    await page.waitFor(`!!document.querySelector('[data-request-tasks]') && !!document.querySelector('input[aria-label="Start of item 3"]')`, { timeout: 10000, label: "revise grid" });
    assert.equal(await page.evaluate(`${startOf(3)}.value`), "2026-12-15");
    assert.equal(await page.evaluate(`${startOf(3)}.dataset.manualStart`), "1");
    assert.equal(await page.evaluate(`${startOf(5)}.hasAttribute('data-manual-start')`), false, "Item 5's later date came from Item 3, not by hand");
    assert.equal(await delivery(page), "24.12.2026");
  });

  it("a generated 22-row template with three Sample Types: the selected rows (+ untyped) once each, in the template's order, dated by the rule; editing P re-dates without moving rows; OK saves the same dates", async () => {
    // Generated, not SFTEST: rows cycle untyped / Initial Sample / Lab Dips / Strike-Off; the Initial + Lab + untyped rows
    // form 3 branches built in a shuffled order (many rows follow a LATER row); Strike-Off rows are independent roots.
    const N = 22;
    const typeOf = (i) => [null, ST.init, ST.lab, ST.sob][i % 4];
    const included = Array.from({ length: N }, (_, k) => k + 1).filter((i) => typeOf(i) !== ST.sob);
    const roots = included.filter((_, k) => k % 6 === 0).slice(0, 3);
    const visit = included.filter((i) => !roots.includes(i)).sort((a, b) => ((a * 7) % N) - ((b * 7) % N) || a - b);
    const prev = new Map(roots.map((r) => [r, null]));
    const tail = [...roots];
    visit.forEach((item, k) => { prev.set(item, tail[k % 3]); tail[k % 3] = item; });
    const dur = (i) => (i * 5) % 6;
    const GEN = {
      template: { id: "tpl-gen", code: "GEN-22", name: "Generated", department: { code: "002", name: "Development" } },
      sampleTypes: [ST.init, ST.lab, ST.sob].map((t) => ({ ...t, tasks: Array.from({ length: N }, (_, k) => k + 1).filter((i) => typeOf(i) === t).length })),
      lines: Array.from({ length: N }, (_, k) => { const i = k + 1; return line(i, typeOf(i), P(`gp${i}`, `G${i}`, `Generated process ${i}`), dur(i), prev.get(i) == null ? null : String(prev.get(i))); }),
    };
    assert.ok(included.some((i) => prev.get(i) != null && prev.get(i) > i), "the fixture has rows that follow a later row");
    // Independent oracle of the rule: dependent start = predecessor start + its duration + 1; Delivery = last end + 1.
    const START = "2026-12-01";
    const plus = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
    const oracle = (pv) => { const s = new Map(); const st = (i) => s.get(i) ?? (s.set(i, pv.get(i) == null ? START : plus(st(pv.get(i)), dur(pv.get(i)) + 1)), s.get(i));
      const dates = Object.fromEntries(included.map((i) => [i, st(i)])); const last = included.map((i) => plus(st(i), dur(i))).sort().pop(); return { dates, delivery: plus(last, 1) }; };
    const dmy = (iso) => iso.split("-").reverse().join(".");
    const shown = (o, pv) => Object.fromEntries(included.map((i) => [i, pv.get(i) == null ? START : dmy(o.dates[i])]));

    const page = await open(freshDb({ templates: [...freshDb().templates, { id: "tpl-gen", code: "GEN-22", name: "Generated", departmentId: "d2", department: { code: "002" } }], details: { "tpl-main": MAIN, "tpl-cycle": CYCLE, "tpl-gen": GEN } }));
    await toTasks(page, { template: "tpl-gen", types: ["st-1", "st-2"] });
    await setInput(page, `document.querySelector('input[aria-label="Start of item ${roots[0]}"]')`, START);
    let o = oracle(prev);
    await page.waitFor(`document.querySelector('[data-delivery-date]').textContent.trim() === ${JSON.stringify(dmy(o.delivery))}`, { label: "generated delivery" });
    let rows = await gridRows(page);
    assert.deepEqual(rows.map((r) => r.item), included, "each selected / untyped row once, in Item No order; Strike-Off rows left out");
    assert.deepEqual(Object.fromEntries(rows.map((r) => [r.item, r.start])), shown(o, prev));
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-request-tasks] tbody tr')].map((tr) => tr.querySelector('[data-prev] input').value)`), included.map((i) => (prev.get(i) == null ? "" : String(prev.get(i)))));

    // Re-point the last-visited row to the first root: dates change, the rows don't move.
    const moved = visit[visit.length - 1];
    const edited = new Map(prev); edited.set(moved, roots[0]);
    await setInput(page, `document.querySelector('input[aria-label="Previous Order No of item ${moved}"]')`, String(roots[0]));
    o = oracle(edited);
    await page.waitFor(`document.querySelector('[data-delivery-date]').textContent.trim() === ${JSON.stringify(dmy(o.delivery))}`, { label: "re-dated" });
    rows = await gridRows(page);
    assert.deepEqual(rows.map((r) => r.item), included, "rows stay in the template's order");
    assert.deepEqual(Object.fromEntries(rows.map((r) => [r.item, r.start])), shown(o, edited));

    await page.click(btn("OK", step("tasks")));
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "create")`, { label: "saved" });
    const saved = await page.evaluate(`window.__db.flows[window.__db.flows.length - 1]`);
    assert.equal(saved.tasks.length, included.length);
    assert.deepEqual(Object.fromEntries(saved.tasks.map((t) => [t.itemNo, t.plannedStart])), o.dates, "the saved schedule = the preview");
    assert.equal(saved.deliveryDate, o.delivery);
  });

  it("the company's Working Days (Mon–Sat): a Sunday start moves to Monday (shown), every date skips Sundays, the label says which days; editing P re-dates on the calendar; OK saves the same dates", async () => {
    // Independent oracle: walk real days (getUTCDay), Sunday off.
    const DAYS = [1, 2, 3, 4, 5, 6];
    const plus = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
    const works = (iso) => DAYS.includes(new Date(iso + "T00:00:00Z").getUTCDay());
    const next = (iso) => { let d = iso; while (!works(d)) d = plus(d, 1); return d; };
    const add = (iso, n) => { let d = iso; for (let i = 0; i < n; i++) d = next(plus(d, 1)); return d; };
    const dmy = (iso) => iso.split("-").reverse().join(".");
    // The Initial Sample rows of MAIN: 1 (5 d) → 2 (5 d) → 3 (5 d) → 5 (2 d); 7 (3 d) also follows 2.
    const oracle = (prev, start) => { const dur = { 1: 5, 2: 5, 3: 5, 5: 2, 7: 3 }; const s = {}; const st = (i) => s[i] ?? (s[i] = prev[i] == null ? next(start) : add(add(st(prev[i]), dur[prev[i]]), 1));
      const items = [1, 2, 3, 5, 7]; items.forEach(st); const last = items.map((i) => add(st(i), dur[i])).sort().pop(); return { s, delivery: add(last, 1) }; };

    const page = await open(freshDb({ workingDays: DAYS }));
    await toTasks(page);
    await setInput(page, `document.querySelector('input[aria-label="Start of item 1"]')`, "2026-12-06"); // a Sunday
    let o = oracle({ 2: 1, 3: 2, 5: 3, 7: 2 }, "2026-12-06");
    await page.waitFor(`document.querySelector('[data-delivery-date]').textContent.trim() === ${JSON.stringify(dmy(o.delivery))}`, { label: "Mon–Sat delivery" });
    assert.equal(await page.evaluate(`document.querySelector('[data-working-days]').textContent.trim()`), "Working days: Mon–Sat");
    assert.equal(await page.evaluate(`document.querySelector('[data-task-item="1"] [data-moved-start]').textContent.trim()`), "→ 07.12.2026", "the Sunday start is shown moved to Monday");
    let rows = Object.fromEntries((await gridRows(page)).map((r) => [r.item, r.start]));
    assert.deepEqual([rows[2], rows[3], rows[5], rows[7]], [dmy(o.s[2]), dmy(o.s[3]), dmy(o.s[5]), dmy(o.s[7])]);
    assert.ok(Object.values(o.s).every(works) && works(o.delivery), "no Sunday anywhere");
    assert.deepEqual((await gridRows(page)).map((r) => r.item), [1, 2, 3, 5, 7], "rows stay in Item No order");

    // Item 7 now follows Item 3: only it moves, on the calendar.
    await setInput(page, `document.querySelector('input[aria-label="Previous Order No of item 7"]')`, "3");
    o = oracle({ 2: 1, 3: 2, 5: 3, 7: 3 }, "2026-12-06");
    await page.waitFor(`document.querySelector('input[aria-label="Start of item 7"]').value === ${JSON.stringify(o.s[7])}`, { label: "re-dated" });
    assert.equal(await delivery(page), dmy(o.delivery));

    await page.click(btn("OK", step("tasks")));
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "create")`, { label: "saved" });
    const saved = await page.evaluate(`window.__db.flows[window.__db.flows.length - 1]`);
    assert.deepEqual(Object.fromEntries(saved.tasks.map((t) => [t.itemNo, t.plannedStart])), o.s, "the saved schedule = the preview");
    assert.equal(saved.deliveryDate, o.delivery);
  });

  it("an expired sign-in while the PLM Templates picker loads: the picker says so (not a generic load failure), nothing is written, and Retry works once the session is back", async () => {
    // What the real API client throws for a 401 from the sign-in guard (lib/session-expiry.ts — tested on the real
    // client in session-expiry.browser.test.mjs).
    const page = await open(freshDb({ templatesSessionExpired: true }));
    await page.click(btn("Start Sampling Flow"));
    await page.waitFor(`!!${step("confirm")}`, { label: "confirm dialog" });
    await page.click(btn("Yes"));
    await page.waitFor(`document.querySelector('[data-picker-state]')?.dataset.pickerState === "error"`, { timeout: 10000, label: "picker error" });
    const text = await page.evaluate(`document.querySelector('[data-flow-step="template"] [data-flow-error]').textContent.trim()`);
    assert.equal(text, "Your session has expired. Sign in again to continue.");
    assert.deepEqual(await writes(page), []);
    // Signed in again (the session is accepted): Retry loads the eligible templates.
    await page.evaluate(`window.__db.templatesSessionExpired = false`);
    await page.click(btn("Retry"));
    await page.waitFor(`!!document.querySelector('[data-flow-step="template"] tr[data-template-id="tpl-main"]')`, { timeout: 10000, label: "templates after retry" });
  });

  it("Assign / Clear Resource change only the selected task; only Mandatory rows can't be deleted; an emptied Duration blocks OK", async () => {
    const page = await open(freshDb());
    await toTasks(page);
    await page.click(`document.querySelector('[data-task-item="3"] td')`);
    await page.click(btn("Assign Resource"));
    await page.waitFor(`[...document.querySelectorAll('[cmdk-item]')].some((i) => /Asim Ali/.test(i.textContent))`, { timeout: 10000, label: "resource lookup" });
    await page.click(`[...document.querySelectorAll('[cmdk-item]')].find((i) => /Asim Ali/.test(i.textContent))`);
    await page.waitFor(`document.querySelector('[data-task-item="3"] [data-resource-name]').textContent.trim() === "Asim Ali"`, { label: "assigned" });
    await page.click(`document.querySelector('[data-task-item="2"] td')`);
    await page.click(btn("Clear Resource"));
    await page.waitFor(`document.querySelector('[data-task-item="2"] [data-resource-name]').textContent.trim() === ""`, { label: "cleared" });
    const rows = Object.fromEntries((await gridRows(page)).map((r) => [r.item, r]));
    assert.deepEqual([rows[1].resName, rows[2].resName, rows[3].resName], ["Asim Ali", "", "Asim Ali"], "item 1 untouched");
    const disabled = (item) => page.evaluate(`document.querySelector('[data-task-item="${item}"] button[aria-label="Delete item ${item}"]').disabled`);
    assert.equal(await disabled(1), true, "mandatory");
    assert.equal(await disabled(2), false, "items 3 and 7 follow it, but they are shifted when it is removed");
    assert.equal(await disabled(5), false);
    await page.click(`document.querySelector('button[aria-label="Delete item 5"]')`);
    assert.equal((await gridRows(page)).find((r) => r.item === 5).deleted, true);
    assert.equal(await disabled(3), false);
    await setInput(page, `document.querySelector('input[aria-label="Duration of item 7"]')`, "");
    await page.waitFor(`/Enter a Duration/.test(document.querySelector('[data-task-item="7"] [data-row-error]').textContent)`, { label: "row error" });
    assert.equal(await delivery(page), "—");
    await page.click(btn("OK", step("tasks")));
    await page.waitFor(`!!document.querySelector('[data-flow-step="tasks"] [data-flow-error]')`, { label: "refused" });
    assert.deepEqual(await writes(page), []);
  });

  it("Resource Cards (link applied): the template's Resource Card comes through; Assign lists in-use Resource Cards; Clear touches one task; OK sends each kind's own id", async () => {
    const withCard = { ...MAIN, lines: MAIN.lines.map((l) => (l.itemNo === 1 ? { ...l, resource: { kind: "resource", id: 501, code: "13035", name: "Asim Ali", resourceType: 1, inUse: true } } : l)) };
    const page = await open(freshDb({ resourceLink: true, details: { "tpl-main": withCard, "tpl-cycle": CYCLE } }));
    await toTasks(page);
    let rows = Object.fromEntries((await gridRows(page)).map((r) => [r.item, r]));
    assert.deepEqual([rows[1].resCode, rows[1].resName, rows[2].resCode, rows[2].resName], ["13035", "Asim Ali", "11827", "Ans Munir"], "a Resource Card (item 1) and an older Employee Card (item 2)");
    await page.click(`document.querySelector('[data-task-item="3"] td')`);
    await page.click(btn("Assign Resource"));
    await page.waitFor(`[...document.querySelectorAll('[cmdk-item]')].some((i) => /M-07/.test(i.textContent))`, { timeout: 10000, label: "resource cards listed" });
    const offered = await page.evaluate(`[...document.querySelectorAll('[cmdk-item]')].map((i) => i.textContent.trim())`);
    assert.ok(offered.some((t) => /M-07 — Knitting machine 7 \(Machine\)/.test(t)) && offered.some((t) => /13035 — Asim Ali \(Employee\)/.test(t)));
    assert.ok(!offered.some((t) => /OLD-1/.test(t)), "a resource not in use is not offered");
    assert.deepEqual((await calls(page, "resourceCards")).at(-1)[2], { inUse: true });
    await page.click(`[...document.querySelectorAll('[cmdk-item]')].find((i) => /M-07/.test(i.textContent))`);
    await page.waitFor(`document.querySelector('[data-task-item="3"] [data-resource-code]').textContent.trim() === "M-07"`, { label: "assigned" });
    await page.click(`document.querySelector('[data-task-item="2"] td')`);
    await page.click(btn("Clear Resource"));
    await page.waitFor(`document.querySelector('[data-task-item="2"] [data-resource-code]').textContent.trim() === ""`, { label: "cleared" });
    rows = Object.fromEntries((await gridRows(page)).map((r) => [r.item, r]));
    assert.deepEqual([rows[1].resCode, rows[2].resCode, rows[3].resCode, rows[7].resCode], ["13035", "", "M-07", ""], "only items 2 and 3 changed");
    await page.click(btn("OK", step("tasks")));
    await page.waitFor(`document.querySelector('[data-sampling-sidebar]').dataset.sidebarState === "flow"`, { timeout: 10000, label: "saved" });
    const tasks = Object.fromEntries((await calls(page, "create"))[0][2].tasks.map((t) => [t.key, t]));
    assert.deepEqual([tasks.L1.resourceId, tasks.L1.resourceEmployeeId, tasks.L2.resourceId, tasks.L2.resourceEmployeeId, tasks.L3.resourceId, tasks.L3.resourceEmployeeId],
      [501, null, null, null, 502, null]);
    const saved = (await page.evaluate(`window.__db.flows[0].tasks`)).find((t) => t.itemNo === 3);
    assert.deepEqual([saved.resource.kind, saved.resource.code], ["resource", "M-07"], "kept as the Resource Card after saving");
  });

  it("before the link migration, Assign Resource still lists Employee Cards and sends an Employee id", async () => {
    const page = await open(freshDb());
    await toTasks(page);
    await page.click(`document.querySelector('[data-task-item="3"] td')`);
    await page.click(btn("Assign Resource"));
    await page.waitFor(`[...document.querySelectorAll('[cmdk-item]')].some((i) => /Ans Munir/.test(i.textContent))`, { timeout: 10000, label: "employees listed" });
    assert.equal((await calls(page, "resourceCards")).length, 0);
    await page.click(`[...document.querySelectorAll('[cmdk-item]')].find((i) => /Ans Munir/.test(i.textContent))`);
    await page.click(btn("OK", step("tasks")));
    await page.waitFor(`document.querySelector('[data-sampling-sidebar]').dataset.sidebarState === "flow"`, { timeout: 10000, label: "saved" });
    const t3 = (await calls(page, "create"))[0][2].tasks.find((t) => t.key === "L3");
    assert.deepEqual([t3.resourceEmployeeId, t3.resourceId], ["e2", null]);
  });

  it("a circular template shows a controlled error and can't be saved", async () => {
    const page = await open(freshDb());
    await toTasks(page, { template: "tpl-cycle" });
    assert.match(await page.evaluate(`${step("tasks")}.textContent`), /Circular Previous Order No between Items 1, 2/);
    assert.deepEqual((await gridRows(page)).map((r) => r.note.length > 0), [true, true]);
    await page.click(btn("OK", step("tasks")));
    await page.sleep(200);
    assert.deepEqual(await writes(page), []);
  });

  it("Cancel Sampling Flow (on the grid) discards everything — nothing written, sidebar still empty", async () => {
    const page = await open(freshDb());
    await toTasks(page);
    await page.click(btn("Cancel Sampling Flow", step("tasks")));
    await page.waitFor(`!${step("tasks")}`, { label: "closed" });
    assert.deepEqual(await writes(page), []);
    assert.equal(await page.evaluate(`document.querySelector('[data-sampling-sidebar]').dataset.sidebarState`), "empty");
  });

  it("OK saves ONE flow with the user's choices (repeated clicks send one request); the sidebar then shows the saved schedule", async () => {
    const page = await open(freshDb());
    await toTasks(page);
    await setInput(page, `document.querySelector('input[aria-label="Start of item 1"]')`, "2026-12-01");
    await page.click(`document.querySelector('[data-task-item="3"] td')`);
    await page.click(btn("Assign Resource"));
    await page.waitFor(`[...document.querySelectorAll('[cmdk-item]')].some((i) => /Ans Munir/.test(i.textContent))`, { timeout: 10000, label: "lookup" });
    await page.click(`[...document.querySelectorAll('[cmdk-item]')].find((i) => /Ans Munir/.test(i.textContent))`);
    await setInput(page, `document.querySelector('input[aria-label="Sample Quantity"]')`, "2");
    await page.evaluate(`(() => { const b = ${btn("OK", step("tasks"))}; b.click(); b.click(); b.click(); })()`);
    await page.waitFor(`document.querySelector('[data-sampling-sidebar]').dataset.sidebarState === "flow"`, { timeout: 10000, label: "sidebar shows the flow" });
    const creates = await calls(page, "create");
    assert.equal(creates.length, 1, "one request for three clicks");
    const d = creates[0][2];
    assert.deepEqual([d.templateId, d.sampleTypeIds, d.startDate, d.sampleQuantity], ["tpl-main", ["st-1"], "2026-12-01", 2]);
    assert.equal(d.tasks.find((t) => t.key === "L3").resourceEmployeeId, "e2");
    assert.equal(d.tasks.find((t) => t.key === "L1").resourceEmployeeId, "e1", "the template's resource is kept");
    const side = await page.evaluate(`({ head: document.querySelector('[data-flow-header]').textContent, tasks: [...document.querySelectorAll('[data-flow-task]')].map((b) => [Number(b.dataset.flowTask), b.textContent.trim()]) })`);
    assert.doesNotMatch(side.head, /Initial Sample|\(Planned\)|Template/, "the header shows only the Colorway and Version · Delivery · Qty");
    assert.match(side.head, /Version 1 · Delivery 22\.12\.2026 · Qty 2/);
    assert.deepEqual(side.tasks, [[1, "YARN (IN HOUSE)01.12.2026 (Planned)"], [2, "Yarn Dyeing07.12.2026 (Planned)"], [3, "Knitting13.12.2026 (Planned)"], [7, "Washing13.12.2026 (Planned)"], [5, "Cutting19.12.2026 (Planned)"]]);
    // Sample Type first, then its processes: the list opens with a type heading before any task.
    assert.equal(await page.evaluate(`document.querySelector('[data-flow-tasks]').firstElementChild.hasAttribute('data-flow-type')`), true, "a Sample Type heading opens the list");
  });

  it("a failed save keeps every choice on screen; the retry reuses the same request key (no duplicate)", async () => {
    const page = await open(freshDb({ createError: "Server error" }));
    await toTasks(page);
    await setInput(page, `document.querySelector('input[aria-label="Duration of item 3"]')`, "9");
    await page.click(btn("OK", step("tasks")));
    await page.waitFor(`/Server error/.test(${step("tasks")}?.textContent || "")`, { timeout: 10000, label: "error shown" });
    assert.equal((await gridRows(page)).find((r) => r.item === 3).duration, "9", "the edit is kept");
    await page.evaluate(`window.__db.createError = null`);
    await page.click(btn("OK", step("tasks")));
    await page.waitFor(`document.querySelector('[data-sampling-sidebar]').dataset.sidebarState === "flow"`, { timeout: 10000, label: "saved on retry" });
    const creates = await calls(page, "create");
    assert.equal(creates.length, 2);
    assert.equal(creates[0][2].requestKey, creates[1][2].requestKey);
    assert.equal(await page.evaluate(`window.__db.flows.length`), 1);
  });

  it("reopening the card restores the saved schedule; a long schedule scrolls inside the sidebar", async () => {
    const many = { ...MAIN, lines: Array.from({ length: 30 }, (_, i) => line(i + 1, ST.init, P(`p${i}`, String(i), `Process ${i + 1}`), 1, i ? String(i) : null)) };
    const db = freshDb({ details: { "tpl-main": many } });
    const first = await open(db);
    await toTasks(first);
    await first.click(btn("OK", step("tasks")));
    await first.waitFor(`document.querySelector('[data-sampling-sidebar]').dataset.sidebarState === "flow"`, { timeout: 10000, label: "saved" });
    const reopened = await open(await first.evaluate(`window.__db`), { css: await compileAppCss(FRONTEND) });
    assert.equal(await reopened.evaluate(`document.querySelector('[data-sampling-sidebar]').dataset.sidebarState`), "flow");
    assert.equal(await reopened.evaluate(`document.querySelectorAll('[data-flow-task]').length`), 30);
    const sc = await reopened.evaluate(`(() => { const l = document.querySelector('[data-flow-tasks]'); return { scroll: l.scrollHeight > l.clientHeight, overflow: getComputedStyle(l).overflowY }; })()`);
    assert.equal(sc.overflow, "auto");
    assert.equal(sc.scroll, true, "more tasks than fit: the list scrolls");
    assert.deepEqual((await calls(reopened)).filter((c) => c[0] !== "forCard"), [], "opening writes nothing");
  });
});

describe("Sample Card — schedule sidebar actions (real page)", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  const withFlow = async () => {
    const page = await open(freshDb());
    await toTasks(page);
    await setInput(page, `document.querySelector('input[aria-label="Start of item 1"]')`, "2026-12-01");
    await page.click(btn("OK", step("tasks")));
    await page.waitFor(`document.querySelector('[data-sampling-sidebar]').dataset.sidebarState === "flow"`, { timeout: 10000, label: "flow" });
    return page;
  };
  const statuses = (page) => page.evaluate(`[...document.querySelectorAll('[data-flow-task]')].map((b) => b.dataset.flowTask + ":" + b.dataset.status).join(" ")`);

  // A dialog is clicked with a real mouse: only once its open animation has finished.
  const settled = (page, sel, label) => page.waitFor(`(() => { const d = document.querySelector(${JSON.stringify(sel)}); return !!d && d.getAnimations({ subtree: true }).every((a) => a.playState !== "running"); })()`, { timeout: 10000, label });
  // Closed: gone, and the page takes clicks again (a modal dialog turns pointer events off on the body while open).
  const gone = (page, sel, label) => page.waitFor(`!document.querySelector(${JSON.stringify(sel)}) && document.body.style.pointerEvents !== "none"`, { timeout: 10000, label });
  const nextStepAs = async (page, mode) => {
    await page.click(btn("Next Step", `document.querySelector('[data-flow-actions]')`));
    await settled(page, "[data-next-step-dialog]", "next step dialog");
    await page.click(`document.querySelector('[data-next-step-dialog] [data-next-mode="${mode}"]')`);
    await gone(page, "[data-next-step-dialog]", "next step dialog closed");
  };
  const openPopup = async (page, itemNo) => {
    await page.click(`document.querySelector('[data-flow-task="${itemNo}"]')`);
    await settled(page, `[data-task-popup="${itemNo}"]`, `popup ${itemNo}`);
  };
  const popupBtn = (action) => `document.querySelector('[data-task-popup] [data-popup-action="${action}"]')`;

  it("Next Step / Previous Step call the flow's step operations and the panel shows the saved statuses", async () => {
    const page = await withFlow();
    await page.click(btn("Next Step"));
    await page.waitFor(`document.querySelector('[data-flow-task="1"]').dataset.status === "started"`, { label: "started" });
    assert.equal(await page.evaluate(`!!document.querySelector('[data-next-step-dialog]')`), false, "nothing is running yet: no question");
    await nextStepAs(page, "complete");
    await page.waitFor(`document.querySelector('[data-flow-task="2"]').dataset.status === "started"`, { label: "next" });
    assert.equal(await statuses(page), "1:completed 2:started 3:planned 7:planned 5:planned");
    await page.click(btn("Previous Step"));
    await page.waitFor(`document.querySelector('[data-flow-task="1"]').dataset.status === "started"`, { label: "back" });
    const steps = (await calls(page)).filter((c) => /Step$/.test(c[0])).map((c) => c.filter((x, i) => i !== 2));
    assert.deepEqual(steps, [["nextStep", "flow-1"], ["nextStep", "flow-1", "complete"], ["previousStep", "flow-1"]]);
    assert.match((await calls(page, "nextStep"))[0][2], /^\d{4}-\d{2}-\d{2}$/, "today's local date is sent");
  });

  it("Next Step with a step running asks: continue without completing keeps it Started; cancel marks it Cancelled; a mandatory step can't be cancelled", async () => {
    const page = await withFlow();
    await page.click(btn("Next Step"));
    await page.waitFor(`document.querySelector('[data-flow-task="1"]').dataset.status === "started"`, { label: "started" });
    await page.click(btn("Next Step", `document.querySelector('[data-flow-actions]')`));
    await settled(page, "[data-next-step-dialog]", "next step dialog");
    assert.match(await page.evaluate(`document.querySelector('[data-next-step-dialog]').textContent`), /current step is YARN \(IN HOUSE\)/);
    assert.equal(await page.evaluate(`document.querySelector('[data-next-mode="cancel"]').disabled`), true, "Yarn is mandatory");
    await page.click(`document.querySelector('[data-next-step-dialog] [data-next-mode="continue"]')`);
    await page.waitFor(`document.querySelector('[data-flow-task="2"]').dataset.status === "started"`, { label: "continued" });
    assert.equal(await statuses(page), "1:started 2:started 3:planned 7:planned 5:planned", "both run");
    await nextStepAs(page, "cancel");
    await page.waitFor(`document.querySelector('[data-flow-task="2"]').dataset.status === "cancelled"`, { label: "cancelled" });
    assert.equal(await statuses(page), "1:started 2:cancelled 3:started 7:planned 5:planned");
    assert.deepEqual((await calls(page, "nextStep")).map((c) => c[3] ?? null), [null, "continue", "cancel"]);
  });

  it("a click on a process opens its popup: Change Date / Complete / Cancel / Delete (with a confirm) call the flow's task operations", async () => {
    const page = await withFlow();
    await openPopup(page, 3);
    assert.match(await page.evaluate(`document.querySelector('[data-task-popup]').textContent`), /Knitting/);
    assert.equal(await page.evaluate(`${popupBtn("date")}.disabled`), true, "the same date: nothing to change");
    await setInput(page, `document.querySelector('[data-task-popup] [data-popup-start]')`, "2026-12-20");
    await page.click(popupBtn("date"));
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "setTaskStart")`, { timeout: 10000, label: "date" });
    await gone(page, "[data-task-popup]", "popup closed");
    await openPopup(page, 1);
    assert.deepEqual(await page.evaluate(`["cancel", "delete"].map((a) => ${JSON.stringify("")} + document.querySelector('[data-task-popup] [data-popup-action="' + a + '"]').disabled)`), ["true", "true"], "Yarn is mandatory");
    await page.click(popupBtn("complete"));
    await page.waitFor(`document.querySelector('[data-flow-task="1"]').dataset.status === "completed"`, { timeout: 10000, label: "completed" });
    await gone(page, "[data-task-popup]", "popup closed");
    await openPopup(page, 7);
    await page.click(popupBtn("cancel"));
    await page.waitFor(`document.querySelector('[data-flow-task="7"]').dataset.status === "cancelled"`, { timeout: 10000, label: "cancelled" });
    await gone(page, "[data-task-popup]", "popup closed");
    await openPopup(page, 5);
    await page.click(popupBtn("delete"));
    await page.waitFor(`!!document.querySelector('[data-popup-delete-confirm]')`, { label: "delete asks first" });
    assert.equal((await calls(page, "deleteTask")).length, 0, "nothing deleted before Yes");
    await page.click(popupBtn("delete-yes"));
    await page.waitFor(`!document.querySelector('[data-flow-task="5"]')`, { timeout: 10000, label: "deleted" });
    assert.deepEqual((await writes(page)).filter((c) => /Task$|TaskStart$/.test(c[0])).map((c) => [c[0], c[2], c[0] === "setTaskStart" ? c[3] : undefined].filter((x) => x !== undefined)),
      [["setTaskStart", "t-L3-1", "2026-12-20"], ["completeTask", "t-L1-1"], ["cancelTask", "t-L7-1"], ["deleteTask", "t-L5-1"]]);
  });

  it("Request Task raises it for the selected task; Create Style Card uses the existing confirm + create", async () => {
    const page = await withFlow();
    await openPopup(page, 3);
    await page.click(popupBtn("request"));
    await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "success" && /TSK-2026-001 requested/.test(m))`, { label: "requested" });
    assert.deepEqual((await calls(page, "requestTask")).map((c) => c[2]), ["t-L3-1"]);
    await page.click(btn("Create Style Card", `document.querySelector('[data-flow-actions]')`));
    await page.waitFor(`!!document.querySelector('[role=alertdialog]') && /Create Style Card/.test(document.querySelector('[role=alertdialog]').textContent)`, { label: "existing confirm" });
    await page.click(btn("Create", `document.querySelector('[role=alertdialog]')`));
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "createStyleCard")`, { label: "existing create" });
  });

  it("Revise opens the active flow's tasks and saves version 2 (previousFlowId); Cancel Sampling Flow asks first, then the empty state returns", async () => {
    const page = await withFlow();
    await page.click(btn("Revise"));
    await page.waitFor(`!!document.querySelector('[data-request-tasks]')`, { timeout: 10000, label: "revise grid" });
    assert.match(await page.evaluate(`${step("tasks")}.textContent`), /Revise Sampling Flow \(version 2\)/);
    assert.equal((await gridRows(page))[0].start, "2026-12-01", "the saved start is restored");
    await setInput(page, `document.querySelector('input[aria-label="Duration of item 3"]')`, "7");
    await page.click(btn("OK", step("tasks")));
    await page.waitFor(`/Version 2/.test(document.querySelector('[data-flow-header]')?.textContent || "")`, { timeout: 10000, label: "v2 shown" });
    const rev = (await calls(page, "create"))[1][2];
    assert.equal(rev.previousFlowId, "flow-1");
    assert.notEqual(rev.requestKey, (await calls(page, "create"))[0][2].requestKey);

    await page.click(btn("Cancel Sampling Flow", `document.querySelector('[data-flow-actions]')`));
    await page.waitFor(`!!document.querySelector('[role=alertdialog]')`, { label: "confirm cancel" });
    assert.equal((await calls(page, "cancel")).length, 0, "not before confirming");
    await page.click(btn("Yes", `document.querySelector('[role=alertdialog]')`));
    await page.waitFor(`document.querySelector('[data-sampling-sidebar]').dataset.sidebarState === "empty"`, { label: "empty again" });
    assert.equal((await calls(page, "cancel")).length, 1);
  });

  it("a failed schedule load shows an error with Retry (never an empty schedule); a database without the tables says so", async () => {
    const page = await open(freshDb({ forCardError: "Gateway down" }));
    assert.equal(await page.evaluate(`document.querySelector('[data-sampling-sidebar]').dataset.sidebarState`), "error");
    assert.match(await page.evaluate(`document.querySelector('[data-sampling-sidebar] [role=alert]').textContent`), /Gateway down/);
    await page.evaluate(`window.__db.forCardError = null`);
    await page.click(btn("Retry"));
    await page.waitFor(`document.querySelector('[data-sampling-sidebar]').dataset.sidebarState === "empty"`, { label: "retried" });
    const missing = await open(freshDb({ available: false }));
    assert.equal(await missing.evaluate(`document.querySelector('[data-sampling-sidebar]').dataset.sidebarState`), "unavailable");
    assert.match(await missing.evaluate(`document.querySelector('[data-sampling-sidebar]').textContent`), /20261201000000_sample_flow/);
    assert.equal(await missing.evaluate(`!!${btn("Start Sampling Flow")}`), false);
  });

  it("General → Customer is a Current Account (the same field as the Style Card's): search by code or name, pick, a failed Save keeps it, Save sends the account id, reopening shows it; Customer Style No untouched", async () => {
    const custInput = `[...document.querySelectorAll('label')].find((l) => l.textContent.trim() === 'Customer')?.closest('div.space-y-2')?.querySelector('input')`;
    const page = await open(freshDb({ card: { ...freshDb().card, customerStyleNo: "PTL JOGG PANT", currentAccount: null } }));
    await page.waitFor(`!!${custInput}`, { timeout: 10000, label: "Customer field" });
    await setInput(page, custInput, "C-00");
    await page.waitFor(`[...document.querySelectorAll('[role=option]')].some((o) => o.textContent.includes('Acme Customer Ltd'))`, { label: "found by code" });
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[role=option]')].map((o) => o.textContent.trim())`), ["C-0001 — Acme Customer Ltd"], "supplier-only accounts are not offered (the server lists customers only)");
    await setInput(page, custInput, "both ways");
    await page.waitFor(`[...document.querySelectorAll('[role=option]')].some((o) => o.textContent.includes('Both Ways Traders'))`, { label: "found by name" });
    await page.click(`[...document.querySelectorAll('[role=option]')].find((o) => o.textContent.includes('Both Ways Traders'))`);
    await page.waitFor(`${custInput}.value === "Both Ways Traders"`, { label: "picked" });
    // A failed Save keeps the pick.
    await page.evaluate(`window.__db.updateError = "Server rejected the save"`);
    await page.click(btn("Save"));
    await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "error" && /Server rejected the save/.test(m))`, { label: "save failed" });
    assert.equal(await page.evaluate(`${custInput}.value`), "Both Ways Traders");
    await page.evaluate(`delete window.__db.updateError; window.__calls = []`);
    await page.click(btn("Save"));
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "updateCard")`, { label: "saved" });
    const sent = (await calls(page, "updateCard"))[0][2];
    assert.equal(sent.currentAccountId, 12);
    assert.equal(sent.customerStyleNo, "PTL JOGG PANT");
    assert.ok(!("customerId" in sent), "the old CRM Customer link isn't sent");
    // Reopen with what was saved.
    const saved = await page.evaluate(`window.__db.card`);
    const again = await open(freshDb({ card: saved }));
    await again.waitFor(`${custInput}?.value === "Both Ways Traders"`, { timeout: 10000, label: "reopened with the customer" });
  });

  it("the other Sample Card tabs still open", async () => {
    const page = await open(freshDb());
    for (const tab of ["BOM", "Wash & Care", "Order Info"]) {
      await page.click(`[...document.querySelectorAll('[role=tab]')].find((t) => t.textContent.trim() === ${JSON.stringify(tab)})`);
      await page.waitFor(`[...document.querySelectorAll('[role=tab]')].find((t) => t.textContent.trim() === ${JSON.stringify(tab)}).getAttribute('aria-selected') === 'true'`, { label: tab });
    }
    assert.deepEqual(page.consoleErrors.filter((e) => !/Warning|act\(/.test(e)), []);
  });
});

// ── Colorway-wise flows (staged migration 20261207000000_sample_flow_colorway applied: db.colorwayFlows) ──
const CW = [
  { swatchCardId: "sw-red", colorName: "Red", pantoneCode: "18-1663" },
  { swatchCardId: "sw-navy", colorName: "Navy Blue", pantoneCode: "19-3832" },
];
/** A saved flow of a Colorway, as the server returns it (Items 1 → 2 → 3 of the main template). */
const savedFlow = (id, colorway, startDate, deliveryDate, statuses = ["planned", "planned", "planned"]) => ({
  id, sampleCardId: "card-1", version: 1, status: "active", stage: statuses.every((x) => x === "completed") ? "completed" : statuses.some((x) => x !== "planned") ? "started" : "planned",
  colorway, template: { id: "tpl-main", code: "40000001", name: "Initial Sample" }, sampleTypes: [ST.init], startDate, deliveryDate, sampleQuantity: 1, currentTaskId: null,
  progress: { completed: statuses.filter((x) => x === "completed").length, total: 3 }, requestKey: "rk-" + id,
  tasks: [1, 2, 3].map((n, i) => ({ id: `${id}-t${n}`, itemNo: n, previousOrderNo: n > 1 ? String(n - 1) : null, templateLineId: `L${n}`, sampleType: ST.init, process: MAIN.lines[n - 1].process,
    explanation: null, resource: null, mandatory: n === 1, duration: 5, plannedStart: startDate, plannedEnd: deliveryDate, status: statuses[i], plmTask: null })),
});
const cwDb = (extra = {}) => freshDb({ colorwayFlows: true, card: { ...freshDb().card, colorways: CW }, ...extra });
const sidebarRows = (page) => page.evaluate(`[...document.querySelectorAll('[data-colorway-flows] li')].map((li) => [...li.querySelectorAll('span, button')].filter((e) => !e.querySelector('span')).map((e) => e.textContent.trim()).join(" | "))`);

describe("Sample Card — Colorway-wise sampling flows (real page)", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  it("Start Sampling Flow asks for the Colorway first (only this card's; one with an active flow can't be chosen), then Template → Sample Types → Request Tasks; OK sends the Colorway id", async () => {
    const page = await open(cwDb({ flows: [savedFlow("f-navy", { id: "sw-navy", name: "Navy Blue" }, "2026-12-10", "2026-12-25")] }));
    // The header button appears once the schedule panel has loaded (it shows only while a Colorway is free).
    await page.waitFor(`!!document.querySelector('[data-header-start-flow]')`, { timeout: 10000, label: "header Start Sampling Flow" });
    await page.click(`document.querySelector('[data-header-start-flow]')`);
    await page.click(btn("Yes"));
    await page.waitFor(`!!${step("colorway")}`, { timeout: 10000, label: "colorway step" });
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-colorway-option]')].map((tr) => [tr.dataset.colorwayOption, tr.getAttribute('aria-disabled'), tr.textContent.trim()])`),
      [["sw-red", "false", "Red18-1663Not started"], ["sw-navy", "true", "Navy Blue19-3832Active flow (use Revise)"]]);
    assert.equal(await page.evaluate(`${btn("OK", step("colorway"))}.disabled`), false, "the only free Colorway (Red) is preselected");
    await page.click(`document.querySelector('[data-colorway-option="sw-navy"]')`);
    assert.equal(await page.evaluate(`document.querySelector('[data-colorway-option="sw-navy"] input').checked`), false, "Navy can't be picked");
    await page.click(btn("OK", step("colorway")));
    await page.waitFor(`!!document.querySelector('[data-flow-step="template"] tr[data-template-id="tpl-main"]')`, { timeout: 10000, label: "templates" });
    assert.match(await page.evaluate(`${step("template")}.textContent`), /Colorway Red — Templates of department 002/);
    await page.click(`document.querySelector('[data-flow-step="template"] tr[data-template-id="tpl-main"]')`);
    await page.waitFor(`!!${step("types")}`, { timeout: 10000, label: "types" });
    await page.click(`document.querySelector('[data-sample-type="st-1"] button[role=checkbox]')`);
    await page.click(`document.querySelector('[data-sample-type="st-2"] button[role=checkbox]')`);
    await page.click(btn("OK", step("types")));
    await page.waitFor(`!!document.querySelector('[data-request-tasks]')`, { timeout: 10000, label: "tasks" });
    assert.match(await page.evaluate(`${step("tasks")}.textContent`), /Colorway Red — 40000001 Initial Sample — Initial Sample, Lab Dips/);
    assert.deepEqual(await writes(page), [], "nothing written before OK");
    await page.click(btn("OK", step("tasks")));
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "create")`, { timeout: 10000, label: "saved" });
    const sent = (await calls(page, "create"))[0][2];
    assert.equal(sent.colorwayId, "sw-red");
    assert.deepEqual(sent.sampleTypeIds, ["st-1", "st-2"], "several Sample Types are one flow of the Colorway");
    await page.waitFor(`document.querySelectorAll('[data-colorway-flows] button[data-flow-id]').length === 2`, { timeout: 10000, label: "two flows listed" });
    assert.equal(await page.evaluate(`window.__db.flows.find((f) => f.id === "f-navy").status`), "active", "Navy untouched");
    assert.equal(await page.evaluate(`!!document.querySelector('[data-header-start-flow]')`), false, "every Colorway has a flow: no Start in the header");
  });

  it("the schedule panel lists each Colorway's flow (stage, Start → Delivery, progress) and the Colorways not started; choosing one shows only its tasks, and actions act on it alone", async () => {
    const red = savedFlow("f-red", { id: "sw-red", name: "Red" }, "2026-12-01", "2026-12-16", ["completed", "started", "planned"]);
    const navy = savedFlow("f-navy", { id: "sw-navy", name: "Navy Blue" }, "2026-12-10", "2026-12-25");
    const page = await open(cwDb({ card: { ...freshDb().card, colorways: [...CW, { swatchCardId: "sw-black", colorName: "Black" }] }, flows: [navy, red] }));
    await page.waitFor(`!!document.querySelector('[data-colorway-flows]')`, { timeout: 10000, label: "list" });
    assert.deepEqual(await sidebarRows(page), [
      "Red | Started | 01.12.2026 → 16.12.2026 | 1/3",
      "Navy Blue | Planned | 10.12.2026 → 25.12.2026 | 0/3",
      "Black | Not started | Start",
    ]);
    assert.match(await page.evaluate(`document.querySelector('[data-flow-header]').textContent`), /Colorway: Red/);
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-flow-task]')].map((b) => b.closest('li') && b.dataset.status)`), ["completed", "started", "planned"]);
    await page.click(`document.querySelector('[data-colorway-flows] button[data-flow-id="f-navy"]')`);
    await page.waitFor(`/Colorway: Navy Blue/.test(document.querySelector('[data-flow-header]').textContent)`, { timeout: 10000, label: "navy shown" });
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-flow-task]')].map((b) => b.dataset.status)`), ["planned", "planned", "planned"]);
    const redBefore = await page.evaluate(`JSON.stringify(window.__db.flows.find((f) => f.id === "f-red"))`);
    await page.click(btn("Next Step", `document.querySelector('[data-flow-actions]')`));
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "nextStep")`, { timeout: 10000, label: "stepped" });
    assert.deepEqual((await calls(page, "nextStep")).map((c) => c[1]), ["f-navy"]);
    await page.waitFor(`document.querySelector('[data-flow-task="1"]')?.dataset.status === "started"`, { timeout: 10000, label: "navy started" });
    assert.equal(await page.evaluate(`/Colorway: Navy Blue/.test(document.querySelector('[data-flow-header]').textContent)`), true, "stays on Navy after reload");
    assert.equal(await page.evaluate(`JSON.stringify(window.__db.flows.find((f) => f.id === "f-red"))`), redBefore, "Red unchanged");
    // Revise opens Navy's Request Tasks, names its Colorway, and never sends another Colorway.
    await page.click(btn("Revise", `document.querySelector('[data-flow-actions]')`));
    await page.waitFor(`!!document.querySelector('[data-request-tasks] tbody tr')`, { timeout: 10000, label: "revise grid" });
    assert.match(await page.evaluate(`${step("tasks")}.textContent`), /Revise Sampling Flow \(version 2\)[\s\S]*Colorway Navy Blue/);
    await page.click(btn("OK", step("tasks")));
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "create")`, { timeout: 10000, label: "revised" });
    const sent = (await calls(page, "create"))[0][2];
    assert.equal(sent.previousFlowId, "f-navy");
    assert.ok(!("colorwayId" in sent), "a revision sends no Colorway (it keeps its own)");
    assert.equal(await page.evaluate(`JSON.stringify(window.__db.flows.find((f) => f.id === "f-red"))`), redBefore, "Red still unchanged");
    // Cancel asks about THIS Colorway's flow only.
    // Wait for the reload itself (the list had two rows before it too): Navy's row is now its version 2, the
    // panel is back on the first Colorway, and the wizard has closed.
    await page.waitFor(`(() => { const ids = [...document.querySelectorAll('[data-colorway-flows] button[data-flow-id]')].map((b) => b.dataset.flowId);
      return ids.length === 2 && !ids.includes("f-navy") && /Colorway: Red/.test(document.querySelector('[data-flow-header]')?.textContent || "") && !document.querySelector('[role=dialog]'); })()`, { timeout: 10000, label: "reloaded" });
    await page.click(btn("Cancel Sampling Flow", `document.querySelector('[data-flow-actions]')`));
    await page.waitFor(`!!document.querySelector('[role=alertdialog]')`, { timeout: 10000, label: "confirm cancel" });
    assert.match(await page.evaluate(`document.querySelector('[role=alertdialog]').textContent`), /of Colorway Red[\s\S]*other Colorways' flows are not affected/);
  });

  it("a Colorway row's Start opens the wizard with that Colorway chosen; a card without Colorways explains that one must be added first and writes nothing", async () => {
    const page = await open(cwDb({ flows: [savedFlow("f-red", { id: "sw-red", name: "Red" }, "2026-12-01", "2026-12-16")] }));
    await page.waitFor(`!!document.querySelector('[data-start-colorway="sw-navy"]')`, { timeout: 10000, label: "navy row" });
    await page.click(`document.querySelector('[data-start-colorway="sw-navy"]')`);
    await page.click(btn("Yes"));
    await page.waitFor(`!!${step("colorway")}`, { timeout: 10000, label: "colorway step" });
    assert.equal(await page.evaluate(`document.querySelector('[data-colorway-option="sw-navy"] input').checked`), true);

    const none = await open(cwDb({ card: { ...freshDb().card, colorways: [] } }));
    assert.match(await none.evaluate(`document.querySelector('[data-sidebar-empty]').textContent`), /Add a Colorway to this Sample Card and save it/);
    await none.waitFor(`!!document.querySelector('[data-header-start-flow]')`, { timeout: 10000, label: "header Start Sampling Flow" });
    await none.click(`document.querySelector('[data-header-start-flow]')`);
    await none.click(btn("Yes"));
    await none.waitFor(`!!document.querySelector('[data-colorway-empty]')`, { timeout: 10000, label: "message" });
    assert.match(await none.evaluate(`document.querySelector('[data-colorway-empty]').textContent`), /no Colorway\. Add a Colorway/);
    assert.equal(await none.evaluate(`${btn("OK", step("colorway"))}.disabled`), true);
    assert.deepEqual(await calls(none, "templates"), [], "no template step without a Colorway");
    assert.deepEqual(await writes(none), []);
  });

  it("an older flow without a Colorway stays, listed as \"No Colorway\" after the Colorway flows; saving the card creates no flow and reloads the panel", async () => {
    const old = savedFlow("f-old", null, "2026-11-20", "2026-11-30");
    const page = await open(cwDb({ card: { ...freshDb().card, colorways: [CW[0]] }, flows: [old] }));
    await page.waitFor(`!!document.querySelector('[data-colorway-flows]')`, { timeout: 10000, label: "list" });
    assert.deepEqual(await sidebarRows(page), ["No Colorway | Planned | 20.11.2026 → 30.11.2026 | 0/3", "Red | Not started | Start"]);
    // Saving the card (its Colorways may have changed) writes the card only and reloads the panel's Colorways.
    // (That adding a Colorway never creates a flow is checked on the real server: colorway-flows.test.ts, test 2.)
    await page.evaluate(`window.__calls = []`);
    await page.click(btn("Save"));
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "updateCard") && (window.__calls || []).some((c) => c[0] === "forCard")`, { timeout: 10000, label: "saved + panel reloaded" });
    assert.deepEqual((await writes(page)).map((c) => c[0]), ["updateCard"], "no flow created");
    assert.equal((await calls(page, "updateCard"))[0][2].colorways.length, 1, "the card's Colorways are sent as they are");
    assert.equal(await page.evaluate(`window.__db.flows.length`), 1);
  });
});
