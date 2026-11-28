// Which saved Style/Sample Card BOM lines form ONE BOM row.
//
// The BOM grid saves a row with several Material Colors as the row itself followed by one clone per
// extra colour — every field the same except id and colorCardId (bom-tab.tsx expandMultiColorRows).
// Reading them back, a line belongs to the row before it only when it is exactly such a clone: next
// in sortOrder, same content, and a colour that row does not have yet. Anything else — including a
// different Fabric line that shares the same Variant-1 (e.g. two lines both "F1") — is its own row.
//
// Mirrored on the server by nexuscore-backend/src/modules/legacy-erp/style-bom-rows.util.ts; the two
// must keep the same rule.

const NOT_CONTENT = new Set([
  "id", "colorCardId", "colorCard", "sortOrder", "styleCardId", "sampleCardId", "createdAt", "updatedAt",
]);

const contentOf = (line: Record<string, any>) =>
  JSON.stringify(Object.keys(line).filter((k) => !NOT_CONTENT.has(k)).sort().map((k) => [k, line[k] ?? null]));

/** `lines` (in saved order) grouped into BOM rows; each group's first line is the row itself. */
export function groupStyleBomRows<T extends Record<string, any>>(lines: readonly T[]): T[][] {
  const rows: T[][] = [];
  for (const line of lines) {
    const row = rows[rows.length - 1];
    const isColourClone = !!row && !!line.colorCardId
      && !row.some((x) => x.colorCardId === line.colorCardId)
      && contentOf(row[0]) === contentOf(line);
    if (isColourClone) row.push(line);
    else rows.push([line]);
  }
  return rows;
}

const num = (v: any): number => (v === null || v === undefined || v === "" ? 0 : Number(v));

/** Work Order C/S Details, when the Work Order has no BOM of its own for a line type: the linked
 *  Style Card's lines (`styleLines`, in sortOrder) as Work-Order-shaped material lines — exactly one
 *  per Style line, in the same order (the same lines, in the same order, as the server's Transfer
 *  preview for that type). A Style line has no Production Color, so every line is unmapped (blank
 *  Variant-2): it shows in no C/S cell until a user maps it explicitly (see production-colour-
 *  mapping.ts). Display only — nothing here is saved. */
export function styleBomFallbackLines(styleLines: readonly Record<string, any>[]): any[] {
  return styleLines.map((l) => ({
    id: l.id, inventoryId: l.fabricInventoryId ?? null, variant1: l.variant || "", variant2: "",
    colorCardId: l.colorCardId || "", quantity: num(l.quantity), unitId: l.unitId ?? null,
    price: num(l.unitPrice), wastage: (Number(l.wastePct) || 0) + (Number(l.dyeWastagePct) || 0) + (Number(l.otherWastagePct) || 0),
    mainFabric: !!l.mainFabric,
  }));
}

/** A material's lines explicitly mapped to one Production Color (a C/S Details cell) — Variant-2
 *  equal to it (case-insensitive, trimmed). Several when the material has more than one BOM row
 *  mapped to that color. An unmapped coloured line and a no-colour common line appear in no cell —
 *  the same rule Requirements charges by (fabric-yarn-requirements.service.ts
 *  resolveApplicableQuantityScopes). */
export function linesForProductionColor<T extends Record<string, any>>(lines: readonly T[], productionColor: string): T[] {
  const key = productionColor.trim().toLowerCase();
  if (!key) return [];
  return lines.filter((r) => String(r.variant2 || "").trim().toLowerCase() === key);
}
