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
  type DiscoveryContext,
} from "../platform/paths.ts";
import {
  ideExtensionInstallRoots,
  ideExtensionRoot,
  ideWorkspaceStorageRoots,
  visualStudioRoots,
} from "../platform/ide-storage.ts";
import { probeAgentInstallation } from "../platform/binary.ts";
import { makeGenericJsonlAdapter, parseSqliteDb, pathOrigin } from "./generic.ts";
import { cursorsForFiles, isExistingDir, isExistingFile } from "./shared.ts";
import type { AgentAdapter, AdapterScanResult } from "./types.ts";

function pushUnique(out: string[], value: string | undefined): void {
  if (value && !out.includes(value)) out.push(value);
}

function joinLoose(dir: string, ...parts: string[]): string {
  return [dir.replace(/[\\/]+$/, ""), ...parts].join("/");
}

export function copilotCliRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const push = (p: string | undefined) => pushUnique(out, p);
  for (const key of ["COPILOT_DATA_DIR", "COPILOT_HOME"] as const) {
    const v = ctx.env[key]?.trim();
    if (v) push(expandHomePath(ctx, v));
  }
  const otel = ctx.env.COPILOT_OTEL_FILE_EXPORTER_PATH?.trim();
  if (otel) {
    const expanded = expandHomePath(ctx, otel);
    push(expanded);
    if (!/\.(json|jsonl)$/i.test(expanded)) push(joinLoose(expanded, "otel"));
  }
  push(platformJoin(ctx, ctx.homedir, ".copilot"));
  push(platformJoin(ctx, userProfileDir(ctx), ".copilot"));
  push(platformJoin(ctx, ctx.homedir, ".copilot", "session-state"));
  push(platformJoin(ctx, ctx.homedir, ".copilot", "otel"));
  push(platformJoin(ctx, ctx.homedir, ".config", "github-copilot"));
  push(platformJoin(ctx, appDataDir(ctx), "github-copilot"));
  push(platformJoin(ctx, localAppDataDir(ctx), "github-copilot"));
  if (ctx.isWsl) {
    for (const suffix of [
      [".copilot"],
      [".copilot", "session-state"],
      [".copilot", "otel"],
      [".config", "github-copilot"],
      ["AppData", "Roaming", "github-copilot"],
      ["AppData", "Local", "github-copilot"],
    ] as string[][]) {
      for (const d of wslUserDirs(ctx, suffix)) push(d);
    }
  }
  for (const d of ctx.extraDirs ?? []) push(d);
  return [...new Set(out)];
}

export function copilotCliDbPaths(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const add = (p: string | undefined) => pushUnique(out, p);
  for (const key of ["COPILOT_HOME", "COPILOT_DATA_DIR"] as const) {
    const v = ctx.env[key]?.trim();
    if (!v) continue;
    const expanded = expandHomePath(ctx, v);
    add(/\.db$/i.test(expanded) ? expanded : joinLoose(expanded, "session-store.db"));
  }
  add(platformJoin(ctx, ctx.homedir, ".copilot", "session-store.db"));
  add(platformJoin(ctx, userProfileDir(ctx), ".copilot", "session-store.db"));
  add(platformJoin(ctx, ctx.homedir, ".config", "github-copilot", "session-store.db"));
  add(platformJoin(ctx, appDataDir(ctx), "github-copilot", "session-store.db"));
  add(platformJoin(ctx, localAppDataDir(ctx), "github-copilot", "session-store.db"));
  if (ctx.platform === "darwin") add(platformJoin(ctx, macAppSupport(ctx), "github-copilot", "session-store.db"));
  if (ctx.isWsl) {
    for (const suffix of [
      [".copilot", "session-store.db"],
      [".config", "github-copilot", "session-store.db"],
      ["AppData", "Roaming", "github-copilot", "session-store.db"],
    ] as string[][]) {
      for (const d of wslUserDirs(ctx, suffix)) add(d);
    }
  }
  for (const d of ctx.extraDirs ?? []) {
    if (/\.db$/i.test(d)) add(d);
    else add(joinLoose(d, "session-store.db"));
  }
  return [...new Set(out)];
}

const cliJsonl = makeGenericJsonlAdapter({
  agentId: "copilot-cli" as AgentId,
  adapterKey: "copilot",
  capability: "session-aggregate",
  roots: copilotCliRoots,
});

function existingCliDbs(ctx: DiscoveryContext): string[] {
  return copilotCliDbPaths(ctx).filter(isExistingFile);
}

