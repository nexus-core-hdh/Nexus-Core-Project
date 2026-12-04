// Resource Cards — the list (Current Accounts pattern) and the card (General / Work Days / Attributes), through the
// REAL workspace tab system (fixtures/plm-templates-workspace.harness.tsx — a generic workspace host): real
// navigateOrOpenTab / tab keys / store / content stack / dirty + record-id hooks, the REAL pages in StrictMode.
// The data API is a fake that pages / sorts / validates like the server (resource-card.service.ts — whose real
// behaviour, company isolation included, is covered by nexuscore-backend: npm run test:resource-cards).
//   Run: node --test scripts/resource-cards.browser.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { bundle, findBrowser, openPage } from "./browser-harness.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const LIST = "/plm/general-definitions/resource-cards";
const CARD = "/plm/general-definitions/resource-cards/card";
const LIST_SRC = readFileSync(path.join(FRONTEND, "app", "[company]", "(auth)", "plm", "general-definitions", "resource-cards", "page.tsx"), "utf8");
const CA_SRC = readFileSync(path.join(FRONTEND, "app", "[company]", "(auth)", "legacy-erp", "current-accounts-list", "page.tsx"), "utf8");

const API_STUB = String.raw`
const db = () => window.__db;
const clone = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v));
const out = (v, ms = 5) => new Promise((r) => setTimeout(() => r(clone(v)), ms));
const fail = (m, ms = 5) => new Promise((_r, rej) => setTimeout(() => rej(new Error(m)), ms));
const log = (w) => { (window.__calls = window.__calls || []).push(clone(w)); };
const TYPES = { 1: "Employee", 2: "Vehicle", 3: "Machine" };
const refName = (kind, id) => (db().refs[kind] || []).find((r) => r.id === id);
// The record as the server returns it (linked codes / names joined in).
const shape = (r) => {
  const j = (kind, idKey, p) => { const x = refName(kind, r[idKey]); return { [p + "Code"]: x ? x.code : null, [p + "Name"]: x ? x.name : null }; };
  const wd = r.workDays ?? null;
  return { ...r, resourceTypeName: TYPES[r.resourceType] || null, ...j("employee-card", "employeeCardId", "employeeCard"), ...j("department-card", "departmentCardId", "departmentCard"),
    ...j("workplace", "workplaceId", "workplace"), ...j("address", "addressId", "address"), ...j("vehicle", "vehicleId", "vehicle"), ...j("resource", "parentResourceId", "parentResource"),
    weekdays: wd == null ? null : { mon: !!(wd & 1), tue: !!(wd & 2), wed: !!(wd & 4), thu: !!(wd & 8), fri: !!(wd & 16), sat: !!(wd & 32), sun: !!(wd & 64) }, readOnly: false };
};
const live = () => db().resources.filter((r) => !r.deleted);
const GENERAL = ["code", "explanation", "inUse", "accessCode", "specialCode", "resourceType", "employeeId", "departmentId", "employeeCardId", "departmentCardId", "workplaceId", "addressId", "vehicleId", "parentResourceId", "dailyWorkingTime", "planningGroup", "phone", "capacity"];
const resourceCards = {
  list: (search, paging) => { log(["list", search || "", paging || null]); if (db().listError) return fail(db().listError);
    const q = (search || "").toLowerCase();
    let rows = live().filter((r) => !q || (r.code + " " + r.explanation).toLowerCase().includes(q)).map(shape);
    const key = { code: "code", explanation: "explanation", resourceType: "resourceType", employee: "employeeCardName", department: "departmentCardName", inUse: "inUse" }[paging?.sortBy || "code"] || "code";
    rows.sort((a, b) => String(a[key] ?? "").localeCompare(String(b[key] ?? ""), undefined, { numeric: true }) * (paging?.sortDir === "desc" ? -1 : 1));
    const total = rows.length; const size = paging?.pageSize || 50; const page = paging?.page || 1;
    return out({ rows: rows.slice((page - 1) * size, page * size), total, page, pageSize: size, pageCount: Math.max(1, Math.ceil(total / size)) }); },
  get: (id) => { if (db().getError) return fail(db().getError); const r = live().find((x) => x.id === id); return r ? out(shape(r)) : fail("Resource card not found"); },
  getByCode: (code) => { const r = live().find((x) => x.code.toLowerCase() === String(code).toLowerCase()); return r ? out(shape(r)) : fail("Resource card not found"); },
  create: (d) => { log(["create", d]); if (db().saveError) return fail(db().saveError, 80);
    if (live().some((r) => r.code.toLowerCase() === d.code.toLowerCase())) return fail("A resource with code " + d.code + " already exists");
    const id = 100 + db().resources.length + 1; const r = { id, workDays: null, shiftStart: null, shiftEnd: null, ...Object.fromEntries(GENERAL.map((k) => [k, d[k] ?? null])) };
    db().resources.push(r); return out(shape(r), 80); },
  update: (id, d) => { log(["update", id, d]); if (db().saveError) return fail(db().saveError); const r = live().find((x) => x.id === id);
    for (const k of GENERAL) if (k in d) r[k] = d[k]; return out(shape(r)); },
  updateWorkDays: (id, d) => { log(["workDays", id, d]); const r = live().find((x) => x.id === id);
    r.workDays = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].reduce((m, k, i) => (d.weekdays[k] ? m | (1 << i) : m), 0); r.shiftStart = d.shiftStart || null; r.shiftEnd = d.shiftEnd || null; return out(shape(r)); },
  attributes: (id) => out({ sets: db().attrSets.filter((s) => s.resourceType == null || s.resourceType === live().find((x) => x.id === id).resourceType), values: db().attrValues[id] || [] }),
  updateAttributes: (id, list) => { log(["attributes", id, list]); db().attrValues[id] = list.filter((a) => a.attributeSetItemId != null); return out({}); },
  delete: (id) => { log(["delete", id]); live().find((x) => x.id === id).deleted = true; return out({ message: "Deleted" }); },
  refs: (kind, search) => { const q = (search || "").toLowerCase(); return out((db().refs[kind] || []).filter((r) => !q || (r.code + " " + r.name).toLowerCase().includes(q))); },
};
const deep = (p) => new Proxy(function () {}, { get: (_t, k) => (k === "then" ? undefined : deep(p + "." + String(k))), apply: () => out([]) });
exports.legacyErpApi = new Proxy({}, { get: (_t, k) => (k === "resourceCards" ? resourceCards : deep("legacyErpApi." + String(k))) });
exports.plmApi = deep("plmApi");
`;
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
    exports.useRouter = () => window.__router; exports.useParams = () => ({}); exports.redirect = () => {}; exports.notFound = () => {};`,
  "@/lib/company-path": `
    const L = () => window.__loc || { path: "/", search: "" };
    exports.APP_HOME_PATH = "/default"; exports.toBrowserPath = (p) => p; exports.stripCompanySlug = (p) => p; exports.withCompanySlug = (p) => p;
    exports.slugFromPathname = () => null; exports.getClientCompanySlug = () => null; exports.isAppPath = () => true;
    exports.currentAppPath = (s = true) => L().path + (s && L().search ? "?" + L().search : "");`,
  "./registry.generated": `
    const List = require("@/app/[company]/(auth)/plm/general-definitions/resource-cards/page").default;
    const Card = require("@/app/[company]/(auth)/plm/general-definitions/resource-cards/card/page").default;
    exports.GENERATED_WORKSPACE_MODULES = [{ path: "${LIST}", Component: List }, { path: "${CARD}", Component: Card }];
    exports.GENERATED_RECORD_ROUTES = [];`,
  "@/lib/nexuscore-api": API_STUB,
  "@/lib/api": `exports.settingsApi = { getCurrentSettings: async () => ({ tablePreferences: {} }), updateCurrentSettings: async () => ({}) }; exports.API_BASE_URL = "/api/v1";`,
  "@/lib/auth": `exports.getAuthToken = () => "t"; exports.getCurrentUser = () => ({ id: "u1" });`,
  sonner: `const t = (k) => (m) => (window.__toasts = window.__toasts || []).push([k, String(m)]); exports.toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning") }); exports.Toaster = () => null;`,
};

