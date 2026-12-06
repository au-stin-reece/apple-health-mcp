// Runs the service on your own computer: `npm run dev`.
//
// With no DATABASE_URL it uses a throwaway in-memory database filled with fake
// data, so you can try everything without any accounts or setup.

import { networkInterfaces } from "node:os";
import { serve } from "@hono/node-server";
import { createApp } from "./routes.js";
import { loadConfig } from "./config.js";
import { loadDashboardOptions } from "./dashboard-auth.js";
import { type Db, migrate, neonDb } from "./db.js";
import { seed } from "./seed.js";

// Read settings from .env in the current folder, if there is one (local runs only;
// Vercel uses its own environment variables). Values already set in the shell win.
try {
  process.loadEnvFile();
} catch (err) {
  if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
}

const config = loadConfig({ USER_TIMEZONE: "America/New_York", ...process.env });
const ingestToken = process.env.INGEST_TOKEN || "dev-ingest-token-change-me";
const mcpToken = process.env.MCP_TOKEN || "dev-mcp-token-change-me";

async function memoryDb(): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = new PGlite();
  return { query: async (text, params) => (await pg.query(text, params)).rows as never };
}

// FAKE_DATA=0 starts with an empty database, e.g. to test uploads from your real iPhone.
const fakeData = !process.env.DATABASE_URL && process.env.FAKE_DATA !== "0";
const db = process.env.DATABASE_URL ? await neonDb(process.env.DATABASE_URL) : await memoryDb();
await migrate(db);
if (fakeData) await seed(db, config, new Date(), 120);

const dashboard = loadDashboardOptions();
const app = createApp({ getDb: async () => db, config, ingestToken, mcpToken, dashboard });
const port = Number(process.env.PORT || 8787);

// Print each request and its result, so you can see when the iPhone reaches the server.
const logged = async (req: Request) => {
  const res = await app.fetch(req);
  console.log(`${new Date().toLocaleTimeString()}  ${req.method} ${new URL(req.url).pathname} -> ${res.status}`);
  return res;
};

const server = serve({ fetch: logged, port }, () => {
  console.log(`health-bridge running at http://localhost:${port}`);
  console.log(
    process.env.DATABASE_URL ? "Using DATABASE_URL" : fakeData ? "Using in-memory database with 120 days of FAKE data" : "Using an EMPTY in-memory database (lost when stopped)",
  );
  console.log(`  MCP endpoint:    http://localhost:${port}/api/mcp     (Authorization: Bearer ${mcpToken})`);
  console.log(`  Ingest endpoint: http://localhost:${port}/api/ingest  (Authorization: Bearer ${ingestToken})`);
  console.log(`  Dashboard:       http://localhost:${port}/dashboard   ${dashboard.passcode ? "(passcode from DASHBOARD_PASSCODE)" : "(off: set DASHBOARD_PASSCODE to turn it on)"}`);
  const lan = Object.values(networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal);
  if (lan) console.log(`  From your iPhone on the same Wi-Fi, use server address: http://${lan.address}:${port}`);
});

// Requests so malformed they never reach the app (e.g. https:// sent to this http:// server).
server.on("clientError", (err: Error & { code?: string }, socket) => {
  console.log(`${new Date().toLocaleTimeString()}  Rejected a malformed request (${err.code ?? err.message}). Is the address http:// rather than https://?`);
  socket.destroy();
});
