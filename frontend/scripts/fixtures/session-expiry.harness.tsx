// Browser harness for scripts/session-expiry.browser.test.mjs: the REAL API clients (lib/nexuscore-api.ts,
// lib/api.ts) and the REAL SessionExpiredDialog. Only window.fetch is replaced by the test (window.__respond
// decides each answer; every request — URL, method, headers — is logged in window.__requests) and @/lib/auth's
// logout is recorded instead of navigating away.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { plmApi } from "@/lib/nexuscore-api";
import { companiesApi } from "@/lib/api";
import { SessionExpiredDialog } from "@/components/layout/session-expired-dialog";

const w = window as any;
w.fetch = async (url: string, init: RequestInit = {}) => {
  const headers = Object.fromEntries(new Headers(init.headers as any).entries());
  w.__requests.push({ url: String(url), method: init.method || "GET", headers });
  const { status, body } = w.__respond(String(url));
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
};
w.__requests = [];
w.__call = async (which: string, ...args: any[]) => {
  try {
    const r = which === "picker" ? await plmApi.sampleFlows.templates(args[0], args[1])
      : which === "company" ? await companiesApi.getCompany("x")
        : await plmApi.templates.list();
    return { ok: true, value: r };
  } catch (e: any) {
    return { ok: false, message: e?.message, status: e?.status, sessionExpired: !!e?.sessionExpired };
  }
};
createRoot(document.getElementById("root")!).render(<StrictMode><SessionExpiredDialog /></StrictMode>);
w.__ready = true;
