#!/usr/bin/env node

/**
 * Runs the whole platform inside one container, for free single-container
 * hosting (see deploy/huggingface). The services stay separate processes,
 * talking over localhost exactly as they do in development; only the gateway
 * is exposed, and it also serves the built frontend.
 *
 * Each process is restarted with backoff if it exits, so one crashed service
 * recovers on its own instead of taking the site down.
 */

const path = require("path");
const { spawn } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const PUBLIC_PORT = process.env.PORT || "7860";
const PYTHON = process.env.PYTHON_BIN || "/opt/venv/bin/python";

const PROCESSES = [
  { name: "user", cwd: "services/user-service", cmd: "node", args: ["index.js"], env: { PORT: "3001" } },
  { name: "restaurant", cwd: "services/restaurant-service", cmd: "node", args: ["index.js"], env: { PORT: "3002" } },
  { name: "order", cwd: "services/order-service", cmd: "node", args: ["index.js"], env: { PORT: "3003" } },
  { name: "payment", cwd: "services/payment-service", cmd: "node", args: ["index.js"], env: { PORT: "3004" } },
  { name: "notification", cwd: "services/notification-service", cmd: "node", args: ["index.js"], env: { PORT: "3005" } },
  { name: "ai", cwd: "services/ai-agent", cmd: PYTHON, args: ["-u", "agent.py"], env: {} },
  {
    name: "gateway",
    cwd: "api-gateway",
    cmd: "node",
    args: ["index.js"],
    env: { PORT: PUBLIC_PORT, STATIC_DIR: path.join(ROOT, "frontend", "dist") },
  },
];

const MAX_BACKOFF_MS = 30000;
const children = new Map();
let shuttingDown = false;

function prefixLines(stream, name, out) {
  let buffer = "";
  stream.on("data", (chunk) => {
    buffer += chunk.toString();
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || "";
    for (const line of lines) out.write(`[${name}] ${line}\n`);
  });
}

function start(proc, attempt = 0) {
  const child = spawn(proc.cmd, proc.args, {
    cwd: path.join(ROOT, proc.cwd),
    env: { ...process.env, ...proc.env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.set(proc.name, child);
  const startedAt = Date.now();

  prefixLines(child.stdout, proc.name, process.stdout);
  prefixLines(child.stderr, proc.name, process.stderr);

  child.on("exit", (code, signal) => {
    children.delete(proc.name);
    if (shuttingDown) return;

    // A process that ran for a while before dying gets a fresh backoff.
    const nextAttempt = Date.now() - startedAt > 60000 ? 0 : attempt + 1;
    const delay = Math.min(1000 * 2 ** nextAttempt, MAX_BACKOFF_MS);
    console.error(`[supervisor] ${proc.name} exited (code ${code}, signal ${signal}); restarting in ${delay} ms`);
    setTimeout(() => start(proc, nextAttempt), delay);
  });

  child.on("error", (err) => console.error(`[supervisor] ${proc.name} failed to start: ${err.message}`));
}

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[supervisor] ${signal} received, stopping ${children.size} processes`);
  for (const child of children.values()) child.kill("SIGTERM");
  setTimeout(() => process.exit(0), 10000).unref();
  const check = setInterval(() => {
    if (children.size === 0) {
      clearInterval(check);
      process.exit(0);
    }
  }, 200);
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

const missing = ["MONGO_URI", "JWT_SECRET", "INTERNAL_SERVICE_TOKEN"].filter((key) => !process.env[key]);
if (missing.length) {
  console.error(`[supervisor] missing required settings: ${missing.join(", ")}. Add them as secrets.`);
}
if (!process.env.OPENROUTER_API_KEY) {
  console.warn("[supervisor] OPENROUTER_API_KEY not set: the AI assistant will not answer; everything else works.");
}

console.log(`[supervisor] starting ${PROCESSES.length} processes; public port ${PUBLIC_PORT}`);
for (const proc of PROCESSES) start(proc);
