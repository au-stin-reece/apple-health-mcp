// `npm run dev` should pick up settings from a .env file, as .env.example says.

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

it("the local dev server reads settings from .env", async () => {
  dir = mkdtempSync(join(tmpdir(), "health-bridge-env-"));
  writeFileSync(join(dir, ".env"), "PORT=0\nMCP_TOKEN=token-from-dotenv-file\nFAKE_DATA=0\n");

  const env = { ...process.env };
  for (const key of ["PORT", "MCP_TOKEN", "INGEST_TOKEN", "DATABASE_URL", "FAKE_DATA"]) delete env[key];

  const child = spawn(join(root, "node_modules/.bin/tsx"), [join(root, "src/dev.ts")], { cwd: dir, env });
  let output = "";
  try {
    await new Promise<void>((resolve, reject) => {
      child.stdout.on("data", (chunk) => {
        output += chunk;
        if (output.includes("Ingest endpoint")) resolve();
      });
      child.stderr.on("data", (chunk) => (output += chunk));
      child.on("exit", (code) => reject(new Error(`dev server exited (${code}):\n${output}`)));
    });
  } finally {
    child.kill();
  }

  expect(output).toContain("Bearer token-from-dotenv-file");
  expect(output).toContain("EMPTY in-memory database");
}, 30_000);
