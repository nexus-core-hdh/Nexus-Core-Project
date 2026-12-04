// Companies → Working Days (real Create Company dialog + real company-details Working Days panel, app CSS,
// StrictMode): the screenshot's seven checkboxes, the Sunday-off default, at-least-one validation, what is sent,
// your own company vs another company's endpoint, and reopening showing exactly what was saved.
//   Run: node --test scripts/company-working-days.browser.test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";
import { compileAppCss } from "./grid-scroll-probe.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const STUBS = {
  "@/lib/api": `
    const db = () => window.__db;
    const log = (c) => (window.__calls = window.__calls || []).push(JSON.parse(JSON.stringify(c)));
    const later = (v) => new Promise((r) => setTimeout(() => r(JSON.parse(JSON.stringify(v))), 10));
    const valid = (d) => Array.isArray(d) && d.length > 0 && d.every((x) => Number.isInteger(x) && x >= 0 && x <= 6);
    exports.API_BASE_URL = "/api/v1";
    exports.companiesApi = {
      createCompany: (body) => { log(["create", body]); const id = "c-new"; db().companies[id] = { id, name: body.name, slug: body.slug, workingDays: body.workingDays }; return later({ data: db().companies[id] }); },
      updateOwnCompany: (body) => { log(["own", body]); if (!valid(body.workingDays)) return Promise.reject(new Error("Working Days: choose at least one day")); db().companies[db().ownId].workingDays = body.workingDays; return later({ data: db().companies[db().ownId] }); },
      setWorkingDays: (id, days) => { log(["other", id, days]); db().companies[id].workingDays = days; return later({ data: { id, workingDays: days } }); },
    };`,
  sonner: `const t = (k) => (m) => (window.__toasts = window.__toasts || []).push([k, String(m)]); exports.toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info") }); exports.Toaster = () => null;`,
  "./first-admin-panel": `exports.FirstAdminPanel = () => null;`,
};

const browser = findBrowser();
let js; let css; let page;
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

