// Resource Cards — the list (/plm/general-definitions/resource-cards) and the card form (…/resource-cards/card)
// are separate workspace tabs. The card announces every successful save / delete so an open list reloads.

export const RESOURCE_CARDS_LIST_PATH = "/plm/general-definitions/resource-cards";
export const RESOURCE_CARD_PATH = "/plm/general-definitions/resource-cards/card";
export const RESOURCE_CARDS_CHANGED_EVENT = "nexuscore:resource-cards-changed";

/** A saved card's tab (one per resource) or, with no id, a blank new card. */
export const resourceCardHref = (id?: number | null) => (id ? `${RESOURCE_CARD_PATH}?id=${id}&mode=edit` : `${RESOURCE_CARD_PATH}?mode=create`);

export function notifyResourceCardsChanged() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(RESOURCE_CARDS_CHANGED_EVENT));
}

/** Resource Type codes (MA_Resource.ResourceType) — confirmed by the user 2026-12-01. */
export const RESOURCE_TYPES = [
  { value: 1, label: "Employee" },
  { value: 2, label: "Vehicle" },
  { value: 3, label: "Machine" },
] as const;

/** Work Days bitmask (MA_Resource.WorkDays): Mon 1 … Sun 64 — confirmed by the user 2026-12-01. */
export const WEEKDAYS = [
  { key: "mon", label: "Monday" }, { key: "tue", label: "Tuesday" }, { key: "wed", label: "Wednesday" }, { key: "thu", label: "Thursday" },
  { key: "fri", label: "Friday" }, { key: "sat", label: "Saturday" }, { key: "sun", label: "Sunday" },
] as const;
