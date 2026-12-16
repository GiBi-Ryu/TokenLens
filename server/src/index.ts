import { createServer } from "node:http";
import type { AgentName, AgentSession, OverviewStats } from "@tokenlens/shared";
import { loadAllSessions, type SourceStatus } from "./adapters/index.ts";
import { discoverOpenCodeDb } from "./adapters/opencode.ts";

/**
 * TokenLens local server.
 *
 * Binds to 127.0.0.1 only (never 0.0.0.0): under WSL2, localhost forwarding
 * makes http://127.0.0.1:<port> reachable from the Windows browser while
 * keeping the read-only session data off the LAN.
 *
 * All four agent adapters (OpenCode, Claude Code, Codex CLI, Gemini CLI)
 * are loaded through the unified registry in `adapters/index.ts`. Parsed
 * sessions are cached in memory (rescanned only on startup or
 * `POST /api/refresh`) so UI filtering is instant. This server is 100%
 * decoupled from `shared/mock-data.json` — mock data lives only in the web
 * demo fallback, never in production parsers.
 */
const HOST = "127.0.0.1";
const PORT = Number.parseInt(
  process.env.TOKENLENS_PORT ?? process.env.PORT ?? "8787",
  10,
);
const LISTEN_PORT = Number.isFinite(PORT) && PORT > 0 ? PORT : 8787;

const KNOWN_AGENTS: ReadonlySet<string> = new Set([
  "opencode",
  "claude",
  "codex",
  "gemini",
]);

let cachedSessions: AgentSession[] | null = null;
let cachedSources: SourceStatus[] | null = null;
let cacheLoadedAt: string | null = null;

interface LoadedSessions {
  sessions: AgentSession[];
  sources: SourceStatus[];
}

/** (Re)scan every local agent log read-only and refresh the in-memory cache. */
function loadSessions(): LoadedSessions {
  const { sessions, sources } = loadAllSessions();
  cachedSessions = sessions;
  cachedSources = sources;
  cacheLoadedAt = new Date().toISOString();
  return { sessions, sources };
}

function getCachedSessions(): LoadedSessions {
  if (cachedSessions !== null && cachedSources !== null) {
    return { sessions: cachedSessions, sources: cachedSources };
  }
  return loadSessions();
}

function filterSessions(
  sessions: AgentSession[],
  agent: string | null,
  query: string | null,
): AgentSession[] {
  let filtered = sessions;
  if (agent !== null && agent !== "all") {
    filtered = KNOWN_AGENTS.has(agent)
      ? filtered.filter((session) => session.agent === (agent as AgentName))
      : [];
  }
  const q = (query ?? "").trim().toLowerCase();
  if (q) {
    filtered = filtered.filter((session) =>
      `${session.title} ${session.projectPath} ${session.primaryModel} ${session.id}`
        .toLowerCase()
        .includes(q),
    );
  }
  return filtered;
}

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

function handleHealth(res: import("node:http").ServerResponse): void {
  const { sources, sessions } = getCachedSessions();
  const opencode = sources.find((s) => s.agent === "opencode");
  sendJson(res, 200, {
    ok: true,
    service: "tokenlens-server",
    host: HOST,
    port: LISTEN_PORT,
    opencodeDbPath: opencode?.path ?? null,
    opencodeDbSource: discoverOpenCodeDb().source,
    sources,
    sessionCount: sessions.length,
    cachedAt: cacheLoadedAt,
  });
}

const server = createServer((req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://${HOST}:${LISTEN_PORT}`);
    const path = url.pathname;
    const method = req.method ?? "GET";

    // Refresh is the only POST: it rescans the read-only local logs and
    // rebuilds the in-memory cache; it never writes to the source data.
    if (path === "/api/refresh") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "Method not allowed for /api/refresh (use POST)" });
        return;
      }
      const { sessions, sources } = loadSessions();
      sendJson(res, 200, {
        ok: true,
        count: sessions.length,
        sessionCount: sessions.length,
        sources,
        opencodeDbPath: sources.find((s) => s.agent === "opencode")?.path ?? null,
        refreshedAt: cacheLoadedAt,
      });
      return;
    }

    if (method !== "GET" && method !== "HEAD") {
      sendJson(res, 405, { error: "Method not allowed (read-only server)" });
      return;
    }

    if (path === "/health" || path === "/api/health") {
      handleHealth(res);
      return;
    }

    if (path === "/api/sessions") {
      const { sessions, sources } = getCachedSessions();
      const filtered = filterSessions(
        sessions,
        url.searchParams.get("agent"),
        url.searchParams.get("q"),
      );
      sendJson(res, 200, {
        sessions: filtered,
        count: filtered.length,
        sessionCount: filtered.length,
        sources,
        opencodeDbPath: sources.find((s) => s.agent === "opencode")?.path ?? null,
      });
      return;
    }

    if (path === "/api/overview") {
      const { sessions } = getCachedSessions();
      const filtered = filterSessions(
        sessions,
        url.searchParams.get("agent"),
        url.searchParams.get("q"),
      );
      sendJson(res, 200, computeOverview(filtered));
      return;
    }

    const sessionMatch = /^\/api\/sessions\/([^/]+)$/.exec(path);
    if (sessionMatch) {
      const id = decodeURIComponent(sessionMatch[1] ?? "");
      const { sessions } = getCachedSessions();
      const session = sessions.find((s) => s.id === id);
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
  console.log(`TokenLens server listening on http://${HOST}:${LISTEN_PORT}`);
  try {
    const { sessions, sources } = loadSessions();
    for (const source of sources) {
      console.log(
        source.found
          ? `${source.agent}: ${source.path} (${source.sessionCount} session(s))`
          : `${source.agent}: not found`,
      );
    }
    console.log(
      `Cached ${sessions.length} session(s) in memory (POST /api/refresh to rescan)`,
    );
  } catch (error) {
    console.error(
      `Failed to preload sessions: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
});
