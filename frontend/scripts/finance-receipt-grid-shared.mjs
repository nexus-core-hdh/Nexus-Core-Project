// Shared real-browser checks for the Finance receipt screens (Bank Receipts, Current Account Receipts):
// the line grid's Column Manager (search, required column locked first, Up / Down and drag reorder,
// Excel-style header resize, Save for This Session / Save Permanently incl. widths, restore on reopen,
// Reset Default) and the list's Customize Worklist (Design → save → apply → restore → Standard).
// Registered from each screen's own browser test with that screen's selectors / fixtures.
import assert from "node:assert/strict";
import { it } from "node:test";

/**
 * cm: { page(), openForm(): Promise, tid, storageKey, required, requiredKey, show: [label, key], move: label,
 *       defaultHeaders: string[] }
 */
export function registerColumnManagerTests(cm) {
  const p = () => cm.page();
  const G = cm.grid ?? `${cm.tid}-grid`;
  const C = cm.columns ?? `${cm.tid}-columns`;
  const headers = () => p().evaluate(`[...document.querySelectorAll('[data-testid=${G}] thead th[data-col]')].map((th) => th.textContent.trim())`);
  const width = (key) => p().evaluate(`(() => { const ths = [...document.querySelectorAll('[data-testid=${G}] thead th[data-col]')]; const i = ths.findIndex((t) => t.dataset.col === ${JSON.stringify(key)}); return i < 0 ? null : parseInt(document.querySelectorAll('[data-testid=${G}] colgroup col')[i + 1].style.width, 10); })()`);
  const dialog = `document.querySelector('[role=dialog]')`;
  const btn = (label) => `[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
  const rowLabels = () => p().evaluate(`[...${dialog}.querySelectorAll('[role=checkbox]')].map((c) => c.closest('div').textContent.replace(/Required$/i, '').trim())`);
  const openManager = async () => {
    await p().click(`document.querySelector('[data-testid=${C}]')`);
    await p().waitFor(`!!${dialog} && /Column Manager/.test(${dialog}.textContent)`, { label: "Column Manager open" });
  };
  const closed = () => p().waitFor(`!${dialog}`, { label: "dialog closed" });
  /** Drags a column header's right boundary by dx pixels (mouse down on the handle, move, up). */
  const resize = (key, dx) => p().evaluate(`(() => {
    const h = document.querySelector('[data-testid=${G}] [data-resize=${JSON.stringify(key)}]');
    const r = h.getBoundingClientRect(); const x = r.left + 2, y = r.top + 4;
    h.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: x, clientY: y, button: 0 }));
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: x + ${dx / 2}, clientY: y }));
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: x + ${dx}, clientY: y }));
    window.dispatchEvent(new MouseEvent('mouseup', { clientX: x + ${dx}, clientY: y }));
  })()`);
  const fresh = async () => { await p().evaluate(`sessionStorage.clear(); window.__prefs = {};`); await cm.openForm(); };

  it("Column Manager: title, search, required column locked and first, footer buttons", async () => {
    await fresh();
    assert.deepEqual(await headers(), cm.defaultHeaders);
    await openManager();
    assert.match(await p().evaluate(`${dialog}.querySelector('h2').textContent`), /^Column Manager$/);
    const labels = await rowLabels();
    assert.equal(labels[0], cm.required, "required column first");
    assert.equal(await p().evaluate(`${dialog}.querySelector('[aria-label=${JSON.stringify(`${cm.required} is a required column and cannot be hidden`)}]').disabled`), true);
    assert.deepEqual(await p().evaluate(`[...${dialog}.querySelectorAll('button')].map((b) => b.textContent.trim()).filter((t) => ['Cancel', 'Reset Default', 'Save for This Session', 'Save Permanently'].includes(t))`),
      ["Cancel", "Reset Default", "Save for This Session", "Save Permanently"]);
    await p().click(`${dialog}.querySelector('input[aria-label="Search columns"]')`);
    await p().type(cm.show[0].slice(0, 6));
    await p().waitFor(`[...${dialog}.querySelectorAll('[role=checkbox]')].length <= 4`, { label: "filtered" });
    assert.ok((await rowLabels()).some((l) => l === cm.show[0]), "search finds the column");
    await p().click(btn("Cancel"));
    await closed();
    assert.deepEqual(await headers(), cm.defaultHeaders, "Cancel changes nothing");
  });

  it("Column Manager: show a column, move with Up / Down, Save for This Session applies to the grid and survives reopening", async () => {
    await fresh();
    await openManager();
    await p().click(`${dialog}.querySelector('[aria-label=${JSON.stringify(`Show ${cm.show[0]} column`)}]')`);
    await p().click(`${dialog}.querySelector('[aria-label=${JSON.stringify(`Move ${cm.move} up`)}]')`);
    await p().click(btn("Save for This Session"));
    await closed();
    let h = await headers();
    assert.ok(h.includes(cm.show[0]), "shown column rendered");
    const i = cm.defaultHeaders.indexOf(cm.move);
    assert.equal(h.indexOf(cm.move), i - 1, "moved one place left");
    assert.deepEqual(await p().evaluate(`JSON.parse(sessionStorage.getItem(${JSON.stringify(`${cm.storageKey}-hidden-columns`)}))`).then((x) => x.includes(cm.show[1])), false);
    assert.equal(await p().evaluate(`Object.keys(window.__prefs || {}).length`), 0, "session save writes nothing permanent");
    await cm.openForm();
    h = await headers();
    assert.ok(h.includes(cm.show[0]) && h.indexOf(cm.move) === i - 1, "restored from the session on reopen");
  });

  it("Excel-style resize: dragging a header boundary changes the width, never sorts / selects; widths persist with Save Permanently; Reset Default restores all", async () => {
    await fresh();
    const key = cm.resizeKey;
    const before = await width(key);
    await resize(key, 60);
    await p().waitFor(`true`);
    const after = await width(key);
    assert.equal(after, before + 60, "wider by the drag distance");
    assert.equal(await p().evaluate(`document.querySelectorAll('[data-testid=${G}] tbody tr td:first-child svg').length`), 0, "no row got selected");
    assert.equal(JSON.parse(await p().evaluate(`sessionStorage.getItem(${JSON.stringify(`${cm.storageKey}-column-widths`)})`))[key], after, "kept for the session at once");
    await openManager();
    await p().click(`${dialog}.querySelector('[aria-label=${JSON.stringify(`Show ${cm.show[0]} column`)}]')`);
    await p().click(btn("Save Permanently"));
    await closed();
    const prefs = await p().evaluate(`window.__prefs`);
    assert.equal(prefs[`${cm.storageKey}ColumnWidths`][key], after, "width saved permanently");
    assert.ok(!prefs[`${cm.storageKey}HiddenColumns`].includes(cm.show[1]), "visibility saved permanently");
    assert.ok(Array.isArray(prefs[`${cm.storageKey}ColumnOrder`]), "order saved permanently");
    // Reopen with no session: everything comes back from the permanent preference.
    await p().evaluate(`sessionStorage.clear()`);
    await cm.openForm();
    await p().waitFor(`[...document.querySelectorAll('[data-testid=${G}] thead th[data-col]')].some((t) => t.textContent.trim() === ${JSON.stringify(cm.show[0])})`, { label: "permanent prefs restored" });
    assert.equal(await width(key), after, "width restored");
    // Reset Default + save: order, visibility and widths back to the defaults.
    await openManager();
    await p().click(btn("Reset Default"));
    await p().click(btn("Save for This Session"));
    await closed();
    assert.deepEqual(await headers(), cm.defaultHeaders);
    assert.equal(await width(key), before, "width reset");
  });
}

/** wl: { page(), openList(), tid, source label (accordion), fields: [labels], storageKey, expectHeaders, firstRowCells(): Promise<string[]>, expectCells } */
export function registerWorklistTests(wl) {
  const p = () => wl.page();
  const btn = (label, scope = "#screen") => `[...document.querySelectorAll('${scope} button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
  const dialog = `document.querySelector('[role=dialog]')`;
  const worklistSelect = `document.querySelector('[data-testid=${wl.tid}-worklist] button[role=combobox]')`;
  const listHeaders = () => p().evaluate(`[...document.querySelectorAll('[data-testid=${wl.tid}-list] thead th[data-col]')].map((th) => th.textContent.trim())`);
  const selectOption = async (label) => {
    await p().click(worklistSelect);
    await p().waitFor(`[...document.querySelectorAll('[role=option]')].some((o) => o.textContent.trim() === ${JSON.stringify(label)})`, { label: `option ${label}` });
    await p().click(`[...document.querySelectorAll('[role=option]')].find((o) => o.textContent.trim() === ${JSON.stringify(label)})`);
    await p().sleep(150);
  };

  it("Customize Worklist: Design a worklist, save it per user, apply it to the list, restore it on reopen, Standard brings the legacy columns back", async () => {
    await p().evaluate(`window.__prefs = {}`);
    await wl.openList();
    assert.equal(await p().evaluate(`${worklistSelect}?.textContent.trim()`), "Standard");
    const standard = await listHeaders();
    await p().click(btn("Design"));
    await p().waitFor(`!!${dialog} && ${dialog}.textContent.includes(${JSON.stringify(wl.sourceLabel)}) && !/Loading fields/.test(${dialog}.textContent)`, { label: "design dialog with this list's fields" });
    assert.deepEqual((await p().evaluate(`window.__calls`)).filter((c) => c[0] === "worklistFields"), [["worklistFields", wl.primary]], "only this list's field source is requested");
    await p().click(btn("Add List", "[role=dialog]"));
    await p().click(`document.querySelector('[role=dialog] input[placeholder="Worklist name"]')`);
    await p().type("My view");
    await p().click(`[...document.querySelectorAll('[role=dialog] button[aria-expanded]')].find((b) => b.textContent.trim().startsWith(${JSON.stringify(wl.sourceLabel)}))`);
    await p().sleep(200);
    for (const label of wl.fields) {
      await p().click(`[...document.querySelectorAll('[role=dialog] [role=checkbox]')].find((cb) => cb.parentElement.textContent.trim() === ${JSON.stringify(label)})`);
      await p().sleep(40);
    }
    await p().click(btn("OK", "[role=dialog]"));
    await p().waitFor(`!${dialog}`, { label: "designer closed" });
    await p().sleep(150);
    const saved = await p().evaluate(`window.__prefs[${JSON.stringify(wl.storageKey)}]`);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].name, "My view");
    await selectOption("My view");
    assert.deepEqual(await listHeaders(), wl.expectHeaders);
    assert.deepEqual(await wl.firstRowCells(), wl.expectCells);
    // Reopen: the saved worklist is offered again; Standard restores the legacy columns.
    await wl.openList();
    await selectOption("My view");
    assert.deepEqual(await listHeaders(), wl.expectHeaders);
    await selectOption("Standard");
    assert.deepEqual(await listHeaders(), standard);
  });
}
