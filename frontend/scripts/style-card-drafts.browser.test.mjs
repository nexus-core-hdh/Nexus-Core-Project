// Unsaved-draft preservation on the Style Card record screen, in a REAL browser: the real Workspace tab
// bar + the real Style Card page (General, BOM, Explanation, Wash & Care …) against an in-memory
// backend — no server, no database. A record page unmounts whenever another workspace tab (or another
// inner tab of the card) is shown; these tests prove its unsaved edits survive that and come back
// for the same record only, and that Save / failed Save / Discard / closing the tab behave correctly.
//   Run: node --test scripts/style-card-drafts.browser.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import ts from "typescript";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const nodeRequire = createRequire(import.meta.url);

const bomLine = (id, styleCardId, extra) => ({
  id, styleCardId, lineType: "fabric", fabricInventoryId: null, fabricCode: "", fabricName: "", explanation: "", placement: "", process: "",
  variant: null, rowColumn: "", colorCardId: null, willBeCut: false, mainFabric: false, unit: "", unitId: null, quantity: 0, wastePct: 0,
  dyeWastagePct: 0, otherWastagePct: 0, unitPrice: 0, ...extra,
});
const card = (id, styleNumber, title, extra = {}) => ({
  id, styleNumber, title, status: "concept", inUse: true, season: "SUMMER", year: 27, explanations: "", sizes: [], colorways: [], attachments: [],
  bomRouteCode: "", bomEmbroideryRoute: "", bomCmtPrice: 0, bomRunningQuantity: 0, bomRouteCardId: null, ...extra,
});
const DB = {
  // Current Accounts eligible as Customer (what GET plm/customer-accounts returns).
  accounts: [{ id: 11, code: "C-0001", name: "Acme Customer Ltd", type: 1, eligible: true }, { id: 12, code: "CS-0001", name: "Both Ways Traders", type: 0, eligible: true }],
  cards: {
    "sc-1": card("sc-1", "SC-2026-8611", "JOGGERS PANT", { explanations: "Saved note A" }),
    "sc-2": card("sc-2", "SC-2026-8612", "HOODIE", { explanations: "Saved note B", customerStyleNo: "CSN-HOODIE", currentAccount: null }),
  },
  bom: {
    "sc-1": [
      bomLine("A1", "sc-1", { fabricCode: "FABRIC-00012", fabricName: "2TH TERRY", explanation: "ALL BODY", variant: "F1", quantity: 2.5 }),
      bomLine("A2", "sc-1", { fabricCode: "FABRIC-00013", fabricName: "1CM FLAT DC", explanation: "IN WAISTBAND", variant: "F2", quantity: 1 }),
    ],
    "sc-2": [bomLine("B1", "sc-2", { fabricCode: "FABRIC-00020", fabricName: "FLEECE", explanation: "BODY", variant: "F1", quantity: 3 })],
  },
  washCare: { "sc-1": {}, "sc-2": {} },
};

