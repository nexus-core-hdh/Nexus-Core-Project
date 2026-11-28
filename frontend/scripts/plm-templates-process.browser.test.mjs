// PLM Templates → Detail → PROCESS dropdown, in the REAL page (headless Chrome/Edge, React.StrictMode as
// `next dev` renders it) against a fake backend that KEEPS what Save writes — so reopening the template
// reads the saved state back. The fake process master has 60 processes (more than any 50-row page) plus
// an inactive one. Checks: every active process is offered with its "<code>-<name>" label and its id is
// what is saved; the choice survives Save and a fresh reopen; loading / empty / failed lists and a
// database that can't keep a line process yet are handled; the other Detail fields still save as before.
// Run: node --test scripts/plm-templates-process.browser.test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { bundle, findBrowser, openPage } from "./browser-harness.mjs";
import { compileAppCss } from "./grid-scroll-probe.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const browser = findBrowser();

const PROCESSES = [
  ...Array.from({ length: 60 }, (_, i) => ({ id: `pc-${i + 1}`, code: String(i + 1).padStart(2, "0"), name: `PROCESS ${i + 1}`, isActive: true })),
  { id: "pc-sewing", code: "03S", name: "SEWING", isActive: true },
  { id: "pc-old", code: "99", name: "RETIRED", isActive: false },
];

// The fake backend: reads from window.__db; create / update / lines write back into it (logged in window.__writes).
const API_STUB = String.raw`
const db = () => window.__db;
const out = (v) => new Promise((r) => setTimeout(() => r(JSON.parse(JSON.stringify(v === undefined ? [] : v))), 5));
const fail = (m) => new Promise((_r, rej) => setTimeout(() => rej(new Error(m)), 5));
const write = (w) => { (window.__writes = window.__writes || []).push(JSON.parse(JSON.stringify(w))); };
const withProcess = (t) => ({ ...t, lines: (t.lines || []).map((l) => { const p = db().processCards.find((x) => x.id === l.processId); return { ...l, process: p ? { id: p.id, code: p.code, name: p.name } : null }; }) });
const known = {
  "plmApi.departments.list": () => out([]), "plmApi.sampleTypes.list": () => out([]), "plmApi.employees.list": () => out([]),
  "plmApi.activityTypes.list": () => out(db().activityTypes || []),
  "plmApi.processCards.list": () => (db().processError ? fail("Server error loading processes") : out(db().processCards)),
  "plmApi.templates.lineProcessStatus": () => (db().statusError ? fail("status check failed")
    : new Promise((r) => setTimeout(() => r({ available: db().lineProcessAvailable !== false }), db().statusDelay || 5))),
  "plmApi.templates.list": () => { window.__listCalls = (window.__listCalls || 0) + 1; return db().listError ? fail(db().listError) : out(Object.values(db().templates)); },
  "plmApi.templates.delete": (id) => { write(["delete", id]); delete db().templates[id]; return out({ message: "Deleted" }); },
  "plmApi.templates.duplicate": (id) => { write(["duplicate", id]); const nid = "tpl-" + (Object.keys(db().templates).length + 1); db().templates[nid] = { ...db().templates[id], id: nid, code: null, name: db().templates[id].name + " (Copy)" }; return out(db().templates[nid]); },
  "plmApi.templates.get": (id) => out(withProcess(db().templates[id])),
  "plmApi.templates.create": (d) => { write(["create", d]); const id = "tpl-" + (Object.keys(db().templates).length + 1); db().templates[id] = { ...d, id, lines: [] }; return out(db().templates[id]); },
  "plmApi.templates.update": (id, d) => { write(["update", id, d]); Object.assign(db().templates[id], d); return out(db().templates[id]); },
  "plmApi.templates.upsertLines": (id, lines) => { write(["lines", id, lines]); db().templates[id].lines = lines.map((l, i) => ({ ...l, id: id + "-l" + i })); return out(withProcess(db().templates[id])); },
};
const deep = (p) => new Proxy(function () {}, {
  get: (_t, k) => (k === "then" ? undefined : deep(p + "." + String(k))),
  apply: (_t, _this, args) => (known[p] ? known[p](...args) : (/\.(create|update|upsert|delete|remove|save|duplicate)/i.test(p) && write(["unexpected", p]), out([]))),
});
exports.plmApi = deep("plmApi"); exports.legacyErpApi = deep("legacyErpApi");
`;
const STUBS = {
  "@/lib/nexuscore-api": API_STUB,
  "@/lib/api": `exports.customerApi = { getCustomers: async () => [] }; exports.settingsApi = { getCurrentSettings: async () => ({}) }; exports.API_BASE_URL = "/api/v1";`,
  "@/lib/auth": `exports.getCurrentUser = () => ({ id: "u1", branchId: "b1" });`,
  // The form opened standalone: its query string is window.__search; opening another template / the list
  // is recorded in window.__nav (the workspace navigation itself is covered by plm-templates-list.browser.test.mjs).
  "next/navigation": `exports.useSearchParams = () => new URLSearchParams(window.__search || ""); exports.usePathname = () => "/plm/templates/editor";
    exports.useRouter = () => ({ push() {}, replace() {}, back() {}, prefetch() {} }); exports.useParams = () => ({}); exports.redirect = () => {}; exports.notFound = () => {};`,
  "@/lib/workspace/navigate": `const nav = (k) => (_r, href) => (window.__nav = window.__nav || []).push([k, href]);
    exports.navigateOrOpenTab = nav("open"); exports.openListTab = nav("list"); exports.replaceWorkspaceUrl = () => {};`,
  "./registry.generated": `exports.GENERATED_WORKSPACE_MODULES = []; exports.GENERATED_RECORD_ROUTES = [];`,
  sonner: `const t = (k) => (m) => (window.__toasts = window.__toasts || []).push([k, String(m)]); exports.toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning") }); exports.Toaster = () => null;`,
};
const { builtinModules } = await import("node:module");
for (const m of builtinModules) if (!m.startsWith("_") && !(m in STUBS)) STUBS[m] = `module.exports = {};`;
for (const m of ["bufferutil", "utf-8-validate", "ws", "canvas", "encoding"]) STUBS[m] = `module.exports = {};`;

