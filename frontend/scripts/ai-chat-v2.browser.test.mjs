// AI Chat V2 (apps/ai-chat-v2): the existing composer driven against a fake AI-assistant backend —
// upload on attach (with status), unsupported/unreadable files, Summarize streaming incrementally,
// Stop cancelling the request, Extract data rendered as a table, owner deletion of documents, and
// a runtime error shown safely. The REAL page, components and lib/ai-assistant client run in Chrome;
// only window.fetch is replaced (no backend, no model, no database).
// Run: node --test scripts/ai-chat-v2.browser.test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const browser = findBrowser();

const STUBS = {
  // Route params per test page (window.__params = { id } simulates /apps/ai-chat-v2/<id>).
  "next/navigation": `exports.useParams = () => window.__params || {}; exports.usePathname = () => "/apps/ai-chat-v2"; exports.useRouter = () => ({ push() {}, replace() {}, back() {} }); exports.useSearchParams = () => new URLSearchParams();`,
  "@/lib/app-navigation": `exports.useRouter = () => ({ push: (h) => (window.__navigations = window.__navigations || []).push(h), replace() {}, back() {} }); exports.usePathname = () => "/apps/ai-chat-v2";`,
  // The signed-in user, exactly as lib/auth reads it (localStorage "user").
  "@/lib/auth": `exports.getCurrentUser = () => { try { return JSON.parse(localStorage.getItem("user")); } catch (e) { return null; } };`,
  // Links record where they would navigate (and run their onClick) instead of leaving the test page.
  "@/components/app-link": `exports.__esModule = true; exports.default = (p) => window.__React.createElement("a", { href: p.href, className: p.className, title: p.title, onClick: (e) => { e.preventDefault(); p.onClick && p.onClick(e); (window.__navigations = window.__navigations || []).push(p.href); } }, p.children);`,
  "@/lib/api": `exports.API_BASE_URL = "/api/v1";`,
  "lottie-react": `exports.__esModule = true; exports.default = () => null;`,
  "remark-gfm": `exports.__esModule = true; exports.default = function () {};`,
  sonner: `exports.toast = { success: (m) => (window.__toasts = window.__toasts || []).push(["success", m]), error: (m) => (window.__toasts = window.__toasts || []).push(["error", m]) };`,
  // Minimal Markdown: text as-is in a <div data-md> (enough to assert on content; real rendering is react-markdown).
  "react-markdown": `exports.__esModule = true; exports.default = (p) => window.__React.createElement("div", { "data-md": "" }, String(p.children || ""));`,
  shiki: `exports.codeToHtml = async (c) => "<pre>" + c.replace(/</g, "&lt;") + "</pre>";`,
  "../ai-sphere-animation.json": `module.exports = {};`,
};

// Fake backend: records every request; the chat stream is held after its first delta until the
// test calls window.__release(), so incremental delivery and Stop can be observed.
const FAKE_BACKEND = `
window.__requests = [];
window.__deleted = [];
window.confirm = () => true;
localStorage.setItem("auth_token", "test-token");
const json = (status, body, delay = 20) => new Promise((ok) => setTimeout(() => ok(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })), delay));
const enc = new TextEncoder();
const sse = (event, data) => enc.encode("event: " + event + "\\ndata: " + JSON.stringify(data) + "\\n\\n");
window.__streamMode = "ok";
window.__extractMode = "ok";
// Step-by-step holds for the progress scenarios: window.__next() lets the fake server continue.
window.__holds = [];
window.__next = () => { const r = window.__holds.shift(); if (r) r(); };
const hold = () => new Promise((r) => window.__holds.push(r));
// Screen Wake Lock stub: records requests / releases; "deny" rejects like a refused permission.
window.__wake = { requests: 0, releases: 0, active: 0, mode: "ok", last: null };
Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request: async () => {
  window.__wake.requests++;
  if (window.__wake.mode === "deny") throw new DOMException("denied", "NotAllowedError");
  const listeners = [];
  const s = { released: false, addEventListener: (t, f) => listeners.push(f),
    release: async () => { if (s.released) return; s.released = true; window.__wake.active--; window.__wake.releases++; listeners.forEach((f) => f()); } };
  window.__wake.active++; window.__wake.last = s; return s;
} } });
// Clipboard stub: records writes; "deny" rejects like a refused permission. The legacy copy command
// (fallback) is recorded too, and can be made to fail.
window.__clip = { mode: "ok", exec: "ok", written: [], fallback: [] };
Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t) => {
  if (window.__clip.mode === "deny") throw new DOMException("denied", "NotAllowedError");
  window.__clip.written.push(t);
} } });
document.execCommand = (cmd) => {
  if (cmd !== "copy" || window.__clip.exec !== "ok") return false;
  const area = [...document.querySelectorAll("textarea[readonly]")].pop();
  window.__clip.fallback.push(area ? area.value : null);
  return true;
};
// A Bill of Materials result as the server returns it (synthetic values).
const BOM = (fileId, complete) => {
  const e = (o) => Object.assign({ group: null, placement: null, materialRef: null, description: null, comment: null, csrAttribute: null, composition: null, specification: null, statedQty: null, consumption: null, colors: null, evidence: null, page: 4, verified: true, unverifiedFields: [] }, o);
  const entries = [
    e({ group: "FABRIC", placement: "Outer Shell", materialRef: "#DEMO/KNIT/FLEECE/001", composition: "80% Cotton, 20% Polyester", specification: "280 gsm", statedQty: "0", colors: "NAVY 3 - Swatch" }),
    e({ group: "TREATMENT", placement: "Finishing", description: "ENZYME WASH", statedQty: "0", specification: "InitialValue" }),
    e({ group: "ACCESSORIES", placement: "Zip", materialRef: "#DEMO/ZIP/001", composition: "100% Metallic", statedQty: "0", verified: false, unverifiedFields: ["composition"] }),
    e({ group: "ARTWORK", placement: "Artwork", description: "Artwork", statedQty: "0", colors: "SAND - 13-1008 TCX" }),
  ];
  const kept = complete ? entries : entries.filter((x) => x.group !== "TREATMENT");
  return {
    profile: "bom", entries: kept, declared: { groups: 4, entries: 4 }, complete,
    groups: [["FABRIC", 1], ["TREATMENT", 1], ["ACCESSORIES", 1], ["ARTWORK", 1]].map(([name, d]) => ({ name, declared: d, found: kept.filter((x) => x.group === name).length })),
    warnings: [...(complete ? [] : ["Incomplete: the document lists 4 BOM entries, but only 3 were extracted."]), '"Stated qty" is the Common Qty exactly as printed in the document; it is not a confirmed per-garment consumption.'],
    source: { fileId, fileName: "techpack.pdf", kind: "pdf", pageCount: 18, pagesUsed: ["Page 4", "Page 5"], wholeDocument: false, charsTotal: 11587, charsUsed: 3080, truncated: false },
    model: "qwen3-4b-instruct-2507", generatedAt: "",
  };
};
const EXTRACTION = (fileId) => ({
  documentType: "purchase_order",
  fields: [
    { key: "documentType", label: "Document type", type: "enum", value: "purchase_order", rawValue: "purchase_order", confidence: "medium", evidence: "PURCHASE ORDER", page: 1, verified: false },
    { key: "documentNumber", label: "Document number", type: "string", value: "PO-7781", rawValue: "PO-7781", confidence: "high", evidence: "PO No: PO-7781", page: 1, verified: true },
    { key: "totalAmount", label: "Total amount", type: "number", value: 4200, rawValue: "USD 4,200.00", confidence: "low", evidence: "Total: USD 4,200.00", page: 2, verified: false },
    { key: "taxAmount", label: "Tax amount", type: "number", value: null, rawValue: null, confidence: null, evidence: null, page: null, verified: false },
  ],
  lineItems: [{ description: "Cotton twill | 240gsm", quantity: 1200, unit: "m", unitPrice: 3.5, amount: 4200, evidence: "x", page: 2, verified: true }],
  missingFields: ["taxAmount"],
  warnings: ["Total amount: the quoted evidence does not contain this value — check it."],
  source: { fileId, fileName: "po.pdf", kind: "pdf", charsTotal: 1200, charsUsed: 1200, truncated: false },
  model: "qwen3-4b-instruct-2507", generatedAt: "",
});
window.fetch = async (url, init = {}) => {
  const method = (init.method || "GET").toUpperCase();
  const req = { url: String(url), method, auth: (init.headers || {}).Authorization || null };
  if (init.body instanceof FormData) req.fileName = init.body.get("file").name;
  else if (typeof init.body === "string") req.body = JSON.parse(init.body);
  window.__requests.push(req);
  if (url === "/api/v1/ai-assistant/files" && method === "POST") {
    if (/scan/.test(req.fileName)) return json(422, { success: false, message: "This PDF has no readable text layer (it looks like a scanned image). Scanned documents are not supported yet." });
    return json(201, { success: true, data: { id: "f-" + req.fileName, fileName: req.fileName, mimeType: "application/pdf", kind: "pdf", createdAt: "", chars: 1200, pageCount: 2 } }, 300);
  }
  const del = /^\\/api\\/v1\\/ai-assistant\\/files\\/(.+)$/.exec(url);
  if (del && method === "DELETE") { window.__deleted.push(decodeURIComponent(del[1])); return json(200, { success: true, data: { id: del[1], deleted: true } }); }
  if (url === "/api/v1/ai-assistant/chat/stream") {
    const signal = init.signal;
    let release; window.__release = () => release && release();
    const held = new Promise((r) => (release = r));
    const stream = new ReadableStream({
      async start(ctl) {
        signal && signal.addEventListener("abort", () => { window.__aborted = true; try { ctl.error(new DOMException("Aborted", "AbortError")); } catch (e) {} });
        ctl.enqueue(sse("meta", { source: { files: [], charsTotal: 1200, charsUsed: 1200, truncated: window.__streamMode === "truncated", warnings: [] } }));
        if (window.__streamMode === "error") { ctl.enqueue(sse("error", { code: "unavailable", message: "The AI assistant is not available right now. Please try again later or contact your administrator." })); ctl.close(); return; }
        if (window.__streamMode === "progress") {
          ctl.enqueue(sse("queued", { position: 2 }));
          await hold();
          ctl.enqueue(sse("progress", { stage: "prompt", processed: 1024, total: 3000, cached: 512 }));
          ctl.enqueue(sse("progress", { stage: "prompt", processed: "bogus", total: 3000, cached: 512 }));
          await hold();
          ctl.enqueue(sse("progress", { stage: "prompt", processed: 3000, total: 3000, cached: 512 }));
          await hold();
          if (signal && signal.aborted) return;
          ctl.enqueue(sse("delta", { text: "The total is USD 4,200.00." }));
          ctl.enqueue(sse("done", { finishReason: "stop" }));
          ctl.close();
          return;
        }
        ctl.enqueue(sse("delta", { text: "## Summary\\n" }));
        await held;
        if (signal && signal.aborted) return;
        ctl.enqueue(sse("delta", { text: "- PO-7781 from Acme Textiles" }));
        ctl.enqueue(sse("done", { finishReason: "stop" }));
        ctl.close();
      },
    });
    if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
    return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  }
  if (url === "/api/v1/ai-assistant/models") return window.__models ? json(200, { success: true, data: { providers: window.__models } }) : json(404, { success: false, message: "not found" });
  if (url === "/api/v1/ai-assistant/extract") return json(201, { success: true, data: EXTRACTION(req.body.fileId) }, 50);
  if (url === "/api/v1/ai-assistant/extract/stream") {
    const mode = window.__extractMode;
    const stream = new ReadableStream({
      async start(ctl) {
        ctl.enqueue(sse("progress", { stage: "prompt", processed: 900, total: 900, cached: 900 }));
        ctl.enqueue(sse("progress", { stage: "generating", tokens: 120 }));
        if (window.__holdExtract) await hold();
        if (req.body.profile === "bom") ctl.enqueue(sse("result", { extraction: BOM(req.body.fileId, window.__bomComplete !== false) }));
        else if (mode === "error") ctl.enqueue(sse("error", { code: "too_long", message: "The result was longer than the AI assistant is allowed to write, so it was not completed. Try fewer fields or a shorter document." }));
        else if (mode === "malformed") ctl.enqueue(sse("result", { extraction: { fields: "nope" } }));
        else if (mode !== "cut") ctl.enqueue(sse("result", { extraction: EXTRACTION(req.body.fileId) }));
        ctl.close(); // "cut": the stream ends without a result
      },
    });
    return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  }
  return json(404, { success: false, message: "not found" });
};`;

