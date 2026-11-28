// Screen search (header "Search screens…" palette + sidebar Module Launcher) — both read the same
// index: lib/store/screen-index-store.ts, built from GET /menu-items (the MenuItem table) by
// lib/search/screen-index.ts. Uses the real flattenMenuTree, the real store and cmdk's own filter.
//   Run: npm run test:screen-search
import assert from "node:assert/strict";
import { register } from "node:module";
import { beforeEach, describe, it } from "node:test";

register("./workspace-test-loader.mjs", import.meta.url);

const { defaultFilter } = await import("cmdk");
const { flattenMenuTree, searchKeywordsFor } = await import("@/lib/search/screen-index");
const { useScreenIndexStore } = await import("@/lib/store/screen-index-store");

const PACKING_HREF = "/legacy-erp/packing-lists-list";
// Shape (and these rows) of the live GET /menu-items response's "Legacy ERP" group.
const legacyGroup = (withPackingList) => ({
  title: "Legacy ERP",
  items: [
    { title: "Work Order", href: "/legacy-erp/work-orders-list" },
    { title: "1 - Purchase Order", href: "/legacy-erp/purchase-orders-list" },
    { title: "Inventory Receipts", href: "#", items: [{ title: "2 - Purchase Receipt", href: "/legacy-erp/inventory-receipts-list?receiptType=2" }] },
    { title: "Order Manufacturing Entry", href: "/legacy-erp/order-manufacturing-entry" },
    ...(withPackingList ? [{ title: "Packing List", href: PACKING_HREF, icon: "Package" }] : []),
  ],
});

// Exactly what global-screen-search.tsx passes to cmdk: value = title, keywords = module + synonyms.
const matches = (entries, term) => entries.filter((e) => defaultFilter(e.title, term, [e.moduleTitle, ...(e.keywords ?? [])]) > 0);

describe("Packing List in the screen search index", () => {
  const entries = flattenMenuTree([legacyGroup(true)]);

  for (const term of ["packing", "packing list", "packaging", "Packing", "PACKAGING"]) {
    it(`"${term}" finds Packing List, opening the list screen`, () => {
      const hits = matches(entries, term);
      assert.deepEqual(hits.map((h) => [h.title, h.href, h.moduleTitle]), [["Packing List", PACKING_HREF, "Legacy ERP"]]);
    });
  }

  it("is listed once (no duplicate entry, route or module)", () => {
    assert.equal(entries.filter((e) => e.href === PACKING_HREF).length, 1);
    assert.equal(entries.filter((e) => e.title === "Packing List").length, 1);
  });

  it('"packaging" only matches through the synonym list (the title alone does not contain it)', () => {
    assert.equal(defaultFilter("Packing List", "packaging", []), 0);
    assert.deepEqual(searchKeywordsFor(PACKING_HREF), ["packing", "packing list", "packaging"]);
  });

  it("other screens keep matching by their own titles, and gain no synonyms", () => {
    assert.deepEqual(matches(entries, "work order").map((h) => h.title), ["Work Order"]);
    assert.deepEqual(matches(entries, "purchase receipt").map((h) => h.title), ["2 - Purchase Receipt"]);
    assert.deepEqual(entries.find((e) => e.title === "Work Order").keywords, []);
  });
});

describe("Cutting Card in the screen search index", () => {
  const CUTTING_HREF = "/legacy-erp/cutting-card";
  // The Cutting Card menu row (scripts/seed-cutting-card-menu-item.ts) beside the existing production screens.
  const entries = flattenMenuTree([{ ...legacyGroup(true), items: [...legacyGroup(true).items, { title: "Cutting Card", href: CUTTING_HREF, icon: "Scissors" }] }]);

  for (const term of ["cutting", "Cutting Card", "cutting entry", "cut"]) {
    it(`"${term}" finds Cutting Card, opening the Cutting Card screen`, () => {
      assert.deepEqual(matches(entries, term).filter((h) => h.href === CUTTING_HREF).map((h) => [h.title, h.moduleTitle]), [["Cutting Card", "Legacy ERP"]]);
    });
  }

  it("is listed once, under its own route — never the Cutting Entry route (that needs a Work Order + Color)", () => {
    assert.equal(entries.filter((e) => e.href === CUTTING_HREF).length, 1);
    assert.equal(entries.filter((e) => e.href.startsWith("/legacy-erp/cutting-card/entry")).length, 0);
  });

  it("the other production screens are unchanged", () => {
    assert.deepEqual(matches(entries, "work order").map((h) => h.title), ["Work Order"]);
    assert.deepEqual(matches(entries, "order manufacturing").map((h) => h.title), ["Order Manufacturing Entry"]);
    assert.deepEqual(matches(entries, "packing").map((h) => h.href), [PACKING_HREF]);
  });
});

