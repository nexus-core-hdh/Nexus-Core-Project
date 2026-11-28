"use client";

import { useEffect, useRef, useState } from "react";
import { EditableGridInput } from "@/components/ui/editable-grid-input";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

// Extracted verbatim from purchase-order-line-grid.tsx (the original owner of this component)
// so Inventory Receipt's own Code field can reuse the EXACT same autocomplete/search
// implementation instead of a second one — see inventory-receipt-line-grid.tsx's own Code cell
// for the other consumer. Purchase Order was updated to import from here too; behavior is
// byte-for-byte unchanged, this is a pure "give the shared component its own file" move.
//
// Same style constant both grids already declare locally under the name EDITOR_CONTROL —
// duplicated here (not imported from either grid file) so this component has zero dependency
// on either screen's own module, which is what makes it safely shared in the first place.
const EDITOR_CONTROL = "h-full! w-full min-w-0 rounded-none border-0 bg-background px-3.5 text-[13px] font-medium shadow-none focus-visible:ring-0";

export interface AutocompleteOption {
  id: string;
  code?: string | null;
  name?: string | null;
}

/** One column of the opt-in table layout (see the `columns` prop). */
export interface AutocompleteColumn<O extends AutocompleteOption = AutocompleteOption> {
  key: string;
  label: string;
  /** CSS grid track, e.g. "8rem" or "minmax(0,1fr)". Default "minmax(0,1fr)". */
  width?: string;
  /** Cell content; default the option's own field named `key`. Long text wraps — never cut off. */
  render?: (option: O) => React.ReactNode;
  align?: "left" | "right";
}

