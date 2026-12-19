"use client";

// Production TNA — a searchable lookup over one of the screen's reference lists (GET production-tna/refs/:kind:
// customer, style, department, process, resource, sample-type, work-order). Typing searches on the server
// (debounced); a pick returns the whole option (callers read code / name / extra fields). Clearable.
// source "line-tna" reads GET line-tna/refs/:kind instead (line, team, employee, department, unit, resource, work-order).
import { useEffect, useRef, useState } from "react";
import { Check, Loader2, Search, X } from "lucide-react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { lineTnaApi, productionTnaApi } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";
import type { RefOption } from "@/lib/production-tna/types";

export function optionLabel(o: { code?: unknown; name?: unknown } | null | undefined) {
  if (!o) return "";
  const code = o.code ? String(o.code) : "";
  const name = o.name ? String(o.name) : "";
  return code && name ? `${code} — ${name}` : code || name;
}

export function TnaLookup({
  kind, value, display, onChange, placeholder, disabled, compact, invalid, renderOption, ariaLabel, allowClear = true, source = "tna",
}: {
  kind: string;
  source?: "tna" | "line-tna";
  value: string | number | null;
  /** What the field shows for the current value. */
  display: string;
  onChange: (o: RefOption | null) => void;
  placeholder?: string;
  disabled?: boolean;
  /** Dense grid cell. */
  compact?: boolean;
  invalid?: boolean;
  renderOption?: (o: RefOption) => React.ReactNode;
  ariaLabel?: string;
  allowClear?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const [options, setOptions] = useState<RefOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    if (!open) return;
    const my = ++seq.current;
    setLoading(true);
    const t = setTimeout(() => {
      (source === "line-tna" ? lineTnaApi : productionTnaApi).refs(kind, term.trim() || undefined)
        .then((rows) => { if (my === seq.current) { setOptions(rows ?? []); setError(null); } })
        .catch((e) => { if (my === seq.current) setError(e?.message ?? "Couldn't load"); })
        .finally(() => { if (my === seq.current) setLoading(false); });
    }, term ? 250 : 0);
    return () => clearTimeout(t);
  }, [open, term, kind, source]);

  const height = compact ? "h-7 text-xs" : "h-9 text-sm";
  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setTerm(""); }}>
      <PopoverAnchor asChild>
        <div
          className={cn(
            "group relative flex w-full min-w-0 items-center rounded-md border bg-background pl-2 pr-1 shadow-xs transition-colors",
            height, disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:border-primary/40",
            invalid && "border-destructive ring-1 ring-destructive/30", open && "border-primary ring-2 ring-primary/15",
          )}
          role="combobox"
          aria-expanded={open}
          aria-label={ariaLabel}
          aria-invalid={invalid || undefined}
          tabIndex={disabled ? -1 : 0}
          onClick={() => !disabled && setOpen(true)}
          onKeyDown={(e) => {
            if (disabled) return;
            if (e.key === "Enter" || e.key === "ArrowDown" || e.key === "F2") { e.preventDefault(); setOpen(true); }
            if ((e.key === "Delete" || e.key === "Backspace") && allowClear && value != null) { e.preventDefault(); onChange(null); }
          }}
        >
          <span className={cn("min-w-0 flex-1 truncate", !display && "text-muted-foreground")} title={display || undefined}>
            {display || placeholder || "Select…"}
          </span>
          {allowClear && value != null && value !== "" && !disabled && (
            <button type="button" className="mr-0.5 rounded p-0.5 text-muted-foreground opacity-0 hover:bg-muted hover:text-foreground group-hover:opacity-100 focus:opacity-100"
              aria-label="Clear" onClick={(e) => { e.stopPropagation(); onChange(null); }}>
              <X className="h-3 w-3" />
            </button>
          )}
          <Search className={cn("shrink-0 text-muted-foreground", compact ? "h-3 w-3" : "h-3.5 w-3.5")} />
        </div>
      </PopoverAnchor>
      <PopoverContent className="w-[min(26rem,90vw)] p-0" align="start" onOpenAutoFocus={(e) => e.preventDefault()}>
        <Command shouldFilter={false}>
          <CommandInput autoFocus placeholder="Search by code or name…" value={term} onValueChange={setTerm} />
          <CommandList className="max-h-72">
            {loading && <div className="flex items-center gap-2 px-3 py-3 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />Searching…</div>}
            {!loading && error && <div className="px-3 py-3 text-xs text-destructive">{error}</div>}
            {!loading && !error && <CommandEmpty>No matches.</CommandEmpty>}
            {!loading && !error && options.length > 0 && (
              <CommandGroup>
                {options.map((o) => (
                  <CommandItem key={String(o.id)} value={String(o.id)} onSelect={() => { onChange(o); setOpen(false); setTerm(""); }} className="text-xs">
                    <Check className={cn("mr-1 h-3.5 w-3.5", String(o.id) === String(value) ? "opacity-100" : "opacity-0")} />
                    {renderOption ? renderOption(o) : <span className="truncate">{optionLabel(o)}</span>}
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
