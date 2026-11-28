// PLM Templates → Detail → PROCESS options: the PLM process master (ProcessCard, plmApi.processCards.list —
// every card, no page limit; the same master Activity Type Cards and Route Cards use). Offered: every
// ACTIVE process, plus any inactive one a saved line already uses (so that line still shows its value
// and can keep it). Label "<code>-<name>", the form this grid already used for the Activity's process.
export interface ProcessCardOption { id: string; code: string | null; name: string | null; isActive?: boolean | null }

export const processLabel = (p: { code?: string | null; name?: string | null } | null | undefined) =>
  p ? [p.code, p.name].filter((v) => v != null && String(v).trim() !== "").join("-") : "";

export function processOptions(cards: ProcessCardOption[], selectedIds: Iterable<string>): (ProcessCardOption & { label: string; inactive: boolean })[] {
  const selected = new Set([...selectedIds].filter(Boolean));
  return cards
    .filter((p) => p && p.id && (p.isActive !== false || selected.has(p.id)))
    .map((p) => ({ ...p, inactive: p.isActive === false, label: processLabel(p) || p.id }))
    .sort((a, b) => String(a.code ?? "").localeCompare(String(b.code ?? ""), undefined, { numeric: true }) || a.label.localeCompare(b.label));
}
