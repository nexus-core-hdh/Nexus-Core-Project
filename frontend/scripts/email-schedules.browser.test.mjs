// Communication → Email Accounts and Reports → Scheduled Reports: the REAL pages in the REAL workspace tab system
// (fixtures/plm-templates-workspace.harness.tsx) with the app's real CSS, in React.StrictMode. Stubbed: next/navigation,
// company-path, the generated registry (these two screens) and the NexusCore API (an in-memory backend, window.__srv,
// answering by method + path and recording every request in window.__req).
// Covers: the account list never shows a credential; adding an account sends the password once; Test shows the server's
// verdict; Disconnect / Run now / Resume / Delete / ambiguous Retry only after confirmation (and Cancel sends nothing);
// the encryption-key warning; the dashboard's real counts; the schedule form's request (report, prompt answers, weekly
// rule, recipients split, sender); buttons follow the user's rights.
//   Run: node --test scripts/email-schedules.browser.test.mjs      Screenshots: ES_SHOT_DIR=<folder>
import assert from "node:assert/strict";
import path from "node:path";
import { afterEach, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";
import { compileAppCss } from "./grid-scroll-probe.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const ACCOUNTS = "/communication/email-accounts", SCHEDULES = "/reports/scheduled-reports";

const API_STUB = String.raw`
const req = (method, p, body) => {
  (window.__req = window.__req || []).push({ method, path: p, body: body === undefined ? undefined : JSON.parse(JSON.stringify(body)) });
  return new Promise((resolve, reject) => setTimeout(() => {
    try {
      const out = window.__srv(method, p, body);
      if (out && out.__error) { const e = new Error(out.__error); e.status = out.status || 400; reject(e); }
      else resolve(JSON.parse(JSON.stringify(out === undefined ? null : out)));
    } catch (e) { reject(e); }
  }, 5));
};
exports.api = {
  get: (p) => req("GET", p), post: (p, b) => req("POST", p, b), patch: (p, b) => req("PATCH", p, b),
  put: (p, b) => req("PUT", p, b), delete: (p) => req("DELETE", p),
};
const deep = (p) => new Proxy(function () {}, { get: (_t, k) => (k === "then" ? undefined : deep(p + "." + String(k))), apply: () => Promise.resolve([]) });
exports.plmApi = deep("plmApi"); exports.legacyErpApi = deep("legacyErpApi");`;

const STUBS = {
  "next/navigation": `
    const React = require("react");
    const L = (window.__loc = window.__loc || { path: "/", search: "" });
    const subs = new Set();
    const set = (url) => { const u = new URL(String(url), "http://app.local"); L.path = u.pathname; L.search = u.search.replace(/^\\?/, ""); subs.forEach((f) => f()); };
    window.history.replaceState = (_s, _t, url) => set(url);
    window.history.pushState = (_s, _t, url) => set(url);
    const snap = () => L.path + "?" + L.search;
    const useLoc = () => React.useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb); }, snap);
    exports.usePathname = () => { useLoc(); return L.path; };
    exports.useSearchParams = () => { const s = useLoc(); return React.useMemo(() => new URLSearchParams(L.search), [s]); };
    exports.useRouter = () => window.__router;
    exports.useParams = () => ({});
    exports.redirect = () => {}; exports.notFound = () => {};`,
  "@/lib/company-path": `
    const L = () => window.__loc || { path: "/", search: "" };
    exports.APP_HOME_PATH = "/default";
    exports.toBrowserPath = (p) => p; exports.stripCompanySlug = (p) => p; exports.withCompanySlug = (p) => p;
    exports.slugFromPathname = () => null; exports.getClientCompanySlug = () => null; exports.isAppPath = () => true;
    exports.currentAppPath = (s = true) => L().path + (s && L().search ? "?" + L().search : "");`,
  "./registry.generated": `
    exports.GENERATED_WORKSPACE_MODULES = [
      { path: "${ACCOUNTS}", Component: require("@/app/[company]/(auth)/communication/email-accounts/page").default },
      { path: "${SCHEDULES}", Component: require("@/app/[company]/(auth)/reports/scheduled-reports/page").default },
    ];
    exports.GENERATED_RECORD_ROUTES = [];`,
  "next/link": `const React = require("react"); module.exports = React.forwardRef(({ href, children, prefetch, ...p }, ref) => React.createElement("a", { ...p, ref, href: typeof href === "string" ? href : "#" }, children)); module.exports.default = module.exports;`,
  "@/lib/nexuscore-api": API_STUB,
  "@/lib/api": `const deep = (p) => new Proxy(function () {}, { get: (_t, k) => (k === "then" ? undefined : deep(p + "." + String(k))), apply: () => Promise.resolve([]) });
    exports.customerApi = { getCustomers: async () => [] };
    exports.settingsApi = { getCurrentSettings: async () => ({ tablePreferences: {} }), updateCurrentSettings: async () => ({}) };
    exports.uploadApi = deep("uploadApi"); exports.api = deep("api"); exports.API_BASE_URL = "/api/v1";`,
  "@/lib/auth": `exports.getAuthToken = () => "test"; exports.getCurrentUser = () => ({ id: "u1", branchId: "b1" });`,
  sonner: `const t = (kind) => (m) => (window.__toasts = window.__toasts || []).push([kind, String(m)]);
    exports.toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning") }); exports.Toaster = () => null;`,
};

// ── the fake backend (runs in the page). `state` is the JSON fixture below. ──
const SERVER = String.raw`
window.__srv = (method, full, body) => {
  const s = window.__state;
  const [p, q] = full.split("?");
  const qs = new URLSearchParams(q || "");
  const m = (re) => p.match(re);
  let x;
  if (method === "GET" && p === "/report-schedules/access") return s.access;
  // email accounts
  if (method === "GET" && p === "/email-accounts") return { accounts: s.accounts.filter((a) => qs.get("includeDisconnected") === "true" || a.status !== "disconnected"), rights: s.accountRights, encryptionReady: s.encryptionReady };
  if (method === "GET" && p === "/email-accounts/senders") return s.accounts.filter((a) => a.status !== "disconnected" && a.my.send).map(({ id, displayName, emailAddress, isDefault, status }) => ({ id, displayName, emailAddress, isDefault, status }));
  if (method === "POST" && p === "/email-accounts") {
    const a = { id: "acc-new", provider: "smtp", ...body, status: "untested", isDefault: false, lastTestAt: null, lastTestOk: null, lastError: null, hasCredential: true, my: { send: true, manage: true, read: true } };
    delete a.password; s.accounts.push(a); return a;
  }
  if ((x = m(/^\/email-accounts\/([^/]+)\/certificate$/)) && method === "GET") {
    const a = s.accounts.find((y) => y.id === x[1]);
    const sameServer = s.accounts.filter((y) => y.id !== a.id && y.status !== "disconnected" && y.smtpHost === a.smtpHost).map((y) => ({ id: y.id, emailAddress: y.emailAddress, trustsThis: y.tlsPinSha256 === s.cert.sha256 }));
    return { ...s.cert, pinned: a.tlsPinSha256 === s.cert.sha256, pinnedSha256: a.tlsPinSha256 || null, sameServer };
  }
  if ((x = m(/^\/email-accounts\/([^/]+)\/certificate\/trust$/))) {
    const a = s.accounts.find((y) => y.id === x[1]);
    if (method === "POST") {
      if (body.sha256 !== s.cert.sha256) return { __error: "different certificate", status: 409 };
      const pin = (y) => { y.tlsPinSha256 = body.sha256; y.tlsPinSubject = s.cert.subject; y.tlsPinnedAt = "2026-12-17T07:00:00.000Z"; };
      pin(a); const also = body.sameServer ? s.accounts.filter((y) => y.id !== a.id && y.smtpHost === a.smtpHost && y.tlsPinSha256 !== body.sha256) : [];
      also.forEach(pin); s.certFails = false; return { ...a, alsoTrusted: also.map((y) => y.emailAddress) };
    }
    else { a.tlsPinSha256 = null; }
    return a;
  }
  if ((x = m(/^\/email-accounts\/([^/]+)\/test$/)) && method === "POST") {
    const a = s.accounts.find((y) => y.id === x[1]);
    if (s.certFails && a.tlsPinSha256 !== s.cert.sha256) { a.status = "error"; a.lastError = "The mail server's security certificate is self-signed, so it cannot be trusted and nothing was sent."; return { ok: false, certificate: true, result: a.lastError, account: a }; }
    if (s.testFails) { a.status = "reauth-required"; a.lastError = "The mail server refused the user name or password"; return { ok: false, result: a.lastError, account: a }; }
    a.status = "active"; a.lastTestOk = true; a.lastTestAt = "2026-12-17T08:00:00.000Z"; a.lastError = null; return { ok: true, result: "Connection works", account: a };
  }
  if ((x = m(/^\/email-accounts\/([^/]+)\/access$/)) && method === "GET") return [];
  if ((x = m(/^\/email-accounts\/([^/]+)$/)) && method === "DELETE") {
    const a = s.accounts.find((y) => y.id === x[1]); a.status = "disconnected"; a.hasCredential = false; return { disconnected: true };
  }
  if (method === "GET" && p === "/users") return [];
  if (method === "GET" && p === "/roles") return [{ id: "r1", name: "Planner" }];
  // scheduled reports
  if (method === "GET" && p === "/report-schedules/dashboard") return s.dashboard;
  if (method === "GET" && p === "/report-schedules/reports") return s.reports;
  if ((x = m(/^\/report-schedules\/reports\/([^/]+)\/([^/]+)\/prompts$/))) return s.prompts[x[2]] || [];
  if (method === "GET" && p === "/report-schedules/runs") {
    const rows = s.runs.filter((r) => !qs.get("scheduleId") || r.scheduleId === qs.get("scheduleId"));
    return { rows, total: rows.length, page: 1, pageSize: 25, pageCount: 1 };
  }
  if ((x = m(/^\/report-schedules\/runs\/([^/]+)\/retry$/))) {
    const r = s.runs.find((y) => y.id === x[1]);
    if (r.deliveryStatus === "ambiguous" && !body?.confirmAmbiguous) return { __error: "This email may already have been delivered.", status: 409 };
    return { ...r, id: "run-retry", status: "succeeded", deliveryStatus: "sent", errorMessage: null };
  }
  if (method === "GET" && p === "/report-schedules") {
    const st = qs.get("status");
    return s.schedules.filter((y) => !st || st === "all" || (st === "failed" ? y.lastRunStatus === "failed" : y.status === st));
  }
  if (method === "POST" && p === "/report-schedules") { const n = { ...s.schedules[0], ...body, id: "sch-new", status: "active" }; s.schedules.push(n); return n; }
  if ((x = m(/^\/report-schedules\/([^/]+)\/(pause|resume|run-now|test-email)$/))) {
    const y = s.schedules.find((z) => z.id === x[1]);
    if (x[2] === "pause") y.status = "paused";
    if (x[2] === "resume") y.status = "active";
    if (x[2] === "run-now" || x[2] === "test-email") return { id: "run-x", status: "succeeded", deliveryStatus: "sent", errorMessage: null };
    return y;
  }
  if ((x = m(/^\/report-schedules\/([^/]+)$/)) && method === "DELETE") { s.schedules = s.schedules.filter((z) => z.id !== x[1]); return { deleted: true }; }
  return { __error: "Unexpected " + method + " " + full, status: 404 };
};`;

const ALL = { view: true, create: true, update: true, delete: true, run: true };
const ACCESS = { ready: true, schedules: ALL, emailAccounts: { view: true, create: true, admin: true, remove: true } };
const acct = (id, email, extra = {}) => ({
  id, provider: "smtp", displayName: extra.displayName ?? "Reports", emailAddress: email, smtpHost: "smtp.example.test", smtpPort: 587, smtpSecure: false,
  smtpUsername: email, imapHost: null, imapPort: null, imapSecure: false, status: "active", isDefault: false, lastTestAt: "2026-12-16T09:00:00.000Z", lastTestOk: true,
  lastError: null, lastErrorAt: null, lastSyncAt: null, createdAt: "2026-12-01T00:00:00.000Z", disconnectedAt: null, hasCredential: true, my: { send: true, manage: true, read: true }, ...extra,
});
const sched = (id, name, extra = {}) => ({
  id, name, reportModule: "legacy-erp", reportModuleLabel: "Legacy ERP", reportId: "rep1", reportName: "Order Status", params: {}, format: "pdf",
  frequency: "weekly", interval: 1, weekdays: [1, 4], monthDay: null, month: null, time: "08:00", timezone: "Asia/Karachi", startDate: "2026-12-01", endDate: null,
  to: ["ops@example.test"], cc: [], bcc: [], emailAccountId: "acc1", emailAccount: { emailAddress: "reports@example.test", displayName: "Reports", connected: true },
  subject: "Weekly order status", message: null, status: "active", statusReason: null, nextRunAt: "2026-12-17T03:00:00.000Z", lastRunAt: "2026-12-14T03:00:00.000Z",
  lastRunStatus: "succeeded", owner: { id: "u1", name: "Owner" }, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", ...extra,
});
const run = (id, scheduleId, extra = {}) => ({
  id, scheduleId, scheduleName: "Weekly orders", occurrenceKey: "2026-12-14T08:00", kind: "scheduled", retryOf: null, scheduledFor: "2026-12-14T03:00:00.000Z",
  startedAt: "2026-12-14T03:00:05.000Z", finishedAt: "2026-12-14T03:00:09.000Z", stage: "done", status: "succeeded", generationStatus: "succeeded", deliveryStatus: "sent",
  reportName: "Order Status", format: "pdf", fileName: "Order Status 2026-12-14.pdf", fileSize: 20480, rowCount: 42, truncated: false,
  recipients: { to: ["ops@example.test"], cc: [], bcc: [], accepted: ["ops@example.test"], rejected: [] }, sentFrom: "reports@example.test", providerMessageId: "<x@y>",
  attempts: 1, errorCategory: null, errorMessage: null, skippedOccurrences: 0, triggeredByName: null, ...extra,
});
const CERT = { subject: "C=US, O=Example Garments Ltd, CN=mail.example.test", issuer: "C=US, O=Example Garments Ltd, CN=mail.example.test", altNames: "DNS:mail.example.test",
  validFrom: "2024-07-24T13:20:42.000Z", validTo: "2028-07-25T13:20:42.000Z", sha256: "AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89",
  selfSigned: true, trusted: false, trustError: "DEPTH_ZERO_SELF_SIGNED_CERT", expired: false };
const fixture = (over = {}) => ({
  access: ACCESS, encryptionReady: true, testFails: false, certFails: false, cert: CERT,
  accountRights: { create: true, admin: true, remove: true, view: true },
  accounts: [acct("acc1", "reports@example.test", { isDefault: true }), acct("acc2", "sales@example.test", { displayName: "Sales", status: "untested", lastTestAt: null, lastTestOk: null })],
  dashboard: { schedules: { total: 3, active: 1, paused: 1, stopped: 1, failing: 1 }, last30Days: { sent: 12, failed: 2 }, nextRun: { id: "s1", name: "Weekly orders", nextRunAt: "2026-12-17T03:00:00.000Z", timezone: "Asia/Karachi" } },
  reports: [
    { module: "legacy-erp", moduleLabel: "Legacy ERP", id: "rep1", name: "Order Status", description: null, formats: ["pdf", "xlsx", "csv"], hasPrompts: true },
    { module: "plm", moduleLabel: "PLM", id: "rep2", name: "Style Summary", description: null, formats: ["pdf", "xlsx", "csv"], hasPrompts: false },
  ],
  prompts: { rep1: [{ id: "f1", field: "customer", label: "Customer", type: "text", operator: "equals", operatorLabel: "is", needsValue: true, needsSecondValue: false }] },
  schedules: [
    sched("s1", "Weekly orders"),
    sched("s2", "Monthly stock", { status: "paused", frequency: "monthly", weekdays: null, monthDay: 31, nextRunAt: null }),
    sched("s3", "Broken sender", { status: "disabled", statusReason: "The mailbox reports@example.test is disconnected", lastRunStatus: "failed" }),
  ],
  runs: [
    run("r1", "s1"),
    run("r2", "s1", { status: "failed", deliveryStatus: "ambiguous", errorCategory: "ambiguous", errorMessage: "The connection dropped while sending; the email may have been delivered", startedAt: "2026-12-15T03:00:05.000Z" }),
    run("r3", "s3", { status: "failed", deliveryStatus: "failed", errorCategory: "connection", errorMessage: "Could not reach the mail server", scheduleName: "Broken sender" }),
  ],
  ...over,
});

describe("Email Accounts and Scheduled Reports screens (browser)", { skip: !findBrowser() && "no Chrome / Edge found" }, () => {
  let css; let js; let page = null;
  before(async () => { css = await compileAppCss(FRONTEND); });
  afterEach(async () => {
    if (page) {
      if (page.consoleErrors.length) console.log("page errors:", page.consoleErrors);
      await page.close();
      page = null;
    }
  });
  const boot = async (href, state) => {
    js ??= bundle(path.join(FRONTEND, "scripts", "fixtures", "plm-templates-workspace.harness.tsx"), { stubs: STUBS });
    page = await openPage(`<!doctype html><meta charset="utf-8"><style>${css.replace(/<\/style/g, "<\\/style")}</style><body><div id="ws-root"></div><script>window.__state = ${JSON.stringify(state)};${SERVER}</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`, { width: 1600, height: 1000 });
    await page.waitFor(`!!window.__ws && window.__ws.hydrated()`, { timeout: 30000, label: "workspace hydrated" });
    await page.evaluate(`window.__ws.open(${JSON.stringify(href)})`);
  };
  const shot = async (name) => { if (process.env.ES_SHOT_DIR) await page.screenshot(path.join(process.env.ES_SHOT_DIR, name)); };
  const reqs = (method, re) => page.evaluate(`(window.__req || []).filter((r) => r.method === ${JSON.stringify(method)} && new RegExp(${JSON.stringify(re)}).test(r.path))`);
  const confirm = async () => {
    await page.waitFor(`!!document.querySelector('[data-confirm-action]')`, { timeout: 5000, label: "confirm dialog" });
    await page.click(`document.querySelector('[data-confirm-action]')`);
    await page.waitFor(`!document.querySelector('[data-confirm-dialog]')`, { timeout: 5000, label: "confirm closed" });
  };
  const cancel = async () => {
    await page.waitFor(`!!document.querySelector('[data-confirm-action]')`, { timeout: 5000, label: "confirm dialog" });
    await page.click(`[...document.querySelectorAll('[data-confirm-dialog] button')].find((b) => b.textContent.trim() === 'Cancel')`);
    await page.waitFor(`!document.querySelector('[data-confirm-dialog]')`, { timeout: 5000, label: "confirm closed" });
  };
  const setInput = (sel, value) => page.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  })()`);

  it("Email Accounts: lists mailboxes without credentials; add sends the password once; Test shows the server's verdict", async () => {
    await boot(ACCOUNTS, fixture());
    await page.waitFor(`document.querySelectorAll('[data-account-row]').length === 2`, { timeout: 20000, label: "account rows" });
    const text = await page.evaluate(`document.querySelector('[data-email-accounts]').innerText`);
    assert.match(text, /reports@example\.test/); assert.match(text, /Default/); assert.match(text, /Not tested/);
    assert.doesNotMatch(text, /password/i, "no credential or password field is shown in the list");
    await shot("email-accounts.png");

    // Add an account.
    await page.click(`document.querySelector('[data-add-account]')`);
    await page.waitFor(`!!document.querySelector('[data-account-form]')`, { timeout: 5000, label: "account form" });
    await setInput("#ea-name", "Finance"); await setInput("#ea-email", "finance@example.test"); await setInput("#ea-host", "smtp.example.test"); await setInput("#ea-pass", "app-pass-123");
    await page.click(`document.querySelector('[data-account-save]')`);
    await page.waitFor(`document.querySelectorAll('[data-account-row]').length === 3`, { timeout: 5000, label: "new account row" });
    await page.waitFor(`!document.querySelector('[data-account-form]') && document.body.style.pointerEvents !== 'none'`, { timeout: 5000, label: "form closed" });
    const [created] = await reqs("POST", "^/email-accounts$");
    assert.equal(created.body.emailAddress, "finance@example.test");
    assert.equal(created.body.password, "app-pass-123");
    assert.equal(created.body.smtpPort, 587); assert.equal(created.body.smtpSecure, false);
    assert.equal(created.body.smtpUsername, "finance@example.test", "user name defaults to the address");

    // Test: success, then a refused sign-in shows the server's message.
    await page.click(`document.querySelector('[data-account-row="sales@example.test"] [data-test-account]')`);
    await page.waitFor(`document.querySelector('[data-account-row="sales@example.test"] [data-account-status]').dataset.accountStatus === 'active'`, { timeout: 5000, label: "tested ok" });
    assert.ok((await page.evaluate(`window.__toasts`)).some(([k, m]) => k === "success" && /Connection works/.test(m)));
    await page.evaluate(`window.__state.testFails = true`);
    await page.click(`document.querySelector('[data-account-row="sales@example.test"] [data-test-account]')`);
    await page.waitFor(`document.querySelector('[data-account-row="sales@example.test"] [data-account-status]').dataset.accountStatus === 'reauth-required'`, { timeout: 5000, label: "tested fail" });
    assert.match(await page.evaluate(`document.querySelector('[data-account-row="sales@example.test"] [data-account-error]').textContent`), /refused the user name or password/);
    assert.ok((await page.evaluate(`window.__toasts`)).some(([k, m]) => k === "error" && /refused the user name or password/.test(m)), "the toast shows the server's reason");
    // A long reason (like a certificate error) wraps inside its cell: the table does not scroll sideways.
    await page.evaluate(`window.__state.accounts[1].lastError = "The mail server's security certificate is self-signed, so it cannot be trusted and nothing was sent. Ask your mail administrator to install a certificate from a recognized authority (for example a free Let's Encrypt certificate) for the server name you enter here."`);
    await page.click(`[...document.querySelectorAll('[data-email-accounts] button')].find((b) => b.querySelector('.lucide-refresh-cw'))`);
    await page.waitFor(`/self-signed/.test(document.querySelector('[data-account-row="sales@example.test"] [data-account-error]').textContent)`, { timeout: 5000, label: "long error" });
    await page.evaluate(`document.documentElement.style.width = "1100px"`);
    const scroll = await page.evaluate(`(() => { const w = document.querySelector('[data-email-accounts] table').parentElement; return [w.scrollWidth, w.clientWidth]; })()`);
    assert.ok(scroll[0] <= scroll[1] + 1, `table fits its card (scroll ${scroll[0]} vs ${scroll[1]})`);
    await shot("email-accounts-long-error.png");
  });

  it("Email Accounts: a self-signed company server — Test opens the certificate; an admin trusts exactly it after confirming; then Test works", async () => {
    await boot(ACCOUNTS, fixture({ certFails: true }));
    await page.waitFor(`document.querySelectorAll('[data-account-row]').length === 2`, { timeout: 20000, label: "account rows" });
    await page.click(`document.querySelector('[data-account-row="reports@example.test"] [data-test-account]')`);
    await page.waitFor(`!!document.querySelector('[data-cert-sha]')`, { timeout: 5000, label: "certificate dialog opens itself" });
    const text = await page.evaluate(`document.querySelector('[data-certificate-dialog]').innerText`);
    assert.match(text, /self-signed/); assert.match(text, /CN=mail\.example\.test/); assert.match(text, /AB:CD:EF:01/);
    assert.equal(await page.evaluate(`document.querySelector('[data-cert-state]').dataset.certState`), "untrusted");
    // Trust is only possible after the explicit confirmation.
    assert.equal(await page.evaluate(`document.querySelector('[data-cert-trust]').disabled`), true);
    assert.match(await page.evaluate(`document.querySelector('[data-cert-also-others]').closest('label').innerText`), /sales@example\.test/);
    await shot("certificate-dialog.png");
    await page.click(`document.querySelector('[data-cert-confirm]')`);
    await page.waitFor(`!document.querySelector('[data-cert-trust]').disabled`, { timeout: 5000, label: "trust enabled" });
    await page.click(`document.querySelector('[data-cert-trust]')`);
    await page.waitFor(`!!document.querySelector('[data-account-row="reports@example.test"] [data-account-pinned]')`, { timeout: 5000, label: "pinned badge" });
    const trust = await reqs("POST", "/certificate/trust$");
    assert.deepEqual(trust.map((r) => [r.path, r.body.sha256, r.body.sameServer]), [["/email-accounts/acc1/certificate/trust", CERT.sha256, true]]);
    await page.waitFor(`!!document.querySelector('[data-account-row="sales@example.test"] [data-account-pinned]')`, { timeout: 5000, label: "same-server mailbox pinned too" });
    assert.deepEqual((await reqs("POST", "/test$")).map((r) => r.path).slice(-2), ["/email-accounts/acc1/test", "/email-accounts/acc2/test"], "both mailboxes tested after trusting");
    assert.ok((await page.evaluate(`window.__toasts`)).some(([k, m]) => k === "success" && /trusted — the connection works/.test(m)));
    await page.waitFor(`document.querySelector('[data-account-row="reports@example.test"] [data-account-status]').dataset.accountStatus === 'active'`, { timeout: 5000, label: "active after trust" });
  });

  it("Email Accounts: a mailbox manager who is not an administrator sees the certificate but cannot trust it", async () => {
    await boot(ACCOUNTS, fixture({ accountRights: { create: false, admin: false, remove: false, view: true } }));
    await page.waitFor(`document.querySelectorAll('[data-account-row]').length === 2`, { timeout: 20000, label: "account rows" });
    await page.click(`document.querySelector('[data-account-row="reports@example.test"] [data-cert-account]')`);
    await page.waitFor(`!!document.querySelector('[data-cert-sha]')`, { timeout: 5000, label: "certificate shown" });
    assert.equal(await page.evaluate(`!!document.querySelector('[data-cert-trust]') || !!document.querySelector('[data-cert-confirm]')`), false);
    assert.match(await page.evaluate(`document.querySelector('[data-certificate-dialog]').innerText`), /Ask a mailbox administrator/);
  });

  it("Email Accounts: Disconnect only after confirmation; Cancel sends nothing", async () => {
    await boot(ACCOUNTS, fixture());
    await page.waitFor(`document.querySelectorAll('[data-account-row]').length === 2`, { timeout: 20000, label: "account rows" });
    await page.click(`document.querySelector('[data-account-row="sales@example.test"] [data-disconnect-account]')`);
    assert.match(await page.evaluate(`(document.querySelector('[data-confirm-dialog]') || {}).innerText || ''`), /history is kept/);
    await cancel();
    assert.equal((await reqs("DELETE", "^/email-accounts/")).length, 0);
    await page.click(`document.querySelector('[data-account-row="sales@example.test"] [data-disconnect-account]')`);
    await confirm();
    await page.waitFor(`document.querySelectorAll('[data-account-row]').length === 1`, { timeout: 5000, label: "disconnected row hidden" });
    assert.deepEqual((await reqs("DELETE", "^/email-accounts/")).map((r) => r.path), ["/email-accounts/acc2"]);
  });

  it("Email Accounts: without the server's encryption key, Add is disabled and the reason is shown; no rights = no buttons", async () => {
    await boot(ACCOUNTS, fixture({ encryptionReady: false, accountRights: { create: true, admin: false, remove: false, view: true },
      accounts: [acct("acc1", "reports@example.test", { my: { send: true, manage: false, read: true } })] }));
    await page.waitFor(`!!document.querySelector('[data-encryption-missing]')`, { timeout: 20000, label: "encryption warning" });
    assert.equal(await page.evaluate(`document.querySelector('[data-add-account]').disabled`), true);
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-account-row] button').length`), 0, "send-only user gets no manage / disconnect buttons");
  });

  it("Scheduled Reports: real dashboard counts, schedule rows, and confirmed Run now / Resume / Delete", async () => {
    await boot(SCHEDULES, fixture());
    await page.waitFor(`document.querySelectorAll('[data-schedule-row]').length === 3`, { timeout: 20000, label: "schedule rows" });
    const dash = await page.evaluate(`document.querySelector('[data-schedule-dashboard]').innerText.replace(/\\s+/g, ' ')`);
    assert.match(dash, /Active 1/); assert.match(dash, /Paused 1/); assert.match(dash, /12 sent · 2 failed/); assert.match(dash, /Weekly orders/);
    const row = (n) => `document.querySelector('[data-schedule-row="${n}"]')`;
    assert.match(await page.evaluate(`${row("Weekly orders")}.innerText`), /Weekly on Mon, Thu at 08:00/);
    assert.match(await page.evaluate(`${row("Broken sender")}.querySelector('[data-schedule-reason]').textContent`), /disconnected/);
    assert.equal(await page.evaluate(`!!${row("Broken sender")}.querySelector('[data-run-now]')`), false, "a stopped schedule cannot Run now");
    await shot("scheduled-reports.png");

    // Run now: Cancel sends nothing; confirm sends once.
    await page.click(`${row("Weekly orders")}.querySelector('[data-run-now]')`);
    await cancel();
    assert.equal((await reqs("POST", "/run-now$")).length, 0);
    await page.click(`${row("Weekly orders")}.querySelector('[data-run-now]')`);
    await confirm();
    await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === 'success' && /Run now: sent/.test(m))`, { timeout: 5000, label: "run now toast" });
    assert.deepEqual((await reqs("POST", "/run-now$")).map((r) => r.path), ["/report-schedules/s1/run-now"]);

    // Pause needs no confirmation; Resume does.
    await page.click(`${row("Weekly orders")}.querySelector('[data-pause]')`);
    await page.waitFor(`${row("Weekly orders")}.dataset.scheduleStatus === 'paused'`, { timeout: 5000, label: "paused" });
    await page.click(`${row("Monthly stock")}.querySelector('[data-resume]')`);
    assert.match(await page.evaluate(`document.querySelector('[data-confirm-dialog]').innerText`), /continues from now/);
    await confirm();
    await page.waitFor(`${row("Monthly stock")}.dataset.scheduleStatus === 'active'`, { timeout: 5000, label: "resumed" });

    // Delete after confirmation.
    await page.click(`${row("Broken sender")}.querySelector('[data-delete-schedule]')`);
    await confirm();
    await page.waitFor(`document.querySelectorAll('[data-schedule-row]').length === 2`, { timeout: 5000, label: "deleted" });
    assert.deepEqual((await reqs("DELETE", "^/report-schedules/")).map((r) => r.path), ["/report-schedules/s3"]);
  });

  it("Scheduled Reports: the report list can be searched by name; a single match is chosen", async () => {
    await boot(SCHEDULES, fixture());
    await page.waitFor(`!!document.querySelector('[data-new-schedule]')`, { timeout: 20000, label: "new button" });
    await page.click(`document.querySelector('[data-new-schedule]')`);
    await page.waitFor(`document.querySelectorAll('[data-schedule-report] option').length === 3`, { timeout: 5000, label: "reports loaded" });
    await setInput("[data-schedule-report-search]", "style");
    await page.waitFor(`document.querySelectorAll('[data-schedule-report] option').length === 2`, { timeout: 5000, label: "filtered" });
    await page.waitFor(`document.querySelector('[data-schedule-report]').value === 'plm|rep2'`, { timeout: 5000, label: "single match chosen" });
    assert.equal(await page.evaluate(`[...document.querySelectorAll('[data-schedule-report] option')].map((o) => o.textContent).join('|')`), "Choose a saved report…|Style Summary");
    // No match: only the chosen report stays listed, and the count says so.
    await setInput("[data-schedule-report-search]", "zzz");
    await page.waitFor(`document.querySelector('[data-schedule-report-matches]')?.textContent === '1 match'`, { timeout: 5000, label: "kept chosen" });
    await setInput("[data-schedule-report-search]", "");
    await page.waitFor(`document.querySelectorAll('[data-schedule-report] option').length === 3`, { timeout: 5000, label: "cleared" });
  });

  it("Scheduled Reports: the form sends the report, prompt answers, weekly rule, split recipients and the default sender", async () => {
    await boot(SCHEDULES, fixture());
    await page.waitFor(`!!document.querySelector('[data-new-schedule]')`, { timeout: 20000, label: "new button" });
    await page.click(`document.querySelector('[data-new-schedule]')`);
    await page.waitFor(`document.querySelectorAll('[data-schedule-report] option').length === 3`, { timeout: 5000, label: "reports loaded" });
    // The default mailbox is pre-selected.
    await page.waitFor(`document.querySelector('[data-schedule-sender]').value === 'acc1'`, { timeout: 5000, label: "default sender" });
    await setInput("#sr-name", "Daily customer orders");
    await setInput("[data-schedule-report]", "legacy-erp|rep1");
    await page.waitFor(`!!document.querySelector('[data-schedule-prompts] input')`, { timeout: 5000, label: "prompts" });
    await setInput("[data-schedule-prompts] input", "ACME");
    // Weekly on Mon (pre-selected) + Fri.
    await page.click(`[...document.querySelectorAll('[data-schedule-weekdays] button')].find((b) => b.textContent === 'Fri')`);
    await setInput("#sr-time", "07:30");
    await setInput("#sr-to", "a@example.test; b@example.test\nc@example.test");
    await setInput("#sr-subject", "Orders");
    await shot("schedule-form.png");
    await page.click(`document.querySelector('[data-schedule-save]')`);
    await page.waitFor(`!document.querySelector('[data-schedule-form]')`, { timeout: 5000, label: "form closed" });
    const [b] = (await reqs("POST", "^/report-schedules$")).map((r) => r.body);
    assert.equal(b.name, "Daily customer orders");
    assert.equal(b.reportModule, "legacy-erp"); assert.equal(b.reportId, "rep1");
    assert.deepEqual(b.params, { f1: { value: "ACME" } });
    assert.equal(b.frequency, "weekly"); assert.deepEqual(b.weekdays, [1, 5]); assert.equal(b.monthDay, null); assert.equal(b.time, "07:30");
    assert.deepEqual(b.to, ["a@example.test", "b@example.test", "c@example.test"]);
    assert.equal(b.emailAccountId, "acc1"); assert.equal(b.subject, "Orders"); assert.equal(b.endDate, null);
    assert.ok(b.timezone && b.startDate, "time zone and start date are sent");
  });

  it("Run history: a possibly-delivered run warns before retrying and sends confirmAmbiguous; a failed one retries plainly", async () => {
    await boot(SCHEDULES, fixture());
    await page.waitFor(`!!document.querySelector('[data-tab-runs]')`, { timeout: 20000, label: "tabs" });
    await page.evaluate(`(() => { const t = document.querySelector('[data-tab-runs]'); t.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); t.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); t.click(); })()`);
    await page.waitFor(`document.querySelectorAll('[data-run-row]').length === 3`, { timeout: 5000, label: "run rows" });
    assert.equal(await page.evaluate(`!!document.querySelector('[data-run-row="r1"] [data-run-retry]')`), false, "a sent run has no Retry");
    await shot("run-history.png");
    await page.click(`document.querySelector('[data-run-row="r2"] [data-run-retry]')`);
    assert.match(await page.evaluate(`document.querySelector('[data-confirm-dialog]').innerText`), /may already have been delivered/);
    await confirm();
    await page.click(`document.querySelector('[data-run-row="r3"] [data-run-retry]')`);
    assert.doesNotMatch(await page.evaluate(`document.querySelector('[data-confirm-dialog]').innerText`), /may already/);
    await confirm();
    const sent = (await reqs("POST", "/retry$")).map((r) => [r.path, r.body.confirmAmbiguous]);
    assert.deepEqual(sent, [["/report-schedules/runs/r2/retry", true], ["/report-schedules/runs/r3/retry", false]]);
  });

  it("Scheduled Reports: a view-only user sees schedules but no create / run / edit / delete buttons", async () => {
    await boot(SCHEDULES, fixture({ access: { ...ACCESS, schedules: { view: true, create: false, update: false, delete: false, run: false } } }));
    await page.waitFor(`document.querySelectorAll('[data-schedule-row]').length === 3`, { timeout: 20000, label: "schedule rows" });
    await page.waitFor(`!document.querySelector('[data-new-schedule]')`, { timeout: 5000, label: "no new button" });
    const buttons = await page.evaluate(`[...document.querySelectorAll('[data-run-now],[data-test-email],[data-pause],[data-resume],[data-edit-schedule],[data-delete-schedule]')].length`);
    assert.equal(buttons, 0);
  });
});
