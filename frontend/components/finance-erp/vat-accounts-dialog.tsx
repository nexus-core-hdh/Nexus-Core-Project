"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { legacyErpApi } from "@/lib/nexuscore-api";

// VAT Accounts (Chart of Accounts toolbar) — the company's Input / Output VAT account
// (legacyErpApi.glVatAccounts → GL_VatAccountSetting). An invoice's Journal Voucher posts its VAT to
// one of them (purchase → Input, sale → Output); until the needed one is set, a VAT invoice's JV is
// refused. Only active accounts are offered; nothing is pre-selected or guessed. The server checks
// the choice again (active, this company's) and needs master-data:update.

interface AccountOption { id: number; accountCode: string; accountName: string; inUse: boolean }
interface Props { open: boolean; onOpenChange: (open: boolean) => void; accounts: AccountOption[] }

const SELECT = "h-8 w-full rounded-md border border-input bg-background px-2 text-[13px] outline-none focus:border-primary";
const label = (a: { accountCode?: string | null; accountName?: string | null }) => [a.accountCode, a.accountName].filter(Boolean).join(" — ");

export function VatAccountsDialog({ open, onOpenChange, accounts }: Props) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  // The saved accounts, shown even if inactive now (so a choice is never silently dropped).
  const [current, setCurrent] = useState<{ input: AccountOption | null; output: AccountOption | null }>({ input: null, output: null });

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    legacyErpApi.glVatAccounts.get()
      .then((r: any) => {
        setInput(r?.inputVatAccountId ? String(r.inputVatAccountId) : "");
        setOutput(r?.outputVatAccountId ? String(r.outputVatAccountId) : "");
        setCurrent({
          input: r?.inputVatAccountId ? { id: r.inputVatAccountId, accountCode: r.inputVatAccountCode, accountName: r.inputVatAccountName, inUse: true } : null,
          output: r?.outputVatAccountId ? { id: r.outputVatAccountId, accountCode: r.outputVatAccountCode, accountName: r.outputVatAccountName, inUse: true } : null,
        });
      })
      .catch((e: any) => toast.error(e?.message || "Could not load the VAT accounts"))
      .finally(() => setLoading(false));
  }, [open]);

  const options = (saved: AccountOption | null) => {
    const active = accounts.filter((a) => a.inUse);
    return saved && !active.some((a) => a.id === saved.id) ? [saved, ...active] : active;
  };

  const save = async () => {
    setSaving(true);
    try {
      await legacyErpApi.glVatAccounts.update({ inputVatAccountId: input ? Number(input) : null, outputVatAccountId: output ? Number(output) : null });
      toast.success("VAT accounts saved");
      onOpenChange(false);
    } catch (e: any) {
      toast.error(e?.message || "Could not save the VAT accounts");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[480px]" data-testid="vat-accounts-dialog">
        <DialogHeader>
          <DialogTitle>VAT Accounts</DialogTitle>
          <DialogDescription>
            The accounts an invoice&apos;s journal voucher posts VAT to: purchases (and their returns) to the Input VAT Account, sales
            (and their returns) to the Output VAT Account. Set them as approved by your accountant — until the needed one is set,
            journal vouchers for invoices with VAT are refused.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 py-1">
          <label className="grid gap-1 text-[13px]">
            <span className="font-medium">Input VAT Account (purchases)</span>
            <select aria-label="Input VAT Account" className={SELECT} value={input} disabled={loading} onChange={(e) => setInput(e.target.value)}>
              <option value="">— Not set —</option>
              {options(current.input).map((a) => <option key={a.id} value={String(a.id)}>{label(a)}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-[13px]">
            <span className="font-medium">Output VAT Account (sales)</span>
            <select aria-label="Output VAT Account" className={SELECT} value={output} disabled={loading} onChange={(e) => setOutput(e.target.value)}>
              <option value="">— Not set —</option>
              {options(current.output).map((a) => <option key={a.id} value={String(a.id)}>{label(a)}</option>)}
            </select>
          </label>
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button size="sm" onClick={save} disabled={saving || loading}>{saving ? "Saving..." : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