const REFS = {
  // Employee Cards / Department Cards (the Employee Cards / Department Cards screens' records), as the server lists them.
  "employee-card": [{ id: "ec-1", code: "11827", name: "Ans Munir", department: { id: "dc-1", code: "COM", name: "Commercial" } }, { id: "ec-2", code: "14366", name: "Abubakar Amin", department: { id: "dc-2", code: "SFTEST", name: "Sampling test" } }],
  "department-card": [{ id: "dc-1", code: "COM", name: "Commercial" }, { id: "dc-2", code: "SFTEST", name: "Sampling test" }], workplace: [{ id: 31, code: "F1", name: "Main Factory" }],
  address: [{ id: 41, code: "A1", name: "Plant road" }], vehicle: [{ id: 51, code: "V1", name: "Van" }],
  resource: [{ id: 101, code: "11827", name: "Ans Munir" }, { id: 102, code: "M-07", name: "Knitting machine 7" }],
};
const freshDb = (extra = {}) => ({
  resources: [
    { id: 101, code: "11827", explanation: "Ans Munir", resourceType: 1, inUse: true, employeeId: null, departmentId: null, employeeCardId: "ec-1", departmentCardId: "dc-1", workplaceId: 31, addressId: null, vehicleId: null, parentResourceId: null, accessCode: null, specialCode: null, dailyWorkingTime: 480, planningGroup: "Sewing", phone: "0300-1", capacity: null, workDays: 31, shiftStart: "08:00", shiftEnd: "17:00" },
    { id: 102, code: "M-07", explanation: "Knitting machine 7", resourceType: 3, inUse: true, employeeId: null, departmentId: null, employeeCardId: null, departmentCardId: null, workplaceId: 31, addressId: null, vehicleId: null, parentResourceId: null, accessCode: null, specialCode: null, dailyWorkingTime: null, planningGroup: null, phone: null, capacity: 12, workDays: null, shiftStart: null, shiftEnd: null },
  ],
  refs: REFS,
  attrSets: [{ id: 1, code: "SK", name: "Skill level", resourceType: 1, items: [{ id: 11, code: "S", name: "Senior" }, { id: 12, code: "J", name: "Junior" }] }, { id: 2, code: "SH", name: "Shift", resourceType: null, items: [{ id: 21, code: "D", name: "Day" }] }],
  attrValues: { 101: [{ attributeSetId: 2, attributeSetItemId: 21 }] },
  ...extra,
});

