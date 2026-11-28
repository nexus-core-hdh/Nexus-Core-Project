import type { NavGroup, NavItem } from "./nav-main";

// Screens listed under Administration even when the database still files their MenuItem row under
// another module. General Settings (Approval Configuration) was seeded under "Legacy ERP"; it is a
// system setting, so it is listed once, under Administration.
//
// Only the menu position changes. The MenuItem row, the href (route, saved tabs, direct links), the
// permissions checked against that href, and the Approval Configuration screen list (which already
// excludes General Settings) are untouched. Matching is by href, and it is a no-op once the row
// itself sits in the Administration group.
export const ADMINISTRATION_SCREENS = ["/legacy-erp/general-settings"];

function takeScreens(items: NavItem[], hrefs: Set<string>, taken: NavItem[]): NavItem[] {
  return items.flatMap((item) => {
    if (hrefs.has(item.href)) {
      taken.push(item);
      return [];
    }
    return item.items ? [{ ...item, items: takeScreens(item.items, hrefs, taken) }] : [item];
  });
}

/** Removes ADMINISTRATION_SCREENS from every other module and lists each once under Administration. */
export function moveToAdministration(groups: NavGroup[]): NavGroup[] {
  const hrefs = new Set(ADMINISTRATION_SCREENS);
  const taken: NavItem[] = [];
  const rest = groups.map((g) => (g.title === "Administration" ? g : { ...g, items: takeScreens(g.items, hrefs, taken) }));
  const admin = rest.find((g) => g.title === "Administration");
  const present = new Set(admin?.items.map((i) => i.href) ?? []);
  const moved = taken.filter((item) => !present.has(item.href) && (present.add(item.href), true));
  if (moved.length === 0) return rest;
  return admin
    ? rest.map((g) => (g.title === "Administration" ? { ...g, items: [...g.items, ...moved] } : g))
    : [...rest, { title: "Administration", items: moved }];
}
