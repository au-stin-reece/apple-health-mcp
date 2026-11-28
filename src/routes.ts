// The web server's routes: decides which code handles which web address.
// (Not named app.ts on purpose: Vercel would mistake it for the entry point,
// which is src/index.ts.)
//
//   GET  /            -> "I'm alive" check (no data)
//   POST /api/ingest  -> the iPhone app uploads health data here   (needs INGEST_TOKEN)
//   GET  /api/ingest  -> the iPhone app checks its key works        (needs INGEST_TOKEN)
//   POST /api/sleep          -> the iPhone app uploads sleep nights     (needs INGEST_TOKEN)
//   GET  /api/sleep/pending  -> nights Grok Bot corrected, to rewrite in Apple Health
//   POST /api/sleep/applied  -> the iPhone app confirms it rewrote one
//   POST /api/mcp     -> Grok Bot calls tools here                 (needs MCP_TOKEN)
//
// Each door has its own key, so a leaked Grok key can't upload fake data and a
// leaked phone key can't read your data back out.

import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { Hono, type MiddlewareHandler } from "hono";
import { timingSafeEqual } from "hono/utils/buffer";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import { ingest, ingestSchema } from "./ingest.js";
import { createMcpServer } from "./mcp.js";
import { isDate } from "./dates.js";
import { markApplied, pendingForPhone, saveUploadedNights, sleepUploadSchema } from "./sleep.js";
import { z } from "zod";

export interface AppOptions {
  getDb: () => Promise<Db>;
  config: Config;
  ingestToken?: string;
  mcpToken?: string;
  clock?: () => Date;
}

const DASH_LOOKALIKES = /[‐-―−﹘﹣－]/g; // ‐ ‑ ‒ – — ― − and wide/small dashes
const SPACES_AND_INVISIBLES = /[\s​-‍⁠﻿]/g;

// Pasting a key on a phone often swaps a hyphen (-) for a long dash (– or —),
// adds a space, or slips in an invisible character. Undo all that, so a
// mangled copy of the right key still matches. (The real key never contains
// those characters, so this can't turn a wrong key into a right one.)
export function cleanKey(raw: string): string {
  let key = raw;
  // A phone sends "–" as 3 UTF-8 bytes, which arrive here as 3 Latin-1
  // characters ("â\x80\x93"). Put them back together first.
  if (/[\u0080-ÿ]/.test(key) && !/[^\u0000-ÿ]/.test(key)) {
    try {
      key = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(key, (ch) => ch.charCodeAt(0)));
    } catch {
      // Not UTF-8 after all; keep it as it came.
    }
  }
  return key.replace(DASH_LOOKALIKES, "-").replace(SPACES_AND_INVISIBLES, "");
}

// Refuses every request if the key was never set up, instead of leaving the door open.
function requireToken(token: string | undefined, name: string): MiddlewareHandler {
  const expected = token === undefined ? "" : cleanKey(token);
  if (expected.length < 16) {
    return async (c) => c.json({ error: `${name} is not configured (set it to a random value of 16+ characters)` }, 503);
  }
  // Not Hono's bearerAuth: it rejects a long dash before we get a chance to fix it.
  return async (c, next) => {
    // Also forgive the usual paste slips in a connector's key field: "Bearer"
    // typed in again (or left out), and quote marks around the key.
    const given = cleanKey(c.req.header("authorization") ?? "")
      .replace(/^(bearer:?)+/i, "")
      .replace(/^["'“”‘’]+|["'“”‘’]+$/g, "");
    if (!given || !(await timingSafeEqual(expected, given))) {
      c.header("WWW-Authenticate", 'Bearer realm=""');
      return c.json({ error: `Wrong or missing key (${name}). Send it as "Authorization: Bearer <key>".` }, 401);
    }
    await next();
  };
}

export function createApp(opts: AppOptions): Hono {
  const app = new Hono();

  app.get("/", (c) => c.json({ name: "health-bridge", status: "ok" }));

  const ingestAuth = requireToken(opts.ingestToken, "INGEST_TOKEN");

  // Lets the iPhone app check its address + key without uploading anything.
  app.get("/api/ingest", ingestAuth, (c) => c.json({ ok: true, timezone: opts.config.timezone, units: opts.config.units }));

  app.post(
    "/api/ingest",
    ingestAuth,
    bodyLimit({ maxSize: 10 * 1024 * 1024, onError: (c) => c.json({ error: "Upload too large; send it in smaller batches" }, 413) }),
    async (c) => {
      let raw: unknown;
      try {
        raw = await c.req.json();
      } catch {
        return c.json({ error: "Body must be JSON" }, 400);
      }
      const parsed = ingestSchema.safeParse(raw);
      if (!parsed.success) {
        return c.json({ error: "Invalid upload", issues: parsed.error.issues.slice(0, 20) }, 400);
      }
      return c.json(await ingest(await opts.getDb(), parsed.data));
    },
  );

  app.post("/api/sleep", ingestAuth, bodyLimit({ maxSize: 5 * 1024 * 1024, onError: (c) => c.json({ error: "Upload too large" }, 413) }), async (c) => {
    const parsed = sleepUploadSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) return c.json({ error: "Invalid sleep upload", issues: parsed.error.issues.slice(0, 20) }, 400);
    return c.json(await saveUploadedNights(await opts.getDb(), parsed.data));
  });

  app.get("/api/sleep/pending", ingestAuth, async (c) => {
    const nights = await pendingForPhone(await opts.getDb());
    return c.json({
      nights: nights.map((n) => ({ night_date: n.night_date, revision: n.revision, status: n.status, time_zone: n.time_zone, segments: n.segments })),
    });
  });

  const appliedSchema = z.object({ night_date: z.string().refine(isDate), revision: z.number().int().positive() });
  app.post("/api/sleep/applied", ingestAuth, async (c) => {
    const parsed = appliedSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) return c.json({ error: "Expected { night_date, revision }" }, 400);
    await markApplied(await opts.getDb(), parsed.data.night_date, parsed.data.revision);
    return c.json({ ok: true });
  });

  const mcpAuth = requireToken(opts.mcpToken, "MCP_TOKEN");

  // Clients like Grok Bot also open a GET stream to listen for messages the server
  // starts on its own. A stateless server never sends any, so the MCP spec says to
  // answer 405. Passing GET on would hold the request open until Vercel's 5-minute timeout.
  app.on(["GET", "DELETE"], "/api/mcp", mcpAuth, (c) => {
    c.header("Allow", "POST");
    return c.json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed: this server is stateless, use POST" }, id: null }, 405);
  });

  app.all("/api/mcp", mcpAuth, async (c) => {
    // "Stateless" mode: every request gets a fresh server. This suits Vercel,
    // where each request may run on a different machine.
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    const server = createMcpServer(await opts.getDb(), opts.config, opts.clock);
    await server.connect(transport);
    return transport.handleRequest(c.req.raw);
  });

  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse(); // e.g. 401 wrong key
    console.error(err);
    return c.json({ error: "Internal error" }, 500);
  });

  return app;
}
