"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { legacyErpApi } from "@/lib/nexuscore-api";

// Post a Financial Receipt to the GL + supplier/customer ledger (fi-receipt-posting.service.ts).
// The cash / bank GL account is chosen here for this posting: the legacy cash and bank masters have
// no GL account and no other mapping exists, so nothing is pre-selected or guessed. A party that has
// both a Supplier and a Customer GL Account needs its role for this receipt. The server validates
// everything again and refuses with every problem listed.

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  receiptId: number;
  receiptNo: string;
  onPosted: () => void;
}

const SELECT = "h-8 w-full rounded-md border border-input bg-background px-2 text-[13px] outline-none focus:border-primary";

export function PostFinancialReceiptDialog({ open, onOpenChange, receiptId, receiptNo, onPosted }: Props) {
  const [accounts, setAccounts] = useState<Array<{ id: number; label: string }>>([]);
  const [parties, setParties] = useState<Array<{ id: number; label: string }>>([]);
  const [counter, setCounter] = useState("");
  const [roles, setRoles] = useState<Record<string, "" | "supplier" | "customer">>({});
  const [posting, setPosting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setCounter("");
    setRoles({});
    legacyErpApi.glAccounts.list()
      .then((rows: any) => setAccounts((Array.isArray(rows) ? rows : []).filter((a: any) => a.inUse).map((a: any) => ({ id: Number(a.id), label: `${a.accountCode} — ${a.accountName}` }))))
      .catch(() => setAccounts([]));
    Promise.all([legacyErpApi.financialReceipts.listItems(receiptId), legacyErpApi.accounts.list(undefined, { page: 1, pageSize: 500 } as any)])
      .then(([items, all]: any[]) => {
        const names = new Map((Array.isArray(all) ? all : all?.rows ?? []).map((a: any) => [Number(a.id), `${a.code} — ${a.name}`]));
        const ids = [...new Set((Array.isArray(items) ? items : []).map((i: any) => Number(i.currentAccountId)).filter(Boolean))] as number[];
        setParties(ids.map((id) => ({ id, label: (names.get(id) as string) ?? `#${id}` })));
      })
      .catch(() => setParties([]));
  }, [open, receiptId]);

  const post = async () => {
    setPosting(true);
    try {
      const chosen = Object.fromEntries(Object.entries(roles).filter(([, r]) => r)) as Record<string, "supplier" | "customer">;
      const r: any = await legacyErpApi.financialReceipts.post(receiptId, { counterAccountId: counter ? Number(counter) : null, roles: chosen });
      toast.success(`Posted — journal voucher ${r.glReceiptNo}`);
      onOpenChange(false);
      onPosted();
    } catch (e: any) {
      toast.error(e?.message || "The receipt could not be posted", { duration: 12000 });
    } finally {
      setPosting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[520px]" data-testid="fi-post-dialog">
        <DialogHeader>
          <DialogTitle>Post Financial Receipt {receiptNo}</DialogTitle>
          <DialogDescription>
            Creates a posted journal voucher (each line on its party&apos;s Supplier/Customer GL Account, the net on the cash / bank
            account below) and the supplier/customer ledger entries. The receipt becomes read-only; correct it by reversing.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 py-1 text-[13px]">
          <label className="grid gap-1">
            <span className="font-medium">Cash / bank GL account</span>
            <select aria-label="Cash or bank GL account" className={SELECT} value={counter} onChange={(e) => setCounter(e.target.value)}>
              <option value="">— Choose —</option>
              {accounts.map((a) => <option key={a.id} value={String(a.id)}>{a.label}</option>)}
            </select>
          </label>
          {parties.length > 0 && (
            <div className="grid gap-1">
              <span className="font-medium">Role of each party (needed only when it has both a Supplier and a Customer GL Account)</span>
              {parties.map((p) => (
                <label key={p.id} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate">{p.label}</span>
                  <select aria-label={`Role of ${p.label}`} className="h-8 rounded-md border border-input bg-background px-2 text-[13px]"
                    value={roles[String(p.id)] ?? ""} onChange={(e) => setRoles((r) => ({ ...r, [String(p.id)]: e.target.value as any }))}>
                    <option value="">Automatic</option>
                    <option value="supplier">Supplier</option>
                    <option value="customer">Customer</option>
                  </select>
                </label>
              ))}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button size="sm" onClick={post} disabled={posting}>{posting ? "Posting..." : "Post"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
