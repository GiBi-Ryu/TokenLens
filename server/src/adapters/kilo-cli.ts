import type { AgentId, AgentSession, NormalizedUsage } from "@tokenlens/shared";
import {
  appDataDir,
  canonicalPathKey,
  expandHomePath,
  joinLoosePath,
  localAppDataDir,
  macAppSupport,
  platformJoin,
  userProfileDir,
  wslUserDirs,
  xdgDataHome,
  type DiscoveryContext,
} from "../platform/paths.ts";
import { probeAgentInstallation } from "../platform/binary.ts";
import { makeGenericJsonlAdapter, parseSqliteDb, pathOrigin, wslSuffixDirs } from "./generic.ts";
import { listOpenCodeSessions } from "./opencode.ts";
import { cursorsForFiles, isExistingDir, isExistingFile, usageFromSessions } from "./shared.ts";
import type { AgentAdapter, AdapterScanResult } from "./types.ts";

function pushUnique(out: string[], value: string): void {
  if (value && !out.includes(value)) out.push(value);
}

function joinLoose(dir: string, name: string): string {
  return joinLoosePath(dir, name);
}

function addDbPath(out: string[], value: string | undefined): void {
  const raw = value?.trim();
  if (!raw) return;
  if (/\.db$/i.test(raw)) {
    pushUnique(out, raw);
  } else {
    pushUnique(out, joinLoose(raw, "kilo.db"));
    pushUnique(out, joinLoose(raw, "kilo-desktop.db"));
    pushUnique(out, joinLoose(raw, "sessions.db"));
  }
}

/**
 * Every Kilo CLI / Kilo Code v7 `kilo.db` candidate for this OS. Kilo v7 is
 * built on the OpenCode server and shares this SQLite file between the CLI
 * and code surfaces. Filesystem probes only (no `kilo db path` shell spawn).
 */
export function kiloCliDbPaths(ctx: DiscoveryContext): string[] {
  const raw: string[] = [];
  for (const key of ["KILO_DB_PATH", "KILO_SQLITE_DB", "KILO_DATA_DIR", "KILO_HOME"] as const) {
    const value = ctx.env[key]?.trim();
    if (!value) continue;
    addDbPath(raw, expandHomePath(ctx, value));
  }

  if (ctx.platform === "win32") {
    raw.push(
      platformJoin(ctx, userProfileDir(ctx), ".local", "share", "kilo", "kilo.db"),
      platformJoin(ctx, userProfileDir(ctx), ".local", "share", "Kilo", "kilo.db"),
      platformJoin(ctx, localAppDataDir(ctx), "kilo", "kilo.db"),
      platformJoin(ctx, localAppDataDir(ctx), "Kilo", "kilo.db"),
      platformJoin(ctx, localAppDataDir(ctx), "Kilo", "kilo-desktop.db"),
      platformJoin(ctx, appDataDir(ctx), "kilo", "kilo.db"),
      platformJoin(ctx, appDataDir(ctx), "Kilo", "kilo.db"),
      platformJoin(ctx, appDataDir(ctx), "Kilo", "kilo-desktop.db"),
      platformJoin(ctx, userProfileDir(ctx), ".config", "kilo", "kilo.db"),
    );
  } else if (ctx.platform === "darwin") {
    raw.push(
      platformJoin(ctx, macAppSupport(ctx), "kilo", "kilo.db"),
      platformJoin(ctx, macAppSupport(ctx), "Kilo", "kilo.db"),
      platformJoin(ctx, macAppSupport(ctx), "Kilo", "kilo-desktop.db"),
      platformJoin(ctx, ctx.homedir, ".local", "share", "kilo", "kilo.db"),
      platformJoin(ctx, ctx.homedir, ".local", "share", "Kilo", "kilo.db"),
      platformJoin(ctx, ctx.homedir, ".kilo", "kilo.db"),
      platformJoin(ctx, ctx.homedir, ".config", "kilo", "kilo.db"),
    );
  } else {
    raw.push(
      platformJoin(ctx, ctx.homedir, ".local", "share", "kilo", "kilo.db"),
      platformJoin(ctx, ctx.homedir, ".local", "share", "Kilo", "kilo.db"),
      platformJoin(ctx, ctx.homedir, ".kilo", "kilo.db"),
      platformJoin(ctx, xdgDataHome(ctx), "Kilo", "kilo.db"),
    );
  }
  raw.push(platformJoin(ctx, xdgDataHome(ctx), "kilo", "kilo.db"));
  raw.push(platformJoin(ctx, xdgDataHome(ctx), "kilo", "kilo-desktop.db"));
  raw.push(platformJoin(ctx, xdgDataHome(ctx), "Kilo", "kilo-desktop.db"));
  if (ctx.platform === "linux" || ctx.isWsl) {
    raw.push(platformJoin(ctx, ctx.homedir, ".var", "app", "ai.kilo.Kilo", "data", "kilo", "kilo.db"));
  }
  if (ctx.isWsl) {
    for (const suffix of [
      [".local", "share", "kilo", "kilo.db"],
      ["AppData", "Local", "kilo", "kilo.db"],
      ["AppData", "Roaming", "kilo", "kilo.db"],
      [".kilo", "kilo.db"],
    ] as string[][]) {
      for (const p of wslUserDirs(ctx, suffix)) raw.push(p);
    }
  }
  for (const d of ctx.extraDirs ?? []) {
    addDbPath(raw, d);
  }

  const seen = new Set<string>();
  const out: string[] = [];
  for (const candidate of raw) {
    if (!candidate) continue;
    const key = canonicalPathKey(candidate);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(candidate);
  }
  return out;
}

