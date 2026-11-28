#!/usr/bin/env node
// `npm run dev:model` — start (or reuse) the local AI model on its own, e.g. after it stopped while
// `npm run dev` keeps running. Ctrl+C stops it only if this command started it. Development only.
// See dev-model-core.mjs and docs/ai-assistant-runtime.md.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readDotEnv, resolveModelConfig, startModelServer } from "./dev-model-core.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const cfg = resolveModelConfig(process.env, readDotEnv(path.join(ROOT, "nexuscore-backend", ".env")));
const model = await startModelServer(cfg);
if (model.status === "failed") process.exit(1);
if (!model.owned) process.exit(0);

let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  await model.stop();
  process.exit(0);
};
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) process.on(signal, stop);
console.log("[dev-model] press Ctrl+C to stop the model");
setInterval(() => {}, 1 << 30); // stay alive while the model runs
