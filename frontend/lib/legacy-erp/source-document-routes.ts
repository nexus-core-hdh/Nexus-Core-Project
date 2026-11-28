// Where a document reference opens: the existing screen of the referenced record, by its record id and
// document type — the same routes the documents' own lists open their rows with. Each returns null
// when the id or type is missing or no screen here shows that type: callers then open nothing.

const recordId = (id: unknown): number | null => {
  const n = Number(id);
  return Number.isInteger(n) && n > 0 ? n : null;
};

/** An IM_Receipt (Inventory Receipt screen; receipt type from its own ReceiptType). */
export const inventoryReceiptHref = (id: unknown, receiptType: unknown): string | null => {
  const rid = recordId(id);
  const t = recordId(receiptType);
  return rid && t ? `/legacy-erp/inventory-receipts?id=${rid}&mode=view&receiptType=${t}` : null;
};

/** An IM_OrderReceipt: Purchase Order (type 1) or Subcontract Order (type 3) — each screen loads only its own type. */
export const orderHref = (id: unknown, orderType: unknown): string | null => {
  const rid = recordId(id);
  if (!rid) return null;
  switch (Number(orderType)) {
    case 1: return `/legacy-erp/purchase-orders?id=${rid}&mode=view`;
    case 3: return `/legacy-erp/subcontract-orders?id=${rid}&mode=view`;
    default: return null;
  }
};
