// Renders AI assistant results as Markdown for the existing chat message renderer (no new UI).
import type { BomExtraction, ChatSource, ExtractionResult } from "./client";

/** Escapes text placed in a Markdown table cell / inline text (document content is untrusted). */
export function mdCell(value: unknown): string {
  return String(value ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/[`*_[\]<>#]/g, (c) => `\\${c}`)
    .replace(/\s+/g, " ")
    .trim();
}

const formatValue = (v: string | number | null) =>
  v === null ? "—" : typeof v === "number" ? v.toLocaleString("en-US", { maximumFractionDigits: 6 }) : v;

const confidenceLabel: Record<string, string> = { high: "High", medium: "Medium", low: "Low" };

/** Notes shown above a summary when the document was cut or had unreadable parts. */
export function sourceNotes(source: ChatSource | null | undefined): string {
  if (!source) return "";
  const notes: string[] = [];
  if (source.chunked) {
    notes.push(
      `Long document: summarised in ${source.chunked.parts} parts (${source.chunked.locations.join("; ")}), then combined.`
    );
  }
  if (source.truncated) {
    notes.push(
      `Only part of the document was read (${source.charsUsed.toLocaleString("en-US")} of ${source.charsTotal.toLocaleString("en-US")} characters), so this answer may be incomplete.`
    );
  }
  for (const w of source.warnings ?? []) notes.push(w);
  return notes.length ? notes.map((n) => `> ⚠️ ${mdCell(n)}`).join("\n>\n") + "\n\n" : "";
}

export function extractionToMarkdown(r: ExtractionResult): string {
  const out: string[] = [];
  out.push(`**Extracted data — ${mdCell(r.source.fileName)}**`, "");
  if (r.source.truncated) out.push("> ⚠️ Only part of the document was read, so some values may be missing.", "");

  const found = r.fields.filter((f) => f.value !== null);
  if (found.length) {
    out.push("| Field | Value | Confidence | Evidence |", "| --- | --- | --- | --- |");
    for (const f of found) {
      const conf = f.confidence ? confidenceLabel[f.confidence] : "—";
      const check = f.key === "documentType" ? "" : f.verified ? " ✓" : " ⚠️ unverified";
      const evidence = f.evidence ? `“${mdCell(f.evidence)}”${f.page ? ` (p. ${f.page})` : ""}` : "—";
      out.push(`| ${mdCell(f.label)} | ${mdCell(formatValue(f.value))} | ${conf}${check} | ${evidence} |`);
    }
    out.push("");
  } else {
    out.push("No values could be found in this document.", "");
  }

  if (r.lineItems.length) {
    out.push("**Line items**", "", "| Description | Qty | Unit | Unit price | Amount | Check |", "| --- | --- | --- | --- | --- | --- |");
    for (const it of r.lineItems) {
      out.push(
        `| ${mdCell(it.description ?? "—")} | ${mdCell(formatValue(it.quantity))} | ${mdCell(it.unit ?? "—")} | ${mdCell(formatValue(it.unitPrice))} | ${mdCell(formatValue(it.amount))} | ${it.verified ? "✓" : "⚠️ unverified"} |`
      );
    }
    out.push("");
  }

  if (r.missingFields.length) {
    const labels = r.missingFields.map((k) => r.fields.find((f) => f.key === k)?.label ?? k);
    out.push(`**Not found in the document:** ${labels.map(mdCell).join(", ")}`, "");
  }
  if (r.warnings.length) {
    out.push("**Please check:**", ...r.warnings.map((w) => `- ${mdCell(w)}`), "");
  }
  out.push("_✓ = the quoted evidence was found in the document. Review the values before using them — nothing has been saved to the ERP._");
  return out.join("\n");
}

const NOT_SPECIFIED = "Not specified";
const bomCell = (v: string | null | undefined) => (v == null || v === "" ? NOT_SPECIFIED : mdCell(v));

/**
 * A Bill of Materials extraction as Markdown: completeness against the document's own declared counts
 * first (an incomplete result says so before anything else), then one table per BOM group. Values are
 * exactly as written in the document; a value the document does not state shows "Not specified";
 * values not found in the document text are marked for checking. GSM / weight is shown as a
 * specification, the document's Common Qty as "Stated qty", and consumption only when the document
 * states one.
 */
export function bomToMarkdown(r: BomExtraction): string {
  const out: string[] = [];
  out.push(`**Bill of Materials — ${mdCell(r.source.fileName)}**`, "");
  const scope = r.source.wholeDocument ? "the whole document" : `${r.source.pagesUsed.map(mdCell).join(", ")} (the Bill of Materials pages)`;
  out.push(`Read from ${scope}.`, "");
  const declared = r.declared.entries != null ? ` of ${r.declared.entries} listed in the document` : "";
  const groupsNote = r.declared.groups != null ? `, ${r.declared.groups} groups declared` : "";
  out.push(
    r.complete
      ? `**Complete:** ${r.entries.length} entries${declared}${groupsNote}.`
      : `> ⚠️ **Incomplete:** ${r.entries.length} entries extracted${declared}. Do not rely on this list as the full BOM.`,
    ""
  );
  if (!r.entries.length) {
    out.push("No BOM entries could be found in this document.", "");
  } else {
    const order = r.groups.map((g) => g.name.toUpperCase());
    const byGroup = new Map<string, typeof r.entries>();
    for (const e of r.entries) {
      const key = (e.group ?? "Ungrouped").toUpperCase();
      byGroup.set(key, [...(byGroup.get(key) ?? []), e]);
    }
    const keys = [...order.filter((k) => byGroup.has(k)), ...[...byGroup.keys()].filter((k) => !order.includes(k))];
    for (const key of keys) {
      const g = r.groups.find((x) => x.name.toUpperCase() === key);
      const count = g?.declared != null ? ` (${g.found} of ${g.declared})` : ` (${byGroup.get(key)!.length})`;
      out.push(`**${mdCell(key)}${count}**`, "");
      out.push(
        "| Placement | Material ref | Description | Comment | Composition | Specification (GSM etc.) | Stated qty | Consumption | Colours | Page | Check |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |"
      );
      for (const e of byGroup.get(key)!) {
        const check = e.verified ? "✓" : `⚠️ check: ${e.unverifiedFields.map(mdCell).join(", ")}`;
        out.push(
          `| ${bomCell(e.placement)} | ${bomCell(e.materialRef)} | ${bomCell(e.description)} | ${bomCell(e.comment)} | ${bomCell(e.composition)} | ${bomCell(e.specification)} | ${bomCell(e.statedQty)} | ${bomCell(e.consumption)} | ${bomCell(e.colors)} | ${e.page ?? "—"} | ${check} |`
        );
      }
      out.push("");
    }
    const missingGroups = r.groups.filter((g) => g.found === 0 && g.declared);
    if (missingGroups.length) out.push(`**Groups with no extracted entries:** ${missingGroups.map((g) => mdCell(g.name)).join(", ")}`, "");
  }
  if (r.warnings.length) out.push("**Please check:**", ...r.warnings.map((w) => `- ${mdCell(w)}`), "");
  out.push(
    "_Values are copied as written in the document. “Not specified” = the document does not state it. GSM / fabric weight is a specification, not a consumption. ✓ = every value was found in the document text. Nothing has been saved to the ERP._"
  );
  return out.join("\n");
}
