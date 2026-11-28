// PLM Templates — the list (/plm/templates) and the template form (/plm/templates/editor) are separate
// workspace tabs that stay mounted side by side. The form announces every successful Save / Duplicate /
// Delete with this window event so an open list reloads from the server and shows the change at once.

export const PLM_TEMPLATES_LIST_PATH = "/plm/templates";
export const PLM_TEMPLATE_EDITOR_PATH = "/plm/templates/editor";
export const PLM_TEMPLATES_CHANGED_EVENT = "nexuscore:plm-templates-changed";

/** The form tab for a saved template (one tab per template id) or, with no id, a clean new template. */
export const templateEditorHref = (id?: string) =>
  id ? `${PLM_TEMPLATE_EDITOR_PATH}?id=${encodeURIComponent(id)}&mode=edit` : `${PLM_TEMPLATE_EDITOR_PATH}?mode=create`;

export function notifyTemplatesChanged() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(PLM_TEMPLATES_CHANGED_EVENT));
}
