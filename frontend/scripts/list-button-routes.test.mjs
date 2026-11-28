// Standard "List" button coverage (components/shared/list-button.tsx) — a static check over the real
// screen sources and the generated workspace registry, no browser:
//  - every card / entry screen that has a corresponding list screen (the registry's `X` + `X-list`
//    pairs, plus Account Card -> Chart of Accounts) renders exactly one <ListButton>;
//  - each button's href resolves (string literal, template literal or a named constant from the page
//    or the lib module it imports) to THAT screen's own list route, which is a registered workspace
//    route — so List never opens a wrong, missing or duplicate list screen.
//   Run: npm run test:list-button-routes
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const APP = path.join(FRONTEND, "app", "[company]", "(auth)");
const registry = readFileSync(path.join(FRONTEND, "lib", "workspace", "registry.generated.ts"), "utf8");
const ROUTES = new Set([...registry.matchAll(/path: "([^"]+)"/g)].map((m) => m[1]));

// Detail screen -> its list route. Pairs by naming convention, plus the one screen named otherwise.
const PAIRS = new Map([...ROUTES].filter((r) => r.endsWith("-list") && ROUTES.has(r.slice(0, -5))).map((r) => [r.slice(0, -5), r]));
PAIRS.set("/finance-erp/general-ledger/account-card", "/finance-erp/general-ledger/chart-of-accounts");

const src = (route) => readFileSync(path.join(APP, ...route.split("/").filter(Boolean), "page.tsx"), "utf8");

/** Resolve a `NAME` constant: the page itself, then the "@/lib/..." modules it imports. */
function constant(name, code) {
  const re = new RegExp(`(?:export )?const ${name} = "([^"]+)"`);
  const local = code.match(re);
  if (local) return local[1];
  for (const m of code.matchAll(/from "@\/(lib\/[^"]+)"/g)) {
    const file = path.join(FRONTEND, `${m[1]}.ts`);
    if (!existsSync(file)) continue;
    const hit = readFileSync(file, "utf8").match(re);
    if (hit) return hit[1];
  }
  return null;
}

/** Every `<ListButton href={...}>` expression, braces balanced (template literals contain `${}`). */
function hrefExprs(code) {
  const out = [];
  const open = "<ListButton href={";
  for (let i = code.indexOf(open); i >= 0; i = code.indexOf(open, i + 1)) {
    let depth = 1, j = i + open.length;
    for (; j < code.length && depth; j++) depth += code[j] === "{" ? 1 : code[j] === "}" ? -1 : 0;
    out.push(code.slice(i + open.length, j - 1));
  }
  return out;
}

/** The list pathname(s) a ListButton href expression can produce. */
function hrefPaths(expr, code) {
  const out = new Set();
  for (const m of expr.matchAll(/["`](\/[a-z0-9/-]+)/g)) out.add(m[1]);
  for (const m of expr.matchAll(/\$\{([A-Z_]+)\}|(?:^|[\s?:(])([A-Z][A-Z0-9_]+)(?=$|[\s?:)])/g)) {
    const v = constant(m[1] ?? m[2], code);
    if (v) out.add(v.split("?")[0]);
  }
  return [...out];
}

describe("List button on every card / entry screen that has a list", () => {
  it("found the expected detail / list pairs", () => {
    assert.ok(PAIRS.size >= 34, `pairs: ${PAIRS.size}`);
  });

  for (const [detail, list] of PAIRS) {
    it(`${detail} -> ${list}`, () => {
      const code = src(detail);
      const buttons = hrefExprs(code);
      assert.equal(buttons.length, 1, `${detail} renders ${buttons.length} ListButton(s)`);
      assert.match(code, /import \{ ListButton \} from "@\/components\/shared\/list-button";/);
      const paths = hrefPaths(buttons[0], code);
      assert.ok(paths.length > 0, `could not resolve href ${buttons[0]}`);
      for (const p of paths) {
        assert.equal(p, list, `${detail}: List opens ${p}`);
        assert.ok(ROUTES.has(p), `${p} is a registered workspace route`);
      }
    });
  }
});
