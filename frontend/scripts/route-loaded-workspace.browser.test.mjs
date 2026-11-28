// Route-loaded workspace screens (lib/workspace/route-screens.tsx; generated template.tsx per screen):
// a screen is compiled/loaded through ITS OWN route when first opened, registers with the Workspace
// stack, and from then on behaves like every other kept-mounted tab. Exercises the REAL ContentContainer,
// tab stack, workspace store and navigation helpers (fixtures/route-loaded-workspace.harness.tsx) with a
// stand-in for Next's router: router.replace is recorded; window.__commit(href) plays Next committing it.
// Run: node --test scripts/route-loaded-workspace.browser.test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const browser = findBrowser();

const STUBS = {
  // Next's router, reduced to what the workspace uses. The URL (path + query) moves with
  // history.replaceState like the real router; the ROUTE TREE (what Next renders) moves only on commit.
  "@/lib/app-navigation": `
    const React = require("react");
    const nav = window.__navState = { path: "/default", query: "", tree: "/default", v: 0 };
    const subs = new Set();
    const emit = () => { nav.v++; subs.forEach((f) => f()); };
    const useNav = () => { React.useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => nav.v); return nav; };
    window.__useNav = useNav;
    // (The harness page is a file:// document, so the real replaceState can't take app paths: the URL lives here.)
    history.replaceState = (s, t, url) => { const [p, q = ""] = String(url).split("?"); nav.path = p; nav.query = q; emit(); };
    Object.defineProperty(window, "__appLocation", { get: () => ({ pathname: nav.path, search: nav.query ? "?" + nav.query : "" }) });
    window.__commit = (href) => { const [p, q = ""] = href.split("?"); nav.path = p; nav.query = q; nav.tree = p; emit(); };
    window.__calls = [];
    const router = { replace: (href) => window.__calls.push(["replace", href]), push: (href) => window.__calls.push(["push", href]), refresh: () => window.__calls.push(["refresh"]), prefetch() {}, back() {}, forward() {} };
    exports.useRouter = () => router;
    exports.usePathname = () => useNav().path;
    // Stable per query string, like Next's (a new object every render would re-run URL->tab syncs).
    const paramsCache = new Map();
    exports.useSearchParams = () => { const q = useNav().query; if (!paramsCache.has(q)) paramsCache.set(q, new URLSearchParams(q)); return paramsCache.get(q); };
    exports.useParams = () => ({});
    exports.useSelectedLayoutSegments = () => useNav().tree.split("/").filter(Boolean);
    exports.useCompanySlug = () => "acme";`,
  "./registry.generated": `
    const React = require("react");
    exports.GENERATED_WORKSPACE_MODULES = [
      { path: "/a", Component: (p) => React.createElement(window.__ClassicA, p) }, // a classic registry screen
      { path: "/p", routeLoaded: true },
      { path: "/q", routeLoaded: true },
      { path: "/broken", routeLoaded: true },
    ];
    exports.GENERATED_RECORD_ROUTES = ["/p/record/[id]"];`,
  "@/lib/api": `exports.settingsApi = { getCurrentSettings: async () => (window.__saved || { tablePreferences: {} }), updateCurrentSettings: async () => ({}) };`,
  "@/lib/company-path": `exports.toBrowserPath = (h) => h; exports.currentAppPath = () => window.__navState.path;`,
  "@/hooks/use-record-tab-sync": `exports.useRecordTabSync = () => {};`,
};

