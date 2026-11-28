// lib/api.ts sharedGet: identical GETs started while one is in flight share it (the app shell's sidebar,
// header and user menu all load the same user settings / profile / menu items at mount). Nothing is kept
// after the request settles; sessions never share; each caller gets its own copy.
// Run: node --test scripts/shared-get.browser.test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const browser = findBrowser();

describe("lib/api.ts: in-flight GET sharing for the app shell's user settings / profile / menu items", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  let lp;
  before(async () => {
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "shared-get.harness.ts"));
    // A fetch stub: counts calls per URL + token, answers after `window.__delay` ms (or fails when asked).
    lp = await openPage(`<!doctype html><meta charset="utf-8"><body><script>
      window.__fetches = [];
      window.fetch = (url, opts) => {
        const auth = (opts && opts.headers && opts.headers.Authorization) || "";
        window.__fetches.push([String(url).replace(/^.*\\/api\\/v1/, ""), auth]);
        const n = window.__fetches.length;
        return new Promise((ok) => setTimeout(() => ok(window.__fail
          ? new Response(JSON.stringify({ message: "boom" }), { status: 500, headers: { "Content-Type": "application/json" } })
          : new Response(JSON.stringify({ n, theme: "dark", items: [1, 2] }), { status: 200, headers: { "Content-Type": "application/json" } })), window.__delay ?? 30));
      };
      localStorage.setItem("auth_token", "token-A");
    </script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await lp.waitFor(`!!window.__clients`, { label: "harness" });
  });
  after(async () => { if (lp) await lp.close(); });
  const reset = () => lp.evaluate(`window.__fetches = []; window.__fail = false; localStorage.setItem("auth_token", "token-A")`);

  it("three simultaneous calls → one request; every caller gets the result, as its own object", async () => {
    await reset();
    const r = await lp.evaluate(`(async () => {
      const c = window.__clients.settingsApi;
      const [a, b, d] = await Promise.all([c.getUserSettings(5), c.getUserSettings(5), c.getUserSettings(5)]);
      a.theme = "mutated by caller a";
      return { fetches: window.__fetches, b, d, same: a === b };
    })()`);
    assert.deepEqual(r.fetches, [["/settings/5", "Bearer token-A"]]);
    assert.deepEqual([r.b.theme, r.d.theme, r.b.n], ["dark", "dark", 1], "one caller's mutation never reaches another");
    assert.equal(r.same, false);
  });

  it("nothing is kept: a call after the request settled fetches again", async () => {
    await reset();
    const n = await lp.evaluate(`(async () => {
      const c = window.__clients.settingsApi;
      await c.getUserSettings(5);
      await c.getUserSettings(5);
      return window.__fetches.length;
    })()`);
    assert.equal(n, 2);
  });

  it("different users, endpoints or sessions are never shared", async () => {
    await reset();
    const f = await lp.evaluate(`(async () => {
      const { settingsApi, usersApi, menuItemsApi } = window.__clients;
      const p1 = settingsApi.getUserSettings(5);
      const p2 = settingsApi.getUserSettings(6);
      const p3 = usersApi.getUserProfile(5);
      const p4 = usersApi.getUserProfile(5);
      const p5 = menuItemsApi.getMenuItems(1, 2);
      const p6 = menuItemsApi.getMenuItems(1, 2);
      localStorage.setItem("auth_token", "token-B");
      const p7 = settingsApi.getUserSettings(5); // same URL, another session
      await Promise.all([p1, p2, p3, p4, p5, p6, p7]);
      return window.__fetches;
    })()`);
    assert.deepEqual(f, [
      ["/settings/5", "Bearer token-A"], ["/settings/6", "Bearer token-A"], ["/users/5/profile", "Bearer token-A"],
      ["/menu-items?companyId=1&branchId=2", "Bearer token-A"], ["/settings/5", "Bearer token-B"],
    ]);
  });

  it("a failure reaches every waiting caller and is not kept: the next call retries", async () => {
    await reset();
    const r = await lp.evaluate(`(async () => {
      window.__fail = true;
      const c = window.__clients.settingsApi;
      const out = await Promise.allSettled([c.getUserSettings(5), c.getUserSettings(5)]);
      window.__fail = false;
      const again = await c.getUserSettings(5);
      return { states: out.map((o) => o.status), messages: out.map((o) => o.reason && o.reason.message), fetches: window.__fetches.length, again: again.theme };
    })()`);
    assert.deepEqual(r.states, ["rejected", "rejected"]);
    assert.match(r.messages[0], /boom/);
    assert.equal(r.fetches, 2, "one shared failed request, then one retry");
    assert.equal(r.again, "dark");
  });
});
