// A Requirements-screen row's saved MA_Requirement record (fabric-yarn-requirements page).
//
// getSavedRequirements gives every row a unique `id` for the grid: a saved record's first live line
// carries the bare RecId, further lines sharing that record `<RecId>::<line id>`. `savedRecordId` is
// the record itself. Anything that writes to MA_Requirement (Delete) must use this, never `id`.

export function savedRecordIdOf(row: { id: string | number; savedRecordId?: number | null }): number | null {
  if (row.savedRecordId != null) return Number(row.savedRecordId);
  const n = Number(String(row.id).split("::")[0]);
  return Number.isInteger(n) && n > 0 ? n : null;
}
