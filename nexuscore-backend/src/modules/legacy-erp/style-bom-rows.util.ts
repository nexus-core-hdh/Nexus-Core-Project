// Which saved Style Card BOM lines (StyleBomLine, in sortOrder) form ONE BOM row.
//
// The Style Card BOM grid saves a row with several Material Colors as the row itself followed by one
// clone per extra colour — every field the same except id and colorCardId. A line therefore belongs
// to the row before it only when it is exactly such a clone: next in order, same content, and a
// colour that row does not have yet. Anything else — including a different Fabric line that shares
// the same Variant-1 (e.g. two lines both "F1") — is its own row, i.e. its own consumption.
//
// Mirrors frontend/lib/plm/style-bom-rows.ts groupStyleBomRows (the BOM grid's reload uses that
// one); keep the two rules identical.

const NOT_CONTENT = new Set([
  'id', 'colorCardId', 'colorCard', 'sortOrder', 'styleCardId', 'sampleCardId', 'createdAt', 'updatedAt',
]);

const contentOf = (line: Record<string, any>) =>
  JSON.stringify(Object.keys(line).filter((k) => !NOT_CONTENT.has(k)).sort().map((k) => [k, normalize(line[k])]));

// Prisma returns Decimal objects for the numeric columns — compare their values, not the objects.
function normalize(v: any) {
  if (v == null) return null;
  if (typeof v === 'object' && typeof v.toString === 'function' && !(v instanceof Date) && !Array.isArray(v)) return v.toString();
  return v;
}

/** For each line (same order as given), the index of the BOM row it belongs to. */
export function styleBomRowIndexes(lines: readonly Record<string, any>[]): number[] {
  const out: number[] = [];
  let row = -1;
  let rowLines: Record<string, any>[] = [];
  for (const line of lines) {
    const isColourClone = rowLines.length > 0 && !!line.colorCardId
      && !rowLines.some((x) => x.colorCardId === line.colorCardId)
      && contentOf(rowLines[0]) === contentOf(line);
    if (isColourClone) rowLines.push(line);
    else { row += 1; rowLines = [line]; }
    out.push(row);
  }
  return out;
}

// Production Color mapping is never derived here. A Style Card BOM line has no Production Color of
// its own; a Material Color applies to a Work Order Production Color only when a user maps it
// explicitly (MA_RecipeItem.Variant2 — C/S Details, the Work Order BOM tab, or the confirmed "Map
// matching colours" action). The former position-based assignment (Nth colour → Nth Production
// Color, wrapping) was removed with the explicit-mapping rule — see
// fabric-yarn-requirements.service.ts resolveApplicableQuantityScopes.