describe("Companies → Working Days", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  before(async () => {
    css = await compileAppCss(FRONTEND);
    js = bundle(path.join(FRONTEND, "scripts", "fixtures", "company-working-days.harness.tsx"), { stubs: STUBS });
    const db = { ownId: "c-own", companies: { "c-own": { id: "c-own", name: "Own" }, "c-other": { id: "c-other", name: "Other", workingDays: [0, 1, 2, 3, 4] } } };
    page = await openPage(`<!doctype html><meta charset="utf-8"><style>${css.replace(/<\/style/g, "<\\/style")}</style><body><div id="root"></div><script>window.__db = ${JSON.stringify(db)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`, { width: 1200, height: 900 });
    await page.waitFor(`typeof window.__mount === "function"`, { timeout: 30000, label: "harness loaded" }).catch((e) => { console.log("page errors:", page.consoleErrors); throw e; });
  });
  after(async () => { if (page) { if (page.consoleErrors.length) console.log("page errors:", page.consoleErrors); await page.close(); } });

  const boxes = (root = "document") => page.evaluate(`[...${root}.querySelectorAll('[data-working-days-field] [data-weekday]')].map((b) => [b.getAttribute('aria-label'), b.getAttribute('aria-checked') === 'true'])`);
  const tick = (day, root = "document") => page.click(`${root}.querySelector('[data-working-days-field] [data-weekday="${day}"]')`);
  const calls = () => page.evaluate(`window.__calls || []`);
  const button = (label) => `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
  const typeInto = (sel, text) => page.evaluate(`(() => { const el = ${sel}; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);

  it("Create: seven checkboxes Sunday … Saturday in one bordered list; Sunday off and Monday–Saturday on by default; zero days is refused before sending; the chosen days are sent", async () => {
    await page.evaluate(`window.__calls = []; window.__mount("create")`);
    await page.waitFor(`!!${button("Create Company")}`, { timeout: 15000, label: "button" });
    await page.click(button("Create Company"));
    await page.waitFor(`!!document.querySelector('[role=dialog] [data-working-days-field]')`, { label: "dialog" });
    assert.deepEqual(await boxes(), DAYS.map((d, i) => [d, i !== 0]));
    const layout = await page.evaluate(`(() => { const g = document.querySelector('[data-working-days-field] [role=group]'); const ys = [...g.querySelectorAll('label')].map((l) => Math.round(l.getBoundingClientRect().top)); return { border: getComputedStyle(g).borderTopWidth, stacked: ys.every((y, i) => i === 0 || y > ys[i - 1]) }; })()`);
    assert.equal(layout.border, "1px");
    assert.ok(layout.stacked, "one day per line, Sunday first");
    await typeInto(`document.getElementById('company-name')`, "Acme Apparel");
    for (let d = 1; d <= 6; d++) await tick(d);
    assert.deepEqual((await boxes()).filter(([, on]) => on), []);
    await page.click(`[...document.querySelectorAll('[role=dialog] button[type=submit]')][0]`);
    await page.waitFor(`/Choose at least one working day/.test(document.querySelector('[data-working-days-field]').textContent)`, { label: "refused" });
    assert.deepEqual((await calls()).filter((c) => c[0] === "create"), [], "nothing sent");
    for (const d of [5, 1, 3]) await tick(d);
    await page.click(`[...document.querySelectorAll('[role=dialog] button[type=submit]')][0]`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "create")`, { label: "created" });
    assert.deepEqual((await calls()).find((c) => c[0] === "create")[1].workingDays, [1, 3, 5]);
  });

  it("your own company without a saved setting shows the default; Save sends PUT /company; reopening shows exactly what was saved", async () => {
    await page.evaluate(`window.__calls = []; window.__mount("panel", { companyId: "c-own", own: true })`);
    await page.waitFor(`!!document.querySelector('[data-working-days-panel]')`, { timeout: 15000, label: "panel" });
    assert.deepEqual(await boxes(), DAYS.map((d, i) => [d, i !== 0]), "no saved setting → the default");
    assert.equal(await page.evaluate(`${button("Save Working Days")}.disabled`), true, "nothing changed yet");
    await tick(6); await tick(0);
    await page.click(button("Save Working Days"));
    await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "success" && m === "Working Days saved")`, { label: "saved" });
    assert.deepEqual(await calls(), [["own", { workingDays: [0, 1, 2, 3, 4, 5] }]]);
    await page.evaluate(`window.__mount("panel", { companyId: "c-own", own: true })`);
    await page.waitFor(`!!document.querySelector('[data-working-days-panel]')`, { label: "reopened" });
    assert.deepEqual(await boxes(), DAYS.map((d, i) => [d, i !== 6]), "Sunday–Friday, as saved");
  });

  it("another company (platform administrator) is saved through its own endpoint; zero days can't be saved; Undo restores", async () => {
    await page.evaluate(`window.__calls = []; window.__mount("panel", { companyId: "c-other", own: false })`);
    await page.waitFor(`!!document.querySelector('[data-working-days-panel]')`, { timeout: 15000, label: "panel" });
    assert.deepEqual(await boxes(), DAYS.map((d, i) => [d, i <= 4]), "its saved Sunday–Thursday");
    for (let d = 0; d <= 4; d++) await tick(d);
    await page.click(button("Save Working Days"));
    await page.waitFor(`/Choose at least one working day/.test(document.querySelector('[data-working-days-panel]').textContent)`, { label: "refused" });
    assert.deepEqual(await calls(), []);
    await page.click(button("Undo"));
    assert.deepEqual(await boxes(), DAYS.map((d, i) => [d, i <= 4]));
    await tick(4);
    await page.click(button("Save Working Days"));
    await page.waitFor(`(window.__calls || []).length === 1`, { label: "saved" });
    assert.deepEqual(await calls(), [["other", "c-other", [0, 1, 2, 3]]]);
    assert.deepEqual(await page.evaluate(`window.__db.companies["c-own"].workingDays`), [0, 1, 2, 3, 4, 5], "your own company untouched");
  });
});