describe("AI Chat V2 composer against the AI assistant API", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  let lp;
  after(async () => { if (lp) await lp.close(); });

  const attach = (...names) =>
    lp.evaluate(`(() => { const input = document.getElementById("file-upload"); const dt = new DataTransfer();
      for (const n of ${JSON.stringify(names)}) dt.items.add(new File([n.endsWith(".png") ? "PNG" : "%PDF-1.4 sample"], n, { type: "application/octet-stream" }));
      input.files = dt.files; input.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
  const sendButton = `document.querySelector('button[aria-label="Send message"], button[aria-label="Stop generation"]')`;
  const chip = (label) => `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
  const lastAssistant = `(() => { const b = [...document.querySelectorAll('[role="log"] .prose')]; return b.length ? b[b.length - 1].textContent : ""; })()`;
  const requests = (filter) => lp.evaluate(`window.__requests.filter((r) => ${filter})`);

  it("mounts the existing page and accepts only the supported document types", async () => {
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "ai-chat-v2.harness.tsx"), { stubs: STUBS });
    lp = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${FAKE_BACKEND}</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await lp.waitFor(`!!document.getElementById("file-upload")`, { label: "composer rendered" });
    assert.equal(await lp.evaluate(`document.getElementById("file-upload").accept`), ".pdf,.docx,.xlsx,.csv,.txt");
    assert.match(await lp.evaluate(`document.body.textContent`), /How Can I/, "welcome block unchanged");
    assert.equal(await lp.evaluate(`${sendButton}.disabled`), true, "nothing to send yet");
  });

  it("rejects an unsupported file locally (no upload) and shows the server's message for an unreadable PDF", async () => {
    await attach("photo.png", "scan.pdf");
    await lp.waitFor(`/scan\\.pdf: This PDF has no readable text layer/.test(document.querySelector('[role="alert"]')?.textContent || "")`, { label: "scan error shown" });
    assert.match(await lp.evaluate(`document.querySelector('[role="alert"]').textContent`), /photo\.png: Not supported\. Use PDF/);
    const uploads = await requests(`r.method === "POST" && r.url.endsWith("/files")`);
    assert.deepEqual(uploads.map((u) => u.fileName), ["scan.pdf"], "the .png was never uploaded");
    // Clear the failed chips.
    for (const name of ["photo.png", "scan.pdf"]) await lp.click(`document.querySelector('button[aria-label="Remove ${name}"]')`);
    await lp.waitFor(`!document.querySelector('[role="alert"]')`, { label: "errors cleared" });
  });

  it("uploads on attach with a visible status, then offers Summarize / Extract data", async () => {
    await attach("po.pdf");
    await lp.waitFor(`!!document.querySelector('[title="Uploading and reading…"] .animate-spin')`, { label: "uploading spinner" });
    assert.equal(await lp.evaluate(`${sendButton}.disabled`), true, "cannot send while uploading");
    await lp.waitFor(`!!${chip("Summarize")} && !!${chip("Extract data")} && !document.querySelector('.animate-spin')`, { label: "ready + actions" });
    const [up] = await requests(`r.fileName === "po.pdf"`);
    assert.equal(up.auth, "Bearer test-token", "signed-in user's token is sent");
    assert.equal(await lp.evaluate(`${sendButton}.disabled`), false);
  });

  it("Summarize streams incrementally; the send button becomes Stop while it runs", async () => {
    await lp.click(chip("Summarize"));
    await lp.waitFor(`/## Summary/.test(${lastAssistant})`, { label: "first delta rendered" });
    assert.ok(!/PO-7781/.test(await lp.evaluate(lastAssistant)), "the rest has not been sent yet — first delta shown on its own");
    assert.equal(await lp.evaluate(`${sendButton}.getAttribute("aria-label")`), "Stop generation");
    assert.equal(await lp.evaluate(`${sendButton}.disabled`), false, "Stop is clickable");
    await lp.evaluate(`window.__release()`);
    await lp.waitFor(`/PO-7781 from Acme Textiles/.test(${lastAssistant}) && ${sendButton}.getAttribute("aria-label") === "Send message"`, { label: "stream completed" });
    const [chat] = await requests(`r.url.endsWith("/chat/stream")`);
    assert.deepEqual(chat.body, { mode: "summary", fileIds: ["f-po.pdf"], history: [] });
    assert.match(await lp.evaluate(`document.querySelector('[role="log"]').textContent`), /Summarize this document\./);
    assert.ok(await lp.evaluate(`!!document.querySelector('[role="log"] button[aria-label="Remove po.pdf"]')`), "sent document chip offers deletion");
  });

  it("Stop aborts the running request and keeps the partial answer", async () => {
    await lp.click(`document.querySelector("textarea")`);
    await lp.type("What is the total?");
    await lp.click(sendButton);
    await lp.waitFor(`window.__requests.filter((r) => r.url.endsWith("/chat/stream")).length === 2 && /## Summary/.test(${lastAssistant}) && ${sendButton}.getAttribute("aria-label") === "Stop generation"`, { label: "second stream running" });
    const [, second] = await requests(`r.url.endsWith("/chat/stream")`);
    assert.equal(second.body.mode, "chat");
    assert.equal(second.body.message, "What is the total?");
    assert.deepEqual(second.body.fileIds, ["f-po.pdf"], "follow-up questions keep using the conversation's document");
    assert.equal(second.body.history.length, 2, "previous turn passed as history");
    await lp.click(sendButton); // Stop
    await lp.waitFor(`window.__aborted === true && /Stopped\\./.test(${lastAssistant}) && ${sendButton}.getAttribute("aria-label") === "Send message"`, { label: "stopped" });
    assert.ok(!/PO-7781 from/.test(await lp.evaluate(lastAssistant)));
  });

  it("Extract data renders a reviewable table with verification marks, missing fields and warnings", async () => {
    await lp.click(chip("Extract data"));
    await lp.waitFor(`/Extracted data — po\\.pdf/.test(${lastAssistant})`, { label: "extraction rendered" });
    const md = await lp.evaluate(lastAssistant);
    assert.match(md, /\| Document number \| PO-7781 \| High ✓ \| “PO No: PO-7781” \(p\. 1\) \|/);
    assert.match(md, /\| Total amount \| 4,200 \| Low ⚠️ unverified \|/);
    assert.match(md, /Cotton twill \\\| 240gsm/, "document text is escaped inside table cells");
    assert.match(md, /\*\*Not found in the document:\*\* Tax amount/);
    assert.match(md, /Please check:/);
    assert.match(md, /nothing has been saved to the ERP/);
    const [ex] = await requests(`r.url.endsWith("/extract/stream")`);
    assert.deepEqual(ex.body, { fileId: "f-po.pdf" });
  });

  it("the owner can delete a document from the conversation (DELETE sent, chip removed)", async () => {
    await lp.click(`document.querySelector('[role="log"] button[aria-label="Remove po.pdf"]')`);
    await lp.waitFor(`window.__deleted.includes("f-po.pdf") && !document.querySelector('[role="log"] button[aria-label="Remove po.pdf"]')`, { label: "deleted" });
    assert.deepEqual(await lp.evaluate(`window.__toasts`), [["success", "Document deleted"]]);
  });

  it("removing a ready chip before sending deletes the uploaded document", async () => {
    await attach("draft.pdf");
    await lp.waitFor(`!!${chip("Summarize")} && !document.querySelector('.animate-spin')`, { label: "draft ready" });
    await lp.click(`document.querySelector('button[aria-label="Remove draft.pdf"]')`);
    await lp.waitFor(`window.__deleted.includes("f-draft.pdf")`, { label: "draft deleted" });
  });

  it("a runtime failure is shown as a safe message in the reply", async () => {
    await lp.evaluate(`window.__streamMode = "error"`);
    await lp.click(`document.querySelector("textarea")`);
    await lp.type("Hello?");
    await lp.click(sendButton);
    await lp.waitFor(`/⚠️ The AI assistant is not available right now/.test(${lastAssistant})`, { label: "error shown" });
    assert.equal(await lp.evaluate(`${sendButton}.getAttribute("aria-label")`), "Send message");
  });

  it("the model selector names the real self-hosted model", async () => {
    assert.match(await lp.evaluate(`document.querySelector('[role="combobox"]').textContent`), /Qwen3 4B \(self-hosted\)/);
  });
});

