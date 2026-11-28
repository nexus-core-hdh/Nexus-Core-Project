// PLM Templates — the list screen (Current Accounts pattern) and its flow into the template form, through the
// REAL workspace tab system (fixtures/plm-templates-workspace.harness.tsx): real navigateOrOpenTab / tab keys /
// persisted workspace store / content stack / tab params / dirty + record-id hooks, the REAL list and form
// pages in React.StrictMode. Only next/navigation (in-memory URL), the company slug, the generated registry
// (these two screens), the settings API and the data API (an in-memory backend that KEEPS what Save writes,
// so reopening reads the saved state back) are stubbed. Each scenario boots a fresh page.
//   Run: node --test scripts/plm-templates-list.browser.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const LIST = "/plm/templates";
const EDITOR = "/plm/templates/editor";
const LIST_SRC = readFileSync(path.join(FRONTEND, "app", "[company]", "(auth)", "plm", "templates", "page.tsx"), "utf8");
const CA_SRC = readFileSync(path.join(FRONTEND, "app", "[company]", "(auth)", "legacy-erp", "current-accounts-list", "page.tsx"), "utf8");

const API_STUB = String.raw`
const db = () => window.__db;
const out = (v, ms = 5) => new Promise((r) => setTimeout(() => r(JSON.parse(JSON.stringify(v === undefined ? [] : v))), ms));
const fail = (m) => new Promise((_r, rej) => setTimeout(() => rej(new Error(m)), 5));
const write = (w) => { (window.__writes = window.__writes || []).push(JSON.parse(JSON.stringify(w))); };
const known = {
  "plmApi.departments.list": () => out([]), "plmApi.sampleTypes.list": () => out([]), "plmApi.employees.list": () => out([]),
  "plmApi.activityTypes.list": () => out([]), "plmApi.processCards.list": () => out([]),
  "plmApi.templates.lineProcessStatus": () => out({ available: true }),
  "plmApi.templates.list": () => { window.__listCalls = (window.__listCalls || 0) + 1; return db().listError ? fail(db().listError) : out(Object.values(db().templates), db().listDelay || 5); },
  "plmApi.templates.get": (id) => (db().getError ? fail(db().getError) : db().templates[id] ? out(db().templates[id]) : fail("PlmTemplate not found")),
  "plmApi.templates.create": (d) => { write(["create", d]); const id = "tpl-" + (Object.keys(db().templates).length + 1); db().templates[id] = { ...d, id, lines: [] }; return out(db().templates[id], db().createDelay || 5); },
  "plmApi.templates.update": (id, d) => { write(["update", id, d]); Object.assign(db().templates[id], d); return out(db().templates[id]); },
  "plmApi.templates.upsertLines": (id, lines) => { write(["lines", id, lines]); if (db().linesError) return fail(db().linesError); db().templates[id].lines = lines.map((l, i) => ({ ...l, id: id + "-l" + i })); return out(db().templates[id]); },
  "plmApi.templates.delete": (id) => { write(["delete", id]); delete db().templates[id]; return out({ message: "Deleted" }); },
  "plmApi.templates.duplicate": (id) => { write(["duplicate", id]); const nid = "tpl-" + (Object.keys(db().templates).length + 1); db().templates[nid] = { ...db().templates[id], id: nid, code: null, name: db().templates[id].name + " (Copy)" }; return out(db().templates[nid]); },
};
const deep = (p) => new Proxy(function () {}, {
  get: (_t, k) => (k === "then" ? undefined : deep(p + "." + String(k))),
  apply: (_t, _this, args) => (known[p] ? known[p](...args) : (/\.(create|update|upsert|delete|remove|save|duplicate)/i.test(p) && write(["unexpected", p]), out([]))),
});
exports.plmApi = deep("plmApi"); exports.legacyErpApi = deep("legacyErpApi");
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
    const List = require("@/app/[company]/(auth)/plm/templates/page").default;
    const Editor = require("@/app/[company]/(auth)/plm/templates/editor/page").default;
    exports.GENERATED_WORKSPACE_MODULES = [{ path: "${LIST}", Component: List }, { path: "${EDITOR}", Component: Editor }];
    exports.GENERATED_RECORD_ROUTES = [];`,
  "@/lib/nexuscore-api": API_STUB,
  "@/lib/api": `exports.customerApi = { getCustomers: async () => [] };
    exports.settingsApi = {
      getCurrentSettings: async () => ({ tablePreferences: JSON.parse(JSON.stringify(window.__prefs || {})) }),
      updateCurrentSettings: async (d) => { window.__prefs = { ...(window.__prefs || {}), ...(d.tablePreferences || {}) }; return {}; },
    }; exports.API_BASE_URL = "/api/v1";`,
  "@/lib/auth": `exports.getAuthToken = () => "test"; exports.getCurrentUser = () => ({ id: "u1", branchId: "b1" });`,
  sonner: `const t = (kind) => (m) => (window.__toasts = window.__toasts || []).push([kind, String(m)]);
    exports.toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning") }); exports.Toaster = () => null;`,
};

