// Copy an AI Chat V2 reply to the clipboard as plain text. Replies are Markdown (headings, bold,
// bullet lists, quoted notes and pipe tables — see format.ts); the copy keeps all of the text and
// every table cell, minus the Markdown markup. Table rows become tab-separated lines, so a copied
// extraction table pastes into Excel as cells.

/** Markdown reply -> plain text (all words, numbers and table cells kept). */
export function markdownToPlainText(md: string): string {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  for (const raw of lines) {
    let line = raw;
    const t = line.trim();
    // Table separator row (|---|:--:|) -> dropped; table row -> tab-separated cells.
    if (/^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/.test(t)) continue;
    if (t.startsWith("|") && t.endsWith("|") && t.length > 1) {
      const cells = t
        .slice(1, -1)
        .split(/(?<!\\)\|/)
        .map((c) => inline(c.trim()));
      out.push(cells.join("\t"));
      continue;
    }
    line = line.replace(/^\s{0,3}#{1,6}\s+/, ""); // heading markers
    line = line.replace(/^\s{0,3}>\s?/, ""); // blockquote marker
    if (/^\s*>\s*$/.test(raw)) line = "";
    out.push(inline(line));
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function inline(s: string): string {
  return s
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1") // image -> alt text
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)") // link -> text (url)
    .replace(/`([^`]*)`/g, "$1") // inline code
    .replace(/\*\*([^*]+)\*\*/g, "$1") // bold
    .replace(/__([^_]+)__/g, "$1")
    .replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s).,;:!?]|$)/g, "$1$2") // *italic*
    .replace(/(^|[\s(])_([^_\s][^_]*?)_(?=[\s).,;:!?]|$)/g, "$1$2") // _italic_ (not snake_case)
    .replace(/\\([\\|*_`#>[\]()-])/g, "$1"); // Markdown escapes (e.g. \| inside table cells)
}

/**
 * Writes `text` to the clipboard: the async Clipboard API when available and permitted, otherwise
 * the legacy copy command on a hidden textarea. Resolves true on success, false when neither works.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* permission denied / not focused — try the fallback below */
  }
  if (typeof document === "undefined") return false;
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  area.style.pointerEvents = "none";
  document.body.appendChild(area);
  try {
    area.select();
    return document.execCommand?.("copy") === true;
  } catch {
    return false;
  } finally {
    area.remove();
  }
}