/** Non-SQLite JSONL fallback roots (older builds / exported sessions). */
export function kiloCliJsonlRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const add = (p: string | undefined) => { if (p) pushUnique(out, p); };
  for (const key of ["KILO_DATA_DIR", "KILO_HOME"] as const) {
    const raw = ctx.env[key]?.trim();
    if (!raw) continue;
    const expanded = expandHomePath(ctx, raw);
    add(expanded);
    add(joinLoose(expanded, "sessions"));
  }
  add(platformJoin(ctx, ctx.homedir, ".local", "share", "kilo", "sessions"));
  add(platformJoin(ctx, ctx.homedir, ".local", "share", "Kilo", "sessions"));
  add(platformJoin(ctx, ctx.homedir, ".kilo", "sessions"));
  add(platformJoin(ctx, ctx.homedir, ".config", "kilo", "sessions"));
  if (ctx.platform === "win32") {
    add(platformJoin(ctx, localAppDataDir(ctx), "kilo", "sessions"));
    add(platformJoin(ctx, localAppDataDir(ctx), "Kilo", "sessions"));
    add(platformJoin(ctx, appDataDir(ctx), "kilo", "sessions"));
    add(platformJoin(ctx, appDataDir(ctx), "Kilo", "sessions"));
    add(platformJoin(ctx, userProfileDir(ctx), ".config", "kilo", "sessions"));
  }
  if (ctx.platform === "darwin") {
    add(platformJoin(ctx, macAppSupport(ctx), "kilo", "sessions"));
    add(platformJoin(ctx, macAppSupport(ctx), "Kilo", "sessions"));
  }
  if (ctx.isWsl) {
    for (const d of wslSuffixDirs(ctx, [".kilo", "sessions"])) add(d);
    for (const d of wslSuffixDirs(ctx, [".local", "share", "kilo", "sessions"])) add(d);
    for (const d of wslSuffixDirs(ctx, ["AppData", "Roaming", "Kilo", "sessions"])) add(d);
    for (const d of wslSuffixDirs(ctx, ["AppData", "Local", "Kilo", "sessions"])) add(d);
  }
  for (const d of ctx.extraDirs ?? []) add(d);
  return out;
}

export function parseKiloDb(agentId: AgentId, dbPath: string): {
  sessions: AgentSession[];
  usage: NormalizedUsage[];
} {
  // Kilo v7 shares the OpenCode schema (session/session_v2 + message/session_message).
  try {
    const sessions = listOpenCodeSessions({ dbPath, agentId, includeChildSessions: false });
    if (sessions.length > 0) {
      return { sessions, usage: usageFromSessions(sessions, () => dbPath) };
    }
  } catch {
    // fall through to defensively-introspected legacy schema
  }
  try {
    const parsed = parseSqliteDb(agentId, dbPath);
    return { sessions: parsed.sessions, usage: parsed.usage };
  } catch {
    return { sessions: [], usage: [] };
  }
}

const jsonlFallback = makeGenericJsonlAdapter({
  agentId: "kilo-cli" as AgentId,
  adapterKey: "kilo-sqlite",
  capability: "session-aggregate",
  roots: kiloCliJsonlRoots,
});