// ── progress, history without UI notes, streamed extraction, Screen Wake Lock ──────────────
describe("AI Chat V2 — live progress, streamed extraction and Screen Wake Lock", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  let lp;
  after(async () => { if (lp) await lp.close(); });
  const attach = (name) =>
    lp.evaluate(`(() => { const input = document.getElementById("file-upload"); const dt = new DataTransfer();
      dt.items.add(new File(["%PDF-1.4 sample"], ${JSON.stringify(name)}, { type: "application/octet-stream" }));
      input.files = dt.files; input.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
  const sendButton = `document.querySelector('button[aria-label="Send message"], button[aria-label="Stop generation"]')`;
  const chip = (label) => `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
  const lastAssistant = `(() => { const b = [...document.querySelectorAll('[role="log"] .prose')]; return b.length ? b[b.length - 1].textContent : ""; })()`;
  const status = `(document.querySelector('[data-testid="ai-status"]')?.textContent || "")`;
  const idle = `${sendButton}.getAttribute("aria-label") === "Send message"`;
  const ask = async (text) => {
    await lp.click(`document.querySelector("textarea")`);
    await lp.type(text);
    await lp.click(sendButton);
  };

  it("shows the server's real queue position and prompt-token counts, ignores malformed numbers, clears the status when text arrives; the screen is kept awake only meanwhile", async () => {
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "ai-chat-v2.harness.tsx"), { stubs: STUBS });
    lp = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${FAKE_BACKEND}</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await lp.waitFor(`!!document.getElementById("file-upload")`, { label: "composer rendered" });
    await attach("po.pdf");
    await lp.waitFor(`!!${chip("Summarize")} && !document.querySelector('.animate-spin')`, { label: "ready" });
    assert.equal(await lp.evaluate(`window.__wake.requests`), 0, "no wake lock before a request");
    await lp.evaluate(`window.__streamMode = "progress"`);
    await ask("What is the total?");
    await lp.waitFor(`${status} === "Waiting for the AI model — position 2 in the queue."`, { label: "queued status" });
    await lp.waitFor(`window.__wake.active === 1`, { label: "screen kept awake" });
    await lp.evaluate(`window.__next()`);
    await lp.waitFor(`${status} === "Processing the prompt: 1,024 of 3,000 tokens (512 reused from the model's cache)."`, { label: "prompt progress" });
    await lp.evaluate(`window.__next()`);
    await lp.waitFor(`${status} === "Prompt processed: 3,000 tokens (512 reused from the model's cache) — the reply has not started yet."`, { label: "processed, not 'understood'" });
    await lp.evaluate(`window.__next()`);
    await lp.waitFor(`/The total is USD 4,200\\.00\\./.test(${lastAssistant}) && ${idle}`, { label: "reply" });
    assert.equal(await lp.evaluate(`!!document.querySelector('[data-testid="ai-status"]')`), false, "status gone with the loader");
    await lp.waitFor(`window.__wake.active === 0 && window.__wake.releases === 1`, { label: "wake lock released on completion" });
  });

  it("follow-up questions send the previous reply WITHOUT the UI's source notes", async () => {
    await lp.evaluate(`window.__streamMode = "truncated"`);
    await ask("First question");
    await lp.waitFor(`/## Summary/.test(${lastAssistant})`, { label: "first reply started" });
    assert.match(await lp.evaluate(lastAssistant), /Only part of the document was read/, "the note is shown to the user");
    await lp.evaluate(`window.__release()`);
    await lp.waitFor(`/PO-7781 from Acme Textiles/.test(${lastAssistant}) && ${idle}`, { label: "first reply done" });
    await lp.evaluate(`window.__streamMode = "ok"`);
    await ask("Second question");
    await lp.waitFor(`window.__requests.filter((r) => r.url.endsWith("/chat/stream") && r.body.message === "Second question").length === 1`, { label: "follow-up sent" });
    const [follow] = await lp.evaluate(`window.__requests.filter((r) => r.url.endsWith("/chat/stream") && r.body.message === "Second question")`);
    const prev = follow.body.history.filter((t) => t.role === "assistant").at(-1);
    assert.equal(prev.content, "## Summary\n- PO-7781 from Acme Textiles", "only the reply itself");
    await lp.evaluate(`window.__release()`);
    await lp.waitFor(idle, { label: "follow-up done" });
  });

  it("extraction streams the server's progress, then renders the validated result; the screen is kept awake meanwhile", async () => {
    await lp.evaluate(`window.__holdExtract = true; window.__extractMode = "ok"`);
    const before = await lp.evaluate(`window.__wake.requests`);
    await lp.click(chip("Extract data"));
    await lp.waitFor(`${status} === "Writing the extraction result: 120 tokens so far."`, { label: "extraction progress" });
    assert.ok(!/Extracted data —/.test(await lp.evaluate(lastAssistant)), "nothing shown as a result yet");
    assert.equal(await lp.evaluate(`window.__wake.active`), 1);
    assert.equal(await lp.evaluate(`window.__wake.requests`), before + 1);
    await lp.evaluate(`window.__next()`);
    await lp.waitFor(`/Extracted data — po\\.pdf/.test(${lastAssistant}) && ${idle}`, { label: "result rendered" });
    assert.match(await lp.evaluate(lastAssistant), /\| Document number \| PO-7781 \| High ✓/);
    await lp.waitFor(`window.__wake.active === 0`, { label: "released" });
  });

  it("an extraction stream that ends without a result, returns a malformed result, or reports an error shows a message — never a table", async () => {
    await lp.evaluate(`window.__holdExtract = false`);
    const cases = [
      ["cut", /The extraction did not complete, so no data is shown/],
      ["malformed", /The extraction result could not be read/],
      ["error", /longer than the AI assistant is allowed to write/],
    ];
    for (const [mode, message] of cases) {
      await lp.evaluate(`window.__extractMode = ${JSON.stringify(mode)}`);
      await lp.click(chip("Extract data"));
      await lp.waitFor(`/⚠️/.test(${lastAssistant}) && ${idle}`, { label: `extract ${mode}` });
      const text = await lp.evaluate(lastAssistant);
      assert.match(text, message, mode);
      assert.ok(!/Extracted data —/.test(text), `${mode}: no partial table`);
    }
    assert.equal(await lp.evaluate(`window.__wake.active`), 0, "released after errors");
    await lp.evaluate(`window.__extractMode = "ok"`);
  });

  it("Screen Wake Lock: a denied or unsupported lock never blocks a request; it is re-acquired when the tab is visible again and released on Stop", async () => {
    // Denied by the browser: the request still runs to the end.
    await lp.evaluate(`window.__wake.mode = "deny"; window.__streamMode = "ok"`);
    await ask("Denied lock?");
    await lp.waitFor(`/## Summary/.test(${lastAssistant})`, { label: "running despite denial" });
    await lp.evaluate(`window.__release()`);
    await lp.waitFor(`/PO-7781 from Acme Textiles/.test(${lastAssistant}) && ${idle}`, { label: "done despite denial" });
    // Unsupported browser (no navigator.wakeLock): same.
    await lp.evaluate(`window.__wakeStub = navigator.wakeLock; Object.defineProperty(navigator, "wakeLock", { configurable: true, value: undefined })`);
    await ask("No wake lock API?");
    await lp.waitFor(`/## Summary/.test(${lastAssistant})`, { label: "running without the API" });
    await lp.evaluate(`window.__release()`);
    await lp.waitFor(`/PO-7781 from Acme Textiles/.test(${lastAssistant}) && ${idle}`, { label: "done without the API" });
    // Supported again: dropped by the browser (tab hidden) -> re-acquired on visibilitychange while running; Stop releases it.
    await lp.evaluate(`Object.defineProperty(navigator, "wakeLock", { configurable: true, value: window.__wakeStub }); window.__wake.mode = "ok"; window.__streamMode = "progress"`);
    const requestsBefore = await lp.evaluate(`window.__wake.requests`);
    await ask("Keep awake?");
    await lp.waitFor(`window.__wake.active === 1`, { label: "acquired" });
    await lp.evaluate(`window.__wake.last.release()`); // the browser drops it
    await lp.waitFor(`window.__wake.active === 0`, { label: "dropped" });
    await lp.evaluate(`document.dispatchEvent(new Event("visibilitychange"))`);
    await lp.waitFor(`window.__wake.active === 1 && window.__wake.requests === ${requestsBefore + 2}`, { label: "re-acquired while the request runs" });
    await lp.click(sendButton); // Stop
    await lp.waitFor(`/Stopped\\./.test(${lastAssistant}) && ${idle} && window.__wake.active === 0`, { label: "released on Stop" });
    // After the request: becoming visible again does NOT take a lock.
    await lp.evaluate(`document.dispatchEvent(new Event("visibilitychange"))`);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(await lp.evaluate(`window.__wake.active`), 0);
  });
});

