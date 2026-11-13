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
  // Company default VAT for NEW manually entered lines (never saved lines); blank = no default.
  const [defaultRate, setDefaultRate] = useState("");
  const [defaultMode, setDefaultMode] = useState("");
  const [defaultsAvailable, setDefaultsAvailable] = useState(false);
  // The saved accounts, shown even if inactive now (so a choice is never silently dropped).
  const [current, setCurrent] = useState<{ input: AccountOption | null; output: AccountOption | null }>({ input: null, output: null });

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    legacyErpApi.glVatAccounts.get()
      .then((r: any) => {
        setInput(r?.inputVatAccountId ? String(r.inputVatAccountId) : "");
        setOutput(r?.outputVatAccountId ? String(r.outputVatAccountId) : "");
        setDefaultRate(r?.defaultVatRate ?? "");
        setDefaultMode(r?.defaultVatMode === 0 || r?.defaultVatMode === 1 ? String(r.defaultVatMode) : "");
        setDefaultsAvailable(!!r?.defaultsAvailable);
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
      const rate = defaultRate.trim();
      if (defaultsAvailable && rate !== "" && !(/^\d{1,3}(\.\d{1,8})?$/.test(rate) && Number(rate) <= 100)) {
        toast.error("Default VAT % must be a number from 0 to 100");
        return;
      }
      await legacyErpApi.glVatAccounts.update({
        inputVatAccountId: input ? Number(input) : null, outputVatAccountId: output ? Number(output) : null,
        // Sent only when the database has the default columns (staged migration 20261115000000_vat_defaults).
        ...(defaultsAvailable ? { defaultVatRate: rate === "" ? null : rate, defaultVatMode: defaultMode === "" ? null : Number(defaultMode) as 0 | 1 } : {}),
      });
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
          <div className="grid gap-1 border-t pt-3">
            <span className="font-medium">Default VAT for new lines</span>
            <span className="text-[12px] text-muted-foreground">
              Pre-fills VAT % and Inclusive/Exclusive on new, manually entered lines of purchase receipts and returns, service purchases,
              wholesale sales and returns, and purchase orders. Users can change them per line. Saved and imported lines are never changed.
            </span>
            {/* Always visible; disabled (with the reason below) until the database has the columns. */}
            <div className="grid grid-cols-2 gap-2">
                <label className="grid gap-1">
                  <span>Company Default VAT %</span>
                  <input aria-label="Company Default VAT %" data-testid="default-vat-rate" inputMode="decimal" className={SELECT} placeholder="None"
                    value={defaultRate} disabled={loading || !defaultsAvailable} onChange={(e) => setDefaultRate(e.target.value)} />
                </label>
                <label className="grid gap-1">
                  <span>Default VAT mode</span>
                  <select aria-label="Default VAT mode" data-testid="default-vat-mode" className={SELECT} value={defaultMode} disabled={loading || !defaultsAvailable} onChange={(e) => setDefaultMode(e.target.value)}>
                    <option value="">— None —</option>
                    <option value="0">Exclusive</option>
                    <option value="1">Inclusive</option>
                  </select>
                </label>
                {/* Clear: back to no default (saved as null on Save) — new lines then start with no VAT. */}
                <div className="col-span-2">
                  <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-[12px]" data-testid="default-vat-clear"
                    disabled={loading || !defaultsAvailable || (defaultRate === "" && defaultMode === "")} onClick={() => { setDefaultRate(""); setDefaultMode(""); }}>
                    Clear default VAT
                  </Button>
                </div>
              </div>
            {!defaultsAvailable && !loading && (
              <span className="text-[12px] text-amber-700 dark:text-amber-400" data-testid="default-vat-unavailable">
                Can&apos;t be saved yet: this database doesn&apos;t have the default VAT columns. An administrator must apply the pending
                migration (20261115000000_vat_defaults); until then new lines start with no VAT.
              </span>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button size="sm" onClick={save} disabled={saving || loading}>{saving ? "Saving..." : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
