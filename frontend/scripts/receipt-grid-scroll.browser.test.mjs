// Grid scrolling on the Finance receipt / invoice form screens, measured with the app's REAL compiled
// CSS inside the REAL app shell (fixtures/receipt-grid-scroll.harness.tsx), 30 lines, 1200×640.
//
// Reference: the Purchase Order lines grid's single-scroll-container pattern
// (components/legacy-erp/purchase-order-line-grid.tsx, `.po-grid`): the shared Table's own wrapper
// ([data-slot=table-container]) is the ONE element that scrolls, with a bounded height, so the rows
// scroll inside it under TableHeader's `sticky top-0`. Each opted-in screen must show exactly that;
// Sales Orders (same LineItemsTable, not opted in) is the control that still shows the old problem.
//
// Run: node --test scripts/receipt-grid-scroll.browser.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";

const FRONTEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const browser = findBrowser();

const STUBS = {
  "@/lib/app-navigation": `exports.useRouter = () => ({ push() {}, replace() {}, back() {} }); exports.usePathname = () => "/finance-erp"; exports.useSelectedLayoutSegments = () => null;`,
  "@/lib/workspace/navigate": `exports.navigateOrOpenTab = () => {};`,
  "@/hooks/use-workspace-search-params": `exports.useWorkspaceSearchParams = () => { const p = window.__params || {}; return { get: (k) => (p[k] ?? null) }; };`,
  "@/hooks/use-workspace-tab-title": `exports.useWorkspaceTabTitle = () => {}; exports.useWorkspaceRecordLabel = () => {};`,
  "@/lib/workspace/registry": `exports.isWorkspaceRoute = () => false; exports.findRecordRoute = () => null; exports.isNewRecordPath = () => false;`,
  "@/hooks/use-record-tab-sync": `exports.useRecordTabSync = () => {};`,
  "@/components/layout/workspace/workspace-content-stack": `exports.WorkspaceContentStack = () => null;`,
};

async function compileAppCss() {
  const require = createRequire(path.join(FRONTEND, "package.json"));
  const postcss = require("postcss");
  const tailwind = require("@tailwindcss/postcss");
  const from = path.join(FRONTEND, "app", "globals.css");
  return (await postcss([tailwind({ base: FRONTEND })]).process(readFileSync(from, "utf8"), { from })).css;
}

// The grid = the table with the most body rows on the screen; the pane = ContentContainer's scroller.
const GRID = `(() => {
  const t = [...document.querySelectorAll('#screen table')].sort((a, b) => b.tBodies[0].rows.length - a.tBodies[0].rows.length)[0];
  const pane = [...document.querySelectorAll('div')].find((d) => typeof d.className === 'string' && d.className.includes('@container/main'));
  const boxes = [];
  for (let e = t.parentElement; e && e !== pane; e = e.parentElement) {
    const cs = getComputedStyle(e);
    if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') boxes.push(e);
  }
  return { t, pane, boxes };
})()`;

/** Every measurement the assertions need, taken in one frame. */
const MEASURE = `(() => {
  const { t, pane, boxes } = ${GRID};
  const r = (e) => { const b = e.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, width: b.width, height: b.height }; };
  const scrollable = boxes.filter((e) => ['auto', 'scroll'].includes(getComputedStyle(e).overflowY) || ['auto', 'scroll'].includes(getComputedStyle(e).overflowX));
  const vScrolling = boxes.filter((e) => e.scrollHeight > e.clientHeight + 1 && getComputedStyle(e).overflowY !== 'hidden');
  const sc = vScrolling[0] || scrollable[0];
  const th = [...t.tHead.rows[0].cells];
  const last = [...[...t.tBodies[0].rows].at(-1).cells];
  const head = r(t.tHead);
  // The header at the middle of the VISIBLE grid box (scrolled sideways, the first columns are off to the left).
  const hit = document.elementFromPoint(sc ? r(sc).left + sc.clientWidth / 2 : r(th[0]).left + 4, head.top + head.height / 2);
  return {
    rows: t.tBodies[0].rows.length,
    autoBoxes: scrollable.map((e) => e.dataset.slot || e.className),
    vScrolling: vScrolling.map((e) => e.dataset.slot || e.className),
    scIsTableContainer: !!sc && sc.dataset.slot === 'table-container',
    sc: sc ? r(sc) : null, scScroll: sc ? { top: sc.scrollTop, sh: sc.scrollHeight, ch: sc.clientHeight, sw: sc.scrollWidth, cw: sc.clientWidth } : null,
    pane: r(pane), paneScroll: { top: pane.scrollTop, sh: pane.scrollHeight, ch: pane.clientHeight },
    head, headerOnTop: !!hit && t.tHead.contains(hit),
    align: th.map((c, i) => [c.textContent.trim(), Math.abs(r(c).left - r(last[i]).left), Math.abs(r(c).width - r(last[i]).width)]),
    cellCounts: [th.length, last.length],
  };
})()`;

