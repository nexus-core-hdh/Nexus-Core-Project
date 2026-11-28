// Requirements grid (the REAL ReportGrid the Requirements screen uses) in a real browser, fed the rows
// getSavedRequirements returns for W/O-000211 after a fabric Save: the two F1 PTA → DARK DENIM lines
// share ONE saved record but carry unique ids (`<RecId>` and `<RecId>::<line id>`). Checks both lines
// render as their own rows with their own quantities and select independently, and no React
// duplicate-key warning is raised.
//   Run: node --test scripts/requirements-shared-record.browser.test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const row = (id, lineId, colorName, variant2, quantity, savedRecordId, sharedLineCount) =>
  ({ id, lineId, inventoryId: 24, inventoryCode: "FABRIC-00007", colorName, variant2, quantity, isSaved: true, savedRecordId, sharedLineCount });
const ROWS = [
  row(901, "L0::line", "DARK DENIM", "DARK DENIM", 16.3237, 901, 1),
  row(905, "L4::line", "PTA NI KI NAME", "DARK DENIM", 16.3237, 905, 2),
  row("905::L5::line", "L5::line", "PTA NI KI NAME", "DARK DENIM", 16.3237, 905, 2),
  row(902, "L1::line", "DEEP LICHEN GREEN 18-0312", "DEEP LICHEN GREEN 18-0312", 30.2747, 902, 1),
];
const STUBS = {
  "@/lib/api": `exports.settingsApi = { getCurrentSettings: async () => ({ tablePreferences: {} }), updateCurrentSettings: async () => ({}) };`,
  "@/lib/auth": `exports.getCurrentUser = () => ({ id: "u1" }); exports.getAuthToken = () => "t";`,
};

const browser = findBrowser();
let page;

describe("Requirements grid: two lines sharing one saved record", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  const ids = () => page.evaluate(`[...document.querySelectorAll('#screen tbody tr[data-row-id]')].map((tr) => tr.dataset.rowId)`);
  const selected = () => page.evaluate(`[...document.querySelectorAll('#screen tbody tr[data-row-id]')].filter((tr) => tr.classList.contains('bg-selected')).map((tr) => tr.dataset.rowId)`);
  const click = (id) => page.click(`document.querySelector('#screen tbody tr[data-row-id="${id}"]')`);

  before(async () => {
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "requirements-grid.harness.tsx"), { stubs: STUBS });
    page = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>window.__rows = ${JSON.stringify(ROWS)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await page.waitFor(`document.querySelectorAll('#screen tbody tr[data-row-id]').length === 4`, { timeout: 20000, label: "grid rendered" });
  });
  after(async () => { if (page) await page.close(); });

  it("both PTA lines render as their own rows, each with its own quantity", async () => {
    assert.deepEqual(await ids(), ["901", "905", "905::L5::line", "902"]);
    const pta = await page.evaluate(`[...document.querySelectorAll('#screen tbody tr[data-row-id^="905"]')].map((tr) => tr.textContent)`);
    assert.equal(pta.length, 2);
    assert.ok(pta.every((t) => t.includes("PTA NI KI NAME") && t.includes("16.3237")));
  });

  it("each PTA line selects on its own", async () => {
    await click("905");
    await page.waitFor(`window.__selected === 905`, { label: "first selected" });
    assert.deepEqual(await selected(), ["905"]);
    await click("905::L5::line");
    await page.waitFor(`window.__selected === "905::L5::line"`, { label: "second selected" });
    assert.deepEqual(await selected(), ["905::L5::line"]);
  });

  it("no duplicate React key warning", async () => {
    assert.ok(!page.consoleErrors.some((e) => /same key/i.test(String(e))), page.consoleErrors.join("\n"));
  });
});