let js;
const pages = [];
after(async () => { for (const p of pages) await p.close().catch(() => {}); });
/** `search` = the form's query string: "" a new template, "id=<id>&mode=edit" a saved one opened from the list. */
async function open(db, { css = "", search = "" } = {}) {
  js ??= bundle(path.join(FRONTEND, "scripts", "fixtures", "plm-templates-page.harness.tsx"), { stubs: STUBS });
  const page = await openPage(`<!doctype html><meta charset="utf-8"><style>${css.replace(/<\/style/g, "<\\/style")}</style><body><div id="root"></div><script>window.__db = ${JSON.stringify(db)}; window.__search = ${JSON.stringify(search)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`, { width: 1600, height: 900 });
  pages.push(page);
  await page.waitFor(`!!document.querySelector('[aria-label="Process for line 1"]')`, { timeout: 60000, label: "Detail grid ready" });
  return page;
}
const freshDb = (extra = {}) => ({ processCards: PROCESSES, templates: {}, activityTypes: [], ...extra });
const trigger = (n) => `document.querySelector('[aria-label="Process for line ${n}"]')`;
const options = (page) => page.evaluate(`[...document.querySelectorAll('[role=option]')].map((o) => [o.textContent.trim(), o.getAttribute('aria-disabled') === 'true' || o.hasAttribute('data-disabled')])`);
const openProcess = async (page, n = 1) => {
  // A dropdown only once the database is confirmed able to keep a line Process.
  await page.waitFor(`${trigger(n)}?.tagName === "BUTTON"`, { label: "process dropdown enabled" });
  await page.click(trigger(n));
  await page.waitFor(`document.querySelectorAll('[role=option]').length > 1`, { label: "process options" });
};
// Picks an option the keyboard way (focus it, Enter) — a Radix Select item selects on Enter just as on a click.
const choose = async (page, label) => {
  await page.evaluate(`(() => { const o = [...document.querySelectorAll('[role=option]')].find((x) => x.textContent.trim() === ${JSON.stringify(label)});
    o.focus(); o.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
  await page.waitFor(`!document.querySelector('[role=listbox]')`, { label: "closed" });
};
const shown = (page, n = 1) => page.evaluate(`${trigger(n)}.textContent.trim()`);
const writes = (page) => page.evaluate(`window.__writes || []`);
const toasts = (page) => page.evaluate(`window.__toasts || []`);
const typeInto = (page, selector, text) => page.evaluate(`(() => { const el = ${selector}; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);

describe("PLM Templates — Detail PROCESS dropdown (real page, StrictMode)", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  it("offers every active process of the master (all 61 — no 50-row cut-off) with its code-name label; inactive ones are not offered", async () => {
    const page = await open(freshDb());
    await openProcess(page);
    const opts = await options(page);
    const labels = opts.map(([l]) => l);
    assert.equal(labels[0], "—", "a blank choice first");
    assert.equal(labels.length, 1 + 61, "every ACTIVE process");
    assert.ok(labels.includes("01-PROCESS 1") && labels.includes("60-PROCESS 60") && labels.includes("03S-SEWING"));
    assert.ok(!labels.some((l) => /RETIRED/.test(l)), "inactive process not offered for a new choice");
    assert.ok(opts.every(([, disabled]) => !disabled));
  });

  it("the chosen process's ID is saved, and it is shown again after Save and after reopening the template", async () => {
    const page = await open(freshDb());
    await typeInto(page, `document.querySelector('input[placeholder="e.g. TAO NEW Merchandising"]')`, "TPL-1");
    await typeInto(page, `document.querySelector('input[placeholder="Template name"]')`, "Merchandising");
    await openProcess(page);
    await choose(page, "03S-SEWING");
    assert.equal(await shown(page), "03S-SEWING");
    await page.click(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Save")`);
    await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "success" && m === "Saved")`, { timeout: 10000, label: "saved" });
    const lineWrite = (await writes(page)).find((w) => w[0] === "lines");
    assert.equal(lineWrite[2].length, 1, "the row with only a Process is a real line (not dropped as blank)");
    assert.equal(lineWrite[2][0].processId, "pc-sewing", "the ProcessCard id is what is saved");
    await page.waitFor(`${trigger(1)}.textContent.trim() === "03S-SEWING"`, { label: "shown after Save's reload" });

    // A fresh page = closing the form; then the saved template reopened from the PLM Templates list.
    const fresh = await open(await page.evaluate(`window.__db`));
    assert.equal(await shown(fresh), "—", "a new template starts empty");
    const reopened = await open(await page.evaluate(`window.__db`), { search: `id=${lineWrite[1]}&mode=edit` });
    await reopened.waitFor(`${trigger(1)}.textContent.trim() === "03S-SEWING"`, { label: "restored after reopen" });
  });

  it("an existing line keeps showing an INACTIVE process it was saved with; clearing it saves no process", async () => {
    const page = await open(freshDb({ templates: { "tpl-1": { id: "tpl-1", code: "OLD", name: "Old", isActive: true, lines: [{ id: "l0", sequence: 0, processId: "pc-old", explanation: "legacy", mandatory: false, selectSampleType: false, inUse: true }] } } }), { search: "id=tpl-1&mode=edit" });
    await page.waitFor(`${trigger(1)}.textContent.trim() === "99-RETIRED (inactive)"`, { label: "inactive saved value shown" });
    await openProcess(page);
    await choose(page, "—");
    await page.click(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Save")`);
    await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "success" && m === "Saved")`, { timeout: 10000, label: "saved" });
    const lineWrite = (await writes(page)).find((w) => w[0] === "lines");
    assert.deepEqual([lineWrite[2][0].explanation, lineWrite[2][0].processId], ["legacy", null], "other fields kept, process cleared");
  });

  it("an Activity's process fills an EMPTY Process (and shows as the hint), but never replaces a chosen one", async () => {
    const act = { id: "at-1", code: "A1", name: "Knit", explanation: "Knitting check", process: { id: "pc-1", code: "01", name: "PROCESS 1" } };
    const page = await open(freshDb({ activityTypes: [act] }));
    await page.waitFor(`${trigger(1)}?.tagName === "BUTTON"`, { label: "process dropdown enabled" });
    const pickActivity = async (row) => {
      await page.click(`document.querySelectorAll('[data-testid=process-cell]')[${row - 1}].nextElementSibling.querySelector('button')`);
      await page.waitFor(`[...document.querySelectorAll('[role=option]')].some((o) => o.textContent.trim() === "A1-Knitting check")`, { label: "activity options" });
      await choose(page, "A1-Knitting check");
    };
    await pickActivity(1);
    assert.equal(await shown(page), "01-PROCESS 1", "empty Process filled from the Activity");
    await page.click(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Add Row")`);
    await page.waitFor(`!!${trigger(2)}`, { label: "row 2" });
    await openProcess(page, 2);
    await choose(page, "03S-SEWING");
    await pickActivity(2);
    assert.equal(await shown(page, 2), "03S-SEWING", "a chosen Process is kept");
  });

  it("an empty master and a failed load are shown in the dropdown, and nothing is written", async () => {
    const empty = await open(freshDb({ processCards: [] }));
    await empty.waitFor(`${trigger(1)}?.tagName === "BUTTON"`, { label: "enabled" });
    await empty.click(trigger(1));
    await empty.waitFor(`[...document.querySelectorAll('[role=option]')].some((o) => /No processes in the Process master/.test(o.textContent))`, { label: "empty state" });
    const failed = await open(freshDb({ processError: true }));
    await failed.waitFor(`${trigger(1)}?.tagName === "BUTTON"`, { label: "enabled" });
    await failed.click(trigger(1));
    await failed.waitFor(`[...document.querySelectorAll('[role=option]')].some((o) => /Couldn.t load processes/.test(o.textContent))`, { label: "error state" });
    assert.ok((await toasts(failed)).some(([k, m]) => k === "error" && /Server error loading processes/.test(m)), "the error is reported");
    assert.deepEqual([...(await writes(empty)), ...(await writes(failed))], []);
  });

  // The state of the reported screenshot: the dev database has no line Process column (staged migration).
  const disabledCell = async (page) => page.evaluate(`(() => { const c = ${trigger(1)}; return {
    tag: c.tagName, ariaDisabled: c.getAttribute('aria-disabled'), role: c.getAttribute('role'), hasArrow: !!c.querySelector('svg'),
    cursor: getComputedStyle(c).cursor, title: c.title, text: c.textContent.trim() }; })()`);
  const note = (page) => page.evaluate(`(() => { const n = document.querySelector('[data-testid=process-unavailable-note]'); if (!n) return null;
    const r = n.getBoundingClientRect(); return { text: n.textContent.trim(), visible: r.width > 0 && r.height > 0 && getComputedStyle(n).visibility !== 'hidden' }; })()`);

  it("column unavailable: PROCESS is a genuinely disabled read-only cell (no dropdown, no arrow, no options) and a visible note says the staged migration must be applied", async () => {
    const page = await open(freshDb({ lineProcessAvailable: false }), { css: await compileAppCss(FRONTEND) });
    await page.waitFor(`!!document.querySelector('[data-testid=process-unavailable-note]')`, { label: "note shown" });
    const cell = await disabledCell(page);
    assert.notEqual(cell.tag, "BUTTON", "not a select trigger");
    assert.equal(cell.role, null, "no combobox role");
    assert.equal(cell.ariaDisabled, "true");
    assert.equal(cell.hasArrow, false, "no dropdown arrow");
    assert.equal(cell.cursor, "not-allowed");
    assert.equal(cell.text, "—");
    assert.match(cell.title, /20261123000000_plm_template_line_process must be approved and applied first/);
    const n = await note(page);
    assert.ok(n?.visible, "the explanation is visible on screen, not only a hover tooltip");
    assert.match(n.text, /Process selection is disabled: this database can't save a process on template lines yet\. The staged database migration 20261123000000_plm_template_line_process must be approved and applied first\./);
    // Clicking it opens nothing — no process can be chosen that could not be saved.
    await page.click(trigger(1));
    await page.sleep(300);
    assert.deepEqual(await options(page), []);
    assert.equal(await page.evaluate(`!!document.querySelector('[role=listbox]')`), false);
    assert.deepEqual(await writes(page), []);
  });

  it("column unavailable: the other Detail fields still save as before, with no process sent", async () => {
    const page = await open(freshDb({ lineProcessAvailable: false }));
    await page.waitFor(`!!document.querySelector('[data-testid=process-unavailable-note]')`, { label: "note shown" });
    await typeInto(page, `document.querySelector('input[placeholder="e.g. TAO NEW Merchandising"]')`, "TPL-NC");
    await typeInto(page, `document.querySelector('input[placeholder="Template name"]')`, "No column");
    await typeInto(page, `document.querySelectorAll('[data-testid=process-cell]')[0].parentElement.querySelectorAll('input')[0]`, "PREV-1");
    await page.click(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Save")`);
    await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "success" && m === "Saved")`, { timeout: 10000, label: "saved" });
    const lineWrite = (await writes(page)).find((w) => w[0] === "lines");
    assert.deepEqual([lineWrite[2][0].previousOrderNo, lineWrite[2][0].processId], ["PREV-1", null]);
  });

  it("status check failed: also disabled, with its own visible note", async () => {
    const page = await open(freshDb({ statusError: true }));
    await page.waitFor(`!!document.querySelector('[data-testid=process-unavailable-note]')`, { label: "note shown" });
    assert.match((await note(page)).text, /couldn't confirm that this database can save a process on template lines/);
    assert.notEqual((await disabledCell(page)).tag, "BUTTON");
  });

  it("while the check is still running, PROCESS is not selectable (no note yet); it becomes a dropdown once confirmed", async () => {
    const page = await open(freshDb({ statusDelay: 2500 }));
    const cell = await disabledCell(page);
    assert.notEqual(cell.tag, "BUTTON", "not selectable before the database is confirmed");
    assert.match(cell.title, /Checking whether a process can be saved/);
    assert.equal(await note(page), null);
    await page.waitFor(`${trigger(1)}?.tagName === "BUTTON"`, { timeout: 10000, label: "enabled after confirmation" });
  });
});

// The saved-template list moved to its own screen (/plm/templates — scripts/plm-templates-list.browser.test.mjs).
// What stays on the form: the No field's search-icon lookup, which now opens the chosen template in its OWN
// tab (never loads it over the values in this form), and shows a failed request as an error; and a List button.
describe("PLM Template form — No lookup and List button (real page, StrictMode)", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  const two = () => freshDb({ templates: {
    "tpl-1": { id: "tpl-1", code: "01", name: "test", isActive: true, lines: [{ id: "l0", sequence: 0, explanation: "cut", mandatory: false, selectSampleType: false, inUse: true }] },
    "tpl-2": { id: "tpl-2", code: "01-01", name: "test", isActive: true, lines: [] },
  } });

  it("picking another template in the No lookup opens it in its own tab; this form keeps its own values", async () => {
    const page = await open(two(), { search: "id=tpl-1&mode=edit" });
    await page.waitFor(`document.querySelector('input[placeholder="e.g. TAO NEW Merchandising"]').value === "01"`, { label: "tpl-1 loaded" });
    await typeInto(page, `document.querySelector('input[placeholder="Template name"]')`, "unsaved edit");
    await page.click(`document.querySelector('[aria-label="Find template"]')`);
    await page.waitFor(`[...document.querySelectorAll('[cmdk-item]')].some((i) => /01-01/.test(i.textContent))`, { label: "lookup" });
    await page.click(`[...document.querySelectorAll('[cmdk-item]')].find((i) => /01-01/.test(i.textContent))`);
    await page.waitFor(`(window.__nav || []).length === 1`, { label: "navigated" });
    assert.deepEqual(await page.evaluate(`window.__nav`), [["open", "/plm/templates/editor?id=tpl-2&mode=edit"]]);
    assert.equal(await page.evaluate(`document.querySelector('input[placeholder="Template name"]').value`), "unsaved edit");
    assert.equal(await page.evaluate(`document.querySelector('input[placeholder="e.g. TAO NEW Merchandising"]').value`), "01");
    assert.deepEqual(await writes(page), []);
  });

  it("the search-icon lookup shows a failed request as an error, not 'No results found.'", async () => {
    const page = await open(freshDb({ listError: "Server down" }));
    await page.click(`document.querySelector('[aria-label="Find template"]')`);
    await page.waitFor(`!!document.querySelector('[role=dialog] [role=alert]')`, { timeout: 10000, label: "lookup error" });
    assert.match(await page.evaluate(`document.querySelector('[role=dialog] [role=alert]').textContent`), /Couldn.t load PLM Template: Server down/);
  });

  it("the List button opens the PLM Templates list", async () => {
    const page = await open(two());
    await page.click(`document.querySelector('[data-testid=list-button]')`);
    await page.waitFor(`(window.__nav || []).length === 1`, { label: "navigated" });
    assert.deepEqual(await page.evaluate(`window.__nav`), [["list", "/plm/templates"]]);
  });
});
