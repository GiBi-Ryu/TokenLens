import { randomBytes, timingSafeEqual } from "node:crypto";
import { accessSync, constants as fsConstants } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isIP, type AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentSession, DetectionResult, OverviewStats } from "@tokenlens/shared";
import { SUPPORTED_AGENTS, normalizeLegacyAgentId, getAgentName, isCloudOnlyAgent, cloudOnlyAgentDetail } from "@tokenlens/shared";
import { sessionsToCsv, sessionsToJson, exportFilename } from "@tokenlens/shared/export";
import {
  POLL_INTERVAL_OPTIONS,
  createDefaultSettings,
  type AgentSourceStatus,
  type AgentTrackingStatus,
  type SettingsResponse,
  type SourceAccessibility,
  type TokenLensSettings,
  type TrackingSummary,
} from "@tokenlens/shared/settings";
import { scanAllAdapters, type SourceStatus } from "./adapters/index.ts";
import { discoverOpenCodeDb } from "./adapters/opencode.ts";
import { createDiscoveryContext, tokenLensIndexDbPath, type DiscoveryContext } from "./platform/paths.ts";
import { IndexDb } from "./storage/index-db.ts";
import { BackgroundWatcher } from "./scanner/watcher.ts";
import type { ScanCursor } from "./adapters/types.ts";
import {
  SettingsStore,
  parseResetScope,
  parseSettingsPatch,
  resolveDefaultPollIntervalMs,
} from "./config.ts";
import {
  applyPricingOverridesToSessions,
  applyPricingOverridesToUsage,
  GENERIC_FALLBACK_PRICING,
  hasActivePricingOverrides,
  MODEL_PRICING_TABLE,
  overrideUsageCost,
  setPricingOverrides,
} from "./pricing.ts";
import {
  TOKENLENS_VERSION,
  removeDaemonState,
  resolveStateDir,
  writeDaemonState,
  type DaemonMode,
} from "./daemon.ts";

/**
 * TokenLens local server. Binds 127.0.0.1 by default; LAN binding requires
 * an explicit non-loopback `host` option. All source adapters are strictly
 * read-only; the only DB written is TokenLens's own index cache. Decoupled
 * from shared/mock-data.json.
 *
 * `startServer()` is the reusable production entry point used by the CLI
 * (`dist/cli.mjs`): it can serve the built web app from `staticDir` (or a
 * `staticAssetResolver` hook for a future embedded-assets build), run in
 * demo mode without scanning real agent logs, and accept an authenticated
 * `POST /api/shutdown` when `allowShutdown` is set (daemon/CLI mode).
 *
 * Running this file directly (`tsx watch src/index.ts`, i.e. `npm run dev`)
 * keeps the original behaviour: API only on 127.0.0.1:8787, Vite serves the
 * web app on :5173, and shutdown is signal-only (no HTTP shutdown route).
 */

export { TOKENLENS_VERSION };

export interface ServerStats {
  totalTokens: number;
  totalSessions: number;
  totalUsageRecords: number;
  activeAgents: number;
  version: string;
  mode: DaemonMode;
  lastScanAt: string | null;
}

export interface StartServerOptions {
  port?: number | undefined;
  host?: string | undefined;
  staticDir?: string | undefined;
  staticAssetResolver?: ((urlPath: string) => { content: Buffer; contentType: string } | null) | undefined;
  demoMode?: boolean | undefined;
  dataDir?: string | undefined;
  indexDbPath?: string | undefined;
  pollMs?: number | undefined;
  allowShutdown?: boolean | undefined;
  shutdownToken?: string | undefined;
  version?: string | undefined;
  /** Called when shutdown starts; the reason names the trigger (signal, HTTP route, close()). */
  onShutdown?: ((reason: string) => void | Promise<void>) | undefined;
  /** Called after each scan with the latest real index totals (used by the launcher TUI). */
  onScan?: ((stats: ServerStats) => void) | undefined;
  stateDir?: string | undefined;
  settingsPath?: string | undefined;
  homeDir?: string | undefined;
  /** Optional discovery overrides (used by tests / custom launchers). */
  isWsl?: boolean | undefined;
  extraDirs?: string[] | undefined;
  env?: Record<string, string | undefined> | undefined;
  installSignalHandlers?: boolean | undefined;
}

export interface StartedServer {
  server: Server;
  httpServer: Server;
  host: string;
  /** Host clients on this machine can use to reach the server (loopback for wildcard binds). */
  connectHost: string;
  port: number;
  url: string;
  address: () => AddressInfo | string | null;
  indexDbPath: string;
  settingsPath: string;
  settingsStore: SettingsStore;
  indexDb: IndexDb | null;
  version: string;
  demoMode: boolean;
  allowShutdown: boolean;
  shutdownToken: string | undefined;
  networkMode: boolean;
  getStats: () => ServerStats;
  closed: Promise<void>;
  close: (callback?: () => void) => Promise<void>;
  shutdown: (callback?: () => void) => Promise<void>;
  stop: (callback?: () => void) => Promise<void>;
}

export type ServerHandle = StartedServer;

interface ResolvedBindHost {
  bindHost: string;
  connectHost: string;
  loopback: boolean;
  network: boolean;
}

function formatUrlHost(host: string): string {
  if (host.includes(":") && !host.startsWith("[")) return `[${host}]`;
  return host;
}

/**
 * Normalize an explicit bind host. Loopback is the secure default. A
 * non-loopback bind must be requested explicitly (`--host 0.0.0.0`, `::`,
 * `lan`, or a literal IP); `/api/shutdown` remains loopback-only regardless.
 */
