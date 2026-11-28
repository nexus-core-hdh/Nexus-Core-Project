// Dashboard KPI cards (kpi-cards.tsx): Total Purchases and Inventory Value read the live endpoints
// (dashboardApi.purchaseKpi / inventoryValue — stubbed here with the server's response shapes); Total
// Sales and Total Profit stay exactly as before.
// Run: node --test scripts/dashboard-kpi-cards.browser.test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const browser = findBrowser();

const STUBS = {
  // recharts' UMD-style dependencies are beyond this harness's tiny bundler; the sparkline is only checked
  // for presence, so a minimal stand-in draws an svg.recharts-surface with the data points it was given.
  recharts: `const React = require("react"); const h = React.createElement;
    exports.ResponsiveContainer = ({ children }) => h("div", { className: "recharts-responsive-container" }, children);
    exports.AreaChart = ({ data, children }) => h("svg", { className: "recharts-surface", "data-points": JSON.stringify((data || []).map((d) => d.v)) }, children);
    exports.Area = () => null;`,
  "@/lib/nexuscore-api": `
    const log = (c) => (window.__calls = window.__calls || []).push(c);
    // A reply { __error: "message" } fails the call, as the API client does on an HTTP error.
    // { __pending: true } never settles (holds the card in its loading state).
    const reply = (k, ...args) => { log([k, ...args]); const r = window.__replies[k];
      if (r && r.__pending) return new Promise(() => {});
      return r && r.__error ? Promise.reject(new Error(r.__error)) : new Promise((ok) => setTimeout(() => ok(JSON.parse(JSON.stringify(r))), 5)); };
    exports.dashboardApi = {
      purchaseKpi: (from, to) => reply("purchaseKpi", from.toISOString(), to.toISOString()),
      inventoryValue: () => reply("inventoryValue"),
    };`,
};

const PURCHASES = { from: "", to: "", previousFrom: "", previousTo: "", total: "2262358.24000000", purchasesTotal: "2262358.24000000", returnsTotal: "0",
  count: 2, returnCount: 0, previousTotal: "2081370.00000000", previousCount: 1,
  spark: ["0", "1934777.27", "0", "0", "327580.97", "0"] };
const INVENTORY = { value: "52180000.00", valuedItems: 37, unpricedItems: 0, negativeStockItems: 0, asOf: "" };

