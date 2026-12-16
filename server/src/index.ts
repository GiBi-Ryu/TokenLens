import { createServer } from "node:http";
import type { AgentSession, OverviewStats } from "@tokenlens/shared";
import {
  discoverOpenCodeDb,
  listOpenCodeSessions,
} from "./adapters/opencode.ts";

/**
 * TokenLens local server.
 *
 * Binds to 127.0.0.1 only (never 0.0.0.0): under WSL2, localhost forwarding
 * makes http://127.0.0.1:<port> reachable from the Windows browser while
 * keeping the read-only session data off the LAN.
 */
const HOST = "127.0.0.1";
const PORT = Number.parseInt(
  process.env.TOKENLENS_PORT ?? process.env.PORT ?? "8787",
  10,
);
const LISTEN_PORT = Number.isFinite(PORT) && PORT > 0 ? PORT : 8787;

function sendJson(res: import("node:http").ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(payload);
}

function computeOverview(sessions: AgentSession[]): OverviewStats {
  let input = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let total = 0;
  let cost = 0;
  const byDay = new Map<string, { tokens: number; sessions: number }>();
  const byModel = new Map<string, OverviewStats["byModel"][number]>();
  for (const session of sessions) {
    input += session.totalTokens.input;
    cacheRead += session.totalTokens.cacheRead;
    cacheWrite += session.totalTokens.cacheWrite;
    total += session.totalTokens.total;
    cost += session.estimatedCostUsd;
    const day = session.startedAt.slice(0, 10);
    const dayEntry = byDay.get(day) ?? { tokens: 0, sessions: 0 };
    dayEntry.tokens += session.totalTokens.total;
    dayEntry.sessions += 1;
    byDay.set(day, dayEntry);
    const key = `${session.agent}:${session.primaryModel}`;
    const modelEntry = byModel.get(key) ?? {
      model: session.primaryModel,
      agent: session.agent,
      tokens: 0,
      costUsd: 0,
    };
    modelEntry.tokens += session.totalTokens.total;
    modelEntry.costUsd += session.estimatedCostUsd;
    byModel.set(key, modelEntry);
  }
  const denom = input + cacheRead + cacheWrite;
  const dailyActivity = [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, entry]) => ({ date, tokens: entry.tokens, sessions: entry.sessions }));
  return {
    totalTokens: total,
    cacheHitRate: denom > 0 ? cacheRead / denom : 0,
    estimatedCostUsd: cost,
    totalSessions: sessions.length,
    dailyActivity,
    byModel: [...byModel.values()].sort((a, b) => b.tokens - a.tokens),
  };
}

const server = createServer((req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://${HOST}:${LISTEN_PORT}`);
    const path = url.pathname;

    if (req.method !== "GET" && req.method !== "HEAD") {
      sendJson(res, 405, { error: "Method not allowed (read-only server)" });
      return;
    }

    if (path === "/health" || path === "/api/health") {
      const discovery = discoverOpenCodeDb();
      sendJson(res, 200, {
        ok: true,
        service: "tokenlens-server",
        host: HOST,
        port: LISTEN_PORT,
        opencodeDbPath: discovery.dbPath,
        opencodeDbSource: discovery.source,
      });
      return;
    }

    if (path === "/api/sessions") {
      const agent = url.searchParams.get("agent");
      // Only the OpenCode adapter exists so far; other agents yield [] until
      // their Step 4 adapters land (the web UI still runs in demo mode).
      const sessions =
        agent === null || agent === "opencode" || agent === "all"
          ? listOpenCodeSessions()
          : [];
      sendJson(res, 200, {
        sessions,
        count: sessions.length,
        opencodeDbPath: discoverOpenCodeDb().dbPath,
      });
      return;
    }

    if (path === "/api/overview") {
      const agent = url.searchParams.get("agent");
      const sessions =
        agent === null || agent === "opencode" || agent === "all"
          ? listOpenCodeSessions()
          : [];
      sendJson(res, 200, computeOverview(sessions));
      return;
    }

    const sessionMatch = /^\/api\/sessions\/([^/]+)$/.exec(path);
    if (sessionMatch) {
      const id = decodeURIComponent(sessionMatch[1] ?? "");
      const session = listOpenCodeSessions().find((s) => s.id === id);
      if (!session) {
        sendJson(res, 404, { error: "Session not found" });
        return;
      }
      sendJson(res, 200, { session });
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (error) {
    sendJson(res, 500, {
      error: error instanceof Error ? error.message : "Internal server error",
    });
  }
});

server.listen(LISTEN_PORT, HOST, () => {
  const discovery = discoverOpenCodeDb();
  console.log(`TokenLens server listening on http://${HOST}:${LISTEN_PORT}`);
  console.log(
    discovery.dbPath
      ? `OpenCode database (${discovery.source}): ${discovery.dbPath}`
      : "OpenCode database not found (checked Linux home"
          + (discovery.wslFallbackScanned ? " + WSL Windows fallback" : "")
          + "); web UI remains in demo mode",
  );
});