const STUBS = {
  "@/lib/nexuscore-api": `
    const out = (v, ms = 5) => new Promise((r) => setTimeout(() => r(JSON.parse(JSON.stringify(v))), ms));
    const fail = () => new Promise((_, rej) => setTimeout(() => rej(new Error("Server rejected the save")), 5));
    const log = (c) => (window.__calls = window.__calls || []).push(JSON.parse(JSON.stringify(c)));
    const anything = () => new Proxy(function () { return Promise.resolve([]); }, { get: (t, k) => (k === "then" ? undefined : anything()) });
    const loose = (target) => new Proxy(target, { get: (t, k) => (k in t ? t[k] : typeof k === "string" ? anything() : undefined) });
    exports.plmApi = loose({
      customerAccounts: (search) => out(window.__db.accounts.filter((a) => !search || (a.code + " " + a.name).toLowerCase().includes(String(search).toLowerCase()))),
      styleCards: loose({
        // window.__cardLoads counts completed card loads (a section's save reloads the card).
        get: (id) => out(window.__db.cards[id], (window.__delay || {})[id] || 5).then((c) => { window.__cardLoads = (window.__cardLoads || 0) + 1; return c; }),
        // Like the server: currentAccountId is stored as the link and returned as currentAccount.
        update: (id, d) => { log(["updateCard", id, d]); if (window.__failSave) return fail(); const { currentAccountId, ...rest } = d; Object.assign(window.__db.cards[id], rest);
          if (currentAccountId !== undefined) window.__db.cards[id].currentAccount = currentAccountId == null ? null : window.__db.accounts.find((a) => a.id === Number(currentAccountId)) || null;
          return out(window.__db.cards[id]); },
        previewNextCode: () => out({ code: "SC-NEW" }),
      }),
      styleBom: loose({
        get: (id) => out(window.__db.bom[id] || [], (window.__bomDelay || {})[id] || 5),
        upsertLines: (id, lines) => { log(["upsertLines", id, lines]); if (window.__failSave) return fail(); window.__db.bom[id] = lines.map((l, i) => ({ styleCardId: id, ...l, id: l.id || id + "-N" + i })); return out(window.__db.bom[id]); },
      }),
      styleWashCare: loose({
        get: (id) => out(window.__db.washCare[id] || {}),
        upsert: (id, form) => { log(["upsertWashCare", id, form]); if (window.__failSave) return fail(); window.__db.washCare[id] = { ...form }; return out(form); },
      }),
    });
    exports.legacyErpApi = loose({});
    exports.fetchAllPages = async () => [];`,
  "@/lib/api": `
    const anything = () => new Proxy(function () { return Promise.resolve([]); }, { get: (t, k) => (k === "then" ? undefined : anything()) });
    module.exports = new Proxy({
      settingsApi: { getCurrentSettings: async () => ({ tablePreferences: {} }), updateCurrentSettings: async () => ({}) },
    }, { get: (t, k) => (k in t ? t[k] : k === "__esModule" ? undefined : typeof k === "string" ? anything() : undefined) });`,
  // window.__userId switches the signed-in user (draft isolation between users of one browser tab).
  "@/lib/auth": `exports.getCurrentUser = () => ({ id: window.__userId || "u1", name: "Tester", branchId: "b1" }); exports.getAuthToken = () => "t";`,
  "@/hooks/use-grid-udf": `exports.isUdfColumnKey = () => false;
    exports.useGridUdf = () => ({ fields: [], columnDefs: [], fieldForColumn: () => undefined, valueOf: () => undefined, setValue() {}, isMissing: () => false, dirty: false, validate: () => true, save: async () => true });`,
  "@/hooks/use-decimal-parameters": `const api = { round: (v) => Math.round(Number(v) * 1e4) / 1e4, format: (v) => String(v), ensureLoaded: () => {}, refresh: () => {}, loaded: true, loading: false };
    exports.useDecimalParameters = () => api;`,
  "@/hooks/use-master-lookup-field": `exports.useMasterLookupField = () => ({ openFullScreen: () => {} });`,
  "@/components/custom-fields/customized-fields-panel": `exports.CustomizedFieldsPanel = () => null;`,
  "@/lib/app-navigation": `exports.useRouter = () => ({ push() {}, replace() {}, back() {} });
    exports.usePathname = () => (window.__routeId ? "/plm/style-cards/" + window.__routeId : "/plm/style-cards");
    exports.useParams = () => ({ id: window.__routeId }); exports.useSearchParams = () => new URLSearchParams(); exports.useSelectedLayoutSegments = () => null;`,
  "@/lib/workspace/navigate": `exports.navigateOrOpenTab = () => {}; exports.replaceWorkspaceUrl = () => {};`,
  // The generated page registry would pull every screen into the bundle; only the record-route rules matter here.
  "@/lib/workspace/registry": `const rec = /^\\/plm\\/style-cards\\/[^/?]+$/;
    exports.isWorkspaceRoute = (p) => p.split("?")[0] === "/plm/style-cards";
    exports.findRecordRoute = (p) => (rec.test(p.split("?")[0]) ? "/plm/style-cards/[id]" : undefined);
    exports.tabKeyForHref = (h) => h.split("?")[0];
    exports.findWorkspaceModule = () => undefined; exports.isNewRecordPath = (p) => /\\/new$/.test(p);`,
  "@/lib/workspace/resolve-tab-title": `exports.resolveWorkspaceTabTitle = (tab) => ({ title: tab.title || tab.key, icon: null });
    exports.styleCardTabTitle = (c) => (c ? "Style Card | " + c.styleNumber + " | " + c.title : undefined);`,
  "@/components/app-link": `exports.__esModule = true; exports.default = ({ href, children, ...p }) => require("react").createElement("a", { href: String(href), ...p }, children);`,
  "next/link": `exports.__esModule = true; exports.default = ({ href, children, ...p }) => require("react").createElement("a", { href: String(href), ...p }, children);`,
  "@/lib/store/screen-index-store": `const s = { rawEntries: [], loadRaw: async () => {} }; exports.useScreenIndexStore = (sel) => sel(s);`,
  sonner: `const t = (kind) => (m) => (window.__toasts = window.__toasts || []).push([kind, String(m)]);
    exports.toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning"), message: t("message") }); exports.Toaster = () => null;`,
};

const browser = findBrowser();
let page;