export const copilotCliAdapter: AgentAdapter = {
  id: "copilot-cli",
  name: getAgentName("copilot-cli"),
  adapterKey: "copilot",
  capability: "session-aggregate",
  async detect(ctx) {
    const dbs = existingCliDbs(ctx);
    const roots = copilotCliRoots(ctx).filter((r) => isExistingDir(r) || isExistingFile(r));
    const install = probeAgentInstallation(ctx, "copilot-cli");
    const detectedPaths = [...new Set([...dbs, ...roots])];
    if (!detectedPaths.length) {
      if (install.installed) {
        return { agentId: "copilot-cli", installed: true, status: "detected-no-usage", capability: "session-aggregate", detectedPaths: [], reason: "Copilot CLI installed; 0 local session stores found yet" };
      }
      return { agentId: "copilot-cli", installed: false, status: "not-installed", capability: "session-aggregate", detectedPaths: [] };
    }
    let usageCount = 0;
    for (const p of dbs) {
      try { usageCount += parseSqliteDb("copilot-cli", p).usage.length; } catch { /* ignore */ }
      if (usageCount > 0) break;
    }
    if (usageCount === 0 && roots.length) {
      const det = await cliJsonl.detect(ctx);
      if (det.status === "active") usageCount += 1;
    }
    return {
      agentId: "copilot-cli", installed: true,
      status: usageCount > 0 ? "active" : "detected-no-usage",
      capability: "session-aggregate", detectedPaths,
      ...(usageCount === 0 ? { reason: "Copilot CLI storage found; 0 provider-reported token records yet" } : {}),
    };
  },
  async discoverSources(ctx) {
    return [...new Set([...existingCliDbs(ctx), ...copilotCliRoots(ctx).filter((r) => isExistingDir(r) || isExistingFile(r))])].map((p) => ({
      path: p, canonicalPath: canonicalPathKey(p),
      kind: /\.db$/i.test(p) ? "sqlite" as const : "directory" as const,
      origin: pathOrigin(ctx, p, Boolean(ctx.env.COPILOT_DATA_DIR || ctx.env.COPILOT_HOME || ctx.env.COPILOT_OTEL_FILE_EXPORTER_PATH)),
    }));
  },
  async scan(ctx) {
    const dbs = existingCliDbs(ctx);
    const sessionsById = new Map<string, AgentSession>();
    const usageByKey = new Map<string, NormalizedUsage>();
    const warnings: string[] = [];
    for (const p of dbs) {
      try {
        const parsed = parseSqliteDb("copilot-cli", p);
        for (const s of parsed.sessions) sessionsById.set(s.id, s);
        for (const u of parsed.usage) {
          const key = `${u.sessionId}|${u.messageId ?? ""}|${u.timestamp}|${u.totalTokens}`;
          if (!usageByKey.has(key)) usageByKey.set(key, u);
        }
      } catch (e) { warnings.push(`${p}: ${e instanceof Error ? e.message : String(e)}`); }
    }
    const j = await cliJsonl.scan(ctx);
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

function copilotWorkspaceChatDirs(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const push = (p: string | undefined) => pushUnique(out, p);
  for (const root of ideWorkspaceStorageRoots(ctx, ["code", "code-insiders", "vscodium"])) {
    push(root.root);
    if (!isExistingDir(root.root)) continue;
    try {
      for (const ws of readdirSync(root.root, { withFileTypes: true })) {
        if (!ws.isDirectory()) continue;
        const chat = joinLoose(root.root, ws.name, "chatSessions");
        if (isExistingDir(chat)) push(chat);
      }
    } catch { /* unreadable workspaceStorage */ }
  }
  for (const vsRoot of visualStudioRoots(ctx)) push(vsRoot);
  return [...new Set(out)];
}

function copilotTraceRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const push = (p: string | undefined) => pushUnique(out, p);
  if (ctx.platform === "win32") {
    push(platformJoin(ctx, localAppDataDir(ctx), "Temp", "VSGitHubCopilotLogs", "traces"));
  } else if (ctx.platform === "darwin") {
    push(platformJoin(ctx, ctx.homedir, "Library", "Caches", "VSGitHubCopilotLogs", "traces"));
  } else {
    const cache = ctx.env.XDG_CACHE_HOME?.trim();
    push(platformJoin(ctx, cache || platformJoin(ctx, ctx.homedir, ".cache"), "VSGitHubCopilotLogs", "traces"));
  }
  if (ctx.isWsl) {
    for (const d of wslUserDirs(ctx, ["AppData", "Local", "Temp", "VSGitHubCopilotLogs", "traces"])) push(d);
  }
  return out;
}

/** Copilot IDE (VS Code extension / Visual Studio): detection via IDE + trace storage; Copilot billing is server-side and no trustworthy local token ledger is exposed. */
export const copilotIdeAdapter: AgentAdapter = {
  id: "copilot-ide",
  name: getAgentName("copilot-ide"),
  adapterKey: "copilot",
  capability: "detection-only",
  async detect(ctx) {
    const found: string[] = [];
    for (const ext of ["GitHub.copilot", "GitHub.copilot-chat"]) {
      for (const r of ideExtensionRoot(ctx, ext)) {
        if (isExistingDir(r.extensionRoot)) found.push(r.extensionRoot);
      }
      for (const p of ideExtensionInstallRoots(ctx, ext)) found.push(p);
    }
    for (const d of copilotWorkspaceChatDirs(ctx)) if (isExistingDir(d)) found.push(d);
    for (const d of copilotTraceRoots(ctx)) if (isExistingDir(d)) found.push(d);
    const unique = [...new Set(found)];
    if (!unique.length) {
      return { agentId: "copilot-ide", installed: false, status: "not-installed", capability: "detection-only", detectedPaths: [] };
    }
    return {
      agentId: "copilot-ide", installed: true, status: "detected-no-usage", capability: "detection-only",
      detectedPaths: unique,
      reason: "Installed locally; Copilot IDE billing is server-side (no local token ledger)",
    };
  },
  async discoverSources(ctx) {
    const storage: string[] = [];
    for (const ext of ["GitHub.copilot", "GitHub.copilot-chat"]) {
      for (const r of ideExtensionRoot(ctx, ext)) if (isExistingDir(r.extensionRoot)) storage.push(r.extensionRoot);
      for (const p of ideExtensionInstallRoots(ctx, ext)) storage.push(p);
    }
    return [
      ...storage,
      ...copilotWorkspaceChatDirs(ctx).filter(isExistingDir),
      ...copilotTraceRoots(ctx).filter(isExistingDir),
    ].map((p) => ({ path: p, canonicalPath: canonicalPathKey(p), kind: "directory" as const, origin: "ide-storage" as never }));
  },
  async scan() { return { usageRecords: [], sessions: [], cursors: {}, warnings: [] }; },
};

export function createCopilotAdapter(id: "copilot-cli" | "copilot-ide" = "copilot-cli"): AgentAdapter { return id === "copilot-ide" ? copilotIdeAdapter : copilotCliAdapter; }
