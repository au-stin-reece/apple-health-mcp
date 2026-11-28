import { PGlite } from "@electric-sql/pglite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "../src/routes.js";
import type { Config } from "../src/config.js";
import { type Db, migrate } from "../src/db.js";

export const INGEST_TOKEN = "test-ingest-token-0123456789";
export const MCP_TOKEN = "test-mcp-token-0123456789abc";

// Wednesday 2026-11-25, 10:00 in New York.
export const NOW = new Date("2026-11-25T15:00:00Z");
export const config: Config = { timezone: "America/New_York", units: "imperial" };

export async function memoryDb(): Promise<Db> {
  const pg = new PGlite();
  const db: Db = { query: async (text, params) => (await pg.query(text, params)).rows as never };
  await migrate(db);
  return db;
}

export async function setup(cfg: Config = config) {
  const db = await memoryDb();
  const app = createApp({ getDb: async () => db, config: cfg, ingestToken: INGEST_TOKEN, mcpToken: MCP_TOKEN, clock: () => NOW });

  const upload = (body: unknown, token = INGEST_TOKEN) =>
    app.request("/api/ingest", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });

  // A real MCP client (like Grok Bot) talking to the app, without a network.
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
      requestInit: { headers: { authorization: `Bearer ${MCP_TOKEN}` } },
      fetch: async (url, init) => app.request(String(url), init as RequestInit),
    }),
  );
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    const text = res.content[0]!.text;
    if (res.isError) return { error: text };
    return JSON.parse(text);
  };

  return { db, app, upload, client, call };
}