// ── Copy (below each reply) ───────────────────────────────────────────────────────────────
describe("AI Chat V2 — Copy response", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  let lp;
  after(async () => { if (lp) await lp.close(); });
  const attach = (name) =>
    lp.evaluate(`(() => { const input = document.getElementById("file-upload"); const dt = new DataTransfer();
      dt.items.add(new File(["%PDF-1.4 sample"], ${JSON.stringify(name)}, { type: "application/octet-stream" }));
      input.files = dt.files; input.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
  const chip = (label) => `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
  const lastAssistant = `(() => { const b = [...document.querySelectorAll('[role="log"] .prose')]; return b.length ? b[b.length - 1].textContent : ""; })()`;
  const lastCopy = `[...document.querySelectorAll('button[aria-label="Copy response"]')].pop()`;
  const idle = `!!document.querySelector('button[aria-label="Send message"]')`;
  const toasts = () => lp.evaluate(`window.__toasts || []`);

  it("is disabled while the reply is still being written, then copies the COMPLETE reply as plain text", async () => {
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "ai-chat-v2.harness.tsx"), { stubs: STUBS });
    lp = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${FAKE_BACKEND}</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await lp.waitFor(`!!document.getElementById("file-upload")`, { label: "composer rendered" });
    await attach("po.pdf");
    await lp.waitFor(`!!${chip("Summarize")} && !document.querySelector('.animate-spin')`, { label: "ready" });
    await lp.click(chip("Summarize"));
    await lp.waitFor(`/## Summary/.test(${lastAssistant})`, { label: "first part streamed" });
    assert.equal(await lp.evaluate(`${lastCopy}.disabled`), true, "no copy of a half-written reply");
    await lp.evaluate(`window.__release()`);
    await lp.waitFor(`/PO-7781 from Acme Textiles/.test(${lastAssistant}) && ${idle} && !${lastCopy}.disabled`, { label: "reply complete" });
    await lp.click(lastCopy);
    await lp.waitFor(`window.__clip.written.length === 1`, { label: "copied" });
    assert.equal(await lp.evaluate(`window.__clip.written[0]`), "Summary\n- PO-7781 from Acme Textiles", "whole reply, Markdown markup removed");
    assert.deepEqual((await toasts()).at(-1), ["success", "Copied"]);
  });

  it("tables are copied with every cell, as tab-separated rows (escaped | restored, no Markdown separators)", async () => {
    await lp.click(chip("Extract data"));
    await lp.waitFor(`/Extracted data — po\\.pdf/.test(${lastAssistant}) && ${idle}`, { label: "extraction shown" });
    await lp.click(lastCopy);
    await lp.waitFor(`window.__clip.written.length === 2`, { label: "copied" });
    const text = await lp.evaluate(`window.__clip.written[1]`);
    assert.match(text, /^Extracted data — po\.pdf/);
    assert.ok(text.includes("Document number\tPO-7781\tHigh ✓\t“PO No: PO-7781” (p. 1)"), "field row: all cells, tab-separated");
    assert.ok(text.includes("Total amount\t4,200\tLow ⚠️ unverified"), "numbers copied as shown");
    assert.ok(text.includes("Cotton twill | 240gsm"), "escaped pipe inside a cell restored");
    assert.ok(!/\|\s*-{3}/.test(text) && !text.includes("**"), "no Markdown table separators or bold markers");
    assert.match(text, /Tax amount/, "missing-field list included");
  });

  it("an earlier reply copies its own full text (not the latest or a stale snapshot)", async () => {
    await lp.evaluate(`[...document.querySelectorAll('button[aria-label="Copy response"]')][0].click()`);
    await lp.waitFor(`window.__clip.written.length === 3`, { label: "copied" });
    assert.equal(await lp.evaluate(`window.__clip.written[2]`), "Summary\n- PO-7781 from Acme Textiles");
  });

  it("clipboard permission denied -> fallback copy; when no copy method works -> 'Copy failed', never 'Copied'", async () => {
    await lp.evaluate(`window.__clip.mode = "deny"; window.__clip.exec = "ok"; window.__toasts = []`);
    await lp.click(lastCopy);
    await lp.waitFor(`window.__clip.fallback.length === 1`, { label: "fallback used" });
    assert.match(await lp.evaluate(`window.__clip.fallback[0]`), /^Extracted data — po\.pdf/);
    assert.deepEqual((await toasts()).at(-1), ["success", "Copied"]);
    assert.equal(await lp.evaluate(`document.querySelectorAll("textarea[readonly]").length`), 0, "fallback element removed");

    await lp.evaluate(`window.__clip.exec = "fail"; window.__toasts = []`);
    await lp.click(lastCopy);
    await lp.waitFor(`(window.__toasts || []).length === 1`, { label: "feedback" });
    assert.deepEqual((await toasts())[0], ["error", "Copy failed — select the text and copy it manually."]);
    await lp.evaluate(`window.__clip.mode = "ok"; window.__clip.exec = "ok"`);
  });
});

