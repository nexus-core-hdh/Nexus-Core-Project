// Shared layout probe for receipt / invoice line grids, used by the "...with the app's real CSS"
// blocks of the GL / Bank / Current Account Receipt browser tests. It checks the behaviour the
// Purchase Order lines grid established (purchase-order-line-grid.tsx): the rows scroll inside the
// grid's OWN scroll box, the column headers stay pinned to that box's top and painted over the rows,
// and every header stays exactly over its own column while scrolled down and sideways.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

/** The app's real globals.css compiled with Tailwind (as `next dev` does), ~15s. */
export async function compileAppCss(frontend) {
  const require = createRequire(path.join(frontend, "package.json"));
  const postcss = require("postcss");
  const tailwind = require("@tailwindcss/postcss");
  const from = path.join(frontend, "app", "globals.css");
  return (await postcss([tailwind({ base: frontend })]).process(readFileSync(from, "utf8"), { from })).css;
}

/**
 * Brings the grid's scroll box (nearest overflow auto/scroll ancestor of `tableSel`) into view in
 * every outer scroller, scrolls it to its last row and right edge, then asserts the headers are
 * pinned, on top, and aligned. `where` labels failures.
 */
export async function assertGridScrollsUnderPinnedHeader(lp, tableSel, where) {
  const m = await lp.evaluate(`(async () => {
    const t = document.querySelector(${JSON.stringify(tableSel)});
    const isScroller = (e) => { const cs = getComputedStyle(e); return /auto|scroll/.test(cs.overflowY) || /auto|scroll/.test(cs.overflowX); };
    let sc = t.parentElement; while (sc && !isScroller(sc)) sc = sc.parentElement;
    const before = { sh: sc.scrollHeight, ch: sc.clientHeight };
    sc.scrollTop = sc.scrollHeight; sc.scrollLeft = sc.scrollWidth;
    // Outer scrollers (a form region, the pane): bring the grid box's top into view.
    for (let e = sc.parentElement; e; e = e.parentElement) if (isScroller(e)) e.scrollTop += sc.getBoundingClientRect().top - e.getBoundingClientRect().top;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const r = (e) => e.getBoundingClientRect();
    const th = [...t.tHead.rows[0].cells], last = [...[...t.tBodies[0].rows].at(-1).cells];
    // Probe the header at the middle of the VISIBLE grid box (scrolled sideways, the first columns are off to the left).
    const hit = document.elementFromPoint(r(sc).left + sc.clientWidth / 2, r(t.tHead).top + r(t.tHead).height / 2);
    return {
      before, scrollTop: sc.scrollTop, scTop: r(sc).top, headTop: r(t.tHead).top, onTop: !!hit && t.tHead.contains(hit),
      counts: [th.length, last.length],
      align: th.map((c, i) => [c.textContent.trim(), Math.abs(r(c).left - r(last[i]).left), Math.abs(r(c).width - r(last[i]).width)]),
    };
  })()`);
  assert.ok(m.before.sh > m.before.ch, `${where}: the rows scroll inside the grid's own box (${m.before.sh} > ${m.before.ch})`);
  assert.ok(m.scrollTop > 0, `${where}: the grid scrolled down`);
  assert.ok(Math.abs(m.headTop - m.scTop) < 1, `${where}: header pinned to the grid box's top (header ${m.headTop}, box ${m.scTop})`);
  assert.ok(m.onTop, `${where}: header painted above the scrolled rows`);
  assert.equal(m.counts[0], m.counts[1], `${where}: one header per body column`);
  for (const [label, dl, dw] of m.align) assert.ok(dl < 1 && dw < 1, `${where}: "${label}" header ${dl}px / ${dw}px off its column`);
}
