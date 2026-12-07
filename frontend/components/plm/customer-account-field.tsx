"use client";

// Style Card / Sample Card → General → Customer: a Current Account (legacy FI_Account) — the shared field both
// cards use. Type-ahead: the company's eligible customer accounts (GET plm/customer-accounts — Customer or
// Customer + Supplier, in use, this company), searched by Account Code or Name, listed as "code — name".
// F2 / the search icon: the existing Current Accounts list in lookup mode. That list shows every account, so a
// pick from it is checked against the eligible customers first; a supplier-only / out-of-use account is refused
// with a message and the field keeps its previous value. The server validates the saved id again.
import { useState } from "react";
import { toast } from "sonner";
import { MasterAutocompleteField } from "@/components/legacy-erp/master-autocomplete-field";
import type { MasterOption } from "@/components/legacy-erp/master-option-list";
import { plmApi } from "@/lib/nexuscore-api";

export interface CustomerAccount { id: number; code: string | null; name: string | null }

const CURRENT_ACCOUNTS_LIST_PATH = "/legacy-erp/current-accounts-list";

const toOption = (a: any): MasterOption => ({ id: Number(a.id), code: a.code ?? null, name: a.name || a.code || `#${a.id}` });

export function CustomerAccountField({ label = "Customer", account, onChange }: {
  label?: string;
  /** The selected account as shown (null = none). */
  account: CustomerAccount | null;
  onChange: (account: CustomerAccount | null) => void;
}) {
  // Re-mounts the inner field after a refused pick, so it shows the kept value again.
  const [resetKey, setResetKey] = useState(0);

  const choose = async (o: MasterOption) => {
    const id = Number(o.id);
    try {
      const eligible: any[] = (await plmApi.customerAccounts(o.code || o.name)) ?? [];
      const hit = eligible.find((a) => Number(a.id) === id);
      if (!hit) {
        toast.error(`${o.code ? `${o.code} — ` : ""}${o.name} can't be a Customer: choose a Customer or Customer + Supplier account that is in use.`);
        setResetKey((k) => k + 1);
        return;
      }
      onChange({ id, code: hit.code ?? null, name: hit.name ?? null });
    } catch (e: any) {
      toast.error(e?.message || "Couldn't check the Current Account");
      setResetKey((k) => k + 1);
    }
  };

  return (
    <div data-customer-account-field className="contents">
      <MasterAutocompleteField
        key={resetKey}
        label={label}
        masterKey="current-account-customer"
        displayValue={account?.name || account?.code || ""}
        fetchOptions={(t) => plmApi.customerAccounts(t).then((r: any) => (Array.isArray(r) ? r : []).map(toOption))}
        renderOption={(o) => <span>{o.code ? <span className="font-mono">{o.code}</span> : null}{o.code ? " — " : ""}{o.name}</span>}
        lookupPath={CURRENT_ACCOUNTS_LIST_PATH}
        onSelect={(o) => void choose(o)}
        onClear={() => onChange(null)}
      />
    </div>
  );
}
