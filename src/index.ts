// Entry point on Vercel. Vercel finds this file, sees the exported Hono app,
// and serves it. Settings come from environment variables set in Vercel.

// Vercel only treats this file as the entry point if it imports "hono" itself.
import type { Hono } from "hono";
import { createApp } from "./routes.js";
import { loadConfig } from "./config.js";
import { loadDashboardOptions } from "./dashboard-auth.js";
import { type Db, migrate, neonDb } from "./db.js";

let dbPromise: Promise<Db> | undefined;

// Connect (and create tables) on the first request, then reuse.
function getDb(): Promise<Db> {
  dbPromise ??= (async () => {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    const db = await neonDb(url);
    await migrate(db);
    return db;
  })().catch((err) => {
    dbPromise = undefined; // try again on the next request
    throw err;
  });
  return dbPromise;
}

const app: Hono = createApp({
  getDb,
  config: loadConfig(),
  ingestToken: process.env.INGEST_TOKEN,
  mcpToken: process.env.MCP_TOKEN,
  dashboard: loadDashboardOptions(),
});

export default app;