const SCREENS = [
  // [screen, how the 30 lines get there]
  ["sales-invoices", "add"],
  ["credit-notes", "add"],
  ["sales-tax-invoice", "add"],
  ["inventory-receipt", "add"],
  ["customer-receipts", "seeded"],
  ["vendor-payments", "seeded"],
];

describe("Finance receipt / invoice grids scroll like the Purchase Order grid (real CSS + shell, 1200×640)", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  let css;
  before(async () => { css = await compileAppCss(); });

  /** Opens one screen with ≥ 30 grid lines; returns the page driver. */
  async function open(screen, how) {
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "receipt-grid-scroll.harness.tsx"), { stubs: STUBS });
    const lp = await openPage(`<!doctype html><meta charset="utf-8"><style>${css.replace(/<\/style/g, "<\\/style")}</style><body><div id="root"></div><script>window.__screen = ${JSON.stringify(screen)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`, { width: 1200, height: 640 });
    try {
      await lp.waitFor(`window.__ready && document.querySelectorAll('#screen table tbody tr').length > 0`, { timeout: 20000, label: `${screen} mounted` });
      if (how === "add") {
        // The grid's own Add Line button, 30 times (the same click a user makes).
        const add = `(() => { const { t } = ${GRID}; let f = t; while (f && !(f.classList && f.classList.contains('rounded-lg'))) f = f.parentElement; return [...f.querySelectorAll('button')].find((b) => /^\\s*Add/.test(b.textContent)); })()`;
        for (let i = 0; i < 30; i++) await lp.evaluate(`${add}.click()`);
      }
      await lp.waitFor(`${GRID}.t.tBodies[0].rows.length >= 30`, { timeout: 10000, label: `${screen}: 30 lines` });
      return lp;
    } catch (e) { await lp.close(); throw e; }
  }
  const frame = (lp) => lp.evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
  /** Scrolls the page so the grid box starts at the top of the pane, then the grid to its end. */
  async function scrollToEnd(lp) {
    await lp.evaluate(`(() => { const { t, pane, boxes } = ${GRID}; const box = boxes.find((e) => e.dataset.slot === 'table-container') || t;
      pane.scrollTop += box.getBoundingClientRect().top - pane.getBoundingClientRect().top;
      box.scrollTop = box.scrollHeight; box.scrollLeft = box.scrollWidth; })()`);
    await frame(lp);
  }

  for (const [screen, how] of SCREENS) {
    it(`${screen}: one scroller (the table's own), bounded to the pane; headers pinned on top and aligned at the end`, async () => {
      const lp = await open(screen, how);
      try {
        const m0 = await lp.evaluate(MEASURE);
        assert.deepEqual(m0.autoBoxes, ["table-container"], `exactly one auto-scrolling box around the table: ${JSON.stringify(m0.autoBoxes)}`);
        assert.deepEqual(m0.vScrolling, ["table-container"], `the rows scroll inside the table's own box: ${JSON.stringify(m0.vScrolling)}`);
        assert.ok(m0.sc.height <= m0.pane.height + 0.5, `grid box ${m0.sc.height}px fits the ${m0.pane.height}px content pane`);

        await scrollToEnd(lp);
        const m = await lp.evaluate(MEASURE);
        assert.ok(m.scScroll.top > 0, "the grid scrolled to its end");
        assert.ok(Math.abs(m.head.top - m.sc.top) < 1, `header pinned to the grid's top (header ${m.head.top}, grid ${m.sc.top})`);
        assert.ok(m.head.top >= m.pane.top - 0.5 && m.head.top < m.pane.top + m.pane.height, "header inside the visible pane");
        assert.ok(m.headerOnTop, "header painted above the scrolled rows");
        assert.equal(m.cellCounts[0], m.cellCounts[1], "one header per body column");
        for (const [label, dl, dw] of m.align) assert.ok(dl < 1 && dw < 1, `"${label}" header ${dl}px / ${dw}px off its column`);
        assert.deepEqual(lp.consoleErrors, [], "no page errors");
      } finally { await lp.close(); }
    });
  }

  it("control — sales-orders (same LineItemsTable, NOT opted in) still has the old behaviour: no grid scroller, header scrolls away", async () => {
    const lp = await open("sales-orders", "add");
    try {
      const m0 = await lp.evaluate(MEASURE);
      assert.equal(m0.autoBoxes.length, 2, `two nested overflow-x boxes: ${JSON.stringify(m0.autoBoxes)}`);
      assert.deepEqual(m0.vScrolling, [], "the rows never scroll inside the grid");
      // Scroll the PAGE to the grid's last row: the header has gone off the top of the pane.
      await lp.evaluate(`(() => { const { t, pane } = ${GRID}; const last = [...t.tBodies[0].rows].at(-1); pane.scrollTop += last.getBoundingClientRect().bottom - pane.getBoundingClientRect().bottom; })()`);
      await frame(lp);
      const m = await lp.evaluate(MEASURE);
      assert.ok(m.head.top < m.pane.top - 100, `header scrolled out of view (header ${m.head.top}, pane ${m.pane.top})`);
    } finally { await lp.close(); }
  });
});