export function resolveBindHost(requested?: string | undefined): ResolvedBindHost {
  const raw = (requested ?? "").trim().toLowerCase();
  if (!raw || raw === "127.0.0.1" || raw === "localhost") {
    return { bindHost: "127.0.0.1", connectHost: "127.0.0.1", loopback: true, network: false };
  }
  if (raw === "::1") {
    return { bindHost: "::1", connectHost: "::1", loopback: true, network: false };
  }
  if (raw === "0.0.0.0" || raw === "lan") {
    return { bindHost: "0.0.0.0", connectHost: "127.0.0.1", loopback: false, network: true };
  }
  if (raw === "::") {
    return { bindHost: "::", connectHost: "::1", loopback: false, network: true };
  }
  const family = isIP(raw);
  if (family === 4) {
    const loopback = raw.startsWith("127.");
    return { bindHost: raw, connectHost: raw, loopback, network: !loopback };
  }
  if (family === 6) {
    const loopback = raw === "::1";
    return { bindHost: raw, connectHost: raw, loopback, network: !loopback };
  }
  throw new Error(
    `Invalid --host "${requested}": expected 127.0.0.1, ::1, 0.0.0.0, ::, lan, or a literal IP address`,
  );
}

export function isLoopbackAddress(address?: string | null): boolean {
  if (!address) return false;
  const value = address.trim().toLowerCase();
  if (value === "::1" || value === "0:0:0:0:0:0:0:1") return true;
  if (value === "::ffff:127.0.0.1") return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(value);
}

const STATIC_CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".wasm": "application/wasm",
};

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function normalizeModelFilterParam(value: string | null): string | undefined {
  const trimmed = (value ?? "").trim();
  if (!trimmed || trimmed.toLowerCase() === "all") return undefined;
  return trimmed;
}

function filterParams(url: URL) {
  return {
    agent: url.searchParams.get("agent") ?? undefined,
    model: normalizeModelFilterParam(url.searchParams.get("model")),
    provider: url.searchParams.get("provider") ?? undefined,
    accounting: url.searchParams.get("accounting") ?? undefined,
    from: url.searchParams.get("from") ?? url.searchParams.get("fromDate") ?? undefined,
    to: url.searchParams.get("to") ?? url.searchParams.get("toDate") ?? undefined,
    q: url.searchParams.get("q") ?? undefined,
    granularity: (url.searchParams.get("granularity") === "week" || url.searchParams.get("granularity") === "month" ? url.searchParams.get("granularity") : "day") as "day" | "week" | "month",
  };
}