describe("screen index freshness", () => {
  beforeEach(() => {
    useScreenIndexStore.setState({ entries: [], groups: [], loading: false, hasLoaded: false, rawEntries: [], rawGroups: [], rawLoading: false, rawLoaded: false });
    globalThis.__menuItemsCalls = 0;
  });

  for (const role of ["admin", "user"]) {
    it(`a screen added to the menu after the first load becomes searchable on refresh (${role})`, async () => {
      globalThis.__currentUser = { role, companyId: 1, branchId: null };
      globalThis.__menuItems = [legacyGroup(false)];
      const store = useScreenIndexStore.getState();
      await store.load();
      assert.equal(matches(useScreenIndexStore.getState().entries, "packing").length, 0);

      globalThis.__menuItems = [legacyGroup(true)]; // e.g. the Packing List menu row was added
      await store.load(); // ensureLoaded(): still the cached index
      assert.equal(matches(useScreenIndexStore.getState().entries, "packing").length, 0);

      useScreenIndexStore.getState().invalidate(); // refresh() = invalidate + load
      await useScreenIndexStore.getState().load();
      assert.equal(globalThis.__menuItemsCalls, 2, "the menu was actually re-fetched");
      assert.deepEqual(matches(useScreenIndexStore.getState().entries, "packing").map((h) => h.href), [PACKING_HREF]);
      assert.ok(useScreenIndexStore.getState().groups.find((g) => g.title === "Legacy ERP").items.some((i) => i.href === PACKING_HREF), "Module Launcher tree too");
    });
  }
});

// General Settings (Approval Configuration) moved from Legacy ERP to Administration. Its MenuItem row
// still says group "Legacy ERP" in existing databases (only the seeds changed); the shared menu merge
// (components/layout/sidebar/administration-screens.ts, run by the sidebar AND this store) moves it.
describe("General Settings is listed under Administration, not Legacy ERP", () => {
  const GS = "/legacy-erp/general-settings";
  const generalSettings = { title: "General Settings", href: GS, icon: "Settings" };
  const adminGroup = { title: "Administration", items: [{ title: "Log Tracking", href: "/administration/log-tracking" }, { title: "User Defined Fields", href: "/administration/user-defined-fields" }] };
  const launcher = (groups, module, term) => matches(flattenMenuTree(groups.filter((g) => g.title === module)), term);

  const loadWith = async (menu, role = "admin") => {
    useScreenIndexStore.setState({ entries: [], groups: [], loading: false, hasLoaded: false, rawEntries: [], rawGroups: [], rawLoading: false, rawLoaded: false });
    globalThis.__currentUser = { role, companyId: 1, branchId: null };
    globalThis.__menuItems = menu;
    await useScreenIndexStore.getState().load();
    return useScreenIndexStore.getState();
  };

  for (const role of ["admin", "user"]) {
    it(`today's database (row in Legacy ERP): "genera" finds it in Administration only, same route (${role})`, async () => {
      const legacy = legacyGroup(true);
      const { entries, groups } = await loadWith([{ ...legacy, items: [...legacy.items, generalSettings] }, adminGroup], role);
      assert.equal(launcher(groups, "Legacy ERP", "genera").some((h) => h.title === "General Settings"), false, "gone from the Legacy ERP launcher");
      assert.deepEqual(launcher(groups, "Administration", "genera").map((h) => [h.title, h.href, h.moduleTitle]), [["General Settings", GS, "Administration"]]);
      assert.deepEqual(matches(entries, "general settings").map((h) => [h.href, h.moduleTitle]), [[GS, "Administration"]], "global search: once");
      assert.deepEqual(groups.find((g) => g.title === "Administration").items.map((i) => i.title), ["Log Tracking", "User Defined Fields", "General Settings"]);
      assert.deepEqual(matches(entries, "packing").map((h) => [h.href, h.moduleTitle]), [[PACKING_HREF, "Legacy ERP"]], "other Legacy ERP screens stay");
    });
  }

  it("fresh install (seeded straight into Administration): unchanged, still once", async () => {
    const { entries, groups } = await loadWith([legacyGroup(true), { ...adminGroup, items: [...adminGroup.items, generalSettings] }]);
    assert.equal(entries.filter((e) => e.href === GS).length, 1);
    assert.deepEqual(groups.find((g) => g.title === "Administration").items.map((i) => i.title), ["Log Tracking", "User Defined Fields", "General Settings"]);
  });

  it("no Administration group in the response: one is created for it", async () => {
    const legacy = legacyGroup(false);
    const { groups } = await loadWith([{ ...legacy, items: [generalSettings, ...legacy.items] }]);
    assert.deepEqual(groups.map((g) => g.title), ["Legacy ERP", "Administration"]);
    assert.deepEqual(groups[1].items.map((i) => i.href), [GS]);
    assert.equal(groups[0].items.some((i) => i.href === GS), false);
  });

  it("Screen Parameters (a different screen under the same route prefix) is not moved", async () => {
    const legacy = legacyGroup(false);
    const { groups } = await loadWith([{ ...legacy, items: [...legacy.items, { title: "Screen Parameters", href: `${GS}/screen-parameters` }] }, adminGroup]);
    assert.ok(groups.find((g) => g.title === "Legacy ERP").items.some((i) => i.href === `${GS}/screen-parameters`));
  });
});
