"use client";

import { useEffect, useState } from "react";
import { PlmCrudTable } from "../../_components/plm-crud-table";
import { Badge } from "@/components/ui/badge";
import { plmApi } from "@/lib/nexuscore-api";
import { getCurrentUser } from "@/lib/auth";
import { ColorCardFormDialog, emptyColorCardForm } from "./color-card-form-dialog";

export default function ColorCardsPage() {
  const [data, setData] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [initial, setInitial] = useState<any>(emptyColorCardForm);
  const [editing, setEditing] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const user = getCurrentUser();
      const r = await plmApi.colors.list({ branchId: user?.branchId });
      setData(Array.isArray(r) ? r : []);
    } finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);

  return (
    <div className="p-6">
      <div className="mb-2"><p className="text-xs text-muted-foreground">General Definitions › Color Cards</p><h1 className="text-lg font-semibold">Color Cards</h1></div>
      <PlmCrudTable title="" storageKey="colorCards" data={data} loading={loading} searchKey="name"
        onAdd={() => { setInitial(emptyColorCardForm); setEditing(null); setOpen(true); }}
        onEdit={(r: any) => { setInitial({ ...emptyColorCardForm, ...r }); setEditing(r.id); setOpen(true); }}
        onDelete={async (r: any) => { await plmApi.colors.delete(r.id); load(); }}
        columns={[
          { key: 'code', label: 'Code', render: (r: any) => <Badge variant="outline">{r.code}</Badge> },
          { key: 'name', label: 'Name' },
          { key: 'color', label: 'Color', render: (r: any) => <div className="flex items-center gap-2"><span className="h-4 w-4 rounded border inline-block" style={{ backgroundColor: r.color }} />{r.color}</div> },
          { key: 'inUse', label: 'Status', render: (r: any) => <Badge variant={r.inUse ? 'default' : 'secondary'}>{r.inUse ? 'In Use' : 'Inactive'}</Badge> },
        ]}
      />
      <ColorCardFormDialog open={open} editing={editing} initial={initial} onClose={() => setOpen(false)}
        onSaved={() => { setOpen(false); load(); }} />
    </div>
  );
}