function dedupeDbPaths(ctx: DiscoveryContext): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of kiloCliDbPaths(ctx)) {
    const key = canonicalPathKey(p);
    if (seen.has(key) || !isExistingFile(p)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

export function scanKiloDatabases(agentId: "kilo-cli" | "kilo-code", ctx: DiscoveryContext): {
  dbPaths: string[];
  sessions: AgentSession[];
  usage: NormalizedUsage[];
  warnings: string[];
} {
  const dbPaths = dedupeDbPaths(ctx);
  const bySession = new Map<string, AgentSession>();
  const usageByKey = new Map<string, NormalizedUsage>();
  const warnings: string[] = [];
  for (const dbPath of dbPaths) {
    try {
      const parsed = parseKiloDb(agentId, dbPath);
      for (const session of parsed.sessions) {
        const existing = bySession.get(session.id);
        if (!existing || session.messages.length > existing.messages.length || session.totalTokens.total > existing.totalTokens.total) {
          bySession.set(session.id, session);
        }
      }
      for (const u of parsed.usage) {
        const key = `${u.sessionId}|${u.requestId ?? u.messageId ?? u.timestamp}|${u.totalTokens}`;
        if (!usageByKey.has(key)) usageByKey.set(key, u);
      }
    } catch (error) {
      warnings.push(`${dbPath}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { dbPaths, sessions: [...bySession.values()], usage: [...usageByKey.values()], warnings };
}

export const kiloCliAdapter: AgentAdapter = {
  id: "kilo-cli",
  name: "Kilo CLI",
  adapterKey: "kilo-sqlite",
  capability: "session-aggregate",
  async detect(ctx) {
    const dbPaths = dedupeDbPaths(ctx);
    const jsonlRoots = kiloCliJsonlRoots(ctx).filter((p) => isExistingDir(p) || isExistingFile(p));
    const install = probeAgentInstallation(ctx, "kilo-cli");
    let usageCount = 0;
    for (const p of dbPaths) {
      try { usageCount += parseKiloDb("kilo-cli", p).usage.length; } catch { /* corrupt db */ }
      if (usageCount > 0) break;
    }
    if (!usageCount && jsonlRoots.length) {
      const j = await jsonlFallback.detect(ctx);
      if (j.status === "active") usageCount += 1;
    }
    const detectedPaths = [...new Set([...dbPaths, ...jsonlRoots])];
    if (detectedPaths.length === 0) {
      if (install.installed) {
        return { agentId: "kilo-cli", installed: true, status: "detected-no-usage", capability: "session-aggregate", detectedPaths: [], reason: "Kilo CLI installed; 0 local sessions found yet" };
      }
      return { agentId: "kilo-cli", installed: false, status: "not-installed", capability: "session-aggregate", detectedPaths: [] };
    }
    return {
      agentId: "kilo-cli", installed: true,
      status: usageCount > 0 ? "active" : "detected-no-usage",
      capability: "session-aggregate", detectedPaths,
      ...(usageCount === 0 ? { reason: "Kilo local storage found; no provider-reported token records yet" } : {}),
    };
  },
  async discoverSources(ctx) {
    const out = [];
    for (const p of dedupeDbPaths(ctx)) {
      out.push({ path: p, canonicalPath: canonicalPathKey(p), kind: "sqlite" as const, origin: pathOrigin(ctx, p, Boolean(ctx.env.KILO_DB_PATH || ctx.env.KILO_SQLITE_DB || ctx.env.KILO_DATA_DIR || ctx.env.KILO_HOME)) });
    }
    for (const p of kiloCliJsonlRoots(ctx).filter(isExistingDir)) {
      out.push({ path: p, canonicalPath: canonicalPathKey(p), kind: "directory" as const, origin: pathOrigin(ctx, p, Boolean(ctx.env.KILO_DATA_DIR || ctx.env.KILO_HOME)) });
    }
    return out;
  },
  async scan(ctx) {
    const db = scanKiloDatabases("kilo-cli", ctx);
    const j = await jsonlFallback.scan(ctx);
    const sessionsById = new Map<string, AgentSession>();
    for (const s of [...db.sessions, ...j.sessions]) {
      const existing = sessionsById.get(s.id);
      if (!existing || s.messages.length > existing.messages.length || s.totalTokens.total > existing.totalTokens.total) {
        sessionsById.set(s.id, s);
      }
    }
    const usageByKey = new Map<string, NormalizedUsage>();
    for (const u of [...db.usage, ...j.usageRecords]) {
      const key = `${u.sessionId}|${u.messageId ?? ""}|${u.timestamp}|${u.totalTokens}`;
      if (!usageByKey.has(key)) usageByKey.set(key, u);
    }
    return {
      usageRecords: [...usageByKey.values()],
      sessions: [...sessionsById.values()],
      cursors: { ...cursorsForFiles(db.dbPaths), ...j.cursors },
      warnings: [...db.warnings, ...j.warnings],
    } satisfies AdapterScanResult;
  },
};

export function createKiloCliAdapter(): AgentAdapter { return kiloCliAdapter; }