const TWO = {
  "tpl-1": { id: "tpl-1", code: "01", name: "test", description: "first template", isActive: true, brand: "BR-1",
    lines: [{ id: "l0", sequence: 0, explanation: "cut", previousOrderNo: "P-1", mandatory: true, selectSampleType: false, inUse: true },
            { id: "l1", sequence: 1, explanation: "sew", mandatory: false, selectSampleType: false, inUse: true }] },
  "tpl-2": { id: "tpl-2", code: "01-01", name: "Knit basic", description: "", isActive: true, brand: "",
    lines: [{ id: "l2", sequence: 0, explanation: "knit", mandatory: false, selectSampleType: false, inUse: true }] },
};

const browser = findBrowser();
let js;
let page;

describe("PLM Templates list (Current Accounts pattern) → template form, through real workspace tabs", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  afterEach(async () => {
    if (page) {
      if (page.consoleErrors.length) console.log("page errors:", page.consoleErrors);
      await page.close();
      page = null;
    }
  });

  const boot = async (db = {}) => {
    js ??= bundle(path.join(FRONTEND, "scripts", "fixtures", "plm-templates-workspace.harness.tsx"), { stubs: STUBS });
    const data = { templates: JSON.parse(JSON.stringify(TWO)), ...db };
    page = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="ws-root"></div><script>window.__db = ${JSON.stringify(data)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`, { width: 1600, height: 900 });
    await page.waitFor(`!!window.__ws && window.__ws.hydrated()`, { timeout: 30000, label: "workspace hydrated" });
  };
  const pane = `[...document.querySelectorAll('#ws .absolute.inset-0')].find((d) => d.classList.contains('block'))`;
  const listPane = `document.querySelector('[data-plm-templates-list]')`;
  const listStatus = () => page.evaluate(`${listPane}?.dataset.listStatus ?? null`);
  const listRows = () => page.evaluate(`[...${listPane}.querySelectorAll('tbody tr[data-template-id]')].map((tr) => [...tr.querySelectorAll('td')].slice(0, 3).map((td) => td.textContent.trim()))`);
  const openList = async () => {
    await page.evaluate(`window.__ws.open("${LIST}")`);
    await page.waitFor(`${listPane}?.dataset.listStatus === "ready" || ${listPane}?.dataset.listStatus === "error"`, { timeout: 15000, label: "list loaded" });
  };
  const state = () => page.evaluate(`window.__ws.state()`);
  const goTo = (key) => page.evaluate(`window.__ws.goTo(${JSON.stringify(key)})`);
  const button = (label, root = pane) => `[...(${root}).querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
  const typeInto = (selector, text) => page.evaluate(`(() => { const el = ${selector}; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const noInput = `(${pane}).querySelector('input[placeholder="e.g. TAO NEW Merchandising"]')`;
  const nameInput = `(${pane}).querySelector('input[placeholder="Template name"]')`;
  /** The Detail grid's Explanation inputs (13th column) of the active form. */
  const lineExplanations = () => page.evaluate(`[...(${pane}).querySelectorAll('[data-testid=process-cell]')].map((c) => c.parentElement.children[12].querySelector('input').value)`);
  const formReady = (code) => page.waitFor(`${noInput}?.value === ${JSON.stringify(code)} && !(${pane}).querySelector('[data-editor-state=loading]')`, { timeout: 10000, label: `form shows ${code}` });
  const writes = () => page.evaluate(`window.__writes || []`);
  const toasts = () => page.evaluate(`window.__toasts || []`);
  const clickRow = (id) => page.click(`${listPane}.querySelector('tr[data-template-id="${id}"] td')`);

  it("1. the list uses the Current Accounts layout: title, count badge, 'Search by No or Name...', Refresh, '+ Create New', NO / NAME / DESCRIPTION grid with the shared pager", async () => {
    // Same building blocks and container classes as the Current Accounts list.
    for (const shared of [
      'className="mx-auto max-w-[1600px] space-y-5 p-6 lg:p-8"',
      'className="flex flex-col gap-4 border-b pb-6 lg:flex-row lg:items-end lg:justify-between"',
      'className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-primary/15 to-primary/5 ring-1 ring-primary/10"',
      'className="h-9 w-72 shrink-0"',
      'className="overflow-hidden rounded-xl border shadow-sm"',
      "<WorklistTable", "<ListPager", "<Badge variant=\"secondary\" className=\"h-5 text-[11px] font-normal\"",
    ]) {
      assert.ok(CA_SRC.includes(shared), `Current Accounts has ${shared}`);
      assert.ok(LIST_SRC.includes(shared), `PLM Templates list has ${shared}`);
    }
    await boot();
    await openList();
    const ui = await page.evaluate(`(() => { const r = ${listPane}; return {
      title: r.querySelector('h1').textContent.trim(),
      badge: r.querySelector('[data-template-count]').textContent.trim(),
      search: r.querySelector('input[aria-label="Search templates"]').placeholder,
      refresh: !!r.querySelector('button[title="Refresh"]'),
      create: [...r.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Create New'),
      heads: [...r.querySelectorAll('thead th')].map((th) => th.textContent.trim()).filter(Boolean),
      pager: r.textContent.match(/Showing 1–2 of 2/) ? 'Showing 1–2 of 2' : r.textContent,
      rowsPerPage: r.textContent.includes('Rows per page'),
      editorUnderList: !!r.querySelector('input[placeholder="Template name"]'),
    }; })()`);
    assert.deepEqual(ui, { title: "PLM Templates", badge: "2 templates", search: "Search by No or Name...", refresh: true, create: true,
      heads: ["No", "Name", "Description"], pager: "Showing 1–2 of 2", rowsPerPage: true, editorUnderList: false });
  });

  it("2. saved templates come from the backend (no hardcoded rows); sorting by a column header works", async () => {
    await boot();
    await openList();
    assert.deepEqual(await listRows(), [["01", "test", "first template"], ["01-01", "Knit basic", "—"]]);
    assert.equal(await page.evaluate(`window.__listCalls`) >= 1, true);
    await page.click(`${listPane}.querySelector('thead [data-col="name"]')`);
    await page.waitFor(`[...${listPane}.querySelectorAll('tbody tr[data-template-id]')][0]?.dataset.templateId === "tpl-2"`, { label: "sorted by name" });
  });

  it("3. search by No and by Name; no match says so (not 'no templates')", async () => {
    await boot();
    await openList();
    const search = `${listPane}.querySelector('input[aria-label="Search templates"]')`;
    await typeInto(search, "01-01");
    await page.waitFor(`${listPane}.querySelectorAll('tbody tr[data-template-id]').length === 1`, { label: "by No" });
    assert.deepEqual((await listRows()).map((r) => r[0]), ["01-01"]);
    await typeInto(search, "knit");
    await page.waitFor(`${listPane}.querySelector('tbody tr[data-template-id]')?.dataset.templateId === "tpl-2" && ${listPane}.querySelectorAll('tbody tr[data-template-id]').length === 1`, { label: "by Name" });
    await typeInto(search, "zzz");
    await page.waitFor(`!!${listPane}.querySelector('[data-list-state=no-match]')`, { label: "no match" });
    assert.match(await page.evaluate(`${listPane}.textContent`), /Showing|No records/);
  });

  it("4 + 5. '+ Create New' opens a CLEAN form in its own tab (nothing created yet); Save creates it once and the open list shows it without a manual refresh", async () => {
    await boot();
    await openList();
    await page.click(button("Create New", listPane));
    await page.waitFor(`!!${noInput}`, { timeout: 15000, label: "form open" });
    let s = await state();
    assert.equal(s.active, EDITOR);
    assert.equal(s.tabs.find((t) => t.key === EDITOR).href, `${EDITOR}?mode=create`);
    assert.deepEqual([await page.evaluate(`${noInput}.value`), await page.evaluate(`${nameInput}.value`), await lineExplanations()], ["", "", [""]], "clean form, one empty Detail row");
    assert.equal(await page.evaluate(`[...(${pane}).querySelectorAll('[role=switch]')][0].getAttribute('aria-checked')`), "true", "In Use defaults on");
    assert.deepEqual(await writes(), [], "no record created by opening the form");

    await typeInto(noInput, "02");
    await typeInto(nameInput, "New one");
    await typeInto(`(${pane}).querySelectorAll('[data-testid=process-cell]')[0].parentElement.children[12].querySelector('input')`, "trim");
    await page.waitFor(`document.querySelector('#tabs li[data-key="${EDITOR}"]')?.dataset.dirty === "1"`, { label: "unsaved changes flagged" });
    const listCallsBefore = await page.evaluate(`window.__listCalls`);
    await page.click(button("Save"));
    await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "success" && m === "Saved")`, { timeout: 10000, label: "saved" });
    const w = await writes();
    assert.equal(w.filter((x) => x[0] === "create").length, 1, "created exactly once");
    assert.deepEqual(w.find((x) => x[0] === "lines")[2].map((l) => l.explanation), ["trim"]);
    await page.waitFor(`window.__ws.state().active === "${EDITOR}?id=tpl-3"`, { label: "the tab became the saved template's tab" });
    s = await state();
    assert.equal(s.tabs.find((t) => t.key === s.active).dirty, false, "clean after a successful save");
    // The list tab reloaded by itself (the form announced the save).
    await page.waitFor(`window.__listCalls > ${listCallsBefore}`, { label: "list reloaded" });
    await goTo(LIST);
    await page.waitFor(`!!${listPane}.querySelector('tr[data-template-id="tpl-3"]')`, { label: "new template listed" });
    assert.deepEqual((await listRows()).map((r) => r[0]), ["01", "01-01", "02"]);
  });

  it("5b. repeated Save clicks and a failed save never create a duplicate: a retry after a failed Detail save UPDATES the one created template", async () => {
    await boot({ createDelay: 300, linesError: "Detail save failed" });
    await page.evaluate(`window.__ws.open("${EDITOR}?mode=create")`);
    await page.waitFor(`!!${noInput}`, { timeout: 15000, label: "form open" });
    await typeInto(noInput, "03");
    await typeInto(nameInput, "Retry me");
    await page.evaluate(`(() => { const b = ${button("Save")}; b.click(); b.click(); b.click(); })()`);
    await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "error" && /Detail save failed/.test(m))`, { timeout: 10000, label: "failed" });
    assert.equal((await writes()).filter((x) => x[0] === "create").length, 1, "three clicks, one create");
    const afterFail = await state();
    assert.equal(afterFail.tabs.find((t) => t.key === afterFail.active).dirty, true, "still unsaved after the failure");
    await page.evaluate(`window.__db.linesError = null`);
    await page.click(button("Save"));
    await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "success" && m === "Saved")`, { timeout: 10000, label: "saved on retry" });
    const w = await writes();
    assert.equal(w.filter((x) => x[0] === "create").length, 1, "still one create");
    assert.equal(w.filter((x) => x[0] === "update").length, 1, "the retry updated it");
    assert.equal(Object.values(await page.evaluate(`window.__db.templates`)).filter((t) => t.code === "03").length, 1);
  });

  it("6. clicking a saved template opens ITS data (header + Detail rows) in its own tab", async () => {
    await boot();
    await openList();
    await clickRow("tpl-1");
    await formReady("01");
    const s = await state();
    assert.equal(s.active, `${EDITOR}?id=tpl-1`);
    assert.equal(s.tabs.find((t) => t.key === s.active).href, `${EDITOR}?id=tpl-1&mode=edit`);
    assert.equal(await page.evaluate(`${nameInput}.value`), "test");
    assert.deepEqual(await lineExplanations(), ["cut", "sew"]);
    assert.equal(s.tabs.find((t) => t.key === s.active).dirty, false, "opening is not a change");
  });

  it("7. editing and saving UPDATES the selected template (no new one); the list shows the new name", async () => {
    await boot();
    await openList();
    await clickRow("tpl-2");
    await formReady("01-01");
    await typeInto(nameInput, "Knit renamed");
    await page.click(button("Save"));
    await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "success" && m === "Saved")`, { timeout: 10000, label: "saved" });
    const w = await writes();
    assert.deepEqual(w.filter((x) => x[0] !== "lines").map((x) => [x[0], x[1]]), [["update", "tpl-2"]], "an update of tpl-2, no create");
    assert.deepEqual(w.find((x) => x[0] === "lines")[2].map((l) => l.explanation), ["knit"], "its Detail rows are kept");
    await goTo(LIST);
    await page.waitFor(`${listPane}.querySelector('tr[data-template-id="tpl-2"]')?.textContent.includes("Knit renamed")`, { label: "list updated" });
    assert.equal((await listRows()).length, 2);
  });

  it("8. Refresh reloads from the server and keeps every saved template", async () => {
    await boot();
    await openList();
    const before = await page.evaluate(`window.__listCalls`);
    await page.click(`${listPane}.querySelector('button[title="Refresh"]')`);
    await page.waitFor(`window.__listCalls > ${before} && ${listPane}.dataset.listStatus === "ready"`, { label: "refreshed" });
    assert.deepEqual((await listRows()).map((r) => r[0]), ["01", "01-01"]);
  });

  it("9. empty and error states: no templates → a clear empty state; a failed load → an error with Retry, never an empty list", async () => {
    await boot({ templates: {} });
    await openList();
    assert.equal(await page.evaluate(`!!${listPane}.querySelector('[data-list-state=empty]')`), true);
    assert.match(await page.evaluate(`${listPane}.textContent`), /No templates saved yet/);
    await page.close();

    await boot({ listError: "Invalid request data" });
    await openList();
    assert.equal(await listStatus(), "error");
    assert.match(await page.evaluate(`${listPane}.querySelector('[role=alert]').textContent`), /Invalid request data/);
    assert.equal(await page.evaluate(`${listPane}.textContent.includes('No templates saved yet')`), false);
    await page.evaluate(`window.__db.listError = null`);
    await page.click(button("Retry", listPane));
    await page.waitFor(`${listPane}.dataset.listStatus === "ready"`, { label: "retry loaded" });
    assert.equal((await listRows()).length, 2);
  });

  it("9b. a template that fails to load shows an error on the form (Save disabled) — not a blank form that could be saved as new", async () => {
    await boot({ getError: "Server down" });
    await page.evaluate(`window.__ws.open("${EDITOR}?id=tpl-1&mode=edit")`);
    await page.waitFor(`!!(${pane})?.querySelector('[data-editor-state=error]')`, { timeout: 15000, label: "load error" });
    assert.match(await page.evaluate(`(${pane}).querySelector('[data-editor-state=error]').textContent`), /Couldn.t load this template: Server down/);
    assert.equal(await page.evaluate(`${button("Save")}.disabled`), true);
  });

  it("10. Detail grid and validation keep working: Add Row adds a row; Save without No / Name is refused with nothing written", async () => {
    await boot();
    await page.evaluate(`window.__ws.open("${EDITOR}?mode=create")`);
    await page.waitFor(`!!${noInput}`, { timeout: 15000, label: "form open" });
    await page.click(button("Add Row"));
    await page.waitFor(`(${pane}).querySelectorAll('[data-testid=process-cell]').length === 2`, { label: "row added" });
    await page.click(button("Save"));
    await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "error" && m === "No (Template Code) is required")`, { label: "No required" });
    await typeInto(noInput, "X1");
    await page.click(button("Save"));
    await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "error" && m === "Name required")`, { label: "Name required" });
    assert.deepEqual(await writes(), []);
  });

  it("11. two templates open side by side never leak values; unsaved edits stay in their own tab", async () => {
    await boot();
    await openList();
    await clickRow("tpl-1");
    await formReady("01");
    await typeInto(nameInput, "edited, not saved");
    await page.waitFor(`document.querySelector('#tabs li[data-key="${EDITOR}?id=tpl-1"]')?.dataset.dirty === "1"`, { label: "tpl-1 dirty" });
    await goTo(LIST);
    await clickRow("tpl-2");
    await formReady("01-01");
    assert.equal(await page.evaluate(`${nameInput}.value`), "Knit basic");
    assert.deepEqual(await lineExplanations(), ["knit"]);
    await goTo(`${EDITOR}?id=tpl-1`);
    await formReady("01");
    assert.equal(await page.evaluate(`${nameInput}.value`), "edited, not saved");
    assert.deepEqual(await lineExplanations(), ["cut", "sew"]);
    assert.deepEqual((await state()).tabs.map((t) => t.key).sort(), [EDITOR + "?id=tpl-1", EDITOR + "?id=tpl-2", LIST].sort(), "one tab each, no duplicates");
    // Re-opening tpl-1 from the list activates its existing tab (edits intact), no second tab.
    await goTo(LIST);
    await clickRow("tpl-1");
    await page.waitFor(`window.__ws.state().active === "${EDITOR}?id=tpl-1"`, { label: "existing tab" });
    assert.equal(await page.evaluate(`${nameInput}.value`), "edited, not saved");
    assert.equal((await state()).tabs.length, 3);
  });

  it("12. Save & Close: the tab's save handler saves the template; a failed save rejects (the tab stays open)", async () => {
    await boot();
    await page.evaluate(`window.__ws.open("${EDITOR}?id=tpl-2&mode=edit")`);
    await formReady("01-01");
    await typeInto(nameInput, "Via save and close");
    await page.waitFor(`document.querySelector('#tabs li[data-key="${EDITOR}?id=tpl-2"]')?.dataset.dirty === "1"`, { label: "dirty" });
    await page.evaluate(`window.__db.linesError = "boom"`);
    const failed = await page.evaluate(`window.__ws.saveHandler("${EDITOR}?id=tpl-2")().then(() => "resolved", (e) => "rejected: " + e.message)`);
    assert.equal(failed, "rejected: The template was not saved");
    await page.evaluate(`window.__db.linesError = null`);
    const ok = await page.evaluate(`window.__ws.saveHandler("${EDITOR}?id=tpl-2")().then(() => "resolved", (e) => "rejected: " + e.message)`);
    assert.equal(ok, "resolved");
    assert.equal(await page.evaluate(`window.__db.templates["tpl-2"].name`), "Via save and close");
  });

  it("13. Delete from the form (confirmed) returns to the refreshed list and closes the template's tab", async () => {
    await boot();
    await openList();
    await clickRow("tpl-2");
    await formReady("01-01");
    await page.click(button("Delete"));
    await page.waitFor(`!!document.querySelector('[role=alertdialog]')`, { label: "confirm" });
    assert.deepEqual(await writes(), [], "nothing deleted before confirming");
    await page.click(`[...document.querySelectorAll('[role=alertdialog] button')].find((b) => b.textContent.trim() === 'Yes')`);
    await page.waitFor(`window.__ws.state().active === "${LIST}"`, { label: "back on the list" });
    await page.waitFor(`!${listPane}.querySelector('tr[data-template-id="tpl-2"]') && ${listPane}.dataset.listStatus === "ready"`, { label: "list refreshed" });
    assert.deepEqual((await state()).tabs.map((t) => t.key), [LIST]);
    assert.deepEqual((await listRows()).map((r) => r[0]), ["01"]);
  });
});
