// Browser harness for scripts/ai-chat-v2.browser.test.mjs: the REAL AI Chat V2 page (sidebar +
// chat interface + prompt components) with the REAL AI assistant client. The backend is a fake
// window.fetch installed by the test page (window.__fake*).
// Rendered in React.StrictMode, as `next dev` renders every page (mount effects run twice).
import * as React from "react";
import { createRoot } from "react-dom/client";
import Page from "@/app/[company]/(auth)/apps/ai-chat-v2/page";

(window as any).__React = React;
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <Page />
  </React.StrictMode>
);
