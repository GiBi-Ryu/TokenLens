import type { AgentId, AgentSession, NormalizedUsage } from "@tokenlens/shared";
import { getAgentName } from "@tokenlens/shared";
import {
  appDataDir,
  canonicalPathKey,
  expandHomePath,
  localAppDataDir,
  macAppSupport,
  platformJoin,
  userProfileDir,
  wslUserDirs,
  xdgConfigHome,
  xdgDataHome,
  type DiscoveryContext,
} from "../platform/paths.ts";
import { probeAgentInstallation } from "../platform/binary.ts";
import { makeGenericJsonlAdapter, parseSqliteDb, pathOrigin } from "./generic.ts";
import { collectFiles, cursorsForFiles, isExistingDir, isExistingFile } from "./shared.ts";
import type { AgentAdapter, AdapterScanResult } from "./types.ts";

function pushUnique(out: string[], value: string | undefined): void {
  if (value && !out.includes(value)) out.push(value);
}

function joinLoose(dir: string, ...parts: string[]): string {
  return [dir.replace(/[\\/]+$/, ""), ...parts].join("/");
}

function addDbPath(out: string[], value: string | undefined, rootForm = false): void {
  const raw = value?.trim();
  if (!raw) return;
  if (/\.db$/i.test(raw)) {
    pushUnique(out, raw);
    return;
  }
  pushUnique(out, joinLoose(raw, "sessions.db"));
  pushUnique(out, joinLoose(raw, "sessions", "sessions.db"));
  if (rootForm) {
    pushUnique(out, joinLoose(raw, "data", "sessions", "sessions.db"));
  }
}

export function gooseDbPaths(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const add = (p: string | undefined) => pushUnique(out, p);
  const envDb = ctx.env.GOOSE_SQLITE_DB?.trim();
  const envData = ctx.env.GOOSE_DATA_DIR?.trim();
  const envRoot = ctx.env.GOOSE_PATH_ROOT?.trim();
  addDbPath(out, envDb ? expandHomePath(ctx, envDb) : undefined);
  addDbPath(out, envData ? expandHomePath(ctx, envData) : undefined);
  addDbPath(out, envRoot ? expandHomePath(ctx, envRoot) : undefined, true);
  const legacyData = envData ? expandHomePath(ctx, envData) : undefined;
  if (legacyData) add(joinLoose(legacyData, "sessions.db"));

  if (ctx.platform === "darwin") {
    add(platformJoin(ctx, macAppSupport(ctx), "Block", "goose", "data", "sessions", "sessions.db"));
    add(platformJoin(ctx, ctx.homedir, ".local", "share", "goose", "sessions", "sessions.db"));
    add(platformJoin(ctx, macAppSupport(ctx), "goose", "sessions", "sessions.db"));
    add(platformJoin(ctx, xdgDataHome(ctx), "goose", "sessions", "sessions.db"));
  } else if (ctx.platform === "win32") {
    add(platformJoin(ctx, appDataDir(ctx), "Block", "goose", "data", "sessions", "sessions.db"));
    add(platformJoin(ctx, localAppDataDir(ctx), "Block", "goose", "data", "sessions", "sessions.db"));
    add(platformJoin(ctx, localAppDataDir(ctx), "goose", "sessions", "sessions.db"));
    add(platformJoin(ctx, appDataDir(ctx), "goose", "sessions", "sessions.db"));
    add(platformJoin(ctx, userProfileDir(ctx), ".local", "share", "goose", "sessions", "sessions.db"));
  } else {
    add(platformJoin(ctx, xdgDataHome(ctx), "goose", "sessions", "sessions.db"));
    add(platformJoin(ctx, ctx.homedir, ".local", "share", "goose", "sessions", "sessions.db"));
    add(platformJoin(ctx, xdgConfigHome(ctx), "goose", "sessions", "sessions.db"));
  }
  if (ctx.platform === "linux" || ctx.isWsl) {
    add(platformJoin(ctx, ctx.homedir, ".var", "app", "Block.goose", "data", "goose", "sessions", "sessions.db"));
  }
  if (ctx.isWsl) {
    for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "Block", "goose", "data", "sessions", "sessions.db"])) add(d);
    for (const d of wslUserDirs(ctx, ["AppData", "Local", "Block", "goose", "data", "sessions", "sessions.db"])) add(d);
    for (const d of wslUserDirs(ctx, ["AppData", "Local", "goose", "sessions", "sessions.db"])) add(d);
    for (const d of wslUserDirs(ctx, [".local", "share", "goose", "sessions", "sessions.db"])) add(d);
  }
  for (const d of ctx.extraDirs ?? []) addDbPath(out, d);

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const candidate of out) {
    const key = canonicalPathKey(candidate);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(candidate);
  }
  return unique;
}

