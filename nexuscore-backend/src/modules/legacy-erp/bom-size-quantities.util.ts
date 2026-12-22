import { BadRequestException } from '@nestjs/common';

// BOM "Select Size" (user-confirmed 2026-12-23, Trim; extended to Fabric and Ornament the same day):
// a BOM line can name the sizes it applies to,
// each with its own quantity — [{ size: "3Y", quantity: 0.667 }, ...]. Requirement for such a line
// = Σ (that size's quantity, with the line's Waste %) × that size's Will-Be-Cut on the Work Order.
// No sizes chosen (null / empty) = the rule before this feature: the line's Quantity × every size.
//
// Stored on StyleBomLine/SampleBomLine.sizeQuantities (jsonb) and MA_RecipeItem."SizeQuantities"
// (text holding the same JSON). Sizes are the text labels the Style/Sample Card "Select Sizes" and
// the Work Order's Manufacturing Quantities use ("3Y", "M"), matched case-insensitively, trimmed.

export type SizeQuantity = { size: string; quantity: number };

/** The BOM line types that take "Select Size". Process lines never do. */
export const SIZE_LINE_TYPES = ['fabric', 'trim', 'ornament'] as const;
export const takesSizes = (lineType: unknown) => (SIZE_LINE_TYPES as readonly string[]).includes(String(lineType));

const MAX_SIZES = 200;
const MAX_SIZE_LABEL = 40;
const round4 = (n: number) => Math.round(n * 10000) / 10000;

/**
 * Validates what a client sent. `undefined` stays undefined (field not sent → unchanged by the
 * caller's own rules); null / "" / [] → null (no size selection). Throws a 400 on anything else
 * that is not a clean list. Accepts the JSON text form too (MA_RecipeItem round trip).
 */
export function normalizeSizeQuantities(value: unknown): SizeQuantity[] | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  let list: unknown = value;
  if (typeof value === 'string') {
    try { list = JSON.parse(value); } catch { throw new BadRequestException('Select Size: the size list is not valid.'); }
  }
  if (!Array.isArray(list)) throw new BadRequestException('Select Size: the size list is not valid.');
  if (list.length > MAX_SIZES) throw new BadRequestException(`Select Size: at most ${MAX_SIZES} sizes per line.`);
  const seen = new Set<string>();
  const out: SizeQuantity[] = [];
  for (const entry of list) {
    const size = String((entry as any)?.size ?? '').trim();
    if (!size) throw new BadRequestException('Select Size: every selected size needs a name.');
    if (size.length > MAX_SIZE_LABEL) throw new BadRequestException(`Select Size: size "${size.slice(0, 20)}…" is too long.`);
    const key = size.toLowerCase();
    if (seen.has(key)) throw new BadRequestException(`Select Size: size ${size} is selected twice.`);
    seen.add(key);
    const raw = (entry as any)?.quantity;
    const quantity = raw === null || raw === undefined || raw === '' ? 0 : Number(raw);
    if (!Number.isFinite(quantity)) throw new BadRequestException(`Select Size: the quantity of size ${size} must be a number.`);
    if (quantity < 0) throw new BadRequestException(`Select Size: the quantity of size ${size} cannot be negative.`);
    if (quantity >= 1e10) throw new BadRequestException(`Select Size: the quantity of size ${size} is too large.`);
    out.push({ size, quantity: round4(quantity) });
  }
  return out.length ? out : null;
}

/** Lenient read of a stored value (jsonb array or JSON text): a clean list, or null. Never throws. */
export function readSizeQuantities(value: unknown): SizeQuantity[] | null {
  try { return normalizeSizeQuantities(value) ?? null; } catch { return null; }
}

/** Comparable form (Work Order "differs from Style Card" checks): '' when no sizes are selected. */
export function sizeQuantitiesKey(value: unknown): string {
  const list = readSizeQuantities(value);
  return list ? JSON.stringify(list.map((s) => [s.size.toLowerCase(), s.quantity])) : '';
}