const browser = findBrowser();
let js; let page;
describe("Resource Cards — list and card through real workspace tabs", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  afterEach(async () => { if (page) { if (page.consoleErrors.length) console.log("page errors:", page.consoleErrors); await page.close(); page = null; } });
  const boot = async (db = freshDb()) => {
    js ??= bundle(path.join(FRONTEND, "scripts", "fixtures", "plm-templates-workspace.harness.tsx"), { stubs: STUBS });
    page = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="ws-root"></div><script>window.__db = ${JSON.stringify(db)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`, { width: 1600, height: 950 });
    await page.waitFor(`!!window.__ws && window.__ws.hydrated()`, { timeout: 30000, label: "workspace" });
  };
  const pane = `[...document.querySelectorAll('#ws .absolute.inset-0')].find((d) => d.classList.contains('block'))`;
  const listPane = `document.querySelector('[data-resource-cards-list]')`;
  const openList = async () => {
    await page.evaluate(`window.__ws.open("${LIST}")`);
    await page.waitFor(`["ready","error"].includes(${listPane}?.dataset.listStatus)`, { timeout: 15000, label: "list loaded" });
  };
  const rows = () => page.evaluate(`[...${listPane}.querySelectorAll('tbody tr[data-resource-id]')].map((tr) => [...tr.querySelectorAll('td')].slice(0, 6).map((td) => td.textContent.trim()))`);
  const btn = (label, root = pane) => `[...(${root}).querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
  const state = () => page.evaluate(`window.__ws.state()`);
  const calls = (kind) => page.evaluate(`(window.__calls || []).filter((c) => c[0] === ${JSON.stringify(kind)})`);
  const writes = () => page.evaluate(`(window.__calls || []).filter((c) => !["list"].includes(c[0]))`);
  const typeInto = (sel, v) => page.evaluate(`(() => { const el = ${sel}; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, ${JSON.stringify(v)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const choose = (sel, v) => page.evaluate(`(() => { const el = ${sel}; const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(el, ${JSON.stringify(String(v))}); el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const input = (id) => `(${pane}).querySelector('#${id}')`;
  const pickerValue = (kind) => page.evaluate(`(${pane}).querySelector('[data-picker="${kind}"] input').value`);
  const cardReady = (code) => page.waitFor(`(${pane})?.querySelector('[data-resource-card]')?.dataset.cardState === "ready" && ${input("rc-code")}?.value === ${JSON.stringify(code)}`, { timeout: 15000, label: `card ${code}` });
  const pick = async (kind, text) => {
    await page.click(`(${pane}).querySelector('[data-picker="${kind}"] button[aria-label^="Find"]')`);
    await page.waitFor(`[...document.querySelectorAll('[cmdk-item]')].some((i) => i.textContent.includes(${JSON.stringify(text)}))`, { timeout: 10000, label: `${kind} options` });
    await page.click(`[...document.querySelectorAll('[cmdk-item]')].find((i) => i.textContent.includes(${JSON.stringify(text)}))`);
    await page.waitFor(`(${pane}).querySelector('[data-picker="${kind}"] input').value.includes(${JSON.stringify(text)})`, { label: `${kind} picked` });
  };
  /** Save, once the card is idle (after a save the button reads "Saving..." until its reload is done). */
  const clickSave = async () => { await page.waitFor(`!!${btn("Save")} && !${btn("Save")}.disabled`, { timeout: 10000, label: "Save ready" }); await page.click(btn("Save")); };
  const dirty = (key) => page.evaluate(`document.querySelector('#tabs li[data-key="${key}"]')?.dataset.dirty`);
  const toast = (kind, re) => page.waitFor(`(window.__toasts || []).some(([k, m]) => k === ${JSON.stringify(kind)} && ${re}.test(m))`, { timeout: 10000, label: `${kind} toast` });

  it("1. the list follows the Current Accounts layout and loads real rows (Code, Explanation, Type, Employee, Department, In Use) with the shared pager", async () => {
    for (const shared of ['className="mx-auto max-w-[1600px] space-y-5 p-6 lg:p-8"', 'className="h-9 w-72 shrink-0"', 'className="overflow-hidden rounded-xl border shadow-sm"', "<WorklistTable", "<ListPager"]) {
      assert.ok(CA_SRC.includes(shared) && LIST_SRC.includes(shared), shared);
    }
    await boot();
    await openList();
    const ui = await page.evaluate(`(() => { const r = ${listPane}; return { title: r.querySelector('h1').textContent, badge: r.querySelector('[data-record-count]').textContent.trim(),
      search: r.querySelector('input[aria-label="Search resource cards"]').placeholder, heads: [...r.querySelectorAll('thead th')].map((t) => t.textContent.trim()).filter(Boolean),
      pager: /Showing 1–2 of 2/.test(r.textContent), create: !!${btn("Create New", listPane)} }; })()`);
    assert.deepEqual(ui, { title: "Resource Cards", badge: "2 records", search: "Search by code or explanation...", heads: ["Code", "Resource Explanation", "Resource Type", "Employee", "Department", "In Use"], pager: true, create: true });
    assert.deepEqual(await rows(), [["11827", "Ans Munir", "Employee", "11827 — Ans Munir", "COM — Commercial", "Yes"], ["M-07", "Knitting machine 7", "Machine", "—", "—", "Yes"]]);
  });

  it("2. search (sent to the server), sorting by a header, and Refresh", async () => {
    await boot();
    await openList();
    await typeInto(`${listPane}.querySelector('input[aria-label="Search resource cards"]')`, "knit");
    await page.evaluate(`${listPane}.querySelector('input[aria-label="Search resource cards"]').focus()`);
    await page.press("Enter");
    await page.waitFor(`${listPane}.querySelectorAll('tbody tr[data-resource-id]').length === 1`, { label: "searched" });
    assert.equal((await calls("list")).at(-1)[1], "knit");
    await page.click(`${listPane}.querySelector('button[title="Refresh"]')`);
    await page.waitFor(`${listPane}.querySelectorAll('tbody tr[data-resource-id]').length === 2`, { label: "refreshed" });
    await page.click(`${listPane}.querySelector('thead [data-col="explanation"]')`);
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === "list").at(-1)?.[2]?.sortBy === "explanation" && ${listPane}.dataset.listStatus === "ready"`, { label: "sorted on the server" });
    await page.sleep(300);
    await page.click(`${listPane}.querySelector('thead [data-col="explanation"]')`);
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === "list").at(-1)?.[2]?.sortDir === "desc"`, { label: "descending" });
    await page.waitFor(`${listPane}.querySelector('tbody tr[data-resource-id]')?.dataset.resourceId === "102"`, { label: "Knitting… first when descending" });
  });

  it("3 + 5. Create New opens a blank card in its own tab (nothing written); Save creates ONE card (repeated clicks), the tab becomes its tab and the open list shows it", async () => {
    await boot();
    await openList();
    await page.click(btn("Create New", listPane));
    await page.waitFor(`!!${input("rc-code")}`, { timeout: 15000, label: "card open" });
    assert.equal((await state()).active, CARD);
    assert.deepEqual([await page.evaluate(`${input("rc-code")}.value`), await page.evaluate(`${input("rc-expl")}.value`), await page.evaluate(`${input("rc-type")}.value`), await pickerValue("employee-card")], ["", "", "1", ""]);
    await page.click(`[...(${pane}).querySelectorAll('[role=tab]')].find((t) => t.textContent.startsWith('Work Days'))`);
    await page.waitFor(`/Save the resource card first/.test((${pane}).querySelector('[data-tab="work-days"]')?.textContent || "")`, { label: "work days need a saved card" });
    await page.click(`[...(${pane}).querySelectorAll('[role=tab]')].find((t) => t.textContent.trim() === 'General')`);
    assert.deepEqual(await writes(), []);
    await typeInto(input("rc-code"), "13035");
    await typeInto(input("rc-expl"), "Asim Ali");
    // The user's actual case: the Employee (14366, an Employee Card) is offered, searchable, and its department fills in.
    await pick("employee-card", "Abubakar Amin");
    assert.equal(await pickerValue("department-card"), "SFTEST — Sampling test", "the employee's Department Card filled the empty Department");
    await page.waitFor(`document.querySelector('#tabs li[data-key="${CARD}"]')?.dataset.dirty === "1"`, { label: "unsaved" });
    await page.evaluate(`(() => { const b = ${btn("Save")}; b.click(); b.click(); b.click(); })()`);
    await toast("success", /^Saved$/);
    const creates = await calls("create");
    assert.equal(creates.length, 1, "one create for three clicks");
    assert.deepEqual([creates[0][1].code, creates[0][1].employeeCardId, creates[0][1].departmentCardId, creates[0][1].employeeId, creates[0][1].resourceType], ["13035", "ec-2", "dc-2", null, 1], "the Employee / Department Cards' real ids");
    await page.waitFor(`window.__ws.state().active === "${CARD}?id=103"`, { label: "re-keyed to the saved card" });
    assert.equal(await dirty(`${CARD}?id=103`), "0");
    await page.evaluate(`window.__ws.goTo("${LIST}")`);
    await page.waitFor(`!!${listPane}.querySelector('tr[data-resource-id="103"]')`, { label: "listed" });
  });

  it("4. clicking a row opens ITS card with its linked values; Work Days and Attributes come from the saved record", async () => {
    await boot();
    await openList();
    await page.click(`${listPane}.querySelector('tr[data-resource-id="101"] td')`);
    await cardReady("11827");
    assert.equal((await state()).active, `${CARD}?id=101`);
    assert.deepEqual([await page.evaluate(`${input("rc-expl")}.value`), await pickerValue("employee-card"), await pickerValue("department-card"), await pickerValue("workplace"), await page.evaluate(`${input("rc-dwp")}.value`), await page.evaluate(`${input("rc-pg")}.value`)],
      ["Ans Munir", "11827 — Ans Munir", "COM — Commercial", "F1 — Main Factory", "480", "Sewing"]);
    await page.click(`[...(${pane}).querySelectorAll('[role=tab]')].find((t) => t.textContent.startsWith('Work Days'))`);
    await page.waitFor(`!!(${pane}).querySelector('[data-work-summary]')`, { label: "work days" });
    assert.equal(await page.evaluate(`(${pane}).querySelector('[data-work-summary]').textContent`), "Mon, Tue, Wed, Thu, Fri");
    assert.equal(await page.evaluate(`${input("rc-ss")}.value`), "08:00");
    await page.click(`[...(${pane}).querySelectorAll('[role=tab]')].find((t) => t.textContent.startsWith('Attributes'))`);
    await page.waitFor(`!!(${pane}).querySelector('[data-attribute-set="2"] select')`, { label: "attributes" });
    assert.equal(await page.evaluate(`(${pane}).querySelector('[data-attribute-set="2"] select').value`), "21");
    assert.equal(await dirty(`${CARD}?id=101`), "0", "opening is not a change");
  });

  it("5b + 8. editing General updates the record (no create, list refreshed); Work Days and Attributes save on their own without touching the others", async () => {
    await boot();
    await openList();
    await page.click(`${listPane}.querySelector('tr[data-resource-id="101"] td')`);
    await cardReady("11827");
    await typeInto(input("rc-expl"), "Ans Munir (sewing)");
    await clickSave();
    await toast("success", /^Saved$/);
    assert.deepEqual((await writes()).map((w) => w[0]), ["update"]);
    // After each save the card reloads (fields disabled meanwhile) — continue once it is idle again.
    const idle = () => page.waitFor(`!!${btn("Save")} && !${btn("Save")}.disabled && (${pane}).querySelector('[data-resource-card]')?.dataset.cardState === "ready"`, { timeout: 10000, label: "card idle" });
    await idle();
    await page.click(`[...(${pane}).querySelectorAll('[role=tab]')].find((t) => t.textContent.startsWith('Work Days'))`);
    await page.waitFor(`!!(${pane}).querySelector('button[aria-label="Saturday"]')`, { timeout: 10000, label: "work days tab" });
    await page.click(`(${pane}).querySelector('button[aria-label="Saturday"]')`);
    await typeInto(input("rc-se"), "18:00");
    await page.waitFor(`document.querySelector('#tabs li[data-key="${CARD}?id=101"]')?.dataset.dirty === "1"`, { label: "work days changed" });
    await clickSave();
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "workDays")`, { label: "work days saved" });
    const wd = (await calls("workDays"))[0][2];
    assert.deepEqual([wd.weekdays.sat, wd.weekdays.sun, wd.shiftEnd], [true, false, "18:00"]);
    assert.deepEqual((await writes()).map((w) => w[0]), ["update", "workDays"], "no second General update");
    await idle();
    await page.click(`[...(${pane}).querySelectorAll('[role=tab]')].find((t) => t.textContent.startsWith('Attributes'))`);
    await page.waitFor(`!!(${pane}).querySelector('[data-attribute-set="1"] select')`, { timeout: 10000, label: "attributes tab" });
    await choose(`(${pane}).querySelector('[data-attribute-set="1"] select')`, 11);
    await page.waitFor(`document.querySelector('#tabs li[data-key="${CARD}?id=101"]')?.dataset.dirty === "1"`, { label: "attribute changed" });
    await clickSave();
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "attributes")`, { label: "attributes saved" });
    assert.deepEqual((await calls("attributes"))[0][2].sort((a, b) => a.attributeSetId - b.attributeSetId), [{ attributeSetId: 1, attributeSetItemId: 11 }, { attributeSetId: 2, attributeSetItemId: 21 }]);
    assert.deepEqual((await writes()).map((w) => w[0]), ["update", "workDays", "attributes"]);
    await page.evaluate(`window.__ws.goTo("${LIST}")`);
    await page.waitFor(`${listPane}.querySelector('tr[data-resource-id="101"]')?.textContent.includes("Ans Munir (sewing)")`, { label: "list refreshed" });
  });

  it("6 + 7. a failed save keeps the edits and the unsaved mark; Save & Close's handler rejects (the tab stays open)", async () => {
    await boot(freshDb({ saveError: "Server error" }));
    await page.evaluate(`window.__ws.open("${CARD}?id=101&mode=edit")`);
    await cardReady("11827");
    await typeInto(input("rc-phone"), "0311-9");
    await clickSave();
    await toast("error", /Server error/);
    assert.equal(await page.evaluate(`${input("rc-phone")}.value`), "0311-9");
    assert.equal(await dirty(`${CARD}?id=101`), "1");
    const r = await page.evaluate(`window.__ws.saveHandler("${CARD}?id=101")().then(() => "resolved", (e) => "rejected: " + e.message)`);
    assert.equal(r, "rejected: The resource card was not saved");
    await page.evaluate(`window.__db.saveError = null`);
    assert.equal(await page.evaluate(`window.__ws.saveHandler("${CARD}?id=101")().then(() => "resolved", (e) => "rejected")`), "resolved");
    assert.equal(await page.evaluate(`window.__db.resources.find((r) => r.id === 101).phone`), "0311-9");
  });

  it("9. Resource Type: switching to Vehicle shows the Vehicle field and keeps the Employee; saving without a Vehicle is refused with nothing written", async () => {
    await boot();
    await page.evaluate(`window.__ws.open("${CARD}?id=101&mode=edit")`);
    await cardReady("11827");
    await choose(input("rc-type"), 2);
    await page.waitFor(`!!(${pane}).querySelector('[data-picker="vehicle"]')`, { label: "vehicle field" });
    assert.equal(await pickerValue("employee-card"), "11827 — Ans Munir", "the Employee stays");
    await clickSave();
    await toast("error", /A Vehicle resource needs its Vehicle/);
    assert.deepEqual(await writes(), []);
    await pick("vehicle", "Van");
    await clickSave();
    await toast("success", /^Saved$/);
    const u = (await calls("update"))[0][2];
    assert.deepEqual([u.resourceType, u.vehicleId, u.employeeCardId], [2, 51, "ec-1"]);
    assert.ok(!(await page.evaluate(`!!(${pane}).querySelector('#rc-cap')`)), "Capacity only for machines (or a saved capacity)");
  });

  it("10. a failed list load is an error with Retry (never an empty list); a card that fails to load says so", async () => {
    await boot(freshDb({ listError: "Gateway down" }));
    await openList();
    assert.equal(await page.evaluate(`${listPane}.dataset.listStatus`), "error");
    assert.match(await page.evaluate(`${listPane}.querySelector('[role=alert]').textContent`), /Gateway down/);
    await page.evaluate(`window.__db.listError = null`);
    await page.click(btn("Retry", listPane));
    await page.waitFor(`${listPane}.dataset.listStatus === "ready"`, { label: "retried" });
    await page.close();
    await boot(freshDb({ getError: "Not allowed" }));
    await page.evaluate(`window.__ws.open("${CARD}?id=101&mode=edit")`);
    await page.waitFor(`!!(${pane})?.querySelector('[data-card-state="error"]')`, { timeout: 15000, label: "card error" });
    assert.match(await page.evaluate(`(${pane}).textContent`), /Couldn.t load this resource card: Not allowed/);
  });

  it("12. the Employee lookup: searches by number, explains when there is nothing to pick, and the choice survives Save, reopen and a later edit", async () => {
    await boot(freshDb({ refs: { ...REFS, "employee-card": [] } }));
    await page.evaluate(`window.__ws.open("${CARD}?mode=create")`);
    await page.waitFor(`!!${input("rc-code")}`, { timeout: 15000, label: "card" });
    await page.click(`(${pane}).querySelector('[data-picker="employee-card"] button[aria-label^="Find"]')`);
    await page.waitFor(`!!document.querySelector('[data-lookup-empty]')`, { timeout: 10000, label: "empty explanation" });
    assert.match(await page.evaluate(`document.querySelector('[data-lookup-empty]').textContent`), /No active Employee Card in your company\. Employees are added on PLM → General Definitions → Employee Cards\./);
    await page.close();

    await boot();
    await page.evaluate(`window.__ws.open("${CARD}?mode=create")`);
    await page.waitFor(`!!${input("rc-code")}`, { timeout: 15000, label: "card" });
    await typeInto(input("rc-code"), "01");
    await typeInto(input("rc-expl"), "Abubakar Amin");
    await page.click(`(${pane}).querySelector('[data-picker="employee-card"] button[aria-label^="Find"]')`);
    await page.waitFor(`!!document.querySelector('[role=dialog] input')`, { label: "lookup open" });
    await typeInto(`document.querySelector('[role=dialog] input')`, "14366");
    await page.waitFor(`[...document.querySelectorAll('[cmdk-item]')].length === 1 && document.querySelector('[cmdk-item]').textContent.includes("Abubakar Amin · SFTEST")`, { timeout: 10000, label: "found by number" });
    await page.click(`document.querySelector('[cmdk-item]')`);
    await clickSave();
    await toast("success", /^Saved$/);
    await page.waitFor(`window.__ws.state().active === "${CARD}?id=103"`, { label: "saved card tab" });
    await cardReady("01");
    assert.equal(await pickerValue("employee-card"), "14366 — Abubakar Amin", "shown again after the save's reload");
    await typeInto(input("rc-phone"), "0300-7");
    await clickSave();
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "update")`, { label: "updated" });
    assert.equal((await calls("update"))[0][2].employeeCardId, "ec-2", "an edit keeps the Employee");
    assert.equal(await page.evaluate(`window.__db.resources.find((r) => r.id === 103).employeeCardId`), "ec-2");
  });

  it("11. Delete (confirmed) removes the card, returns to the refreshed list and closes the card's tab", async () => {
    await boot();
    await openList();
    await page.click(`${listPane}.querySelector('tr[data-resource-id="102"] td')`);
    await cardReady("M-07");
    await page.click(btn("Delete"));
    await page.waitFor(`!!document.querySelector('[role=alertdialog]')`, { label: "confirm" });
    assert.deepEqual(await writes(), []);
    await page.click(`[...document.querySelectorAll('[role=alertdialog] button')].find((b) => b.textContent.trim() === 'Yes')`);
    await page.waitFor(`window.__ws.state().active === "${LIST}"`, { label: "back on the list" });
    await page.waitFor(`!${listPane}.querySelector('tr[data-resource-id="102"]') && ${listPane}.dataset.listStatus === "ready"`, { label: "gone" });
    assert.deepEqual((await state()).tabs.map((t) => t.key), [LIST]);
  });
});