describe("Style Card: unsaved drafts survive workspace and card-tab switching", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  before(async () => {
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "style-card-drafts.harness.tsx"), { stubs: STUBS });
    page = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>window.__db = ${JSON.stringify(DB)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`, { width: 1600, height: 1000 });
    await page.waitFor(`typeof window.__openTab === 'function'`, { timeout: 30000, label: "harness mounted" });
  });
  after(async () => {
    if (page) {
      if (page.consoleErrors.length) console.log("page errors:", page.consoleErrors);
      await page.close();
    }
  });

  // ── helpers ──────────────────────────────────────────────────────────────────────────────────
  const TITLES = { "sc-1": "JOGGERS PANT", "sc-2": "HOODIE" };
  const draftKeys = () => page.evaluate(`Object.keys(sessionStorage).filter((k) => k.startsWith("nexus-draft:")).sort()`);
  const calls = (k) => page.evaluate(`(window.__calls || []).filter((c) => c[0] === ${JSON.stringify(k)})`);
  const notice = () => page.evaluate(`[...document.querySelectorAll('#screen [data-testid="draft-notice"]')].map((n) => n.textContent.trim())`);
  const wsTab = (id) => `(() => { const i = window.__store.getState().tabs.findIndex((t) => t.key === ${JSON.stringify(`/plm/style-cards/${id}`)}); return [...document.querySelectorAll('div[role=tab]')].filter((e) => !e.closest('#screen'))[i]; })()`;
  const tabUnsaved = (id) => page.evaluate(`!!${wsTab(id)}?.querySelector('[data-testid="tab-unsaved"]')`);

  /** Opens a workspace tab the way the tab bar does; the previous record page unmounts. */
  const openCard = async (id) => {
    await page.evaluate(`window.__openTab(${JSON.stringify(id)})`);
    await page.waitFor(`document.querySelector('#screen h1')?.textContent.includes(${JSON.stringify(TITLES[id])})`, { timeout: 15000, label: `card ${id} loaded` });
  };
  const openList = async () => {
    await page.evaluate(`window.__openTab("list")`);
    await page.waitFor(`document.querySelector('#screen')?.dataset.screen === 'list' && !document.querySelector('#screen h1')`, { label: "list shown, card unmounted" });
  };
  const section = (name) => `[...document.querySelectorAll('#screen [role=tab]')].find((t) => t.textContent.trim() === ${JSON.stringify(name)})`;
  const openSection = async (name) => {
    // A section's save reloads the whole card (the page shows its loading skeleton meanwhile) — wait for the tabs.
    await page.waitFor(`!!${section(name)}`, { timeout: 10000, label: `${name} tab present` });
    await page.click(section(name));
    await page.waitFor(`${section(name)}?.getAttribute('data-state') === 'active'`, { label: `${name} tab` });
  };
  const activeSection = () => page.evaluate(`[...document.querySelectorAll('#screen [role=tab][data-state=active]')][0]?.textContent.trim()`);

  // BOM grid (Fabric sub-tab)
  const ROWS = `[...document.querySelectorAll('#screen table tbody tr')].filter((tr) => tr.querySelector('[title="Variant-1"]'))`;
  const waitBom = (n) => page.waitFor(`!document.querySelector('#screen')?.textContent.includes('Loading BOM') && ${ROWS}.length === ${n}`, { timeout: 15000, label: `BOM with ${n} rows` });
  const cell = (row, header) => `(() => { const tr = ${ROWS}[${row}]; const table = tr.closest('table');
    const i = [...table.querySelectorAll('thead th')].findIndex((th) => th.textContent.trim() === ${JSON.stringify(header)}); return tr.children[i]?.querySelector('input'); })()`;
  /** [Explanation, Variant-1] of every Fabric row. */
  const bomRows = () => page.evaluate(`(() => { const rows = ${ROWS}; if (!rows.length) return [];
    const i = [...rows[0].closest('table').querySelectorAll('thead th')].findIndex((th) => th.textContent.trim() === 'Explanation');
    return rows.map((tr) => [tr.children[i]?.querySelector('input')?.value, tr.querySelector('[title="Variant-1"]').textContent.trim()]); })()`);
  const setInput = async (expr, text) => {
    await page.click(expr);
    await page.evaluate(`(${expr}).select()`);
    await page.type(text);
  };
  const pickVariant = async (row, label) => {
    await page.click(`${ROWS}[${row}].querySelector('[title="Variant-1"]')`);
    await page.waitFor(`document.querySelectorAll('[role=option]').length > 0`, { label: "variant options" });
    await page.click(`[...document.querySelectorAll('[role=option]')].find((o) => o.textContent.trim() === ${JSON.stringify(label)})`);
    await page.waitFor(`document.querySelectorAll('[role=option]').length === 0`, { label: "variant picked" });
  };
  const cmtPrice = `[...document.querySelectorAll('#screen label')].find((l) => l.textContent.trim() === 'CMT Price').parentElement.querySelector('input')`;
  const clickButton = (text, scope = "#screen") => page.click(`[...document.querySelectorAll('${scope} button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)})`);

  // ── scenarios ────────────────────────────────────────────────────────────────────────────────
  it("a clean card shows no unsaved notice, no unsaved mark on its tab, and keeps no draft", async () => {
    await openCard("sc-1");
    await openSection("BOM");
    await waitBom(2);
    assert.deepEqual(await notice(), []);
    assert.equal(await tabUnsaved("sc-1"), false);
    assert.deepEqual(await draftKeys(), []);
  });

  it("BOM edits — a cell, a Variant-1 dropdown, a newly added row, the CMT Price header — survive switching to another workspace tab and back", async () => {
    await setInput(cell(0, "Explanation"), "ALL BODY (FRONT + BACK)");
    await pickVariant(1, "F5");
    await clickButton("Add Row");
    await waitBom(3);
    await setInput(cell(2, "Explanation"), "NEW POCKET LINING");
    await pickVariant(2, "F3");
    await setInput(cmtPrice, "12.5");
    await page.waitFor(`!!document.querySelector('#screen [data-testid="draft-notice"]')`, { label: "unsaved notice" });
    assert.equal(await tabUnsaved("sc-1"), true, "the tab is marked unsaved");

    await openList(); // the Style Card page is unmounted here — exactly what used to lose the edits
    assert.equal(await tabUnsaved("sc-1"), true, "still marked while the card is not shown");
    await openCard("sc-1");
    assert.equal(await activeSection(), "BOM", "returns to the same card tab");
    await waitBom(3);
    assert.deepEqual(await bomRows(), [["ALL BODY (FRONT + BACK)", "F1"], ["IN WAISTBAND", "F5"], ["NEW POCKET LINING", "F3"]]);
    assert.equal(await page.evaluate(`${cmtPrice}.value`), "12.5");
    assert.match((await notice())[0], /Unsaved changes restored/);
    assert.equal((await calls("upsertLines")).length, 0, "nothing was sent to the server");
  });

  it("drafts are per record: another Style Card shows its own saved data, and its own edits stay separate", async () => {
    await openCard("sc-2");
    await openSection("BOM");
    await waitBom(1);
    assert.deepEqual(await bomRows(), [["BODY", "F1"]], "card B's saved data — nothing from card A");
    assert.deepEqual(await notice(), []);
    await setInput(cell(0, "Explanation"), "BODY B EDIT");
    await page.waitFor(`!!document.querySelector('#screen [data-testid="draft-notice"]')`, { label: "B unsaved" });

    await openCard("sc-1");
    await waitBom(3);
    assert.deepEqual((await bomRows()).map((r) => r[0]), ["ALL BODY (FRONT + BACK)", "IN WAISTBAND", "NEW POCKET LINING"]);
    await openCard("sc-2");
    await waitBom(1);
    assert.deepEqual(await bomRows(), [["BODY B EDIT", "F1"]]);
    const keys = await draftKeys();
    assert.equal(keys.length, 2);
    assert.ok(keys.some((k) => k.includes(":sc-1:bom")) && keys.some((k) => k.includes(":sc-2:bom")), keys.join(", "));
  });

  it("a failed Save keeps the draft — on screen and after switching away and back", async () => {
    await openCard("sc-1");
    await waitBom(3);
    await page.evaluate(`window.__failSave = true; window.__toasts = []`);
    await clickButton("Save");
    await page.waitFor(`(window.__toasts || []).some(([k]) => k === "error")`, { label: "save failed" });
    assert.match((await notice())[0], /Unsaved changes/);
    assert.equal((await page.evaluate(`window.__db.bom["sc-1"]`)).length, 2, "server data unchanged");
    await openList();
    await openCard("sc-1");
    await waitBom(3);
    assert.deepEqual((await bomRows()).map((r) => r[1]), ["F1", "F5", "F3"], "draft still restored");
  });

  it("a successful Save writes the draft, clears only that card's draft, and the saved data is what comes back", async () => {
    await page.evaluate(`window.__failSave = false; window.__calls = []`);
    await clickButton("Save");
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "upsertLines")`, { label: "saved" });
    const [[, id, lines]] = await calls("upsertLines");
    assert.equal(id, "sc-1");
    assert.deepEqual(lines.map((l) => [l.explanation, l.variant]), [["ALL BODY (FRONT + BACK)", "F1"], ["IN WAISTBAND", "F5"], ["NEW POCKET LINING", "F3"]]);
    const [[, , header]] = await calls("updateCard");
    assert.equal(Number(header.bomCmtPrice), 12.5);
    await page.waitFor(`!document.querySelector('#screen [data-testid="draft-notice"]')`, { label: "notice cleared" });
    const keys = await draftKeys();
    assert.ok(!keys.some((k) => k.includes(":sc-1:")), "card A's draft cleared");
    assert.ok(keys.some((k) => k.includes(":sc-2:bom")), "card B's draft untouched");
    assert.equal(await tabUnsaved("sc-1"), false);
    assert.equal(await tabUnsaved("sc-2"), true);
    await openList();
    await openCard("sc-1");
    await waitBom(3);
    assert.deepEqual(await bomRows(), [["ALL BODY (FRONT + BACK)", "F1"], ["IN WAISTBAND", "F5"], ["NEW POCKET LINING", "F3"]], "saved data");
    assert.deepEqual(await notice(), [], "nothing unsaved");
  });

  it("Discard changes (confirmed) restores the latest saved data and removes the draft", async () => {
    await openCard("sc-2");
    await waitBom(1);
    await page.click(`document.querySelector('#screen [data-testid="draft-discard"]')`);
    await page.waitFor(`!!document.querySelector('[data-testid="draft-discard-confirm"]')`, { label: "confirm" });
    await clickButton("Discard changes", '[data-testid="draft-discard-confirm"]');
    await page.waitFor(`!document.querySelector('#screen [data-testid="draft-notice"]')`, { label: "discarded" });
    assert.deepEqual(await bomRows(), [["BODY", "F1"]]);
    assert.deepEqual(await draftKeys(), []);
    assert.equal(await tabUnsaved("sc-2"), false);
  });

  it("the card's own tabs: Explanation and Wash & Care edits survive switching between sections, and a reload of the card never overwrites them", async () => {
    await openCard("sc-1");
    await openSection("Explanation");
    await page.waitFor(`document.querySelector('#screen textarea')?.value === 'Saved note A'`, { label: "explanation" });
    await setInput(`document.querySelector('#screen textarea')`, "Unsaved explanation for A");
    await openSection("Wash & Care");
    await page.waitFor(`document.querySelectorAll('#screen button[role=combobox]').length > 0`, { label: "wash & care" });
    await page.click(`document.querySelector('#screen button[role=combobox]')`);
    await page.waitFor(`document.querySelectorAll('[role=option]').length > 0`, { label: "wash options" });
    const option = await page.evaluate(`document.querySelectorAll('[role=option]')[1].textContent.trim()`);
    await page.click(`document.querySelectorAll('[role=option]')[1]`);
    await page.waitFor(`document.querySelector('#screen button[role=combobox]').textContent.includes(${JSON.stringify(option)})`, { label: "wash picked" });

    await openSection("Explanation");
    await page.waitFor(`document.querySelector('#screen textarea')?.value === 'Unsaved explanation for A'`, { label: "explanation restored" });
    await openSection("Wash & Care");
    await page.waitFor(`document.querySelector('#screen button[role=combobox]')?.textContent.includes(${JSON.stringify(option)})`, { label: "wash & care restored" });

    // Another section saves the card (the page reloads it) while Explanation has unsaved text elsewhere.
    await page.evaluate(`window.__db.cards["sc-1"].explanations = "Changed by someone else"`);
    await openSection("BOM");
    await waitBom(3);
    const loadsBefore = await page.evaluate(`window.__cardLoads || 0`);
    await clickButton("Save");
    await page.waitFor(`(window.__cardLoads || 0) > ${loadsBefore} && !!document.querySelector('#screen h1')`, { timeout: 10000, label: "BOM saved, card reloaded" });
    await openSection("Explanation");
    await page.waitFor(`document.querySelector('#screen textarea')?.value === 'Unsaved explanation for A'`, { label: "still the user's text" });
    assert.ok(await page.evaluate(`!!document.querySelector('#screen [data-testid="draft-server-changed"]')`), "tells the user the saved record changed");
    assert.equal(await tabUnsaved("sc-1"), true);

    // Discard shows the LATEST saved value (the one saved elsewhere), not the one the edits started from.
    await page.click(`document.querySelector('#screen [data-testid="draft-discard"]')`);
    await page.waitFor(`!!document.querySelector('[data-testid="draft-discard-confirm"]')`, { label: "confirm" });
    await clickButton("Discard changes", '[data-testid="draft-discard-confirm"]');
    await page.waitFor(`document.querySelector('#screen textarea')?.value === 'Changed by someone else'`, { label: "latest saved value" });
    assert.ok(!(await draftKeys()).some((k) => k.endsWith(":sc-1:explanation")), "only the Explanation draft was discarded");
    assert.ok((await draftKeys()).some((k) => k.endsWith(":sc-1:wash-care")), "the Wash & Care draft is kept");
  });

  it("General: an unsaved field survives leaving the card; the card reopens on the section last used", async () => {
    const field = (label) => `[...document.querySelectorAll('#screen label')].find((l) => l.textContent.trim() === ${JSON.stringify(label)})?.closest('div.space-y-2')?.querySelector('input')`;
    await openCard("sc-1");
    await openSection("General");
    await page.waitFor(`!!${field("Garment Dye")}`, { label: "General form" });
    await setInput(field("Garment Dye"), "ENZYME WASH");
    await page.waitFor(`!!document.querySelector('#screen [data-testid="draft-notice"]')`, { label: "General unsaved" });
    await openList();
    await openCard("sc-1");
    assert.equal(await activeSection(), "General");
    await page.waitFor(`${field("Garment Dye")}?.value === "ENZYME WASH"`, { label: "General restored" });
    assert.ok((await draftKeys()).some((k) => k.endsWith(":sc-1:general")));
  });

  it("General → Customer is a Current Account: search by code or name ('code — name'), pick, Save sends its id, reopen shows it; unrelated fields untouched; a failed Save keeps the pick; clearing saves none", async () => {
    const custInput = `[...document.querySelectorAll('#screen label')].find((l) => l.textContent.trim() === 'Customer')?.closest('div.space-y-2')?.querySelector('input')`;
    const styleNo = `[...document.querySelectorAll('#screen label')].find((l) => l.textContent.trim() === 'Customer Style No')?.closest('div.space-y-2')?.querySelector('input')`;
    await page.evaluate(`window.__calls = []; window.__failSave = false`);
    await openCard("sc-2");
    await openSection("General");
    await page.waitFor(`!!${custInput}`, { label: "Customer field" });
    assert.equal(await page.evaluate(`${custInput}.value`), "");
    // By code …
    await setInput(custInput, "CS-00");
    await page.waitFor(`[...document.querySelectorAll('[role=option]')].some((o) => o.textContent.includes('Both Ways Traders'))`, { label: "found by code" });
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[role=option]')].map((o) => o.textContent.trim())`), ["CS-0001 — Both Ways Traders"]);
    // … and by name.
    await setInput(custInput, "acme");
    await page.waitFor(`[...document.querySelectorAll('[role=option]')].some((o) => o.textContent.includes('Acme Customer Ltd'))`, { label: "found by name" });
    await page.click(`[...document.querySelectorAll('[role=option]')].find((o) => o.textContent.includes('Acme Customer Ltd'))`);
    await page.waitFor(`${custInput}.value === "Acme Customer Ltd" && !!document.querySelector('#screen [data-testid="draft-notice"]')`, { label: "picked, unsaved" });
    // A failed Save keeps the pick (and the unsaved state).
    await page.evaluate(`window.__failSave = true`);
    await clickButton("Save General Info");
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "updateCard")`, { label: "save tried" });
    assert.equal(await page.evaluate(`${custInput}.value`), "Acme Customer Ltd");
    assert.ok((await notice()).length, "still unsaved");
    // Save: the account's id, not its text; Customer Style No is sent unchanged.
    await page.evaluate(`window.__failSave = false; window.__calls = []`);
    await clickButton("Save General Info");
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "updateCard")`, { label: "saved" });
    const sent = (await calls("updateCard"))[0][2];
    assert.equal(sent.currentAccountId, 11);
    assert.equal(sent.customerStyleNo, "CSN-HOODIE");
    assert.ok(!("customerId" in sent), "the old CRM Customer link isn't sent");
    // Reopen: the saved customer comes back.
    await openList();
    await openCard("sc-2");
    await openSection("General");
    await page.waitFor(`${custInput}?.value === "Acme Customer Ltd"`, { label: "reopened with the customer" });
    assert.equal(await page.evaluate(`${styleNo}.value`), "CSN-HOODIE");
    // Clearing saves no customer.
    await page.evaluate(`(() => { const el = ${custInput}; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, ''); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await page.waitFor(`!!document.querySelector('#screen [data-testid="draft-notice"]')`, { label: "cleared, unsaved" });
    await page.evaluate(`window.__calls = []`);
    await clickButton("Save General Info");
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "updateCard")`, { label: "saved cleared" });
    assert.equal((await calls("updateCard"))[0][2].currentAccountId, null);
  });

  it("closing a tab with unsaved changes asks first (no false Save & Close); Close Without Saving discards its drafts; a clean tab closes without asking", async () => {
    await openList();
    await page.click(`${wsTab("sc-1")}.querySelector('button[title="Close"]')`);
    await page.waitFor(`[...document.querySelectorAll('[role=alertdialog]')].some((d) => d.textContent.includes('Unsaved Changes'))`, { label: "close confirmation" });
    const buttons = await page.evaluate(`[...document.querySelector('[role=alertdialog]').querySelectorAll('button')].map((b) => b.textContent.trim())`);
    assert.deepEqual(buttons, ["Cancel", "Close Without Saving"], "no Save & Close: this screen has no single save");
    await clickButton("Close Without Saving", "[role=alertdialog]");
    await page.waitFor(`!window.__store.getState().tabs.some((t) => t.key === "/plm/style-cards/sc-1")`, { label: "closed" });
    assert.deepEqual(await draftKeys(), [], "its drafts were discarded with it");

    await page.click(`${wsTab("sc-2")}.querySelector('button[title="Close"]')`);
    await page.waitFor(`!window.__store.getState().tabs.some((t) => t.key === "/plm/style-cards/sc-2")`, { label: "clean tab closed" });
    assert.equal(await page.evaluate(`!!document.querySelector('[role=alertdialog]')`), false, "no warning for a clean tab");
  });

  it("a late response for another card is never shown, and never stored as this card's draft", async () => {
    await page.evaluate(`window.__bomDelay = { "sc-1": 700 }; window.__probe("sc-1")`);
    await page.evaluate(`new Promise((r) => setTimeout(r, 60))`);
    await page.evaluate(`window.__probe("sc-2")`);
    await page.waitFor(`document.querySelectorAll('#probe table tbody tr [title="Variant-1"]').length === 1`, { timeout: 10000, label: "card B's BOM" });
    await page.evaluate(`new Promise((r) => setTimeout(r, 900))`); // card A's slow response has now arrived
    const rows = await page.evaluate(`[...document.querySelectorAll('#probe table tbody tr')].filter((tr) => tr.querySelector('[title="Variant-1"]')).length`);
    assert.equal(rows, 1, "still card B's single row");
    assert.equal(await page.evaluate(`!!document.querySelector('#probe [data-testid="draft-notice"]')`), false);
    assert.deepEqual(await draftKeys(), []);
    await page.evaluate(`window.__probe(null); window.__bomDelay = {}`);
  });

  it("drafts are per user: another user signed into the same browser tab never sees them; the owner still does", async () => {
    await openCard("sc-1");
    await openSection("Explanation");
    await page.waitFor(`document.querySelector('#screen textarea')?.value === 'Changed by someone else'`, { label: "saved text" });
    await setInput(`document.querySelector('#screen textarea')`, "Draft of user one");
    await page.waitFor(`!!document.querySelector('#screen [data-testid="draft-notice"]')`, { label: "u1 unsaved" });

    await page.evaluate(`window.__userId = "u2"`);
    await openList();
    await openCard("sc-1");
    await openSection("Explanation");
    await page.waitFor(`document.querySelector('#screen textarea')?.value === 'Changed by someone else'`, { label: "u2 sees the saved text" });
    assert.deepEqual(await notice(), [], "nothing restored for another user");
    assert.equal(await tabUnsaved("sc-1"), false);

    await page.evaluate(`window.__userId = "u1"`);
    await openList();
    await openCard("sc-1");
    await openSection("Explanation");
    await page.waitFor(`document.querySelector('#screen textarea')?.value === 'Draft of user one'`, { label: "u1's draft restored" });
  });

  it("leaving the page (reload / closing the browser tab) asks only while drafts exist", async () => {
    const leaveBlocked = () => page.evaluate(`(() => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; })()`);
    assert.ok((await draftKeys()).length > 0);
    assert.equal(await leaveBlocked(), true, "drafts exist: the browser asks before leaving");
    await openList();
    await page.click(`${wsTab("sc-1")}.querySelector('button[title="Close"]')`);
    await page.waitFor(`[...document.querySelectorAll('[role=alertdialog]')].some((d) => d.textContent.includes('Unsaved Changes'))`, { label: "close confirmation" });
    await clickButton("Close Without Saving", "[role=alertdialog]");
    await page.waitFor(`!window.__store.getState().tabs.some((t) => t.key === "/plm/style-cards/sc-1")`, { label: "closed" });
    assert.deepEqual(await draftKeys(), []);
    assert.equal(await leaveBlocked(), false, "no drafts: no prompt");
  });

  it("a screen that registers its own save still gets Save & Close, and it saves before closing", async () => {
    const LIST = "/plm/style-cards";
    const listTab = `(() => { const i = window.__store.getState().tabs.findIndex((t) => t.key === ${JSON.stringify(LIST)}); return [...document.querySelectorAll('div[role=tab]')].filter((e) => !e.closest('#screen'))[i]; })()`;
    await page.evaluate(`(() => { const s = window.__store.getState(); window.__saved = 0;
      s.setDirty(${JSON.stringify(LIST)}, true); s.registerSaveHandler(${JSON.stringify(LIST)}, async () => { window.__saved++; }); })()`);
    await page.click(`${listTab}.querySelector('button[title="Close"]')`);
    await page.waitFor(`[...document.querySelectorAll('[role=alertdialog]')].some((d) => d.textContent.includes('Unsaved Changes'))`, { label: "close confirmation" });
    const buttons = await page.evaluate(`[...document.querySelector('[role=alertdialog]').querySelectorAll('button')].map((b) => b.textContent.trim())`);
    assert.deepEqual(buttons, ["Cancel", "Close Without Saving", "Save & Close"]);
    await clickButton("Save & Close", "[role=alertdialog]");
    await page.waitFor(`!window.__store.getState().tabs.some((t) => t.key === ${JSON.stringify(LIST)})`, { label: "saved and closed" });
    assert.equal(await page.evaluate(`window.__saved`), 1, "the screen's own save ran");
  });

  it("Save & Close whose save FAILS keeps the tab (and its unsaved changes) open — nothing is lost", async () => {
    const LIST = "/plm/style-cards";
    await openList();
    const listTab = `(() => { const i = window.__store.getState().tabs.findIndex((t) => t.key === ${JSON.stringify(LIST)}); return [...document.querySelectorAll('div[role=tab]')].filter((e) => !e.closest('#screen'))[i]; })()`;
    await page.evaluate(`(() => { const s = window.__store.getState(); window.__saved = 0;
      s.setDirty(${JSON.stringify(LIST)}, true); s.registerSaveHandler(${JSON.stringify(LIST)}, async () => { window.__saved++; throw new Error("not saved"); }); })()`);
    await page.click(`${listTab}.querySelector('button[title="Close"]')`);
    await page.waitFor(`[...document.querySelectorAll('[role=alertdialog]')].some((d) => d.textContent.includes('Unsaved Changes'))`, { label: "close confirmation" });
    await clickButton("Save & Close", "[role=alertdialog]");
    await page.waitFor(`window.__saved === 1 && !document.querySelector('[role=alertdialog]')`, { label: "save attempted, dialog gone" });
    await page.evaluate(`new Promise((r) => setTimeout(r, 300))`);
    assert.equal(await page.evaluate(`window.__store.getState().tabs.some((t) => t.key === ${JSON.stringify(LIST)})`), true, "the tab stays open");
    assert.equal(await page.evaluate(`!!window.__store.getState().tabs.find((t) => t.key === ${JSON.stringify(LIST)})?.dirty`), true, "still marked unsaved");
  });
});