// ── Conversation history (browser-local, per signed-in user) ───────────────────────────────
describe("AI Chat V2 — conversation history (saved in this browser)", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  const pages = [];
  after(async () => { for (const p of pages) await p.close().catch(() => {}); });
  const KEY = (uid) => `nexus-ai-chat-v2:${uid}`;
  let js;
  /** A fresh page = a fresh browser tab after a refresh: optional signed-in user, seeded storage, route id. */
  async function openChat({ user = "u1", seed = {}, params = {} } = {}) {
    js ??= bundle(path.join(FRONTEND, "scripts", "fixtures", "ai-chat-v2.harness.tsx"), { stubs: STUBS });
    const pre = `${user ? `localStorage.setItem("user", ${JSON.stringify(JSON.stringify({ id: user, name: user }))});` : ""}
      ${Object.entries(seed).map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join("\n")}
      window.__params = ${JSON.stringify(params)};`;
    const p = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${pre}</script><script>${FAKE_BACKEND}</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    pages.push(p);
    await p.waitFor(`!!document.getElementById("file-upload")`, { label: "composer rendered" });
    return p;
  }
  const attach = (p, name) =>
    p.evaluate(`(() => { const input = document.getElementById("file-upload"); const dt = new DataTransfer();
      dt.items.add(new File(["%PDF-1.4 sample"], ${JSON.stringify(name)}, { type: "application/octet-stream" }));
      input.files = dt.files; input.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
  const chip = (label) => `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
  const lastAssistant = `(() => { const b = [...document.querySelectorAll('[role="log"] .prose')]; return b.length ? b[b.length - 1].textContent : ""; })()`;
  const idle = `!!document.querySelector('button[aria-label="Send message"]')`;
  const items = (p) => p.evaluate(`[...document.querySelectorAll('nav[aria-label="Conversations"] [data-conversation-id] a')].map((a) => ({ title: a.textContent.trim(), full: a.title, href: a.getAttribute("href"), active: a.classList.contains("bg-muted"), truncates: a.classList.contains("truncate") }))`);
  const stored = (p, uid = "u1") => p.evaluate(`JSON.parse(localStorage.getItem(${JSON.stringify(KEY(uid))}) || "[]")`);
  const ask = async (p, text) => {
    await p.click(`document.querySelector("textarea")`);
    await p.type(text);
    await p.click(`document.querySelector('button[aria-label="Send message"]')`);
  };
  let savedJson = "";
  let savedId = "";

  it("the first message creates a saved conversation with a real title from it; the sidebar shows it (no sample chats)", async () => {
    const p = await openChat();
    assert.equal(await p.evaluate(`document.querySelector('[data-testid="history-storage-note"]').textContent`), "Saved in this browser only.");
    assert.deepEqual(await items(p), [], "no hard-coded sample conversations");
    await attach(p, "CARDI HT BA OCONNELLA-en.pdf");
    await p.waitFor(`!!${chip("Summarize")} && !document.querySelector('.animate-spin')`, { label: "ready" });
    await p.click(chip("Summarize"));
    await p.waitFor(`/## Summary/.test(${lastAssistant})`, { label: "streaming" });
    // While the reply is being written only the question is saved (never a half-written answer).
    const during = await stored(p);
    assert.equal(during.length, 1);
    assert.deepEqual(during[0].messages.map((m) => m.role), ["user"]);
    await p.evaluate(`window.__release()`);
    await p.waitFor(`/PO-7781 from Acme Textiles/.test(${lastAssistant}) && ${idle}`, { label: "done" });
    await p.waitFor(`JSON.parse(localStorage.getItem(${JSON.stringify(KEY("u1"))}) || "[]")[0]?.messages.length === 2`, { label: "saved" });
    const [conv] = await stored(p);
    assert.equal(conv.title, "CARDI HT BA OCONNELLA-en — Summary");
    assert.equal(conv.titleSource, "auto");
    assert.equal(conv.messages[1].content, "## Summary\n- PO-7781 from Acme Textiles", "the complete reply");
    assert.deepEqual(conv.messages[0].files.map((f) => [f.name, f.info.id]), [["CARDI HT BA OCONNELLA-en.pdf", "f-CARDI HT BA OCONNELLA-en.pdf"]], "document reference kept (not its contents)");
    const [item] = await items(p);
    assert.equal(item.title, "CARDI HT BA OCONNELLA-en — Summary");
    assert.equal(item.full, item.title, "full title on hover");
    assert.ok(item.truncates, "long titles are cut visually, not in storage");
    assert.ok(item.active, "the open conversation is highlighted");
    savedJson = JSON.stringify([conv]);
    savedId = conv.id;
    // A typed question gets a title from the question itself.
    await p.evaluate(`window.__streamMode = "ok"`);
  });

  it("after a refresh, opening the conversation restores exactly its messages and its document context", async () => {
    const p = await openChat({ seed: { [KEY("u1")]: savedJson }, params: { id: savedId } });
    await p.waitFor(`/PO-7781 from Acme Textiles/.test(${lastAssistant})`, { label: "restored" });
    assert.match(await p.evaluate(`document.querySelector('[role="log"]').textContent`), /Summarize this document\./);
    assert.ok(await p.evaluate(`!!${chip("Summarize")}`), "the conversation's document is still the context");
    const [item] = await items(p);
    assert.ok(item.active);
    await ask(p, "What is the total?");
    await p.waitFor(`window.__requests.some((r) => r.url.endsWith("/chat/stream") && r.body.message === "What is the total?")`, { label: "follow-up sent" });
    const [req] = await p.evaluate(`window.__requests.filter((r) => r.url.endsWith("/chat/stream"))`);
    assert.deepEqual(req.body.fileIds, ["f-CARDI HT BA OCONNELLA-en.pdf"]);
    assert.equal(req.body.history.length, 2, "the restored turns are the history");
    await p.evaluate(`window.__release()`);
    await p.waitFor(idle, { label: "answered" });
    await p.waitFor(`JSON.parse(localStorage.getItem(${JSON.stringify(KEY("u1"))}))[0].messages.length === 4`, { label: "follow-up saved to the same conversation" });
    assert.equal((await stored(p)).length, 1, "no new conversation was created");

    // New Chat: a separate conversation; nothing of the first one is shown or mixed in.
    await p.click(`[...document.querySelectorAll("a")].find((a) => a.textContent.trim() === "New Chat")`);
    assert.ok((await p.evaluate(`window.__navigations || []`)).includes("/apps/ai-chat-v2"));
  });

  it("New Chat starts a separate conversation; the two never share messages", async () => {
    const p = await openChat({ seed: { [KEY("u1")]: savedJson } });
    await ask(p, "Hello there, second chat");
    await p.evaluate(`window.__release()`);
    await p.waitFor(`/PO-7781 from Acme Textiles/.test(${lastAssistant}) && ${idle}`, { label: "second chat answered" });
    await p.click(`[...document.querySelectorAll("a")].find((a) => a.textContent.trim() === "New Chat")`);
    await p.waitFor(`!document.querySelector('[role="log"] .prose')`, { label: "screen reset" });
    await ask(p, "Third chat question");
    await p.evaluate(`window.__release()`);
    await p.waitFor(idle, { label: "third chat answered" });
    await p.waitFor(`JSON.parse(localStorage.getItem(${JSON.stringify(KEY("u1"))})).length === 3`, { label: "three conversations" });
    const list = await stored(p);
    const titles = list.map((c) => c.title).sort();
    assert.deepEqual(titles, ["CARDI HT BA OCONNELLA-en — Summary", "Hello there, second chat", "Third chat question"].sort());
    const third = list.find((c) => c.title === "Third chat question");
    assert.deepEqual(third.messages.map((m) => m.content.slice(0, 19)), ["Third chat question", "## Summary\n- PO-778"]);
    const [req] = await p.evaluate(`window.__requests.filter((r) => r.url.endsWith("/chat/stream") && r.body.message === "Third chat question")`);
    assert.deepEqual(req.body.history, [], "no history from the previous chat");
    assert.equal(req.body.fileIds, undefined, "no documents from the previous chat");
  });

  it("an id that is not saved in this browser opens an empty chat with a notice — never another conversation", async () => {
    const p = await openChat({ seed: { [KEY("u1")]: savedJson }, params: { id: "mock-1" } });
    await p.waitFor(`!!document.querySelector('[data-testid="conversation-not-found"]')`, { label: "notice" });
    assert.equal(await p.evaluate(`document.querySelectorAll('[role="log"] .prose').length`), 0);
  });

  it("per-user isolation: another signed-in user sees none of the first user's conversations; signed out nothing is saved", async () => {
    const other = await openChat({ user: "u2", seed: { [KEY("u1")]: savedJson } });
    assert.deepEqual(await items(other), []);
    assert.match(await other.evaluate(`document.getElementById("root").textContent`), /No conversations yet\./);
    const anon = await openChat({ user: null });
    assert.equal(await anon.evaluate(`document.querySelector('[data-testid="history-storage-note"]').textContent`), "Sign in to save conversations.");
    await ask(anon, "Anonymous question");
    await anon.evaluate(`window.__release()`);
    await anon.waitFor(idle, { label: "answered" });
    assert.equal(await anon.evaluate(`Object.keys(localStorage).filter((k) => k.startsWith("nexus-ai-chat-v2:")).length`), 0);
  });

  it("Rename and Delete act on exactly the chosen conversation, with feedback; mock controls are gone", async () => {
    const two = JSON.stringify([
      { id: "c-1", title: "First conversation", titleSource: "auto", createdAt: Date.now() - 1000, updatedAt: Date.now() - 1000, messages: [{ id: "m1", role: "user", content: "one" }] },
      { id: "c-2", title: "Second conversation", titleSource: "auto", createdAt: Date.now(), updatedAt: Date.now(), messages: [{ id: "m2", role: "user", content: "two" }] },
    ]);
    const p = await openChat({ seed: { [KEY("u1")]: two } });
    const text = await p.evaluate(`document.getElementById("root").textContent`); // the rendered app only (not the page's script source)
    for (const gone of ["Explore", "Library", "Upgrade", "Pro Plan", "Share", "Pin the chat"]) assert.ok(!text.includes(gone), `${gone} removed`);
    assert.equal(await p.evaluate(`[...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "History").length`), 0);

    const actions = (title) => `document.querySelector('button[aria-label="Actions for ${title}"]')`;
    const menuItem = (label) => `[...document.querySelectorAll('[role="menuitem"]')].find((m) => m.textContent.trim() === ${JSON.stringify(label)})`;
    await p.click(actions("First conversation"));
    await p.waitFor(`!!${menuItem("Rename")}`, { label: "menu" });
    assert.deepEqual(await p.evaluate(`[...document.querySelectorAll('[role="menuitem"]')].map((m) => m.textContent.trim())`), ["Rename", "Delete"]);
    await p.click(menuItem("Rename"));
    await p.waitFor(`!!document.querySelector('input[aria-label="Conversation title"]')`, { label: "rename dialog" });
    await p.evaluate(`(() => { const i = document.querySelector('input[aria-label="Conversation title"]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(i, "Renamed BOM review"); i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await p.click(`[...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === "Save")`);
    await p.waitFor(`(window.__toasts || []).some(([k, m]) => k === "success" && m === "Conversation renamed")`, { label: "renamed" });
    let list = await stored(p);
    assert.deepEqual(list.map((c) => [c.id, c.title, c.titleSource]).sort(), [["c-1", "Renamed BOM review", "user"], ["c-2", "Second conversation", "auto"]]);

    await p.click(actions("Second conversation"));
    await p.waitFor(`!!${menuItem("Delete")}`, { label: "menu" });
    await p.click(menuItem("Delete"));
    await p.waitFor(`[...document.querySelectorAll('[role="alertdialog"] button')].some((b) => b.textContent.trim() === "Delete")`, { label: "confirm" });
    assert.match(await p.evaluate(`document.querySelector('[role="alertdialog"]').textContent`), /Second conversation.*Its documents stay in your files/);
    await p.click(`[...document.querySelectorAll('[role="alertdialog"] button')].find((b) => b.textContent.trim() === "Delete")`);
    await p.waitFor(`(window.__toasts || []).some(([k, m]) => k === "success" && m === "Conversation deleted")`, { label: "deleted" });
    list = await stored(p);
    assert.deepEqual(list.map((c) => c.id), ["c-1"], "only the chosen conversation was deleted");
    assert.deepEqual((await items(p)).map((i) => i.title), ["Renamed BOM review"]);
  });

  it("search filters the conversations by title", async () => {
    const two = JSON.stringify([
      { id: "c-1", title: "CARDI BOM review", titleSource: "auto", createdAt: 1, updatedAt: Date.now(), messages: [{ id: "m1", role: "user", content: "x" }] },
      { id: "c-2", title: "Invoice question", titleSource: "auto", createdAt: 1, updatedAt: Date.now(), messages: [{ id: "m2", role: "user", content: "y" }] },
    ]);
    const p = await openChat({ seed: { [KEY("u1")]: two } });
    await p.click(`document.querySelector('input[aria-label="Search chats"]')`);
    await p.type("bom");
    await p.waitFor(`document.querySelectorAll('nav[aria-label="Conversations"] [data-conversation-id]').length === 1`, { label: "filtered" });
    assert.deepEqual((await items(p)).map((i) => i.title), ["CARDI BOM review"]);
  });
});

// ── Extract BOM (Bill of Materials profile) ────────────────────────────────────────────────
describe("AI Chat V2 — Extract BOM", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  let lp;
  after(async () => { if (lp) await lp.close(); });
  const chip = (label) => `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
  const lastAssistant = `(() => { const b = [...document.querySelectorAll('[role="log"] .prose')]; return b.length ? b[b.length - 1].textContent : ""; })()`;
  const idle = `!!document.querySelector('button[aria-label="Send message"]')`;

  it("renders every group with GSM as a specification, the stated qty, 'Not specified' for absent values and unverified values flagged; an incomplete BOM says so first", async () => {
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "ai-chat-v2.harness.tsx"), { stubs: STUBS });
    lp = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${FAKE_BACKEND}</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await lp.waitFor(`!!document.getElementById("file-upload")`, { label: "composer rendered" });
    await lp.evaluate(`(() => { const input = document.getElementById("file-upload"); const dt = new DataTransfer();
      dt.items.add(new File(["%PDF-1.4 sample"], "techpack.pdf", { type: "application/octet-stream" }));
      input.files = dt.files; input.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await lp.waitFor(`!!${chip("Extract BOM")} && !document.querySelector('.animate-spin')`, { label: "ready" });
    await lp.click(chip("Extract BOM"));
    await lp.waitFor(`/Bill of Materials — techpack\.pdf/.test(${lastAssistant}) && ${idle}`, { label: "BOM rendered" });
    const [req] = await lp.evaluate(`window.__requests.filter((r) => r.url.endsWith("/extract/stream"))`);
    assert.deepEqual(req.body, { fileId: "f-techpack.pdf", profile: "bom" });
    const md = await lp.evaluate(lastAssistant);
    assert.match(md, /Read from Page 4, Page 5 \(the Bill of Materials pages\)\./);
    assert.match(md, /Complete:\*\* 4 entries of 4 listed in the document, 4 groups declared\./);
    for (const g of ["FABRIC (1 of 1)", "TREATMENT (1 of 1)", "ACCESSORIES (1 of 1)", "ARTWORK (1 of 1)"]) assert.ok(md.includes(g), g);
    // Markdown source: document text is escaped in table cells ("\#" renders as "#").
    assert.ok(md.includes("| Outer Shell | \\#DEMO/KNIT/FLEECE/001 | Not specified | Not specified | 80% Cotton, 20% Polyester | 280 gsm | 0 | Not specified | NAVY 3 - Swatch | 4 | ✓ |"), "GSM in Specification, Common Qty as stated, consumption Not specified");
    assert.ok(md.includes("| Finishing | Not specified | ENZYME WASH |"), "the short treatment row is shown");
    assert.match(md, /⚠️ check: composition/);
    assert.match(md, /not a confirmed per-garment consumption/);
    assert.match(md, /GSM \/ fabric weight is a specification, not a consumption/);

    await lp.evaluate(`window.__bomComplete = false`);
    await lp.click(chip("Extract BOM"));
    await lp.waitFor(`/Incomplete:/.test(${lastAssistant}) && ${idle}`, { label: "incomplete BOM" });
    const inc = await lp.evaluate(lastAssistant);
    assert.ok(inc.indexOf("Incomplete:") < inc.indexOf("FABRIC"), "the incompleteness is stated before the tables");
    assert.match(inc, /3 entries extracted of 4 listed in the document\. Do not rely on this list as the full BOM\./);
    assert.match(inc, /Groups with no extracted entries:\*\* TREATMENT/);
  });
});

// ── Model selector: local + administrator-configured external providers ────────────────────
describe("AI Chat V2 — model selector and external-provider consent", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  const pages = [];
  after(async () => { for (const p of pages) await p.close().catch(() => {}); });
  const MODELS = [
    { id: "local", label: "Qwen3 4B (self-hosted)", kind: "local", available: true, reason: null, models: [{ id: "qwen3-4b-instruct-2507", label: "Qwen3 4B (self-hosted)" }], billing: "Runs on the company server. No external API cost; documents stay on the company server." },
    { id: "openai", label: "OpenAI", kind: "external", available: false, reason: "Not configured: the administrator has not set AI_OPENAI_API_KEY on the server.", models: [], billing: "x" },
    { id: "anthropic", label: "Anthropic", kind: "external", available: true, reason: null, models: [{ id: "claude-approved", label: "claude-approved" }], billing: "External service: messages and documents are sent to Anthropic and usage is billed to the organization's Anthropic API account." },
    { id: "google", label: "Google", kind: "external", available: false, reason: "Not configured: no approved models (AI_GOOGLE_MODELS) on the server.", models: [], billing: "x" },
  ];
  let js;
  async function openChat({ seed = {}, params = {} } = {}) {
    js ??= bundle(path.join(FRONTEND, "scripts", "fixtures", "ai-chat-v2.harness.tsx"), { stubs: STUBS });
    const pre = `localStorage.setItem("user", ${JSON.stringify(JSON.stringify({ id: "u1" }))});
      ${Object.entries(seed).map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join("\n")}
      window.__params = ${JSON.stringify(params)}; window.__models = ${JSON.stringify(MODELS)};`;
    const p = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${pre}</script><script>${FAKE_BACKEND}</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    pages.push(p);
    await p.waitFor(`!!document.getElementById("file-upload")`, { label: "composer rendered" });
    await p.waitFor(`window.__requests.some((r) => r.url.endsWith("/models"))`, { label: "models loaded" });
    return p;
  }
  const trigger = `document.querySelector('button[aria-label="AI model"]')`;
  const options = (p) => p.evaluate(`[...document.querySelectorAll('[role=option]')].map((o) => [o.textContent.trim(), o.getAttribute('aria-disabled') === 'true' || o.hasAttribute('data-disabled')])`);
  const choose = async (p, label) => {
    await p.click(trigger);
    await p.waitFor(`document.querySelectorAll('[role=option]').length > 1`, { label: "model options" });
    await p.evaluate(`(() => { const o = [...document.querySelectorAll('[role=option]')].find((x) => x.textContent.trim() === ${JSON.stringify(label)});
      o.focus(); o.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
    await p.waitFor(`!document.querySelector('[role=listbox]')`, { label: "closed" });
  };
  const EXT = "Anthropic · claude-approved — external, billed";
  const chip = (label) => `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
  const idle = `!!document.querySelector('button[aria-label="Send message"]')`;
  const chats = (p) => p.evaluate(`window.__requests.filter((r) => r.url.endsWith("/chat/stream"))`);
  const ask = async (p, text) => {
    await p.click(`document.querySelector("textarea")`);
    await p.type(text);
    await p.click(`document.querySelector('button[aria-label="Send message"]')`);
  };
  const consentButton = (label) => `[...document.querySelectorAll('[data-testid="external-consent"] button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;

  it("lists the local model and approved external models; unconfigured providers are shown but cannot be chosen", async () => {
    const p = await openChat();
    await p.click(trigger);
    await p.waitFor(`document.querySelectorAll('[role=option]').length > 1`, { label: "options" });
    assert.deepEqual(await options(p), [
      ["Qwen3 4B (self-hosted)", false],
      ["OpenAI — not configured", true],
      [EXT, false],
      ["Google — not configured", true],
    ]);
    assert.ok(!(await p.evaluate(`document.getElementById("root").innerHTML`)).match(/SECRET|api[_-]?key/i), "no key in the page");
  });

  it("an external model asks for consent once per conversation; Cancel sends nothing; then requests carry provider, model and consent", async () => {
    const p = await openChat();
    await choose(p, EXT);
    await p.waitFor(`!!document.querySelector('[data-testid="model-billing-note"]')`, { label: "billing note" });
    await p.evaluate(`(() => { const input = document.getElementById("file-upload"); const dt = new DataTransfer();
      dt.items.add(new File(["%PDF-1.4 sample"], "po.pdf", { type: "application/octet-stream" }));
      input.files = dt.files; input.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await p.waitFor(`!!${chip("Summarize")} && !document.querySelector('.animate-spin')`, { label: "ready" });
    await p.click(chip("Summarize"));
    await p.waitFor(`!!document.querySelector('[data-testid="external-consent"]')`, { label: "consent dialog" });
    const text = await p.evaluate(`document.querySelector('[data-testid="external-consent"]').textContent`);
    assert.match(text, /Send this conversation to Anthropic\?/);
    assert.match(text, /messages and the attached documents will be sent to Anthropic's servers, outside the company server/);
    assert.match(text, /billed to the organization's Anthropic API account/);
    await p.click(consentButton("Cancel"));
    await p.waitFor(`!document.querySelector('[data-testid="external-consent"]')`, { label: "dialog closed" });
    assert.equal((await chats(p)).length, 0, "Cancel: nothing was sent");

    await p.click(chip("Summarize"));
    await p.waitFor(`!!${consentButton("Send to Anthropic")}`, { label: "consent again" });
    await p.click(consentButton("Send to Anthropic"));
    await p.waitFor(`window.__requests.filter((r) => r.url.endsWith("/chat/stream")).length === 1`, { label: "sent" });
    await p.evaluate(`window.__release()`);
    await p.waitFor(idle, { label: "done" });
    const [first] = await chats(p);
    assert.deepEqual([first.body.provider, first.body.model, first.body.externalConsent, first.body.mode], ["anthropic", "claude-approved", true, "summary"]);

    await ask(p, "And the total?");
    await p.waitFor(`window.__requests.filter((r) => r.url.endsWith("/chat/stream")).length === 2`, { label: "follow-up sent without asking again" });
    assert.equal(await p.evaluate(`!!document.querySelector('[data-testid="external-consent"]')`), false);
    await p.evaluate(`window.__release()`);
    await p.waitFor(idle, { label: "done" });

    // Extraction always stays local: no provider in its request.
    await p.click(chip("Extract data"));
    await p.waitFor(`window.__requests.some((r) => r.url.endsWith("/extract/stream"))`, { label: "extract sent" });
    const [ex] = await p.evaluate(`window.__requests.filter((r) => r.url.endsWith("/extract/stream"))`);
    assert.deepEqual(ex.body, { fileId: "f-po.pdf" });
    await p.waitFor(idle, { label: "extract done" });

    // The conversation remembers its model and consent.
    const [conv] = await p.evaluate(`JSON.parse(localStorage.getItem("nexus-ai-chat-v2:u1"))`);
    assert.deepEqual([conv.model, conv.consents], [{ provider: "anthropic", model: "claude-approved" }, ["anthropic"]]);

    // New Chat: consent is per conversation — asked again.
    await p.click(`[...document.querySelectorAll("a")].find((a) => a.textContent.trim() === "New Chat")`);
    await p.waitFor(`!document.querySelector('[role="log"] .prose')`, { label: "new chat" });
    await ask(p, "New conversation question");
    await p.waitFor(`!!document.querySelector('[data-testid="external-consent"]')`, { label: "asked again for the new conversation" });
    await p.click(consentButton("Cancel"));
  });

  it("an external failure is shown — the model is NOT switched to another provider or the local model", async () => {
    const p = await openChat();
    await choose(p, EXT);
    await p.evaluate(`window.__streamMode = "error"`);
    await ask(p, "Hello?");
    await p.waitFor(`!!${consentButton("Send to Anthropic")}`, { label: "consent" });
    await p.click(consentButton("Send to Anthropic"));
    await p.waitFor(`/⚠️/.test([...document.querySelectorAll('[role="log"] .prose')].pop()?.textContent || "") && ${idle}`, { label: "error shown" });
    await p.evaluate(`window.__streamMode = "ok"`);
    await ask(p, "Again?");
    await p.waitFor(`window.__requests.filter((r) => r.url.endsWith("/chat/stream")).length === 2`, { label: "second request" });
    const [, second] = await chats(p);
    assert.deepEqual([second.body.provider, second.body.model], ["anthropic", "claude-approved"], "still the user's choice");
    await p.evaluate(`window.__release()`);
  });

  it("saved conversations keep their model; older ones without a model open on the local model", async () => {
    const convs = JSON.stringify([
      { id: "c-ext", title: "External chat", titleSource: "auto", createdAt: 1, updatedAt: Date.now(), messages: [{ id: "m1", role: "user", content: "x" }], model: { provider: "anthropic", model: "claude-approved" }, consents: ["anthropic"] },
      { id: "c-old", title: "Old chat", titleSource: "auto", createdAt: 1, updatedAt: Date.now() - 5, messages: [{ id: "m2", role: "user", content: "y" }] },
    ]);
    const ext = await openChat({ seed: { "nexus-ai-chat-v2:u1": convs }, params: { id: "c-ext" } });
    await ext.waitFor(`${trigger}.textContent.includes("claude-approved")`, { label: "external model restored" });
    await ask(ext, "Follow-up");
    await ext.waitFor(`window.__requests.some((r) => r.url.endsWith("/chat/stream"))`, { label: "sent without re-asking (consent saved)" });
    const [req] = await chats(ext);
    assert.equal(req.body.provider, "anthropic");
    await ext.evaluate(`window.__release()`);
    const old = await openChat({ seed: { "nexus-ai-chat-v2:u1": convs }, params: { id: "c-old" } });
    await old.waitFor(`${trigger}.textContent.includes("Qwen3 4B")`, { label: "local for old conversations" });
  });

  it("a saved conversation whose model the server no longer offers (e.g. a placeholder id) is shown as unavailable; nothing is sent and the model is not switched", async () => {
    const convs = JSON.stringify([
      { id: "c-gone", title: "Gone model", titleSource: "auto", createdAt: 1, updatedAt: Date.now(), messages: [{ id: "m1", role: "user", content: "x" }], model: { provider: "openai", model: "YOUR_OPENAI_MODEL_ID" }, consents: ["openai"] },
    ]);
    const p = await openChat({ seed: { "nexus-ai-chat-v2:u1": convs }, params: { id: "c-gone" } });
    await p.waitFor(`${trigger}.textContent.includes("OpenAI — selected model not available")`, { label: "unavailable shown" });
    assert.equal(await p.evaluate(`!!document.querySelector('[data-testid="model-billing-note"]')`), false, "no 'billed' note for a model that cannot be used");
    await ask(p, "Hello?");
    await p.waitFor(`(window.__toasts || []).some(([k, m]) => k === "error" && /not available on this server/.test(m))`, { label: "told to choose another model" });
    assert.equal((await chats(p)).length, 0, "nothing was sent");
    assert.match(await p.evaluate(`${trigger}.textContent`), /selected model not available/, "not silently switched to another model");
  });
});
