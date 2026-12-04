// An ended sign-in session (lib/session-expiry.ts) through the REAL API clients and the REAL SessionExpiredDialog,
// with only window.fetch stubbed: the PLM Templates picker request goes to /api/v1/plm/sample-cards/:id/
// flow-templates with the signed-in Bearer token (like every PLM request); a 401 from the sign-in guard becomes
// "Your session has expired…" (flagged) and opens the dialog, whose "Sign in again" is the existing sign-out
// returning to this page; an endpoint's own 401 (e.g. a wrong password) is NOT treated as a session ending.
//   Run: node --test scripts/session-expiry.browser.test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";
import { compileAppCss } from "./grid-scroll-probe.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const STUBS = {
  "@/lib/auth": `exports.logout = (next) => { window.__logout = next ?? null; }; exports.getCurrentUser = () => ({ id: "u1" }); exports.getAuthToken = () => localStorage.getItem("auth_token");`,
};
const browser = findBrowser();
let page;

describe("Session expiry — real API clients + dialog", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  before(async () => {
    const css = await compileAppCss(FRONTEND);
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "session-expiry.harness.tsx"), { stubs: STUBS });
    page = await openPage(`<!doctype html><meta charset="utf-8"><style>${css.replace(/<\/style/g, "<\\/style")}</style><body><div id="root"></div>
      <script>localStorage.setItem("auth_token", "token-of-the-signed-in-user"); window.__respond = () => ({ status: 200, body: { success: true, data: { templates: [] } } });</script>
      <script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`, { width: 1100, height: 800 });
    await page.waitFor(`window.__ready === true`, { timeout: 30000, label: "harness" });
  });
  after(async () => { if (page) { if (page.consoleErrors.length) console.log("page errors:", page.consoleErrors); await page.close(); } });
  const call = (...args) => page.evaluate(`window.__call(${args.map((a) => JSON.stringify(a)).join(", ")})`);
  const dialogOpen = () => page.evaluate(`!!document.querySelector('[data-session-expired]')`);

  it("the picker calls the Sampling Flow templates endpoint with the signed-in Bearer token, like every PLM request", async () => {
    await page.evaluate(`window.__requests = []`);
    const r = await call("picker", "card-1", "knit");
    assert.equal(r.ok, true);
    await call("templates");
    const [picker, list] = await page.evaluate(`window.__requests`);
    assert.ok(picker.url.endsWith("/api/v1/plm/sample-cards/card-1/flow-templates?search=knit"), picker.url);
    assert.equal(picker.url.split("/api/v1/")[0], list.url.split("/api/v1/")[0], "the same API base as the PLM Templates list");
    assert.equal(picker.headers.authorization, "Bearer token-of-the-signed-in-user");
    assert.equal(list.headers.authorization, picker.headers.authorization, "the same credentials as the PLM Templates list");
    assert.equal(await dialogOpen(), false);
  });

  it("an endpoint's own 401 (not the sign-in guard) stays that endpoint's error — no session dialog", async () => {
    await page.evaluate(`window.__respond = () => ({ status: 401, body: { success: false, message: "Current password is incorrect" } })`);
    const r = await call("picker", "card-1");
    assert.deepEqual([r.ok, r.status, r.message, r.sessionExpired], [false, 401, "Current password is incorrect", false]);
    assert.equal(await dialogOpen(), false);
  });

  it("a rejected sign-in (401 Authentication required) → 'Your session has expired…' (flagged), the dialog opens; Sign in again = the existing sign-out, back to this page", async () => {
    await page.evaluate(`window.__respond = () => ({ status: 401, body: { success: false, message: "Authentication required" } })`);
    const r = await call("picker", "card-1");
    assert.deepEqual([r.ok, r.status, r.message, r.sessionExpired], [false, 401, "Your session has expired. Sign in again to continue.", true]);
    await page.waitFor(`!!document.querySelector('[data-session-expired]')`, { label: "dialog" });
    assert.match(await page.evaluate(`document.querySelector('[data-session-expired]').textContent`), /Your session has expired/);
    await page.click(`[...document.querySelectorAll('[data-session-expired] button')].find((b) => b.textContent.trim() === 'Sign in again')`);
    await page.waitFor(`window.__logout !== undefined`, { label: "signed out" });
    assert.equal(await page.evaluate(`window.__logout`), await page.evaluate(`location.pathname + location.search`), "returns to this page after signing in");
  });

  it("the other API client (lib/api.ts) reports it the same way", async () => {
    await page.evaluate(`window.__respond = () => ({ status: 401, body: { success: false, message: "User not found or inactive" } })`);
    const r = await call("company");
    assert.deepEqual([r.ok, r.message, r.sessionExpired], [false, "Your session has expired. Sign in again to continue.", true]);
  });
});
