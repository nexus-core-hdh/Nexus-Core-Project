// ERP-wide row highlight (components/layout/row-highlight.tsx + app/globals.css "Row highlight"), in a real browser
// with the real app CSS. Run: npm run test:row-highlight-browser
import assert from "node:assert/strict";
import path from "node:path";
import { afterEach, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";
import { compileAppCss } from "./grid-scroll-probe.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("Row highlight (browser, StrictMode)", { skip: !findBrowser() && "no Chrome / Edge found" }, () => {
  let css; let js; let page = null;
  before(async () => { css = await compileAppCss(FRONTEND); });
  afterEach(async () => {
    if (!page) return;
    const errors = page.consoleErrors;
    await page.close(); page = null;
    assert.deepEqual(errors, [], "no page errors");
  });
  const boot = async () => {
    js ??= bundle(path.join(FRONTEND, "scripts", "fixtures", "row-highlight.harness.tsx"));
    page = await openPage(`<!doctype html><meta charset="utf-8"><style>${css.replace(/<\/style/g, "<\\/style")}</style><body><div id="root"></div><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await page.waitFor(`!!document.querySelector('[data-row="a-1"]')`, { label: "rendered" });
  };
  const row = (r) => `document.querySelector('[data-row="${r}"]')`;
  const cell = (r, n = 2) => `document.querySelector('[data-row="${r}"] > :nth-child(${n})')`;
  const lit = () => page.evaluate(`[...document.querySelectorAll('[data-row-highlight]')].map((r) => r.dataset.row)`);

  it("1. the clicked row is highlighted; another click moves it; each table keeps its own", async () => {
    await boot();
    assert.deepEqual(await lit(), []);
    await page.click(cell("a-2"));
    assert.deepEqual(await lit(), ["a-2"]);
    // The look: a tint over the cells and a blue edge on the first cell.
    assert.match(await page.evaluate(`getComputedStyle(${cell("a-2")}).backgroundImage`), /linear-gradient/);
    assert.match(await page.evaluate(`getComputedStyle(${cell("a-2", 1)}).boxShadow`), /inset/);
    assert.equal(await page.evaluate(`getComputedStyle(${cell("a-1")}).backgroundImage`), "none");
    await page.click(cell("a-3"));
    assert.deepEqual(await lit(), ["a-3"]);
    // A second table: its own highlight, the first table's stays.
    await page.click(cell("b-1"));
    assert.deepEqual(await lit(), ["a-3", "b-1"]);
    // Clicking into an input inside a row highlights that row too.
    await page.click(`document.querySelector('[aria-label="a input 1"]')`);
    assert.deepEqual(await lit(), ["a-1", "b-1"]);
  });

  it("2. a coloured row keeps its tint; a screen's own click handler still runs (even if it stops propagation)", async () => {
    await boot();
    await page.click(cell("red-1"));
    assert.deepEqual(await lit(), ["red-1"]);
    assert.equal(await page.evaluate(`document.querySelector('[data-clicks]').textContent`), "1");
    const bg = await page.evaluate(`getComputedStyle(${row("red-1")}).backgroundColor`);
    assert.notEqual(bg, "rgba(0, 0, 0, 0)", "row keeps its own red background");
    assert.match(await page.evaluate(`getComputedStyle(${cell("red-1")}).backgroundImage`), /linear-gradient/);
  });

  it("3. not highlighted: header rows, calendars, opted-out tables, rows a screen highlights itself, a lone No data row", async () => {
    await boot();
    for (const r of ["a-head", "cal-1", "opt-1", "s1", "empty"]) await page.click(cell(r, 1));
    assert.deepEqual(await lit(), []);
    // The screen's own selection still works.
    assert.equal(await page.evaluate(`${row("s1")}.getAttribute('aria-selected')`), "true");
  });
});