/** Directories that may contain legacy Goose `*.jsonl` sessions. */
export function gooseJsonlRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const add = (p: string | undefined) => pushUnique(out, p);
  for (const key of ["GOOSE_DATA_DIR", "GOOSE_PATH_ROOT"] as const) {
    const value = ctx.env[key]?.trim();
    if (!value) continue;
    const expanded = expandHomePath(ctx, value);
    add(expanded);
    add(joinLoose(expanded, "sessions"));
    add(joinLoose(expanded, "data", "sessions"));
  }
  for (const dbPath of gooseDbPaths(ctx)) {
    const dir = dbPath.replace(/[\\/][^\\/]+$/, "");
    add(dir);
  }
  return out;
}

const jsonlFallback = makeGenericJsonlAdapter({
  agentId: "goose" as AgentId,
  adapterKey: "goose-sqlite",
  capability: "session-aggregate",
  roots: gooseJsonlRoots,
});

function existingDbPaths(ctx: DiscoveryContext): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of gooseDbPaths(ctx)) {
    const key = canonicalPathKey(p);
    if (seen.has(key) || !isExistingFile(p)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

function existingJsonlDirs(ctx: DiscoveryContext): string[] {
  return gooseJsonlRoots(ctx).filter((p) => isExistingDir(p) || isExistingFile(p));
}

function jsonlFiles(ctx: DiscoveryContext): string[] {
  const files = collectFiles(existingJsonlDirs(ctx), (p) => /\.jsonl$/i.test(p));
  return files.sort();
}

export const gooseAdapter: AgentAdapter = {
  id: "goose",
  name: getAgentName("goose"),
  adapterKey: "goose-sqlite",
  capability: "session-aggregate",
  async detect(ctx) {
    const dbs = existingDbPaths(ctx);
    const jsonl = jsonlFiles(ctx);
    const install = probeAgentInstallation(ctx, "goose");
    const detectedPaths = [...new Set([...dbs, ...jsonl])];
    if (!detectedPaths.length) {
      if (install.installed) {
        return { agentId: "goose", installed: true, status: "detected-no-usage", capability: "session-aggregate", detectedPaths: [], reason: "Goose installed; 0 local session records found yet" };
      }
      return { agentId: "goose", installed: false, status: "not-installed", capability: "session-aggregate", detectedPaths: [] };
    }
    let usageCount = 0;
    for (const p of dbs) {
      try { usageCount += parseSqliteDb("goose", p).usage.length; } catch { /* ignore */ }
      if (usageCount > 0) break;
    }
    if (usageCount === 0 && jsonl.length) {
      const det = await jsonlFallback.detect(ctx);
      if (det.status === "active") usageCount += 1;
    }
    return {
      agentId: "goose", installed: true,
      status: usageCount > 0 ? "active" : "detected-no-usage",
      capability: "session-aggregate", detectedPaths,
      ...(usageCount === 0 ? { reason: "Goose installed; 0 provider-reported token records found" } : {}),
    };
  },
  async discoverSources(ctx) {
    return [...new Set([...existingDbPaths(ctx), ...jsonlFiles(ctx)])].map((p) => ({
      path: p, canonicalPath: canonicalPathKey(p), kind: /\.db$/i.test(p) ? "sqlite" as const : "jsonl" as const,
      origin: pathOrigin(ctx, p, Boolean(ctx.env.GOOSE_SQLITE_DB || ctx.env.GOOSE_PATH_ROOT || ctx.env.GOOSE_DATA_DIR)),
    }));
  },
  async scan(ctx) {
    const dbs = existingDbPaths(ctx);
    const sessionsById = new Map<string, AgentSession>();
    const usageByKey = new Map<string, NormalizedUsage>();
    const warnings: string[] = [];
    for (const p of dbs) {
      try {
        const parsed = parseSqliteDb("goose", p);
        for (const s of parsed.sessions) {
          const existing = sessionsById.get(s.id);
          if (!existing || s.messages.length > existing.messages.length) sessionsById.set(s.id, s);
        }
        for (const u of parsed.usage) {
          const key = `${u.sessionId}|${u.messageId ?? ""}|${u.timestamp}|${u.totalTokens}`;
          if (!usageByKey.has(key)) usageByKey.set(key, u);
        }
      } catch (e) {
        warnings.push(`${p}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    const j = await jsonlFallback.scan(ctx);
    for (const s of j.sessions) {
      if (!sessionsById.has(s.id)) sessionsById.set(s.id, s);
    }
    for (const u of j.usageRecords) {
      const key = `${u.sessionId}|${u.messageId ?? ""}|${u.timestamp}|${u.totalTokens}`;
      if (!usageByKey.has(key)) usageByKey.set(key, u);
    }
    const files = [...dbs, ...jsonlFiles(ctx)];
    return {
      usageRecords: [...usageByKey.values()],
      sessions: [...sessionsById.values()],
      cursors: cursorsForFiles(files),
      warnings: [...warnings, ...j.warnings],
    } satisfies AdapterScanResult;
  },
};

export function createGooseAdapter(): AgentAdapter { return gooseAdapter; }
export { parseSqliteDb };
