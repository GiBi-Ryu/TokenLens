import { readdirSync } from "node:fs";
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
import {
  cursorsForFiles,
  isExistingDir,
  isExistingFile,
  isSensitiveFileName,
  isSensitivePath,
} from "./shared.ts";
import type { AgentAdapter, AdapterScanResult } from "./types.ts";

function pushUnique(out: string[], value: string | undefined): void {
  if (value && !out.includes(value)) out.push(value);
}

function joinLoose(dir: string, ...parts: string[]): string {
  return [dir.replace(/[\\/]+$/, ""), ...parts].join("/");
}

function dedupe(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const key = canonicalPathKey(value);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

function hermesSuffixes(ctx: DiscoveryContext): string[] {
  const suffix = ctx.env.HERMES_DATA_DIR_SUFFIX?.trim();
  if (!suffix) return ["hermes"];
  const raw = suffix.replace(/^[\\/]+/, "");
  return [...new Set(["hermes", `hermes${raw}`, `hermes-${raw.replace(/^-/, "")}`])];
}

export function hermesDbPaths(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const add = (p: string | undefined) => pushUnique(out, p);
  const direct = ctx.env.HERMES_SQLITE_DB?.trim();
  if (direct) {
    const expanded = expandHomePath(ctx, direct);
    if (/\.(db|sqlite)$/i.test(expanded)) add(expanded);
    else { add(joinLoose(expanded, "state.db")); add(joinLoose(expanded, "hermes.db")); }
  }
  const home = ctx.env.HERMES_HOME?.trim();
  if (home) {
    const expanded = expandHomePath(ctx, home);
    if (/\.(db|sqlite)$/i.test(expanded)) add(expanded);
    else {
      add(joinLoose(expanded, "state.db"));
      add(joinLoose(expanded, "hermes.db"));
      add(joinLoose(expanded, "data", "state.db"));
    }
  }
  for (const folder of hermesSuffixes(ctx)) {
    if (ctx.platform === "win32") {
      add(platformJoin(ctx, localAppDataDir(ctx), folder, "state.db"));
      add(platformJoin(ctx, appDataDir(ctx), folder, "state.db"));
      add(platformJoin(ctx, userProfileDir(ctx), `.${folder}`, "state.db"));
    } else if (ctx.platform === "darwin") {
      add(platformJoin(ctx, macAppSupport(ctx), folder, "state.db"));
      add(platformJoin(ctx, ctx.homedir, `.${folder}`, "state.db"));
      add(joinLoose(platformJoin(ctx, xdgDataHome(ctx), folder), "state.db"));
    } else {
      add(platformJoin(ctx, ctx.homedir, `.${folder}`, "state.db"));
      add(joinLoose(platformJoin(ctx, xdgDataHome(ctx), folder), "state.db"));
      add(joinLoose(platformJoin(ctx, xdgConfigHome(ctx), folder), "state.db"));
    }
  }
  // Explicit Unix legacy path is always checked even on Windows (WSL/portable homes).
  add(platformJoin(ctx, ctx.homedir, ".hermes", "state.db"));
  add(platformJoin(ctx, userProfileDir(ctx), ".hermes", "state.db"));
  if (ctx.platform === "win32") {
    add(platformJoin(ctx, localAppDataDir(ctx), "hermes", "state.db"));
    add(platformJoin(ctx, appDataDir(ctx), "hermes", "state.db"));
  }
  if (ctx.isWsl) {
    for (const d of wslUserDirs(ctx, ["AppData", "Local", "hermes", "state.db"])) add(d);
    for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "hermes", "state.db"])) add(d);
    for (const d of wslUserDirs(ctx, [".hermes", "state.db"])) add(d);
    for (const d of wslUserDirs(ctx, [".local", "share", "hermes", "state.db"])) add(d);
  }
  for (const d of ctx.extraDirs ?? []) add(joinLoose(d, "state.db"));
  return dedupe(out);
}

export function hermesDataRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const home = ctx.env.HERMES_HOME?.trim();
  if (home) out.push(expandHomePath(ctx, home));
  for (const folder of hermesSuffixes(ctx)) {
    out.push(
      platformJoin(ctx, ctx.homedir, `.${folder}`),
      platformJoin(ctx, userProfileDir(ctx), `.${folder}`),
      platformJoin(ctx, xdgConfigHome(ctx), folder),
      platformJoin(ctx, xdgDataHome(ctx), folder),
      platformJoin(ctx, macAppSupport(ctx), folder),
      platformJoin(ctx, localAppDataDir(ctx), folder),
      platformJoin(ctx, appDataDir(ctx), folder),
    );
  }
  if (ctx.isWsl) {
    for (const d of wslUserDirs(ctx, [".hermes"])) out.push(d);
    for (const d of wslUserDirs(ctx, ["AppData", "Local", "hermes"])) out.push(d);
    for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "hermes"])) out.push(d);
  }
  for (const d of ctx.extraDirs ?? []) out.push(d);
  return dedupe(out);
}