describe("route-loaded workspace screens: on-demand route loading, kept-mounted tabs", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  let lp;
  const mount = async (saved) => {
    if (lp) await lp.close();
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "route-loaded-workspace.harness.tsx"), { stubs: STUBS });
    lp = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>window.__saved = ${JSON.stringify(saved ?? null)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await lp.waitFor(`!!window.__api && (window.__mounts.dashboard || 0) >= 1`, { label: "dashboard mounted" });
  };
  const ev = (expr) => lp.evaluate(expr);
  const open = (href) => ev(`window.__api.navigateOrOpenTab(window.__api.router || { replace: (h) => window.__calls.push(["replace", h]), push: (h) => window.__calls.push(["push", h]) }, ${JSON.stringify(href)})`);
  const replaces = () => ev(`window.__calls.filter((c) => c[0] === "replace").map((c) => c[1])`);
  const visible = (name) => ev(`(() => { const el = document.querySelector('[data-testid="screen-${name}"]'); return !!el && !el.closest('[hidden]') && !el.closest('.hidden'); })()`);
  const count = (name) => ev(`document.querySelectorAll('[data-testid="screen-${name}"]').length`);
  after(async () => { if (lp) await lp.close(); });

  it("opening a route-loaded screen requests ITS route once, then mounts it once in the stack (never in the hidden slot)", async () => {
    await mount();
    await open("/p");
    assert.deepEqual(await replaces(), ["/p"], "one real navigation to the screen's own route");
    assert.equal(await ev(`window.__api.isRouteScreenRegistered("/p")`), false, "nothing registered before Next renders the route");
    assert.equal(await ev(`window.__mounts.p || 0`), 0);
    await ev(`window.__commit("/p")`); // Next renders the route: its template registers the page
    await lp.waitFor(`(window.__mounts.p || 0) === 1`, { label: "p mounted" });
    assert.equal(await count("p"), 1, "mounted exactly once — the hidden slot renders nothing for it");
    assert.equal(await visible("p"), true);
    assert.equal(await ev(`document.querySelector('[data-route-screen-slot="/p"]').innerHTML`), "", "the slot holds no page");
    assert.equal(await ev(`window.__mounts.dashboard`), 1, "the dashboard was unmounted, not hidden-mounted");
  });

  it("unsaved state survives switching tabs; switching needs no navigation; nothing registers or mounts twice", async () => {
    await ev(`(() => { const i = document.querySelector('[aria-label="p input"]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(i, "unsaved draft"); i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await open("/a"); // a classic screen
    await lp.waitFor(`(window.__mounts.a || 0) === 1`, { label: "a mounted" });
    assert.equal(await visible("a"), true);
    assert.equal(await visible("p"), false);
    await open("/p"); // back: already registered → no navigation
    await lp.waitFor(`(() => { const el = document.querySelector('[data-testid="screen-p"]'); return el && !el.closest('.hidden'); })()`, { label: "p visible" });
    assert.deepEqual(await replaces(), ["/p"], "no further navigation");
    assert.equal(await ev(`document.querySelector('[aria-label="p input"]').value`), "unsaved draft");
    // The route re-renders (e.g. Next re-commits the same route): registration stays a no-op.
    await ev(`window.__commit("/p")`);
    await ev(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    assert.equal(await ev(`window.__mounts.p`), 1, "never remounted");
    assert.equal(await count("p"), 1);
  });

  it("a stale route tree is never mounted invisibly: tree = Dashboard while the URL shows a registered screen", async () => {
    await ev(`window.__commit("/default")`); // Next back on the Dashboard route (e.g. all tabs closed)
    await lp.waitFor(`(window.__mounts.dashboard || 0) === 2`, { label: "dashboard shown again" });
    await open("/p"); // registered: history.replaceState only — Next's tree stays the Dashboard
    await lp.waitFor(`(() => { const el = document.querySelector('[data-testid="screen-p"]'); return el && !el.closest('.hidden'); })()`, { label: "p visible" });
    assert.equal(await count("dashboard"), 0, "the Dashboard's tree is discarded, not hidden-mounted");
    assert.equal(await ev(`window.__mounts.dashboard`), 2);
    assert.deepEqual(await replaces(), ["/p"]);
  });

  it("a record route nested under a route-loaded screen renders its own page (the template passes it through)", async () => {
    await ev(`window.__commit("/p/record/5")`);
    await lp.waitFor(`!!document.querySelector('[data-testid=record-page]')`, { label: "record page" });
    assert.equal(await ev(`!!document.querySelector('[data-testid=record-page]').closest('[hidden]')`), false, "rendered visibly by Next, not in the hidden slot");
    assert.equal(await ev(`document.querySelectorAll('[data-route-screen-slot]').length`), 0, "no hidden slot on a record route");
  });

  it("close and reopen: a fresh instance (as for every tab), with no navigation once registered", async () => {
    await ev(`window.__commit("/p")`);
    await lp.waitFor(`!!document.querySelector('[data-testid="screen-p"]')`, { label: "p shown" });
    const mountsBefore = await ev(`window.__mounts.p`);
    // As the tab bar closes a tab: drop it, then move the URL to the tab now active.
    await ev(`(() => { const s = window.__api.store.getState(); s.closeTab("/p"); const next = window.__api.store.getState().tabs.find((t) => t.key === window.__api.store.getState().activeKey); window.history.replaceState(null, "", next ? next.href : "/default"); })()`);
    await lp.waitFor(`document.querySelectorAll('[data-testid="screen-p"]').length === 0`, { label: "p closed" });
    await open("/p");
    await lp.waitFor(`(window.__mounts.p || 0) === ${mountsBefore + 1}`, { label: "p reopened" });
    assert.equal(await ev(`document.querySelector('[aria-label="p input"]').value`), "", "closing discards a tab's state, as before");
    assert.deepEqual(await replaces(), ["/p"], "still only the first navigation");
  });

  it("no navigation loops: opening the same unregistered screen repeatedly requests its route once; the URL on it shows a loading state", async () => {
    await open("/q");
    await open("/a");
    await open("/q");
    await open("/q");
    assert.deepEqual((await replaces()).filter((h) => h === "/q"), ["/q"]);
    // The URL moves onto the screen before its route commits (e.g. Back/Forward): loading, no extra request.
    await ev(`window.history.replaceState(null, "", "/q")`);
    await lp.waitFor(`!!document.querySelector('[data-testid=route-screen-loading]')`, { label: "loading state" });
    assert.deepEqual((await replaces()).filter((h) => h === "/q"), ["/q"], "the loading tab did not request again");
    await ev(`window.__commit("/q")`);
    await lp.waitFor(`(window.__mounts.q || 0) === 1`, { label: "q mounted" });
    assert.equal(await ev(`!!document.querySelector('[data-testid=route-screen-loading]')`), false);
  });

  it("a screen whose route fails shows a recoverable error; Retry requests the route again and recovers", async () => {
    await open("/broken");
    await ev(`window.__commit("/broken")`); // the route throws while rendering
    await lp.waitFor(`!!document.querySelector('[data-testid=route-screen-problem]')`, { label: "error state" });
    assert.match(await ev(`document.querySelector('[data-testid=route-screen-problem]').textContent`), /could not be loaded.*Module failed to compile/s);
    await ev(`window.__brokenFails = false`);
    await lp.click(`document.querySelector('[data-testid=route-screen-retry]')`);
    assert.deepEqual((await replaces()).filter((h) => h === "/broken"), ["/broken", "/broken"], "Retry made one more navigation");
    await ev(`window.__commit("/broken")`);
    await lp.waitFor(`(window.__mounts.broken || 0) === 1`, { label: "recovered" });
    assert.equal(await ev(`!!document.querySelector('[data-testid=route-screen-problem]')`), false);
  });

  it("tabs restored at login stay unloaded (no request, nothing mounted) until opened", async () => {
    await mount({ tablePreferences: { workspace: { tabs: [{ key: "/q", href: "/q" }, { key: "/a", href: "/a" }], activeKey: "/a" }, myMenu: [] } });
    await lp.waitFor(`window.__api.store.getState().tabs.length === 2`, { label: "tabs restored" });
    await ev(`window.history.replaceState(null, "", "/a")`); // the URL of the active (classic) tab
    await lp.waitFor(`(window.__mounts.a || 0) === 1`, { label: "a mounted" });
    assert.deepEqual(await replaces(), [], "the inactive route-loaded tab requested nothing");
    assert.equal(await ev(`window.__mounts.q || 0`), 0);
    await open("/q");
    assert.deepEqual(await replaces(), ["/q"], "requested when opened");
  });
});
