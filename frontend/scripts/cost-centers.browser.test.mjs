// Cost Centers screen (Finance ERP › General Ledger) in a REAL browser (headless Chrome/Edge, real
// mouse/keyboard; see browser-harness.mjs) against the in-memory Master Lookup API of the STUBS
// below — no backend, no database. Checks: rows come from the "cost-center" master API (no mock
// data; only the columns FI_CostCenter has); search matches code and name; Add / Edit (incl.
// Inactive) / Delete call the API with the right payloads and show the server's refusal; in
// selection mode (?mode=lookup) Select returns { id, code, name } of an active row and closes,
// inactive rows cannot be selected.
//   Run: npm run test:cost-centers-browser
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const DB = {
  rows: [
    { id: 31, code: "CC-02", name: "Dyeing Unit", active: 1 },
    { id: 32, code: "CC-01", name: "Knitting Hall", active: 1 },
    { id: 33, code: "CC-09", name: "Old Annex", active: 0 },
    { id: 34, code: "CC-05", name: "Stitching", active: 1, used: "GL Receipt line" },
  ],
};

const STUBS = {
  "@/lib/nexuscore-api": `
    const db = () => window.__db;
    const out = (v) => new Promise((r) => setTimeout(() => r(JSON.parse(JSON.stringify(v))), 5));
    const fail = (m) => new Promise((_, j) => setTimeout(() => j(new Error(m)), 5));
    const log = (c) => (window.__calls = window.__calls || []).push(JSON.parse(JSON.stringify(c)));
    const view = ({ used, deleted, ...r }) => r;
    exports.legacyErpApi = {
      masterLookup: {
        list: (key) => { log(["list", key]); return out(db().rows.filter((r) => !r.deleted).map(view)); },
        create: (key, d) => {
          log(["create", key, d]);
          if (db().rows.some((r) => !r.deleted && r.code.toLowerCase() === d.code.toLowerCase())) return fail("This Code already exists.");
          const r = { id: 100 + db().rows.length, code: d.code, name: d.name, active: 1 }; db().rows.push(r); return out(view(r));
        },
        update: (key, id, d) => { log(["update", key, id, d]); const r = db().rows.find((x) => x.id === id); Object.assign(r, { code: d.code, name: d.name }, d.active === undefined ? {} : { active: d.active ? 1 : 0 }); return out(view(r)); },
        delete: (key, id) => {
          log(["delete", key, id]);
          const r = db().rows.find((x) => x.id === id);
          if (r.used) return fail("Cost Center cannot be deleted because related " + r.used + " records exist. Deactivate or close it instead of deleting.");
          r.deleted = true; return out({ message: "Deleted" });
        },
      },
    };
  `,
  "@/lib/api": `exports.settingsApi = { getCurrentSettings: async () => ({ tablePreferences: {} }), updateCurrentSettings: async () => ({}) };`,
  "@/lib/auth": `exports.getAuthToken = () => "test"; exports.getCurrentUser = () => ({ id: "u1" });`,
  "@/lib/app-navigation": `exports.useRouter = () => ({ push() {}, replace() {}, back() { (window.__nav = window.__nav || []).push("back"); } });`,
  "@/hooks/use-workspace-search-params": `exports.useWorkspaceSearchParams = () => { const p = window.__params || {}; return { get: (k) => (p[k] ?? null) }; };`,
  "@/lib/store/workspace-store": `const s = { closeTab: (k) => (window.__nav = window.__nav || []).push("close:" + k), activateTab: (k) => (window.__nav = window.__nav || []).push("activate:" + k), tabs: [] };
    exports.useWorkspaceStore = Object.assign((sel) => sel(s), { getState: () => s });`,
  "@/lib/store/workspace-lookup-store": `const s = { resolve: (id, sel) => (window.__resolved = window.__resolved || []).push([id, sel]), wait: () => {}, stopWaiting: () => {} };
    exports.useWorkspaceLookupStore = (sel) => sel(s);`,
  "@/components/layout/workspace/workspace-tab-context": `exports.useWorkspaceTabContext = () => ({ tabKey: "/finance-erp/general-ledger/cost-centers" });`,
  "@/lib/workspace/navigate": `exports.replaceWorkspaceUrl = (_r, href) => (window.__nav = window.__nav || []).push("url:" + href);`,
  "@/lib/workspace/registry": `exports.resolveTabKey = (p) => p;`,
  sonner: `const t = (kind) => (m) => (window.__toasts = window.__toasts || []).push([kind, String(m)]);
    exports.toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning") }); exports.Toaster = () => null;`,
};

