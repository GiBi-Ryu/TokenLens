import { createServer, type ServerResponse } from "node:http";
import type { AgentSession, DetectionResult, OverviewStats } from "@tokenlens/shared";
import { SUPPORTED_AGENTS, normalizeLegacyAgentId, getAgentName } from "@tokenlens/shared";
import { scanAllAdapters, type SourceStatus } from "./adapters/index.ts";
import { discoverOpenCodeDb } from "./adapters/opencode.ts";
import { createDiscoveryContext, tokenLensIndexDbPath } from "./platform/paths.ts";
import { IndexDb } from "./storage/index-db.ts";
import { BackgroundWatcher } from "./scanner/watcher.ts";
import type { ScanCursor } from "./adapters/types.ts";

/**
 * TokenLens local server. Binds 127.0.0.1 only. All source adapters are
 * strictly read-only; the only DB written is TokenLens's own index cache.
 * Decoupled from shared/mock-data.json.
 */
const HOST = "127.0.0.1";
const PORT = Number.parseInt(process.env.TOKENLENS_PORT ?? process.env.PORT ?? "8787", 10);
const LISTEN_PORT = Number.isFinite(PORT) && PORT > 0 ? PORT : 8787;

const ctx = createDiscoveryContext();
const indexDbPath = process.env.TOKENLENS_INDEX_DB?.trim() || tokenLensIndexDbPath(ctx);
let indexDb: IndexDb | null = null;
try { indexDb = new IndexDb(indexDbPath); } catch (e) {
  console.error(`TokenLens index DB unavailable (${indexDbPath}): ${e instanceof Error ? e.message : String(e)}`);
  indexDb = null;
}

let cachedDetections: DetectionResult[] = [];
let cachedSources: SourceStatus[] = [];
let lastScanAt = "";
let scanning: Promise<unknown> | null = null;
const sseClients = new Set<ServerResponse>();

function broadcast(event: Record<string, unknown>): void {
  const payload = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of [...sseClients]) {
    try { res.write(payload); } catch { sseClients.delete(res); }
  }
}