describe("dashboard KPI cards: Total Purchases and Inventory Value are live; Sales and Profit unchanged", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  let lp;
  const card = (tid) => `document.querySelector('[data-testid=${tid}]')`;
  const value = (tid) => lp.evaluate(`${card(tid)}?.querySelector('[data-kpi-value]')?.textContent`);
  const text = (tid) => lp.evaluate(`${card(tid)}?.textContent`);
  const mount = async (replies) => {
    if (lp) await lp.close();
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "dashboard-kpi-cards.harness.tsx"), { stubs: STUBS });
    lp = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>window.__replies = ${JSON.stringify(replies)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
  };
  after(async () => { if (lp) await lp.close(); });

  it("shows the real totals in the cards' compact PKR style, the trend vs the previous period and the exact amount on hover", async () => {
    await mount({ purchaseKpi: PURCHASES, inventoryValue: INVENTORY });
    await lp.waitFor(`/PKR/.test(${card("kpi-purchases")}?.querySelector('[data-kpi-value]')?.textContent || '') && /PKR/.test(${card("kpi-inventory")}?.querySelector('[data-kpi-value]')?.textContent || '')`, { label: "both cards loaded" });
    assert.equal(await value("kpi-purchases"), "PKR 2.26M");
    assert.match(await text("kpi-purchases"), /8\.7%\s*vs previous period/);
    assert.equal(await lp.evaluate(`${card("kpi-purchases")}.querySelector('[data-kpi-value]').title`), "PKR 2,262,358.24 — 2 posted purchase invoices in the selected period");
    assert.equal(await value("kpi-inventory"), "PKR 52.18M");
    assert.match(await text("kpi-inventory"), /Current stock value/);
    assert.equal(await lp.evaluate(`${card("kpi-inventory")}.querySelectorAll('.recharts-surface, .recharts-responsive-container').length`), 0, "no invented history sparkline for a snapshot");
    // The default range is the picker's default (last 28 days, whole local days) — sent as exact instants.
    const [call] = (await lp.evaluate(`window.__calls`)).filter((c) => c[0] === "purchaseKpi");
    assert.ok(new Date(call[2]) - new Date(call[1]) > 27 * 86400e3, `range sent: ${call[1]} → ${call[2]}`);
    // Total Sales / Total Profit: the unchanged placeholders.
    const all = await lp.evaluate(`[...document.querySelectorAll('[data-kpi-value]')].map((p) => p.textContent)`);
    assert.deepEqual(all, ["PKR 24.85M", "PKR 2.26M", "PKR 6.42M", "PKR 52.18M"]);
  });

  it("changing the dashboard range re-queries purchases (inventory is a snapshot and is not re-read)", async () => {
    await lp.evaluate(`window.__replies.purchaseKpi = { ...window.__replies.purchaseKpi, total: "0", purchasesTotal: "0", returnsTotal: "0", count: 0, returnCount: 0, previousTotal: "0", previousCount: 0, spark: ["0","0","0","0","0","0"] }`);
    await lp.evaluate(`window.__setRange("2025-01-01T00:00:00", "2025-01-31T00:00:00")`);
    await lp.waitFor(`${card("kpi-purchases")}.querySelector('[data-kpi-value]').textContent === 'PKR 0'`, { label: "empty period" });
    assert.match(await text("kpi-purchases"), /No posted purchases in this period/);
    const calls = await lp.evaluate(`window.__calls`);
    assert.equal(calls.filter((c) => c[0] === "purchaseKpi").length, 2);
    assert.equal(calls.filter((c) => c[0] === "inventoryValue").length, 1);
  });

  it("returns are netted: the card shows net purchases and the hover explains purchases − returns; a negative net stays negative", async () => {
    await lp.evaluate(`window.__replies.purchaseKpi = { ...window.__replies.purchaseKpi, total: "2750.40000000", purchasesTotal: "3000.60000000", returnsTotal: "250.20000000",
      count: 4, returnCount: 2, previousTotal: "400.20000000", previousCount: 2 }`);
    await lp.evaluate(`window.__setRange("2026-10-01T00:00:00", "2026-10-31T00:00:00")`);
    await lp.waitFor(`${card("kpi-purchases")}.querySelector('[data-kpi-value]').textContent === 'PKR 2.75K'`, { label: "net purchases" });
    assert.equal(await lp.evaluate(`${card("kpi-purchases")}.querySelector('[data-kpi-value]').title`),
      "Net PKR 2,750.40 = purchases PKR 3,000.60 (4 invoices) − returns PKR 250.20 (2 returns), posted, in the selected period");
    assert.match(await text("kpi-purchases"), /587\.3%\s*vs previous period/);
    await lp.evaluate(`window.__replies.purchaseKpi = { ...window.__replies.purchaseKpi, total: "-50.50000000", purchasesTotal: "100", returnsTotal: "150.50", count: 1, returnCount: 1, previousTotal: "0", previousCount: 0 }`);
    await lp.evaluate(`window.__setRange("2026-09-01T00:00:00", "2026-09-30T00:00:00")`);
    await lp.waitFor(`${card("kpi-purchases")}.querySelector('[data-kpi-value]').textContent === 'PKR -50.5'`, { label: "negative net" });
    assert.match(await text("kpi-purchases"), /No prior-period data/, "returns-only activity is not called an empty period");
  });

  it("unpriced stock is called out, never valued; a failed load shows an error, not a number", async () => {
    await mount({ purchaseKpi: { __error: "Internal server error" }, inventoryValue: { ...INVENTORY, value: "125166.67", valuedItems: 2, unpricedItems: 3, negativeStockItems: 1 } });
    await lp.waitFor(`/Couldn.t load purchases/.test(${card("kpi-purchases")}.textContent)`, { label: "purchases error" });
    assert.equal(await value("kpi-purchases"), "—");
    await lp.waitFor(`${card("kpi-inventory")}.querySelector('[data-kpi-value]').textContent === 'PKR 125.17K'`, { label: "inventory value" });
    assert.match(await text("kpi-inventory"), /Excludes 3 unpriced items/);
    assert.match(await lp.evaluate(`${card("kpi-inventory")}.querySelector('[title*="without a cost"]').title`), /3 items in stock without a cost — not included\n1 item with negative stock — valued 0/);
  });

  it("loading state: skeletons render without invalid HTML nesting (no <div> inside a <p>)", async () => {
    await mount({ purchaseKpi: { __pending: true }, inventoryValue: { __pending: true } });
    await lp.waitFor(`document.querySelectorAll('[data-testid^=kpi-] [data-slot=skeleton]').length >= 4`, { label: "loading skeletons" });
    assert.equal(await lp.evaluate(`document.querySelectorAll('[data-testid^=kpi-] p div, [data-testid^=kpi-] p [data-slot=skeleton]').length`), 0);
    assert.equal(await lp.evaluate(`document.querySelectorAll('[data-kpi-value] [data-slot=skeleton]').length`), 2, "the value skeleton sits in the value slot");
    assert.deepEqual(lp.consoleErrors.filter((e) => /descendant of <p>|validateDOMNesting|cannot be a descendant/i.test(String(e))), []);
  });

  it("formatting and trend helpers", async () => {
    assert.deepEqual(await lp.evaluate(`["18420000", "2262358.24", "950500", "640", "0", "1234567890"].map(window.__fmt.formatPkrCompact)`),
      ["PKR 18.42M", "PKR 2.26M", "PKR 950.5K", "PKR 640", "PKR 0", "PKR 1.23B"]);
    assert.deepEqual(await lp.evaluate(`[["110", "100"], ["90", "100"], ["5", "0"], ["0", "0"]].map(([c, p]) => window.__fmt.trendPct(c, p))`), [10, -10, null, null]);
  });
});