function existingHermesDbs(ctx: DiscoveryContext): string[] {
  return hermesDbPaths(ctx).filter(isExistingFile);
}

const hermesJsonl = makeGenericJsonlAdapter({
  agentId: "hermes" as AgentId,
  adapterKey: "hermes",
  capability: "session-aggregate",
  roots: hermesDataRoots,
});

export const hermesAdapter: AgentAdapter = {
  id: "hermes",
  name: getAgentName("hermes"),
  adapterKey: "hermes",
  capability: "session-aggregate",
  async detect(ctx) {
    const dbs = existingHermesDbs(ctx);
    const dataRoots = hermesDataRoots(ctx).filter((r) => isExistingDir(r) || isExistingFile(r));
    const install = probeAgentInstallation(ctx, "hermes");
    const detectedPaths = [...new Set([...dbs, ...dataRoots])];
    if (!detectedPaths.length) {
      if (install.installed) {
        return { agentId: "hermes", installed: true, status: "detected-no-usage", capability: "session-aggregate", detectedPaths: [], reason: "Hermes installed; 0 local session stores found yet" };
      }
      return { agentId: "hermes", installed: false, status: "not-installed", capability: "session-aggregate", detectedPaths: [] };
    }
    let usageCount = 0;
    for (const p of dbs) {
      try { usageCount += parseSqliteDb("hermes", p).usage.length; } catch { /* ignore */ }
      if (usageCount > 0) break;
    }
    if (usageCount === 0 && dataRoots.length) {
      const det = await hermesJsonl.detect(ctx);
      if (det.status === "active") usageCount += 1;
    }
    return {
      agentId: "hermes", installed: true,
      status: usageCount > 0 ? "active" : "detected-no-usage",
      capability: "session-aggregate", detectedPaths,
      ...(usageCount === 0 ? { reason: "Hermes local storage found; 0 provider-reported token records yet" } : {}),
    };
  },
  async discoverSources(ctx) {
    const paths = [...new Set([...existingHermesDbs(ctx), ...hermesDataRoots(ctx).filter((r) => isExistingDir(r) || isExistingFile(r))])];
    return paths.map((p) => ({
      path: p, canonicalPath: canonicalPathKey(p),
      kind: /\.(db|sqlite)$/i.test(p) ? "sqlite" as const : "directory" as const,
      origin: pathOrigin(ctx, p, Boolean(ctx.env.HERMES_HOME || ctx.env.HERMES_SQLITE_DB)),
    }));
  },
  async scan(ctx) {
    const dbs = existingHermesDbs(ctx);
    const sessionsById = new Map<string, AgentSession>();
    const usageByKey = new Map<string, NormalizedUsage>();
    const warnings: string[] = [];
    for (const p of dbs) {
      try {
        const parsed = parseSqliteDb("hermes", p);
        for (const s of parsed.sessions) sessionsById.set(s.id, s);
        for (const u of parsed.usage) {
          const key = `${u.sessionId}|${u.messageId ?? ""}|${u.timestamp}|${u.totalTokens}`;
          if (!usageByKey.has(key)) usageByKey.set(key, u);
        }
      } catch (e) { warnings.push(`${p}: ${e instanceof Error ? e.message : String(e)}`); }
    }
    const j = await hermesJsonl.scan(ctx);
    for (const s of j.sessions) if (!sessionsById.has(s.id)) sessionsById.set(s.id, s);
    for (const u of j.usageRecords) {
      const key = `${u.sessionId}|${u.messageId ?? ""}|${u.timestamp}|${u.totalTokens}`;
      if (!usageByKey.has(key)) usageByKey.set(key, u);
    }
    return {
      usageRecords: [...usageByKey.values()],
      sessions: [...sessionsById.values()],
      cursors: { ...cursorsForFiles(dbs), ...j.cursors },
      warnings: [...warnings, ...j.warnings],
    } satisfies AdapterScanResult;
  },
};

// ---------------------------------------------------------------------------
// OpenClaw
// ---------------------------------------------------------------------------

function openclawProfileRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const stateDir = ctx.env.OPENCLAW_STATE_DIR?.trim();
  if (stateDir) out.push(expandHomePath(ctx, stateDir));
  const home = ctx.env.OPENCLAW_HOME?.trim();
  if (home) out.push(expandHomePath(ctx, home));
  const profile = ctx.env.OPENCLAW_PROFILE?.trim();
  if (profile) {
    out.push(platformJoin(ctx, ctx.homedir, `.openclaw-${profile}`));
    out.push(platformJoin(ctx, userProfileDir(ctx), `.openclaw-${profile}`));
    out.push(platformJoin(ctx, ctx.homedir, ".openclaw", "profiles", profile));
    out.push(platformJoin(ctx, userProfileDir(ctx), ".openclaw", "profiles", profile));
  }
  out.push(platformJoin(ctx, ctx.homedir, ".openclaw"));
  out.push(platformJoin(ctx, userProfileDir(ctx), ".openclaw"));
  // Existing named-profile directories (~/.openclaw-<profile>) without env.
  try {
    for (const entry of readdirSync(ctx.homedir, { withFileTypes: true })) {
      if (entry.isDirectory() && /^\.openclaw-.+/.test(entry.name)) {
        pushUnique(out, platformJoin(ctx, ctx.homedir, entry.name));
      }
    }
  } catch { /* missing home */ }
  out.push(platformJoin(ctx, xdgConfigHome(ctx), "openclaw"));
  out.push(platformJoin(ctx, xdgDataHome(ctx), "openclaw"));
  out.push(platformJoin(ctx, appDataDir(ctx), "openclaw"));
  out.push(platformJoin(ctx, localAppDataDir(ctx), "openclaw"));
  if (ctx.isWsl) {
    for (const d of wslUserDirs(ctx, [".openclaw"])) out.push(d);
    for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "openclaw"])) out.push(d);
    for (const d of wslUserDirs(ctx, ["AppData", "Local", "openclaw"])) out.push(d);
  }
  for (const d of ctx.extraDirs ?? []) out.push(d);
  return dedupe(out);
}

export function openclawJsonlRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  for (const root of openclawProfileRoots(ctx)) {
    pushUnique(out, joinLoose(root, "agents"));
    pushUnique(out, joinLoose(root, "sessions"));
    if (!isExistingDir(joinLoose(root, "agents")) && !isExistingDir(joinLoose(root, "sessions"))) {
      // Legacy installs wrote JSONL directly under the root; only use that
      // fallback when the current agents/sessions layout is absent.
      if (/\.openclaw(?:-|$)/i.test(root.split(/[\\/]/).pop() ?? "")) pushUnique(out, root);
    }
    if (/[/\\]agents$/i.test(root)) pushUnique(out, root);
  }
  return dedupe(out);
}

export function openclawDbPaths(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const add = (p: string | undefined) => pushUnique(out, p);
  for (const root of openclawProfileRoots(ctx)) {
    if (/\.(db|sqlite)$/i.test(root)) { add(root); continue; }
    add(joinLoose(root, "state", "openclaw.sqlite"));
    add(joinLoose(root, "openclaw.sqlite"));
    const agentsDir = joinLoose(root, "agents");
    if (isExistingDir(agentsDir)) {
      try {
        for (const agent of readdirSync(agentsDir, { withFileTypes: true })) {
          if (!agent.isDirectory()) continue;
          add(joinLoose(agentsDir, agent.name, "agent", "openclaw-agent.sqlite"));
          add(joinLoose(agentsDir, agent.name, "openclaw-agent.sqlite"));
        }
      } catch { /* ignore */ }
    }
  }
  return dedupe(out);
}

function existingOpenclawDbs(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  for (const p of openclawDbPaths(ctx)) {
    if (!isExistingFile(p)) continue;
    const base = p.split(/[\\/]/).pop()?.toLowerCase() ?? "";
    if (isSensitiveFileName(base) || /credential/i.test(base) || /quarantine/i.test(base)) continue;
    out.push(p);
  }
  // Also discover arbitrary agent-scoped SQLite stores under agents/<id>/agent.
  for (const root of openclawProfileRoots(ctx)) {
    const agentsDir = joinLoose(root, "agents");
    if (!isExistingDir(agentsDir)) continue;
    try {
      for (const agent of readdirSync(agentsDir, { withFileTypes: true })) {
        if (!agent.isDirectory()) continue;
        for (const sub of ["agent", "sessions", ""]) {
          const dir = sub ? joinLoose(agentsDir, agent.name, sub) : joinLoose(agentsDir, agent.name);
          try {
            for (const entry of readdirSync(dir, { withFileTypes: true })) {
              if (!entry.isFile() || !/\.(sqlite|db)$/i.test(entry.name)) continue;
              if (isSensitiveFileName(entry.name) || /credential|quarantine/i.test(entry.name)) continue;
              pushUnique(out, joinLoose(dir, entry.name));
            }
          } catch { /* missing agent dir */ }
        }
      }
    } catch { /* missing agents */ }
  }
  return dedupe(out).filter((p) => isExistingFile(p) && !isSensitivePath(p));
}