const browser = findBrowser();
let page;

describe("Cost Centers screen in a real browser", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  const rows = () => page.evaluate(`[...document.querySelectorAll('#screen tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent.trim())).filter((c) => c.length > 2)`);
  const rowOf = (code) => `[...document.querySelectorAll('#screen tbody tr')].find((tr) => [...tr.querySelectorAll('td')].some((td) => td.textContent.trim() === ${JSON.stringify(code)}))`;
  const calls = (name) => page.evaluate(`(window.__calls || []).filter((c) => c[0] === ${JSON.stringify(name)})`);
  const dialogInputs = `[...document.querySelectorAll('[role=dialog] input')]`;
  const button = (label, scope = "document") => `[...${scope}.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
  const open = async (params = {}) => {
    const gen = await page.evaluate(`window.__db = ${JSON.stringify(DB)}; window.__calls = []; window.__toasts = []; window.__nav = []; window.__resolved = []; window.__open(${JSON.stringify(params)})`);
    await page.waitFor(`document.querySelector('#screen').dataset.gen === '${gen}' && document.querySelectorAll('#screen tbody tr').length >= 4`, { timeout: 10000, label: "grid loaded" });
  };
  const fill = async (index, value) => {
    await page.click(`${dialogInputs}[${index}]`);
    await page.evaluate(`${dialogInputs}[${index}].select()`);
    await page.type(value);
  };

  before(async () => {
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "cost-centers.harness.tsx"), { stubs: STUBS });
    page = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>window.__db = ${JSON.stringify(DB)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await page.waitFor(`typeof window.__open === 'function'`, { timeout: 20000, label: "harness mounted" });
  });
  after(async () => {
    if (page) {
      if (page.consoleErrors.length) console.log("page errors:", page.consoleErrors);
      await page.close();
    }
  });

  it("lists the API's cost centers in code order with only real columns (no mock rows, no Branch/Manager/Budget)", async () => {
    await open();
    assert.deepEqual(await calls("list"), [["list", "cost-center"]]);
    const headers = await page.evaluate(`[...document.querySelectorAll('#screen thead th')].map((th) => th.textContent.trim()).filter(Boolean)`);
    for (const h of ["Code", "Name", "Status", "Actions"]) assert.ok(headers.includes(h), `${h} column`);
    for (const h of ["Branch", "Manager", "Budget"]) assert.ok(!headers.includes(h), `no ${h} column`);
    const r = await rows();
    assert.deepEqual(r.map((c) => c.slice(c.findIndex((x) => /^CC-/.test(x)), c.findIndex((x) => /^CC-/.test(x)) + 3)), [
      ["CC-01", "Knitting Hall", "Active"], ["CC-02", "Dyeing Unit", "Active"], ["CC-05", "Stitching", "Active"], ["CC-09", "Old Annex", "Inactive"],
    ]);
    assert.ok(!/CC-100|Sana Malik|Head Office/.test(await page.evaluate(`document.body.textContent`)), "no mock data");
    assert.equal(await page.evaluate(`!!document.querySelector('[data-testid=cc-lookup-bar]')`), false, "manage mode: no selection bar");
    assert.equal(await page.evaluate(`!!${button("Select")}`), false);
  });

  it("the search box matches the code as well as the name", async () => {
    await open();
    const search = `document.querySelector('#screen input[placeholder="Search cost centers..."]')`;
    await page.click(search);
    await page.type("cc-05");
    await page.waitFor(`document.querySelectorAll('#screen tbody tr').length === 1`, { label: "filtered by code" });
    assert.match((await rows())[0].join(" "), /CC-05 Stitching/);
    await page.evaluate(`${search}.select()`);
    await page.type("dyeing");
    await page.waitFor(`/CC-02/.test(document.querySelector('#screen tbody').textContent) && document.querySelectorAll('#screen tbody tr').length === 1`, { label: "filtered by name" });
  });

  it("Add creates through the API (code + name), refreshes, and shows the server's duplicate refusal", async () => {
    await open();
    await page.click(button("Add Cost Center"));
    await page.waitFor(`${dialogInputs}.length >= 2`, { label: "dialog" });
    await fill(0, "CC-07");
    await fill(1, "Finishing");
    await page.click(button("Save", "document.querySelector('[role=dialog]')"));
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'create')`, { label: "create sent" });
    assert.deepEqual((await calls("create"))[0], ["create", "cost-center", { code: "CC-07", name: "Finishing" }]);
    await page.waitFor(`!!(${rowOf("CC-07")})`, { label: "new row listed" });
    assert.equal((await calls("update")).length, 0, "active by default: no extra update");

    await page.click(button("Add Cost Center"));
    await page.waitFor(`${dialogInputs}.length >= 2`, { label: "dialog again" });
    await fill(0, "cc-01");
    await fill(1, "Another");
    await page.click(button("Save", "document.querySelector('[role=dialog]')"));
    await page.waitFor(`(window.__toasts || []).some((t) => t[0] === 'error')`, { label: "refusal shown" });
    assert.deepEqual((await page.evaluate(`window.__toasts`)).filter((t) => t[0] === "error"), [["error", "This Code already exists."]]);
  });

  it("Edit renames and deactivates through update (id, code, name, active=false)", async () => {
    await open();
    await page.click(`${rowOf("CC-02")}.querySelector('button[title=Edit]')`);
    await page.waitFor(`${dialogInputs}.length >= 2 && ${dialogInputs}[0].value === 'CC-02'`, { label: "edit dialog" });
    await fill(1, "Dyeing & Finishing");
    await page.click(`document.querySelector('[role=dialog] [role=combobox]')`);
    await page.waitFor(`[...document.querySelectorAll('[role=option]')].some((o) => o.textContent.trim() === 'Inactive')`, { label: "status options" });
    await page.click(`[...document.querySelectorAll('[role=option]')].find((o) => o.textContent.trim() === 'Inactive')`);
    await page.click(button("Save", "document.querySelector('[role=dialog]')"));
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'update')`, { label: "update sent" });
    assert.deepEqual((await calls("update"))[0], ["update", "cost-center", 31, { code: "CC-02", name: "Dyeing & Finishing", active: false }]);
    await page.waitFor(`/Dyeing & Finishing\\s*Inactive/.test((${rowOf("CC-02")})?.textContent || '')`, { label: "row shows Inactive" });
  });

  it("Delete asks first, deletes an unused cost center and shows why a used one cannot be deleted", async () => {
    await open();
    await page.click(`${rowOf("CC-01")}.querySelector('button[title=Delete]')`);
    await page.waitFor(`/CC-01 will be deleted/.test(document.body.textContent)`, { label: "confirm" });
    await page.click(button("Delete", "document.querySelector('[role=alertdialog]')"));
    await page.waitFor(`!(${rowOf("CC-01")})`, { label: "row removed" });
    assert.deepEqual(await calls("delete"), [["delete", "cost-center", 32]]);

    await page.click(`${rowOf("CC-05")}.querySelector('button[title=Delete]')`);
    await page.waitFor(`!!document.querySelector('[role=alertdialog]')`, { label: "confirm 2" });
    await page.click(button("Delete", "document.querySelector('[role=alertdialog]')"));
    await page.waitFor(`(window.__toasts || []).some((t) => t[0] === 'error')`, { label: "refusal" });
    assert.match((await page.evaluate(`window.__toasts`)).find((t) => t[0] === "error")[1], /cannot be deleted because related GL Receipt line/);
    assert.ok(await page.evaluate(`!!(${rowOf("CC-05")})`), "still listed");
  });

  it("selection mode: Select returns { id, code, name } of an active cost center and closes; inactive cannot be selected", async () => {
    await open({ mode: "lookup", requestId: "req-7", returnTab: encodeURIComponent("/finance-erp/general-ledger/gl-receipts?id=1&mode=edit") });
    assert.equal(await page.evaluate(`!!document.querySelector('[data-testid=cc-lookup-bar]')`), true);
    assert.equal(await page.evaluate(`${rowOf("CC-09")}.querySelector('button[title^="Inactive"]').disabled`), true, "inactive row's Select is disabled");
    await page.click(`[...${rowOf("CC-02")}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Select')`);
    assert.deepEqual(await page.evaluate(`window.__resolved`), [["req-7", { id: 31, code: "CC-02", name: "Dyeing Unit" }]]);
    assert.deepEqual(await page.evaluate(`window.__nav`), [
      "close:/finance-erp/general-ledger/cost-centers",
      "activate:/finance-erp/general-ledger/gl-receipts",
      "url:/finance-erp/general-ledger/gl-receipts?id=1&mode=edit",
    ]);
  });
});