function computeOverviewFallback(sessions: AgentSession[], modelFilter?: string | undefined): OverviewStats {
  let total = 0; let cost = 0; let input = 0; let cacheRead = 0; let cacheWrite = 0; let output = 0; let reasoning = 0;
  const byDay = new Map<string, { tokens: number; sessions: number }>();
  const byModel = new Map<string, OverviewStats["byModel"][number]>();
  for (const s of sessions) {
    total += s.totalTokens.total; cost += s.estimatedCostUsd;
    input += s.totalTokens.input; output += s.totalTokens.output; reasoning += s.totalTokens.reasoning;
    cacheRead += s.totalTokens.cacheRead; cacheWrite += s.totalTokens.cacheWrite;
    const day = s.startedAt.slice(0, 10);
    const e = byDay.get(day) ?? { tokens: 0, sessions: 0 }; e.tokens += s.totalTokens.total; e.sessions += 1; byDay.set(day, e);
    const model = modelFilter?.trim() || s.primaryModel;
    const key = `${s.agent}:${model.toLowerCase()}`;
    const m = byModel.get(key) ?? { model, agent: s.agent, tokens: 0, costUsd: 0 };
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

export async function startServer(options: StartServerOptions = {}): Promise<StartedServer> {
  const hostConfig = resolveBindHost(options.host);
  const host = hostConfig.bindHost;
  const connectHost = hostConfig.connectHost;
  const networkMode = hostConfig.network;
  const runtimeEnv = options.env ?? process.env;
  const requestedPort = options.port ?? (() => {
    const raw = Number.parseInt(runtimeEnv.TOKENLENS_PORT ?? runtimeEnv.PORT ?? "8787", 10);
    return Number.isFinite(raw) && raw >= 0 ? raw : 8787;
  })();
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65_535) {
    throw new Error(`Invalid port ${String(options.port)}: expected an integer between 0 and 65535`);
  }
  const demoMode = options.demoMode ?? false;
  const mode: DaemonMode = demoMode ? "demo" : "local";
  const version = options.version?.trim() || TOKENLENS_VERSION;
  const allowShutdown = options.allowShutdown ?? false;
  const stateDir = options.stateDir?.trim() ? path.resolve(options.stateDir.trim()) : undefined;
  const suppliedToken = options.shutdownToken?.trim() || undefined;
  const shutdownToken = suppliedToken ?? (allowShutdown ? randomBytes(32).toString("hex") : undefined);

  const dataDir = options.dataDir?.trim() || options.homeDir?.trim() || undefined;
  const resolvedDataDir = dataDir ? path.resolve(dataDir) : undefined;
  const discoveryExtraDirs = options.extraDirs ?? (resolvedDataDir ? [resolvedDataDir] : undefined);
  const baseEnv: Record<string, string | undefined> = options.env ?? process.env;
  const ctxEnv = resolvedDataDir && !baseEnv.TOKENLENS_DIR
    ? { ...baseEnv, TOKENLENS_DIR: resolvedDataDir }
    : baseEnv;
  const ctx: DiscoveryContext = createDiscoveryContext({
    ...(resolvedDataDir ? { homedir: resolvedDataDir } : {}),
    ...(discoveryExtraDirs !== undefined ? { extraDirs: discoveryExtraDirs } : {}),
    ...(options.isWsl !== undefined ? { isWsl: options.isWsl } : {}),
    env: ctxEnv,
  });
  const indexDbPath =
    options.indexDbPath?.trim() ||
    runtimeEnv.TOKENLENS_INDEX_DB?.trim() ||
    tokenLensIndexDbPath(ctx);

  let indexDb: IndexDb | null = null;
  if (!demoMode) {
    try { indexDb = new IndexDb(indexDbPath); } catch (e) {
      console.error(`TokenLens index DB unavailable (${indexDbPath}): ${e instanceof Error ? e.message : String(e)}`);
      indexDb = null;
    }
  }

  const staticDir = options.staticDir?.trim() ? path.resolve(options.staticDir.trim()) : undefined;
  const staticAssetResolver = options.staticAssetResolver;
  const envPollRaw = runtimeEnv.TOKENLENS_POLL_MS;
  const envPoll = envPollRaw !== undefined && envPollRaw.trim() !== ""
    ? Number.parseInt(envPollRaw, 10)
    : undefined;
  const settingsStore = new SettingsStore({
    ...(stateDir ? { stateDir } : {}),
    ...(resolvedDataDir ? { dataDir: resolvedDataDir } : {}),
    ...(options.settingsPath?.trim() ? { settingsPath: options.settingsPath.trim() } : {}),
    ...(envPoll !== undefined && Number.isFinite(envPoll) && envPoll >= 0
      ? { defaultPollIntervalMs: envPoll }
      : {}),
  });
  let currentSettings: TokenLensSettings = settingsStore.get();
  setPricingOverrides(currentSettings.pricingOverrides);
  const initialPollMs = demoMode
    ? 0
    : options.pollMs !== undefined
      ? resolveDefaultPollIntervalMs(options.pollMs)
      : resolveDefaultPollIntervalMs(currentSettings.pollIntervalMs);
  let activePollMs = initialPollMs;

  let cachedDetections: DetectionResult[] = [];
  let cachedSources: SourceStatus[] = [];
  let lastScanAt = "";
  let scanning: Promise<unknown> | null = null;
  let shuttingDown = false;
  let actualPort = requestedPort;
  const sseClients = new Set<ServerResponse>();

  let resolveClosed: () => void = () => undefined;
  const closedPromise = new Promise<void>((resolve) => { resolveClosed = resolve; });
  let closePromise: Promise<void> | null = null;
  let handle: StartedServer | undefined;

  function getStats(): ServerStats {
    let counts = { usage: 0, sessions: 0 };
    let totalTokens = 0;
    if (indexDb) {
      try {
        counts = indexDb.counts();
        totalTokens = indexDb.totalTokens();
      } catch {
        /* database closed during shutdown */
      }
    }
    const disabled = new Set(currentSettings.disabledAgents);
    const activeAgents = cachedDetections.filter(
      (d) => d.status === "active" && !disabled.has(d.agentId),
    ).length;
    return {
      totalTokens,
      totalSessions: counts.sessions,
      totalUsageRecords: counts.usage,
      activeAgents,
      version,
      mode,
      lastScanAt: lastScanAt || null,
    };
  }

  function notifyScan(): void {
    try {
      options.onScan?.(getStats());
    } catch {
      /* a UI callback must never break scanning */
    }
  }

  function broadcast(event: Record<string, unknown>): void {
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of [...sseClients]) {
      try { res.write(payload); } catch { sseClients.delete(res); }
    }
  }

  async function runScan(full = false): Promise<{ changed: boolean; totalUsageRecords: number; totalSessions: number }> {
    if (demoMode) {
      notifyScan();
      return { changed: false, totalUsageRecords: 0, totalSessions: 0 };
    }
    if (shuttingDown) {
      let counts = { usage: 0, sessions: 0 };
      try { counts = indexDb ? indexDb.counts() : counts; } catch { /* closed */ }
      return { changed: false, totalUsageRecords: counts.usage, totalSessions: counts.sessions };
    }
    if (scanning) return scanning as Promise<{ changed: boolean; totalUsageRecords: number; totalSessions: number }>;
    const p = (async () => {
      let before = { usage: 0, sessions: 0 };
      try { before = indexDb ? indexDb.counts() : before; } catch { /* ignore */ }
      const previousCursors: Record<string, ScanCursor> = full || !indexDb ? {} : indexDb.getAllCursors();
      if (full && indexDb) { try { indexDb.clearCursors(); } catch { /* ignore */ } }
      const result = await scanAllAdapters(ctx, previousCursors, {
        disabledAgents: currentSettings.disabledAgents,
      });
      cachedDetections = result.detections;
      cachedSources = result.sources;
      lastScanAt = new Date().toISOString();
      if (indexDb && !shuttingDown) {
        try {
          indexDb.upsertUsage(result.usageRecords);
          indexDb.upsertSessions(result.sessions);
          indexDb.setCursors(result.cursors);
          for (const d of result.detections) {
            const sessCount = result.sessions.filter((s) => s.agent === d.agentId).length;
            const usageCount = result.usageRecords.filter((u) => u.agentId === d.agentId).length;
            indexDb.upsertAgentStatus(d, sessCount, usageCount);
          }
        } catch (e) {
          console.error(`Index upsert failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      let after = { usage: result.usageRecords.length, sessions: result.sessions.length };
      try { after = indexDb ? indexDb.counts() : after; } catch { /* db closed during shutdown */ }
      const changed = after.usage !== before.usage || after.sessions !== before.sessions || full;
      notifyScan();
      return { changed, totalUsageRecords: after.usage, totalSessions: after.sessions };
    })();
    scanning = p;
    try { return await p; } finally { scanning = null; }
  }

  const watcher = new BackgroundWatcher({
    scan: (full) => runScan(full),
    pollMs: initialPollMs,
    onUpdate: (info) => {
      broadcast({ type: "scan-complete", revision: watcher.revision, lastScanAt: info.at, totalSessions: info.totalSessions, totalUsageRecords: info.totalUsageRecords });
    },
  });

  function sendJson(res: ServerResponse, status: number, body: unknown): void {
    const payload = JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(payload);
  }

  async function readJsonBody(
    req: IncomingMessage,
    maxBytes = 262_144,
  ): Promise<{ ok: true; value: unknown } | { ok: false; status: number; error: string }> {
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      for await (const chunk of req) {
        const buf = typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer);
        size += buf.length;
        if (size > maxBytes) return { ok: false, status: 413, error: "Request body too large" };
        chunks.push(buf);
      }
    } catch {
      return { ok: false, status: 400, error: "Could not read request body" };
    }
    if (size === 0) return { ok: true, value: {} };
    try {
      return { ok: true, value: JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown };
    } catch {
      return { ok: false, status: 400, error: "Invalid JSON body" };
    }
  }

  function getCounts(): { usage: number; sessions: number } {
    try {
      return indexDb ? indexDb.counts() : { usage: 0, sessions: 0 };
    } catch {
      return { usage: 0, sessions: 0 };
    }
  }

  function probeSource(pathValue: string): { status: SourceAccessibility; detail?: string } {
    try {
      accessSync(pathValue, fsConstants.R_OK);
      return { status: "accessible" };
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") return { status: "missing" };
      return {
        status: "unavailable",
        detail: e instanceof Error ? e.message : String(e),
      };
    }
  }

  function buildDataSources(): AgentSourceStatus[] {
    if (demoMode) return [];
    const out: AgentSourceStatus[] = [];
    const seen = new Set<string>();
    for (const det of cachedDetections) {
      const spec = SUPPORTED_AGENTS.find((a) => a.id === det.agentId);
      for (const p of det.detectedPaths ?? []) {
        const key = `${det.agentId}\u0000${p}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const probe = probeSource(p);
        out.push({
          agentId: det.agentId,
          agentName: spec?.name ?? getAgentName(det.agentId),
          path: p,
          status: probe.status,
          readOnly: true,
          ...(probe.detail ? { detail: probe.detail } : {}),
        });
      }
    }
    return out;
  }

  function computeAgentTotals(): Map<string, { tokens: number; costUsd: number }> {
    const map = new Map<string, { tokens: number; costUsd: number }>();
    if (!indexDb) return map;
    try {
      if (!hasActivePricingOverrides()) return indexDb.agentTotals();
      for (const row of indexDb.queryUsage({ limit: 200000 })) {
        const id = normalizeLegacyAgentId(row.agentId) ?? row.agentId;
        const current = map.get(id) ?? { tokens: 0, costUsd: 0 };
        current.tokens += row.totalTokens;
        current.costUsd += overrideUsageCost(row);
        map.set(id, current);
      }
    } catch {
      return map;
    }
    return map;
  }

  function buildSettingsAgents(
    dataSources: AgentSourceStatus[],
    totals: Map<string, { tokens: number; costUsd: number }>,
  ): AgentTrackingStatus[] {
    const disabled = new Set(currentSettings.disabledAgents);
    const sessionCounts = new Map<string, number>();
    if (indexDb) {
      try {
        for (const session of indexDb.listSessions({})) {
          const id = normalizeLegacyAgentId(session.agent) ?? session.agent;
          sessionCounts.set(id, (sessionCounts.get(id) ?? 0) + 1);
        }
      } catch {
        /* ignore */
      }
    }
    return SUPPORTED_AGENTS.map((spec) => {
      const det = cachedDetections.find((d) => d.agentId === spec.id);
      const cloudOnly = isCloudOnlyAgent(spec.id);
      const reason = det?.reason ?? (cloudOnly ? cloudOnlyAgentDetail(spec.id) : undefined);
      const t = totals.get(spec.id) ?? { tokens: 0, costUsd: 0 };
      let usageCount = 0;
      try {
        usageCount = indexDb ? indexDb.countUsage({ agent: spec.id }) : 0;
      } catch {
        usageCount = 0;
      }
      return {
        id: spec.id,
        name: spec.name,
        category: spec.category,
        adapter: spec.adapter,
        status: det?.status ?? (cloudOnly ? "cloud-only" : "not-installed"),
        installed: det?.installed ?? false,
        capability: det?.capability ?? "detection-only",
        detectedPaths: det?.detectedPaths ?? [],
        disabled: disabled.has(spec.id),
        ...(reason ? { reason } : {}),
        ...(det?.versionHint ? { versionHint: det.versionHint } : {}),
        sessionCount: sessionCounts.get(spec.id) ?? 0,
        usageCount,
        totalTokens: t.tokens,
        costUsd: t.costUsd,
        sources: dataSources.filter((source) => source.agentId === spec.id),
      };
    });
  }

  function buildSettingsResponse(): SettingsResponse {
    const dataSources = buildDataSources();
    const totals = computeAgentTotals();
    const agents = buildSettingsAgents(dataSources, totals);
    const counts = getCounts();
    const activeAgentCount = agents.filter(
      (agent) => agent.status === "active" && !agent.disabled,
    ).length;
    const detectedAgentCount = agents.filter(
      (agent) =>
        agent.status !== "cloud-only" &&
        (agent.installed || agent.status === "active" || agent.status === "detected-no-usage"),
    ).length;
    const tracking: TrackingSummary = {
      mode: demoMode ? "demo" : "live",
      pollingActive: !demoMode && activePollMs > 0,
      effectivePollIntervalMs: demoMode ? 0 : activePollMs,
      activeAgentCount,
      detectedAgentCount,
      disabledAgentCount: new Set(currentSettings.disabledAgents).size,
      lastScanAt: lastScanAt || null,
      indexDbConnected: Boolean(indexDb),
      totalSessions: counts.sessions,
      totalUsageRecords: counts.usage,
    };
    return {
      ok: true,
      version,
      mode,
      demoMode,
      stateDir: settingsStore.stateDir,
      settingsPath: settingsStore.filePath,
      indexDbPath,
      indexDbConnected: Boolean(indexDb),
      lastScanAt: lastScanAt || null,
      settings: currentSettings,
      defaults: createDefaultSettings(),
      tracking,
      agents,
      dataSources,
      pricing: {
        models: MODEL_PRICING_TABLE,
        fallback: GENERIC_FALLBACK_PRICING,
        overrideCount: Object.keys(currentSettings.pricingOverrides).length,
      },
      pollIntervalOptions: POLL_INTERVAL_OPTIONS,
    };
  }

  function syncCachedDisabledFlags(): void {
    const disabled = new Set(currentSettings.disabledAgents);
    cachedDetections = cachedDetections.map((d) => ({
      ...d,
      disabled: disabled.has(d.agentId),
    }));
    cachedSources = cachedSources.map((s) => ({
      ...s,
      disabled: disabled.has(s.agent),
    }));
  }

  function applyPersistedSettings(next: TokenLensSettings, changed: { poll?: boolean } = {}): void {
    currentSettings = next;
    setPricingOverrides(currentSettings.pricingOverrides);
    if (demoMode) {
      activePollMs = 0;
    } else if (changed.poll) {
      activePollMs = resolveDefaultPollIntervalMs(currentSettings.pollIntervalMs);
      watcher.setPollMs(activePollMs);
    }
    syncCachedDisabledFlags();
  }

  function getSessionsFromDb(url: URL): AgentSession[] {
    if (!indexDb) return [];
    const f = filterParams(url);
    const sessions = indexDb.listSessions({
      agent: f.agent,
      model: f.model,
      provider: f.provider,
      accounting: f.accounting,
      from: f.from,
      to: f.to,
      q: f.q,
      excludeAgents: currentSettings.disabledAgents,
    });
    return applyPricingOverridesToSessions(sessions);
  }

  function isLoopbackRequest(req: {
    socket?: { remoteAddress?: string | undefined } | undefined;
  }): boolean {
    return isLoopbackAddress(req.socket?.remoteAddress);
  }

  function isSameOriginRequest(
    req: { headers: Record<string, string | string[] | undefined> },
    url: URL,
  ): boolean {
    const hostHeader = typeof req.headers.host === "string" ? req.headers.host : undefined;
    const expectedOrigin = hostHeader ? `http://${hostHeader}` : url.origin;
    const origin = req.headers.origin;
    if (typeof origin === "string" && origin === expectedOrigin) return true;
    return req.headers["sec-fetch-site"] === "same-origin";
  }

  /**
   * Shutdown is strictly local-only and authenticated:
   *   1. the peer must be a loopback address (never LAN/network), and
   *   2. either a valid per-session cryptographic token is presented, or
   *      the localhost dashboard sends its custom same-origin header.
   */
  function isAuthorizedShutdown(
    req: {
      headers: Record<string, string | string[] | undefined>;
      socket?: { remoteAddress?: string | undefined } | undefined;
    },
    url: URL,
  ): boolean {
    if (!allowShutdown) return false;
    if (!isLoopbackRequest(req)) return false;
    const presented = req.headers["x-tokenlens-shutdown"];
    const presentedToken = Array.isArray(presented) ? presented[0] : presented;
    if (shutdownToken && presentedToken && timingSafeStringEqual(presentedToken, shutdownToken)) return true;
    if (req.headers["x-tokenlens-request"] !== "1") return false;
    return isSameOriginRequest(req, url);
  }

  function cacheControlFor(urlPath: string, contentType: string): string {
    if (contentType.startsWith("text/html")) return "no-cache";
    if (urlPath.startsWith("/assets/") || /-[A-Za-z0-9_-]{8,}\.[^/]+$/.test(urlPath)) {
      return "public, max-age=31536000, immutable";
    }
    return "public, max-age=3600";
  }

  function sendStatic(
    res: ServerResponse,
    method: string,
    urlPath: string,
    content: Buffer,
    contentType: string,
  ): void {
    res.writeHead(200, {
      "content-type": contentType,
      "content-length": String(content.length),
      "cache-control": cacheControlFor(urlPath, contentType),
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    });
    if (method === "HEAD") { res.end(); return; }
    res.end(content);
  }

  async function serveStatic(req: { method?: string | undefined }, res: ServerResponse, url: URL): Promise<boolean> {
    if (!staticDir && !staticAssetResolver) return false;
    const method = req.method ?? "GET";
    let decoded: string;
    try {
      decoded = decodeURIComponent(url.pathname);
    } catch {
      return false;
    }
    if (decoded.includes("\0")) return false;

    const fromResolver = (p: string): { content: Buffer; contentType: string } | null => {
      if (!staticAssetResolver) return null;
      try {
        const hit = staticAssetResolver(p);
        if (!hit) return null;
        const content = Buffer.isBuffer(hit.content)
          ? hit.content
          : Buffer.from(hit.content as unknown as string);
        return { content, contentType: hit.contentType || STATIC_CONTENT_TYPES[path.posix.extname(p)] || "application/octet-stream" };
      } catch {
        return null;
      }
    };

    const resolvedHit = fromResolver(decoded);
    if (resolvedHit) {
      sendStatic(res, method, decoded, resolvedHit.content, resolvedHit.contentType);
      return true;
    }

    if (staticDir) {
      const root = path.resolve(staticDir);
      const rel = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
      const target = path.resolve(root, rel);
      const inside = target === root || target.startsWith(root + path.sep);
      if (inside) {
        try {
          const st = await stat(target);
          if (st.isFile()) {
            const content = await readFile(target);
            const ext = path.extname(target).toLowerCase();
            sendStatic(res, method, decoded, content, STATIC_CONTENT_TYPES[ext] ?? "application/octet-stream");
            return true;
          }
          if (st.isDirectory()) {
            try {
              const content = await readFile(path.join(target, "index.html"));
              sendStatic(res, method, decoded, content, STATIC_CONTENT_TYPES[".html"] as string);
              return true;
            } catch { /* SPA fallback below */ }
          }
        } catch { /* fall through to SPA fallback / 404 */ }
      }
    }

    const lastSegment = decoded.split("/").pop() ?? "";
    if (!lastSegment.includes(".")) {
      const shell = fromResolver("/index.html");
      if (shell) {
        sendStatic(res, method, decoded, shell.content, "text/html; charset=utf-8");
        return true;
      }
      if (staticDir) {
        try {
          const content = await readFile(path.join(staticDir, "index.html"));
          sendStatic(res, method, decoded, content, STATIC_CONTENT_TYPES[".html"] as string);
          return true;
        } catch { /* 404 below */ }
      }
    }
    return false;
  }

  const server: Server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${actualPort}`);
      const urlPath = url.pathname;
      const method = req.method ?? "GET";

      if (urlPath === "/api/events") {
        if (method !== "GET") { sendJson(res, 405, { error: "Method not allowed" }); return; }
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
        res.write(`data: ${JSON.stringify({ type: "connected", revision: watcher.revision, lastScanAt })}\n\n`);
        sseClients.add(res);
        const keepAlive = setInterval(() => { try { res.write(": ping\n\n"); } catch { /* ignore */ } }, 25_000);
        if (typeof keepAlive === "object" && keepAlive && "unref" in keepAlive) (keepAlive as { unref: () => void }).unref();
        req.on("close", () => { clearInterval(keepAlive); sseClients.delete(res); });
        return;
      }

      if (urlPath === "/api/shutdown") {
        if (!allowShutdown) { sendJson(res, 404, { error: "Not found" }); return; }
        if (method !== "POST") { sendJson(res, 405, { error: "Method not allowed for /api/shutdown (use POST)" }); return; }
        if (!isAuthorizedShutdown(req, url)) {
          sendJson(res, 403, { ok: false, error: "Forbidden: invalid shutdown token" });
          return;
        }
        sendJson(res, 200, { ok: true, stopping: true, pid: process.pid, port: actualPort });
        res.once("finish", () => { void shutdownInternal("POST /api/shutdown"); });
        setTimeout(() => { void shutdownInternal("POST /api/shutdown"); }, 25).unref?.();
        return;
      }

      if (urlPath === "/api/settings") {
        if (method === "GET") {
          sendJson(res, 200, buildSettingsResponse());
          return;
        }
        if (method === "PATCH") {
          const body = await readJsonBody(req);
          if (!body.ok) {
            sendJson(res, body.status, { ok: false, error: body.error });
            return;
          }
          const parsed = parseSettingsPatch(body.value);
          if (!parsed.ok) {
            sendJson(res, 400, { ok: false, error: parsed.error });
            return;
          }
          try {
            const next = settingsStore.update(parsed.patch);
            applyPersistedSettings(next, {
              poll: parsed.patch.pollIntervalMs !== undefined,
            });
          } catch (e) {
            sendJson(res, 500, {
              ok: false,
              error: `Could not save settings: ${e instanceof Error ? e.message : String(e)}`,
            });
            return;
          }
          sendJson(res, 200, buildSettingsResponse());
          return;
        }
        sendJson(res, 405, { error: "Method not allowed for /api/settings (use GET or PATCH)" });
        return;
      }

      if (urlPath === "/api/settings/reset") {
        if (method !== "POST") {
          sendJson(res, 405, { error: "Method not allowed for /api/settings/reset (use POST)" });
          return;
        }
        const body = await readJsonBody(req);
        if (!body.ok) {
          sendJson(res, body.status, { ok: false, error: body.error });
          return;
        }
        const parsed = parseResetScope(body.value);
        if (!parsed.ok) {
          sendJson(res, 400, { ok: false, error: parsed.error });
          return;
        }
        try {
          const next = settingsStore.reset(parsed.scope);
          applyPersistedSettings(next, {
            poll: parsed.scope === "all" || parsed.scope === "tracking",
          });
        } catch (e) {
          sendJson(res, 500, {
            ok: false,
            error: `Could not reset settings: ${e instanceof Error ? e.message : String(e)}`,
          });
          return;
        }
        sendJson(res, 200, buildSettingsResponse());
        return;
      }

      if (urlPath === "/api/refresh" || urlPath === "/api/rescan") {
        if (method !== "POST") {
          sendJson(res, 405, { error: `Method not allowed for ${urlPath} (use POST)` });
          return;
        }
        if (demoMode) {
          sendJson(res, 200, {
            ok: true, demo: true, demoMode: true, mode, count: 0, sessionCount: 0,
            totalUsageRecords: 0, sources: [], detections: [],
            opencodeDbPath: null, refreshedAt: null, lastScanAt: lastScanAt || null,
          });
          return;
        }
        const full = urlPath === "/api/rescan"
          ? url.searchParams.get("full") !== "false"
          : url.searchParams.get("full") === "true";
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

      let countsNow = { usage: 0, sessions: 0 };
      try { countsNow = indexDb ? indexDb.counts() : countsNow; } catch { /* closed */ }

      if (urlPath === "/health" || urlPath === "/api/health") {
        const opencode = cachedSources.find((s) => s.agent === "opencode");
        const stats = getStats();
        sendJson(res, 200, {
          ok: true, mode, demoMode, service: "tokenlens-server", version,
          host, connectHost, bindHost: host, networkMode,
          port: actualPort, pid: process.pid,
          allowShutdown, canShutdown: allowShutdown && isLoopbackRequest(req),
          indexDbPath, lastScanAt: lastScanAt || null,
          stateDir: settingsStore.stateDir, settingsPath: settingsStore.filePath,
          pollIntervalMs: demoMode ? 0 : activePollMs,
          disabledAgents: currentSettings.disabledAgents,
          pricingOverrideCount: Object.keys(currentSettings.pricingOverrides).length,
          totalUsageRecords: countsNow.usage, totalSessions: countsNow.sessions,
          totalTokens: stats.totalTokens, activeAgents: stats.activeAgents,
          sessionCount: countsNow.sessions,
          opencodeDbPath: demoMode ? null : (opencode?.path ?? discoverOpenCodeDb({ homeDir: ctx.homedir, env: ctx.env as NodeJS.ProcessEnv, usersRootDir: ctx.wslUsersRoot }).dbPath),
          opencodeDbSource: demoMode ? null : discoverOpenCodeDb({ homeDir: ctx.homedir, env: ctx.env as NodeJS.ProcessEnv, usersRootDir: ctx.wslUsersRoot }).source,
          sources: cachedSources, agents: cachedDetections, detections: cachedDetections, sourcesList: cachedDetections,
          cachedAt: lastScanAt || null,
        });
        return;
      }

      if (urlPath === "/api/export") {
        const formatRaw = (url.searchParams.get("format") ?? "csv").trim().toLowerCase();
        if (formatRaw !== "csv" && formatRaw !== "json") {
          sendJson(res, 400, { ok: false, error: "Unsupported export format (use csv or json)" });
          return;
        }
        const format = formatRaw as "csv" | "json";
        const sessions = demoMode ? [] : getSessionsFromDb(url);
        const body = format === "csv"
          ? sessionsToCsv(sessions)
          : sessionsToJson(sessions, { version });
        res.writeHead(200, {
          "content-type": format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8",
          "content-disposition": `attachment; filename="${exportFilename(format)}"`,
          "cache-control": "no-store",
        });
        if (method === "HEAD") res.end();
        else res.end(body);
        return;
      }

      if (urlPath === "/api/agents") {
        const totals = computeAgentTotals();
        const disabled = new Set(currentSettings.disabledAgents);
        const agents = SUPPORTED_AGENTS.map((spec) => {
          const det = cachedDetections.find((d) => d.agentId === spec.id);
          const cloudOnly = isCloudOnlyAgent(spec.id);
          const reason = det?.reason ?? (cloudOnly ? cloudOnlyAgentDetail(spec.id) : undefined);
          const sessionsForAgent = indexDb ? indexDb.listSessions({ agent: spec.id }).length : 0;
          const usageCount = indexDb ? indexDb.countUsage({ agent: spec.id }) : 0;
          const t = totals.get(spec.id) ?? { tokens: 0, costUsd: 0 };
          return {
            id: spec.id, name: spec.name, category: spec.category, adapter: spec.adapter,
            status: det?.status ?? (cloudOnly ? "cloud-only" : "not-installed"), installed: det?.installed ?? false,
            capability: det?.capability ?? "detection-only",
            detectedPaths: det?.detectedPaths ?? [], ...(reason ? { reason } : {}), ...(det?.versionHint ? { versionHint: det.versionHint } : {}),
            sessionCount: sessionsForAgent, usageCount, totalTokens: t.tokens, costUsd: t.costUsd, tokens: t.tokens,
            disabled: disabled.has(spec.id),
          };
        });
        sendJson(res, 200, {
          agents, detections: cachedDetections, sources: cachedDetections,
          count: agents.length,
          activeCount: agents.filter((a) => a.status === "active").length,
          disabledCount: disabled.size,
        });
        return;
      }

      if (urlPath === "/api/usage") {
        const f = filterParams(url);
        const limitRaw = Number.parseInt(url.searchParams.get("limit") ?? "5000", 10);
        const offsetRaw = Number.parseInt(url.searchParams.get("offset") ?? "0", 10);
        const usage = applyPricingOverridesToUsage(indexDb ? indexDb.queryUsage({
          agent: f.agent, excludeAgents: currentSettings.disabledAgents,
          model: f.model, provider: f.provider, accounting: f.accounting, from: f.from, to: f.to,
          limit: Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 50000) : 5000,
          offset: Number.isFinite(offsetRaw) && offsetRaw > 0 ? offsetRaw : 0,
        }) : []);
        const total = indexDb ? indexDb.countUsage({
          agent: f.agent, excludeAgents: currentSettings.disabledAgents,
          model: f.model, provider: f.provider, accounting: f.accounting, from: f.from, to: f.to,
        }) : usage.length;
        sendJson(res, 200, { usage, records: usage, count: usage.length, total });
        return;
      }

      if (urlPath === "/api/overview") {
        const f = filterParams(url);
        const overridesActive = hasActivePricingOverrides();
        let overview: OverviewStats;
        if (indexDb && indexDb.counts().usage > 0) {
          overview = indexDb.overview({
            agent: f.agent, excludeAgents: currentSettings.disabledAgents,
            model: f.model, provider: f.provider, accounting: f.accounting, from: f.from, to: f.to,
            granularity: f.granularity,
            ...(overridesActive ? { costTransform: overrideUsageCost } : {}),
          });
          if (f.agent || f.model || f.provider || f.accounting || f.from || f.to) {
            overview.totalSessions = indexDb.listSessions({
              agent: f.agent, excludeAgents: currentSettings.disabledAgents,
              model: f.model, provider: f.provider, accounting: f.accounting, from: f.from, to: f.to,
            }).length;
          }
        } else {
          overview = computeOverviewFallback(getSessionsFromDb(url), f.model);
        }
        sendJson(res, 200, overview);
        return;
      }

      if (urlPath === "/api/sessions") {
        const sessions = getSessionsFromDb(url);
        sendJson(res, 200, {
          sessions, count: sessions.length, sessionCount: sessions.length,
          sources: cachedSources,
          opencodeDbPath: cachedSources.find((s) => s.agent === "opencode")?.path ?? null,
        });
        return;
      }

      const sessionMatch = /^\/api\/sessions\/([^/]+)$/.exec(urlPath);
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
          const all = indexDb ? indexDb.listSessions({}) : [];
          session = all.find((s) => s.id === id) ?? null;
        }
        if (!session) { sendJson(res, 404, { error: "Session not found" }); return; }
        const sessionAgent = normalizeLegacyAgentId(session.agent) ?? session.agent;
        if (currentSettings.disabledAgents.includes(sessionAgent)) {
          sendJson(res, 404, { error: "Session not found" });
          return;
        }
        session = applyPricingOverridesToSessions([session])[0] ?? session;
        sendJson(res, 200, { session });
        return;
      }

      if (!urlPath.startsWith("/api/") && urlPath !== "/api") {
        if (await serveStatic(req, res, url)) return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (error) {
      try { sendJson(res, 500, { error: error instanceof Error ? error.message : "Internal server error" }); } catch { /* response gone */ }
    }
  });

  const onSigint = () => { void shutdownInternal("SIGINT"); };
  const onSigterm = () => { void shutdownInternal("SIGTERM"); };
  const signalsInstalled = options.installSignalHandlers ?? false;
  if (signalsInstalled) {
    process.on("SIGINT", onSigint);
    process.on("SIGTERM", onSigterm);
  }
  function removeSignalHandlers(): void {
    if (!signalsInstalled) return;
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
  }

  async function shutdownInternal(reason: string): Promise<void> {
    if (closePromise) return closePromise;
    shuttingDown = true;
    closePromise = (async () => {
      console.log(`TokenLens server shutting down (${reason})...`);
      try { await options.onShutdown?.(reason); } catch (e) {
        console.error(`TokenLens shutdown hook failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      // 1. Stop file watchers / pollers first so no new scans start.
      try { await watcher.stop(); } catch { /* ignore */ }
      // 2. Tell open dashboards we are stopping, then close SSE streams.
      try { broadcast({ type: "shutdown", reason, at: new Date().toISOString() }); } catch { /* ignore */ }
      for (const res of [...sseClients]) {
        try { res.end(); } catch { /* ignore */ }
      }
      sseClients.clear();
      // 3. Close the HTTP server and drop keep-alive connections so the port
      //    is released immediately.
      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => { if (!settled) { settled = true; resolve(); } };
        try {
          server.close(() => finish());
        } catch {
          finish();
          return;
        }
        try { server.closeIdleConnections?.(); } catch { /* ignore */ }
        const force = setTimeout(() => {
          try { server.closeAllConnections?.(); } catch { /* ignore */ }
          finish();
        }, 3_000);
        force.unref?.();
        void closedPromise.then(() => clearTimeout(force)).catch(() => undefined);
      });
      // 4. Flush/close the index DB, 5. remove the state file, 6. clean handlers.
      try { indexDb?.close(); } catch { /* ignore */ }
      if (allowShutdown && stateDir) {
        try { removeDaemonState(stateDir, process.pid); } catch { /* ignore */ }
      }
      removeSignalHandlers();
      resolveClosed();
    })();
    return closePromise;
  }

  const closeWithCallback = (reason: string, callback?: () => void): Promise<void> => {
    const p = shutdownInternal(reason);
    if (callback) { void p.then(() => callback(), () => callback()); }
    return p;
  };

  handle = {
    server,
    httpServer: server,
    host,
    connectHost,
    port: requestedPort,
    url: `http://${formatUrlHost(connectHost)}:${requestedPort}`,
    address: () => server.address(),
    indexDbPath,
    settingsPath: settingsStore.filePath,
    settingsStore,
    indexDb,
    version,
    demoMode,
    allowShutdown,
    shutdownToken,
    networkMode,
    getStats,
    closed: closedPromise,
    close: (callback?: () => void) => closeWithCallback("close", callback),
    shutdown: (callback?: () => void) => closeWithCallback("shutdown", callback),
    stop: (callback?: () => void) => closeWithCallback("stop", callback),
  };

  return await new Promise<StartedServer>((resolve, reject) => {
    let settled = false;
    const onError = (err: Error) => {
      if (settled) {
        console.error(`TokenLens server error: ${err.message}`);
        return;
      }
      settled = true;
      removeSignalHandlers();
      try { indexDb?.close(); } catch { /* ignore */ }
      const code = (err as NodeJS.ErrnoException)?.code;
      reject(
        code === "EADDRINUSE"
          ? new Error(`Port ${requestedPort} on ${host} is already in use. Stop the other TokenLens process (tokenlens stop) or choose another --port.`, { cause: err })
          : err,
      );
    };
    server.once("error", onError);
    server.listen(requestedPort, host, () => {
      const address = server.address() as AddressInfo | null;
      actualPort = address?.port ?? requestedPort;
      if (handle) {
        handle.port = actualPort;
        handle.url = `http://${formatUrlHost(connectHost)}:${actualPort}`;
      }
      console.log(`TokenLens server listening on http://${host}:${actualPort}`);
      if (allowShutdown && stateDir && shutdownToken) {
        try {
          writeDaemonState(
            {
              pid: process.pid,
              port: actualPort,
              host: connectHost,
              startedAt: new Date().toISOString(),
              version,
              mode,
              shutdownToken,
            },
            stateDir,
          );
        } catch (e) {
          console.error(`TokenLens could not write daemon state (${stateDir}): ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      void (async () => {
        try {
          if (demoMode) {
            console.log(`TokenLens demo mode: serving the bundled demo dataset without scanning local agent logs (index: ${indexDbPath})`);
          } else {
            const result = await runScan(false);
            if (!shuttingDown) {
              console.log(`Indexed ${result.totalUsageRecords} usage record(s) across ${result.totalSessions} session(s) (index: ${indexDbPath})`);
              for (const d of cachedDetections.filter((x) => x.status === "active")) {
                console.log(`${getAgentName(d.agentId)}: active (${d.detectedPaths[0] ?? "local storage"})`);
              }
            }
          }
        } catch (error) {
          if (!shuttingDown) {
            console.error(`Failed initial scan: ${error instanceof Error ? error.message : String(error)}`);
          }
        } finally {
          notifyScan();
          if (!shuttingDown) watcher.start();
          if (!settled && handle) {
            settled = true;
            resolve(handle);
          }
        }
      })();
    });
  });
}

export const startTokenLensServer = startServer;

async function startDevServer(): Promise<void> {
  const portRaw = Number.parseInt(process.env.TOKENLENS_PORT ?? process.env.PORT ?? "8787", 10);
  const envPollRaw = process.env.TOKENLENS_POLL_MS;
  const envPoll = envPollRaw !== undefined && envPollRaw.trim() !== ""
    ? Number(envPollRaw)
    : undefined;
  const handle = await startServer({
    port: Number.isFinite(portRaw) && portRaw > 0 ? portRaw : 8787,
    host: "127.0.0.1",
    stateDir: resolveStateDir(),
    ...(envPoll !== undefined && Number.isFinite(envPoll) && envPoll >= 0
      ? { pollMs: envPoll }
      : {}),
    allowShutdown: false,
    installSignalHandlers: true,
  });
  await handle.closed;
}

const entryPath = process.argv[1];
if (entryPath && /(?:^|[\\/])index\.(?:ts|js|mjs|cjs)$/.test(entryPath)) {
  try {
    const thisFile = path.resolve(fileURLToPath(import.meta.url));
    if (path.resolve(entryPath) === thisFile) {
      void startDevServer().catch((error) => {
        console.error(`TokenLens server failed to start: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      });
    }
  } catch { /* non-fatal: library use */ }
}

export default startServer;
