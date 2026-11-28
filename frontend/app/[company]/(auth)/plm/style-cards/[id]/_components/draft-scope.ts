import type { DraftScope } from "@/lib/drafts/record-drafts";

export const STYLE_CARD_ENTITY = "style-card";

/** The Workspace tab of a Style Card record (a record route's tab key is its slug-free pathname). */
export const styleCardTabKey = (styleCardId: string) => `/plm/style-cards/${styleCardId}`;

/**
 * Unsaved-draft scope for one section of a saved Style Card (lib/drafts/record-drafts.ts). Null — no
 * drafts — when the shared tab component is running for another screen (Sample Card, Work Order) or
 * the card is not saved yet.
 */
export function styleCardDraftScope(styleCardId: string | undefined, section: string, enabled = true): DraftScope | null {
  return enabled && styleCardId ? { entity: STYLE_CARD_ENTITY, recordId: styleCardId, section, tabKey: styleCardTabKey(styleCardId) } : null;
}