// ── Logout (the real lib/auth.ts logout(), in Node with a minimal browser environment) ─────────
describe("Logout clears drafts", () => {
  it("removes every draft and remembered record position (any user) plus session grid layouts; nothing else", () => {
    const store = (init) => {
      const m = new Map(Object.entries(init));
      return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), keys: () => [...m.keys()].sort() };
    };
    const session = store({
      "nexus-draft:v1:u1:style-card:sc-1:bom": "{}",
      "nexus-draft:v1:u2:style-card:sc-2:general": "{}",
      "nexus-draft-ui:v1:u1:style-card:sc-1:card-tab": "BOM",
      "bomLineGrid-column-order": "[]",
      "unrelated-key": "kept",
    });
    const saved = { window: globalThis.window, localStorage: globalThis.localStorage, sessionStorage: globalThis.sessionStorage, document: globalThis.document };
    Object.assign(globalThis, { window: { location: { href: "" } }, localStorage: store({ auth_token: "t", user: "{}" }), sessionStorage: session, document: { cookie: "" } });
    try {
      const src = ts.transpileModule(readFileSync(path.join(FRONTEND, "lib", "auth.ts"), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
      const mod = { exports: {} };
      new Function("require", "module", "exports", src)((s) => (s === "@/lib/company-path" ? { setCompanySlugCookie() {} } : nodeRequire(s)), mod, mod.exports);
      mod.exports.logout();
      assert.deepEqual(session.keys(), ["unrelated-key"]);
      assert.equal(globalThis.window.location.href, "/login/v1");
    } finally {
      Object.assign(globalThis, saved);
    }
  });
});