const openclawJsonl = makeGenericJsonlAdapter({
  agentId: "openclaw" as AgentId,
  adapterKey: "openclaw",
  capability: "session-aggregate",
  roots: openclawJsonlRoots,
});

export const openclawAdapter: AgentAdapter = {
  id: "openclaw",
  name: getAgentName("openclaw"),
  adapterKey: "openclaw",
  capability: "session-aggregate",
  async detect(ctx) {
    const dbs = existingOpenclawDbs(ctx);
    const jsonlRoots = openclawJsonlRoots(ctx).filter((r) => isExistingDir(r) || isExistingFile(r));
    const stateRoots = openclawProfileRoots(ctx).filter((r) => isExistingDir(r) || isExistingFile(r));
    const install = probeAgentInstallation(ctx, "openclaw");
    const detectedPaths = [...new Set([...dbs, ...jsonlRoots, ...stateRoots])];
    if (!detectedPaths.length) {
      if (install.installed) {
        return { agentId: "openclaw", installed: true, status: "detected-no-usage", capability: "session-aggregate", detectedPaths: [], reason: "OpenClaw installed; 0 local sessions found yet" };
      }
      return { agentId: "openclaw", installed: false, status: "not-installed", capability: "session-aggregate", detectedPaths: [] };
    }
    let usageCount = 0;
    for (const p of dbs) {
      try { usageCount += parseSqliteDb("openclaw", p).usage.length; } catch { /* ignore */ }
      if (usageCount > 0) break;
    }
    if (usageCount === 0 && jsonlRoots.length) {
      const det = await openclawJsonl.detect(ctx);
      if (det.status === "active") usageCount += 1;
    }
    return {
      agentId: "openclaw", installed: true,
      status: usageCount > 0 ? "active" : "detected-no-usage",
      capability: "session-aggregate", detectedPaths,
      ...(usageCount === 0 ? { reason: "OpenClaw local storage found; 0 provider-reported token records yet" } : {}),
    };
  },
  async discoverSources(ctx) {
    const paths = [...new Set([...existingOpenclawDbs(ctx), ...openclawJsonlRoots(ctx).filter((r) => isExistingDir(r) || isExistingFile(r)), ...openclawProfileRoots(ctx).filter((r) => isExistingDir(r) || isExistingFile(r))])];
    return paths.map((p) => ({
      path: p, canonicalPath: canonicalPathKey(p),
      kind: /\.(db|sqlite)$/i.test(p) ? "sqlite" as const : "directory" as const,
      origin: pathOrigin(ctx, p, Boolean(ctx.env.OPENCLAW_STATE_DIR || ctx.env.OPENCLAW_HOME || ctx.env.OPENCLAW_PROFILE)),
    }));
  },
  async scan(ctx) {
    const dbs = existingOpenclawDbs(ctx);
    const sessionsById = new Map<string, AgentSession>();
    const usageByKey = new Map<string, NormalizedUsage>();
    const warnings: string[] = [];
    for (const p of dbs) {
      try {
        const parsed = parseSqliteDb("openclaw", p);
        for (const s of parsed.sessions) sessionsById.set(s.id, s);
        for (const u of parsed.usage) {
          const key = `${u.sessionId}|${u.messageId ?? ""}|${u.timestamp}|${u.totalTokens}`;
          if (!usageByKey.has(key)) usageByKey.set(key, u);
        }
      } catch (e) { warnings.push(`${p}: ${e instanceof Error ? e.message : String(e)}`); }
    }
    const j = await openclawJsonl.scan(ctx);
    for (const s of j.sessions) if (!sessionsById.has(s.id)) sessionsById.set(s.id, s);
    for (const u of j.usageRecords) {
      const key = `${u.sessionId}|${u.messageId ?? ""}|${u.timestamp}|${u.totalTokens}`;
      if (!usageByKey.has(key)) usageByKey.set(key, u);
    }
    return {
      usageRecords: [...usageByKey.values()],
      sessions: [...sessionsById.values()],
      cursors: { ...cursorsForFiles(dbs), ...j.cursors },
      warnings: [...warnings, ...j.warnings],
    } satisfies AdapterScanResult;
  },
};

export function createHermesAdapter(): AgentAdapter { return hermesAdapter; }
export function createOpenclawAdapter(): AgentAdapter { return openclawAdapter; }