async function runScan(full = false): Promise<{ changed: boolean; totalUsageRecords: number; totalSessions: number }> {
  if (scanning) return scanning as Promise<{ changed: boolean; totalUsageRecords: number; totalSessions: number }>;
  const p = (async () => {
    const before = indexDb ? indexDb.counts() : { usage: 0, sessions: 0 };
    const previousCursors: Record<string, ScanCursor> = full || !indexDb ? {} : indexDb.getAllCursors();
    if (full && indexDb) { try { indexDb.clearCursors(); } catch { /* ignore */ } }
    const result = await scanAllAdapters(ctx, previousCursors);
    cachedDetections = result.detections;
    cachedSources = result.sources;
    lastScanAt = new Date().toISOString();
    if (indexDb) {
      try {
        indexDb.upsertUsage(result.usageRecords);
        indexDb.upsertSessions(result.sessions);
        indexDb.setCursors(result.cursors);
        const totals = indexDb.agentTotals();
        for (const d of result.detections) {
          const sessCount = result.sessions.filter((s) => s.agent === d.agentId).length;
          const usageCount = result.usageRecords.filter((u) => u.agentId === d.agentId).length;
          void totals;
          indexDb.upsertAgentStatus(d, sessCount, usageCount);
        }
      } catch (e) {
        console.error(`Index upsert failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    const after = indexDb ? indexDb.counts() : { usage: result.usageRecords.length, sessions: result.sessions.length };
    const changed = after.usage !== before.usage || after.sessions !== before.sessions || full;
    return { changed, totalUsageRecords: after.usage, totalSessions: after.sessions };
  })();
  scanning = p;
  try { return await p; } finally { scanning = null; }
}

const watcher = new BackgroundWatcher({
  scan: (full) => runScan(full),
  pollMs: Number(process.env.TOKENLENS_POLL_MS ?? "10000") || 0,
  onUpdate: (info) => {
    broadcast({ type: "scan-complete", revision: watcher.revision, lastScanAt: info.at, totalSessions: info.totalSessions, totalUsageRecords: info.totalUsageRecords });
  },
});

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(payload);
}

function filterParams(url: URL) {
  return {
    agent: url.searchParams.get("agent") ?? undefined,
    model: url.searchParams.get("model") ?? undefined,
    provider: url.searchParams.get("provider") ?? undefined,
    accounting: url.searchParams.get("accounting") ?? undefined,
    from: url.searchParams.get("from") ?? url.searchParams.get("fromDate") ?? undefined,
    to: url.searchParams.get("to") ?? url.searchParams.get("toDate") ?? undefined,
    q: url.searchParams.get("q") ?? undefined,
    granularity: (url.searchParams.get("granularity") === "week" || url.searchParams.get("granularity") === "month" ? url.searchParams.get("granularity") : "day") as "day" | "week" | "month",
  };
}

function getSessionsFromDb(url: URL): AgentSession[] {
  if (indexDb) {
    const f = filterParams(url);
    return indexDb.listSessions({ agent: f.agent, model: f.model, provider: f.provider, accounting: f.accounting, from: f.from, to: f.to, q: f.q });
  }
  return [];
}

function computeOverviewFallback(sessions: AgentSession[]): OverviewStats {
  let total = 0; let cost = 0; let input = 0; let cacheRead = 0; let cacheWrite = 0; let output = 0; let reasoning = 0;
  const byDay = new Map<string, { tokens: number; sessions: number }>();
  const byModel = new Map<string, OverviewStats["byModel"][number]>();
  for (const s of sessions) {
    total += s.totalTokens.total; cost += s.estimatedCostUsd;
    input += s.totalTokens.input; output += s.totalTokens.output; reasoning += s.totalTokens.reasoning;
    cacheRead += s.totalTokens.cacheRead; cacheWrite += s.totalTokens.cacheWrite;
    const day = s.startedAt.slice(0, 10);
    const e = byDay.get(day) ?? { tokens: 0, sessions: 0 }; e.tokens += s.totalTokens.total; e.sessions += 1; byDay.set(day, e);
    const key = `${s.agent}:${s.primaryModel}`;
    const m = byModel.get(key) ?? { model: s.primaryModel, agent: s.agent, tokens: 0, costUsd: 0 };
    m.tokens += s.totalTokens.total; m.costUsd += s.estimatedCostUsd; byModel.set(key, m);
  }
  const denom = input + cacheRead + cacheWrite;
  return {
    totalTokens: total, inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite, reasoningTokens: reasoning,
    cacheHitRate: denom > 0 ? cacheRead / denom : 0, estimatedCostUsd: cost, estCostUsd: cost, totalSessions: sessions.length,
    dailyActivity: [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, e]) => ({ date, tokens: e.tokens, sessions: e.sessions })),
    byModel: [...byModel.values()].sort((a, b) => b.tokens - a.tokens),
    byAgent: [], byProvider: [], timeSeries: [],
  };
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://${HOST}:${LISTEN_PORT}`);
    const path = url.pathname;
    const method = req.method ?? "GET";

    if (path === "/api/events") {
      if (method !== "GET") { sendJson(res, 405, { error: "Method not allowed" }); return; }
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      res.write(`data: ${JSON.stringify({ type: "connected", revision: watcher.revision, lastScanAt })}\n\n`);
      sseClients.add(res);
      const keepAlive = setInterval(() => { try { res.write(": ping\n\n"); } catch { /* ignore */ } }, 25_000);
      if (typeof keepAlive === "object" && keepAlive && "unref" in keepAlive) (keepAlive as { unref: () => void }).unref();
      req.on("close", () => { clearInterval(keepAlive); sseClients.delete(res); });
      return;
    }

    if (path === "/api/refresh") {
      if (method !== "POST") { sendJson(res, 405, { error: "Method not allowed for /api/refresh (use POST)" }); return; }
      const counts = indexDb ? indexDb.counts() : { usage: 0, sessions: 0 };
      void counts;
      const full = url.searchParams.get("full") === "true";
      const result = await runScan(full);
      sendJson(res, 200, {
        ok: true, count: result.totalSessions, sessionCount: result.totalSessions,
        totalUsageRecords: result.totalUsageRecords, sources: cachedSources, detections: cachedDetections,
        opencodeDbPath: cachedSources.find((s) => s.agent === "opencode")?.path ?? null,
        refreshedAt: lastScanAt, lastScanAt,
      });
      return;
    }

    if (method !== "GET" && method !== "HEAD") { sendJson(res, 405, { error: "Method not allowed (read-only server)" }); return; }

    const countsNow = indexDb ? indexDb.counts() : { usage: 0, sessions: 0 };

    if (path === "/health" || path === "/api/health") {
      const opencode = cachedSources.find((s) => s.agent === "opencode");
      sendJson(res, 200, {
        ok: true, mode: "local", service: "tokenlens-server", host: HOST, port: LISTEN_PORT,
        indexDbPath, lastScanAt: lastScanAt || null,
        totalUsageRecords: countsNow.usage, totalSessions: countsNow.sessions,
        sessionCount: countsNow.sessions,
        opencodeDbPath: opencode?.path ?? discoverOpenCodeDb({ homeDir: ctx.homedir, env: ctx.env as NodeJS.ProcessEnv, usersRootDir: ctx.wslUsersRoot }).dbPath,
        opencodeDbSource: discoverOpenCodeDb({ homeDir: ctx.homedir, env: ctx.env as NodeJS.ProcessEnv, usersRootDir: ctx.wslUsersRoot }).source,
        sources: cachedSources, agents: cachedDetections, detections: cachedDetections, sourcesList: cachedDetections,
        cachedAt: lastScanAt || null,
      });
      return;
    }

    if (path === "/api/agents") {
      const totals = indexDb ? indexDb.agentTotals() : new Map<string, { tokens: number; costUsd: number }>();
      const agents = SUPPORTED_AGENTS.map((spec) => {
        const det = cachedDetections.find((d) => d.agentId === spec.id);
        const sessionsForAgent = indexDb ? indexDb.listSessions({ agent: spec.id }).length : 0;
        const usageCount = indexDb ? indexDb.countUsage({ agent: spec.id }) : 0;
        const t = totals.get(spec.id) ?? { tokens: 0, costUsd: 0 };
        return {
          id: spec.id, name: spec.name, category: spec.category, adapter: spec.adapter,
          status: det?.status ?? "not-installed", installed: det?.installed ?? false,
          capability: det?.capability ?? "detection-only",
          detectedPaths: det?.detectedPaths ?? [], ...(det?.reason ? { reason: det.reason } : {}), ...(det?.versionHint ? { versionHint: det.versionHint } : {}),
          sessionCount: sessionsForAgent, usageCount, totalTokens: t.tokens, costUsd: t.costUsd, tokens: t.tokens,
        };
      });
      sendJson(res, 200, { agents, detections: cachedDetections, sources: cachedDetections, count: agents.length, activeCount: agents.filter((a) => a.status === "active").length });
      return;
    }

    if (path === "/api/usage") {
      const f = filterParams(url);
      const limitRaw = Number.parseInt(url.searchParams.get("limit") ?? "5000", 10);
      const offsetRaw = Number.parseInt(url.searchParams.get("offset") ?? "0", 10);
      const usage = indexDb ? indexDb.queryUsage({ agent: f.agent, model: f.model, provider: f.provider, accounting: f.accounting, from: f.from, to: f.to, limit: Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 50000) : 5000, offset: Number.isFinite(offsetRaw) && offsetRaw > 0 ? offsetRaw : 0 }) : [];
      const total = indexDb ? indexDb.countUsage({ agent: f.agent, model: f.model, provider: f.provider, accounting: f.accounting, from: f.from, to: f.to }) : usage.length;
      sendJson(res, 200, { usage, records: usage, count: usage.length, total });
      return;
    }

    if (path === "/api/overview") {
      const f = filterParams(url);
      let overview: OverviewStats;
      if (indexDb && indexDb.counts().usage > 0) {
        overview = indexDb.overview({ agent: f.agent, model: f.model, provider: f.provider, accounting: f.accounting, from: f.from, to: f.to, granularity: f.granularity });
        // totalSessions should reflect filtered sessions when filters present
        if (f.agent || f.model || f.provider || f.accounting || f.from || f.to) {
          overview.totalSessions = indexDb.listSessions({ agent: f.agent, model: f.model, provider: f.provider, accounting: f.accounting, from: f.from, to: f.to }).length;
        }
      } else {
        overview = computeOverviewFallback(getSessionsFromDb(url));
      }
      sendJson(res, 200, overview);
      return;
    }

    if (path === "/api/sessions") {
      const sessions = getSessionsFromDb(url);
      sendJson(res, 200, {
        sessions, count: sessions.length, sessionCount: sessions.length,
        sources: cachedSources,
        opencodeDbPath: cachedSources.find((s) => s.agent === "opencode")?.path ?? null,
      });
      return;
    }

    const sessionMatch = /^\/api\/sessions\/([^/]+)$/.exec(path);
    if (sessionMatch) {
      const id = decodeURIComponent(sessionMatch[1] ?? "");
      let session: AgentSession | null = null;
      if (indexDb) {
        session = indexDb.getSession(id);
        if (!session && id.includes(":")) {
          const [a, ...rest] = id.split(":");
          const norm = normalizeLegacyAgentId(a ?? "");
          if (norm) session = indexDb.getSession(`${norm}:${rest.join(":")}`);
        }
      }
      if (!session) {
        // fallback: search by raw id among cached list
        const all = indexDb ? indexDb.listSessions({}) : [];
        session = all.find((s) => s.id === id) ?? null;
      }
      if (!session) { sendJson(res, 404, { error: "Session not found" }); return; }
      sendJson(res, 200, { session });
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (error) {
    sendJson(res, 500, { error: error instanceof Error ? error.message : "Internal server error" });
  }
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return; shuttingDown = true;
  console.log(`TokenLens server shutting down (${signal})...`);
  try { await watcher.stop(); } catch { /* ignore */ }
  for (const res of [...sseClients]) { try { res.end(); } catch { /* ignore */ } sseClients.clear(); }
  try { indexDb?.close(); } catch { /* ignore */ }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref?.();
}
process.on("SIGINT", () => { void shutdown("SIGINT"); });
process.on("SIGTERM", () => { void shutdown("SIGTERM"); });

server.listen(LISTEN_PORT, HOST, () => {
  console.log(`TokenLens server listening on http://${HOST}:${LISTEN_PORT}`);
  void (async () => {
    try {
      const result = await runScan(false);
      console.log(`Indexed ${result.totalUsageRecords} usage record(s) across ${result.totalSessions} session(s) (index: ${indexDbPath})`);
      for (const d of cachedDetections.filter((x) => x.status === "active")) {
        console.log(`${getAgentName(d.agentId)}: active (${d.detectedPaths[0] ?? "local storage"})`);
      }
      watcher.start();
    } catch (error) {
      console.error(`Failed initial scan: ${error instanceof Error ? error.message : String(error)}`);
      watcher.start();
    }
  })();
});
