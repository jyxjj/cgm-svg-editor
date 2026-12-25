import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const python = process.env.PYTHON || "python";

const backend = spawn(python, ["backend/server.py"], {
  cwd: root,
  stdio: "inherit",
  shell: false,
});

const vite = spawn(process.platform === "win32" ? "npx.cmd" : "npx", ["vite"], {
  cwd: root,
  stdio: "inherit",
  shell: process.platform === "win32",
});

function shutdown() {
  backend.kill();
  vite.kill();
}

backend.on("exit", (code) => {
  if (code && code !== 0) {
    console.error("Python CGM backend exited", code);
  }
});

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