// Generic free-text-with-suggestions editor — same primary control as the Code field (a real
// typable EditableGridInput, not a button that opens a picker), plus a lightweight suggestions
// list that appears while typing. Unlike every forced-selection lookup in these grids, the typed
// text is never rejected: closing without picking a suggestion just keeps whatever was typed.
// Built generic on purpose (options + onCommit are the only per-field pieces) so any field in
// any grid reuses this exact component — only the data source changes, never the UI or the
// interaction model.
//
// Matching CONTAINS anywhere in the string (not just a prefix) and case-insensitive throughout
// — "verify-me" matches "v", "ify", "me", "fy", "ABC"/"abc"/"AbC" all match identically, since
// both the query and the candidate text are lower-cased before the same String.includes() check.
export function AutocompleteTextCell({
  value, options, disabled, autoFocus, showDropdownIcon, startOpen = true, openOnFocus = false, popoverClassName, maxResults = 20, placeholder, columns, listLabel, autoSelectExact = false, selectedId, onChange, onCommit, onCancel, onSelectOption, onDoubleClick,
}: {
  value: string;
  options: AutocompleteOption[];
  disabled?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
  // Purely visual — a chevron affordance so a searchable text field still reads as "this opens
  // a list" at a glance, the same way every shadcn Select in these grids already does. Opt-in
  // per field (currently just Code/"Inventory selector") rather than automatic, so it doesn't
  // silently change the look of every other field built on this same component.
  showDropdownIcon?: boolean;
  // Every existing consumer only ever mounts this component for the one cell currently being
  // edited (click-to-edit grids), so defaulting to an already-open suggestion list is correct
  // there. A consumer that mounts this permanently (no separate static/editing mode) needs the
  // list closed until the user actually interacts — startOpen={false} opts into that without
  // changing behavior for any existing caller.
  startOpen?: boolean;
  // Opt-in for a permanently mounted lookup field: clicking/focusing it opens the list, showing
  // every option until the user types (the field's current value doesn't narrow it) — so an empty
  // field, or one already holding a selection, still offers the full list on click.
  openOnFocus?: boolean;
  // Optional extra classes for the suggestion list (e.g. a min-width so long "Code - Name" options
  // stay readable in a narrow cell). Omitted: the list matches the cell's width, as before.
  popoverClassName?: string;
  // How many matches the list shows at most (it scrolls internally). Default 20; a short,
  // complete master (e.g. currencies) can raise it so every option is listed.
  maxResults?: number;
  // Opt-in TABLE layout for the suggestion list: a wide (up to ~820px, never past the viewport),
  // tall (up to 500px / 65vh) scrolling grid with a sticky column header, one row per option, long
  // text wrapped in full instead of cut off with "…". Same search, keyboard and selection behaviour
  // as the plain list. Omitted: the plain one-line list, exactly as before (every other consumer).
  columns?: AutocompleteColumn<any>[];
  /** Accessible name of the suggestion list (table layout). */
  listLabel?: string;
  // Opt-in: text that EXACTLY matches one option — its full Name, its Code, or "Code - Name" (case and
  // repeated spaces ignored) — is selected as if picked from the list (onSelectOption), right after a
  // paste and when the field is left (blur / Enter / Tab). Several exact matches: nothing is picked, the
  // list opens showing them. Partial or unknown text stays free text (onCommit), never a selection.
  autoSelectExact?: boolean;
  /** The option currently linked to this field (autoSelectExact never re-selects it). */
  selectedId?: string | number | null;
  onChange: (v: string) => void;
  onCommit: (finalValue: string) => void;
  onCancel: () => void;
  // Fired instead of onCommit when the user explicitly picks a suggestion (click, or Enter/Tab
  // while a suggestion is highlighted) — hands back the full matched record (id/code/name, and
  // whatever else the caller's own datasource carries) instead of just the display string, for
  // fields whose selection needs to resolve more than one value onto the row (Code sets
  // inventoryId/sourceType/stockOnHand together, not just its own text). Fields that only ever
  // need the label text (Color, Variant) simply omit it and keep using onCommit.
  onSelectOption?: (option: AutocompleteOption) => void;
  onDoubleClick?: () => void;
}) {
  const [open, setOpen] = useState(startOpen);
  const [highlighted, setHighlighted] = useState(0);
  // openOnFocus only: whether the user has typed since the field was focused (see the prop).
  const [typedSinceFocus, setTypedSinceFocus] = useState(false);
  // openOnFocus only: whether the user has typed or moved through the list (arrow keys) since the
  // field was focused. Until then the list is only being shown, so Tab/Enter just leave/commit the
  // field instead of picking the first suggestion — merely tabbing through never changes the value.
  const [pickedSinceFocus, setPickedSinceFocus] = useState(false);
  // Whether the user moved through the list with the arrow keys since the last keystroke. With the
  // text emptied (clearing an optional lookup), Tab/Enter pick a suggestion only when the user
  // actually arrowed to it — otherwise the empty value is committed, instead of the first option of
  // the unfiltered list being picked behind the user's back.
  const [navigatedSinceType, setNavigatedSinceType] = useState(false);
  const q = openOnFocus && !typedSinceFocus ? "" : value.trim().toLowerCase();
  // Matches Code AND Name (not just whichever of the two happens to be non-empty) — fields
  // built on this component may bind either one as the primary searchable value (e.g. Name
  // search with a locked auto-filled Code), so both need to be searchable regardless of which
  // field's value is actually being typed into.
  const matches = q ? options.filter((o) => `${o.code ?? ""} ${o.name ?? ""}`.toLowerCase().includes(q)) : options;
  const filtered = matches.slice(0, maxResults);

  // Re-anchor the highlighted row whenever the candidate set changes (new keystroke narrows or
  // widens it) — an index left pointing past the new, shorter list would highlight nothing, or
  // Enter/Tab would silently pick the wrong row.
  useEffect(() => { setHighlighted(0); }, [q, options.length]);

  // The list scrolls internally (it's height-capped), so keep the keyboard-highlighted row in view.
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [highlighted, open]);

  const selectSuggestion = (o: AutocompleteOption) => {
    const label = o.code || o.name || "";
    onChange(label);
    setOpen(false);
    if (onSelectOption) onSelectOption(o); else onCommit(label);
  };

  // autoSelectExact: the options `text` matches in full (see the prop).
  const normText = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  const exactMatches = (text: string) => {
    const t = normText(text);
    if (!t) return [];
    return options.filter((o) => [o.name, o.code, o.code && o.name ? `${o.code} - ${o.name}` : null].some((v) => !!v && normText(v) === t));
  };
  /** Selects the single exact match of `text` (true), or opens the list on several (false). */
  const tryAutoSelect = (text: string): boolean => {
    if (!autoSelectExact) return false;
    const matches = exactMatches(text);
    if (matches.length === 1) {
      if (selectedId != null && String(matches[0].id) === String(selectedId)) return false; // already linked
      selectSuggestion(matches[0]);
      return true;
    }
    if (matches.length > 1) setOpen(true); // ambiguous: the user picks the right one
    return false;
  };
  const pastedRef = useRef(false);

  // Shared by Enter and Tab: if a suggestion is currently highlighted, picking it wins (matches
  // every native combobox); otherwise falls back to committing whatever was actually typed —
  // free text is never rejected just because nothing in the list matched it.
  const resolveHighlightedOrTyped = () => {
    setOpen(false);
    const mayPick = (!openOnFocus || pickedSinceFocus) && (value.trim() !== "" || navigatedSinceType);
    if (mayPick && filtered.length && highlighted >= 0 && highlighted < filtered.length && !(autoSelectExact && exactMatches(value).length > 1)) selectSuggestion(filtered[highlighted]);
    else if (!tryAutoSelect(value)) onCommit(value);
  };

  return (
    // Popover here is purely a portaling/positioning mechanism (PopoverAnchor + PopoverContent,
    // no PopoverTrigger) — the visible control is still a plain input, matching Code exactly.
    // A plain absolutely-positioned div would get silently clipped by the grid's own scrolling
    // container whenever the active row is near the bottom of the visible area; portaling the
    // suggestion list to the document root (what Popover already does for every other lookup in
    // these grids) avoids that without changing what the field looks like at rest.
    <Popover open={open && filtered.length > 0}>
      {/* No `asChild` here — EditableGridInput isn't ref-forwarding (it's a plain function
          component, same as everywhere else it's used in the app), so Radix couldn't measure
          it directly for positioning. Anchor's own default wrapper element does the measuring
          instead; the input renders as its normal child, unaffected either way. */}
      <PopoverAnchor className="relative block h-full w-full">
        <EditableGridInput
          autoFocus={autoFocus}
          value={value}
          disabled={disabled}
          placeholder={placeholder}
          onChange={(v) => {
            onChange(v); setTypedSinceFocus(true); setPickedSinceFocus(true); setNavigatedSinceType(false); setOpen(true);
            // A paste of a complete name / code resolves right away (exactly one match).
            if (pastedRef.current) { pastedRef.current = false; tryAutoSelect(v); }
          }}
          // The change event follows the paste in the same task; a paste that changes nothing must not
          // leave the flag set for the next keystroke.
          onPaste={autoSelectExact ? () => { pastedRef.current = true; setTimeout(() => { pastedRef.current = false; }, 0); } : undefined}
          onFocus={() => { setNavigatedSinceType(false); if (openOnFocus) { setTypedSinceFocus(false); setPickedSinceFocus(false); setOpen(true); } }}
          onClick={openOnFocus ? () => setOpen(true) : undefined}
          onBlur={() => { setOpen(false); if (!tryAutoSelect(value)) onCommit(value); }}
          onDoubleClick={onDoubleClick}
          onKeyDown={(e) => {
            if (e.key === "Escape") { e.preventDefault(); setOpen(false); onCancel(); return; }
            if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setPickedSinceFocus(true); setNavigatedSinceType(true); setHighlighted((h) => Math.min(h + 1, Math.max(filtered.length - 1, 0))); return; }
            if (e.key === "ArrowUp") { e.preventDefault(); setPickedSinceFocus(true); setNavigatedSinceType(true); setHighlighted((h) => Math.max(h - 1, 0)); return; }
            // Enter/Tab resolve immediately (same net effect as blur) rather than routing
            // through the grid's shared handleEditorKeyDown — that helper calls persistRow
            // synchronously off the row's current state, but resolving a brand-new typed value
            // (or a picked suggestion) can mean an async "create the master record" call first
            // (see Color's own wiring in purchase-order-line-grid.tsx); committing here
            // guarantees the row's real FK is set before anything tries to save it.
            if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); resolveHighlightedOrTyped(); }
          }}
          className={cn(EDITOR_CONTROL, showDropdownIcon && "pr-7")}
        />
        {showDropdownIcon && (
          <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        )}
      </PopoverAnchor>
      {columns ? (
        <PopoverContent
          align="start"
          sideOffset={2}
          collisionPadding={8}
          onOpenAutoFocus={(e) => e.preventDefault()}
          data-lookup-layout="table"
          // Wide and tall, but always inside the viewport: Radix reports the space it has on the chosen
          // side (flipping above the field when there is more room there) and shifts it horizontally.
          style={{
            width: "min(820px, calc(100vw - 2rem), var(--radix-popover-content-available-width))",
            maxHeight: "min(500px, 65vh, var(--radix-popover-content-available-height))",
          }}
          className={cn("flex flex-col overflow-hidden p-0", popoverClassName)}
        >
          <div ref={listRef} role="listbox" aria-label={listLabel} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <div
              role="presentation"
              className="sticky top-0 z-10 grid gap-3 border-b bg-muted px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"
              style={{ gridTemplateColumns: columns.map((c) => c.width ?? "minmax(0,1fr)").join(" ") }}
            >
              {columns.map((c) => (
                <span key={c.key} className={cn(c.align === "right" && "text-right")}>{c.label}</span>
              ))}
            </div>
            {filtered.map((o, i) => (
              <div
                key={o.id}
                role="option"
                aria-selected={i === highlighted}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setHighlighted(i)}
                onClick={() => selectSuggestion(o)}
                className={cn(
                  "grid cursor-pointer gap-3 border-b border-l-2 border-l-transparent px-3 py-2 text-[13px] leading-snug last:border-b-0",
                  i === highlighted ? "border-l-primary bg-accent text-accent-foreground" : "hover:bg-accent/60",
                )}
                style={{ gridTemplateColumns: columns.map((c) => c.width ?? "minmax(0,1fr)").join(" ") }}
              >
                {columns.map((c) => (
                  <span key={c.key} className={cn("min-w-0 whitespace-normal break-words", c.align === "right" && "text-right tabular-nums")}>
                    {c.render ? c.render(o) : String((o as any)[c.key] ?? "")}
                  </span>
                ))}
              </div>
            ))}
          </div>
          {matches.length > filtered.length && (
            <div className="border-t bg-muted/50 px-3 py-1.5 text-[11px] text-muted-foreground" data-testid="lookup-more">
              Showing {filtered.length} of {matches.length} — type to narrow the list.
            </div>
          )}
        </PopoverContent>
      ) : (
      <PopoverContent
        align="start"
        sideOffset={1}
        // Keep a small gap from the viewport edges; Radix flips the list above the field when it
        // doesn't fit below, and shifts it horizontally to stay on-screen.
        collisionPadding={8}
        onOpenAutoFocus={(e) => e.preventDefault()}
        // The bare `w-[--radix-popover-trigger-width]` form never actually applied under
        // Tailwind v4 — v4 treats a bracketed arbitrary value as a literal raw value, not an
        // implicit var(...) wrap (that shorthand is v3-only); an explicit var(...) is required,
        // which is why every suggestion popup used to silently ignore the trigger width and
        // just grow to fit its longest suggestion's own text width instead of matching the
        // cell it belongs to.
        //
        // Never wider than the viewport space Radix reports, so a min-width from popoverClassName
        // can't push the list off-screen on narrow windows.
        className={cn("w-[var(--radix-popover-trigger-width)] max-w-[var(--radix-popover-content-available-width)] max-h-44 overflow-y-auto overscroll-contain p-1", popoverClassName)}
      >
        <div role="listbox" ref={listRef}>
          {filtered.map((o, i) => (
            <button
              key={o.id}
              type="button"
              role="option"
              aria-selected={i === highlighted}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setHighlighted(i)}
              onClick={() => selectSuggestion(o)}
              title={o.code ? `${o.code} - ${o.name}` : o.name ?? undefined}
              className={cn("block w-full truncate rounded-sm px-2 py-1.5 text-left text-[13px] hover:bg-accent", i === highlighted && "bg-accent")}
            >
              {o.code ? `${o.code} - ${o.name}` : o.name}
            </button>
          ))}
        </div>
      </PopoverContent>
      )}
    </Popover>
  );
}
