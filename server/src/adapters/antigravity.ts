import type { AgentId, AgentSession, NormalizedUsage } from "@tokenlens/shared";
import {
  appDataDir,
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
import { makeGenericSqliteAdapter, makeGenericJsonlAdapter, wslSuffixDirs, detectionOnlyAdapter } from "./generic.ts";
import type { AgentAdapter } from "./types.ts";

function antigravityCliDataRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const push = (p: string) => { if (p && !out.includes(p)) out.push(p); };
  const ov = ctx.env.ANTIGRAVITY_DATA_DIR?.trim();
  if (ov) push(ov);
  if (ctx.platform === "darwin") {
    push(platformJoin(ctx, macAppSupport(ctx), "Antigravity"));
    push(platformJoin(ctx, ctx.homedir, "Library", "Application Support", "Antigravity"));
    push(platformJoin(ctx, ctx.homedir, ".antigravity"));
    push(platformJoin(ctx, ctx.homedir, ".gemini", "antigravity-cli"));
    push(platformJoin(ctx, ctx.homedir, ".gemini", "antigravity"));
  } else if (ctx.platform === "win32") {
    push(platformJoin(ctx, appDataDir(ctx), "Antigravity"));
    push(platformJoin(ctx, localAppDataDir(ctx), "Antigravity"));
    push(platformJoin(ctx, userProfileDir(ctx), "AppData", "Local", "Antigravity"));
    push(platformJoin(ctx, userProfileDir(ctx), ".antigravity"));
    push(platformJoin(ctx, userProfileDir(ctx), ".gemini", "antigravity-cli"));
    push(platformJoin(ctx, userProfileDir(ctx), ".gemini", "antigravity"));
    push(platformJoin(ctx, ctx.homedir, ".gemini", "antigravity-cli"));
    push(platformJoin(ctx, ctx.homedir, ".gemini", "antigravity"));
  } else {
    push(platformJoin(ctx, xdgDataHome(ctx), "antigravity"));
    push(platformJoin(ctx, xdgConfigHome(ctx), "antigravity"));
    push(platformJoin(ctx, ctx.homedir, ".antigravity"));
    push(platformJoin(ctx, ctx.homedir, ".gemini", "antigravity-cli"));
    push(platformJoin(ctx, ctx.homedir, ".gemini", "antigravity"));
  }
  if (ctx.isWsl) {
    for (const suffix of [
      [".antigravity"],
      [".gemini", "antigravity-cli"],
      [".gemini", "antigravity"],
    ] as string[][]) {
      for (const d of wslSuffixDirs(ctx, suffix)) push(d);
    }
    for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "Antigravity"])) push(d);
    for (const d of wslUserDirs(ctx, ["AppData", "Local", "Antigravity"])) push(d);
  }
  for (const d of ctx.extraDirs ?? []) push(d);
  return out;
}

export function antigravityCliDbPaths(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const push = (p: string) => { if (p && !out.includes(p)) out.push(p); };
  for (const root of antigravityCliDataRoots(ctx)) {
    if (/\.db$/i.test(root)) {
      push(root);
    } else {
      push(platformJoin(ctx, root, "antigravity.db"));
      push(platformJoin(ctx, root, "sessions.db"));
    }
  }
  return out;
}

export function antigravityCliConversationRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const push = (p: string) => { if (p && !out.includes(p)) out.push(p); };
  const envRoot = ctx.env.ANTIGRAVITY_DATA_DIR?.trim();
  if (envRoot) {
    push(envRoot);
    push(platformJoin(ctx, envRoot, "conversations"));
  }
  for (const root of antigravityCliDataRoots(ctx)) {
    push(platformJoin(ctx, root, "conversations"));
    push(platformJoin(ctx, root, "sessions"));
  }
  push(platformJoin(ctx, ctx.homedir, ".gemini", "antigravity-cli", "conversations"));
  push(platformJoin(ctx, ctx.homedir, ".gemini", "antigravity", "conversations"));
  push(platformJoin(ctx, userProfileDir(ctx), ".gemini", "antigravity-cli", "conversations"));
  push(platformJoin(ctx, userProfileDir(ctx), ".gemini", "antigravity", "conversations"));
  if (ctx.isWsl) {
    for (const d of wslSuffixDirs(ctx, [".gemini", "antigravity-cli", "conversations"])) push(d);
    for (const d of wslSuffixDirs(ctx, [".gemini", "antigravity", "conversations"])) push(d);
  }
  return out;
}

const sqlitePart = makeGenericSqliteAdapter({
  agentId: "antigravity-cli" as AgentId,
  adapterKey: "antigravity-sqlite",
  capability: "session-aggregate",
  dbPaths: antigravityCliDbPaths,
});
const jsonlPart = makeGenericJsonlAdapter({
  agentId: "antigravity-cli" as AgentId,
  adapterKey: "antigravity-sqlite",
  capability: "session-aggregate",
  roots: antigravityCliConversationRoots,
});

export const antigravityCliAdapter: AgentAdapter = {
  id: "antigravity-cli",
  name: "Antigravity CLI",
  adapterKey: "antigravity-sqlite",
  capability: "session-aggregate",
  async detect(ctx) {
    const a = await sqlitePart.detect(ctx);
    if (a.status === "active") return a;
    const b = await jsonlPart.detect(ctx);
    if (b.status === "active") return b;
    const install = probeAgentInstallation(ctx, "antigravity-cli");
    return a.installed || b.installed || install.installed
      ? {
          ...a,
          installed: true,
          status: "detected-no-usage",
          detectedPaths: [...new Set([...a.detectedPaths, ...b.detectedPaths])],
          reason: "Installed locally; no trustworthy local token records in Antigravity CLI storage",
        }
      : a;
  },
  async discoverSources(ctx) {
    return [...await sqlitePart.discoverSources(ctx), ...await jsonlPart.discoverSources(ctx)];
  },
  async scan(ctx, prev) {
    const [a, b] = await Promise.all([sqlitePart.scan(ctx, prev), jsonlPart.scan(ctx, prev)]);
    const sessionsById = new Map<string, AgentSession>();
    for (const s of [...a.sessions, ...b.sessions]) {
      const existing = sessionsById.get(s.id);
      if (!existing || s.messages.length > existing.messages.length || s.totalTokens.total > existing.totalTokens.total) sessionsById.set(s.id, s);
    }
    const usageByKey = new Map<string, NormalizedUsage>();
    for (const u of [...a.usageRecords, ...b.usageRecords]) {
      const key = `${u.sessionId}|${u.messageId ?? ""}|${u.timestamp}|${u.totalTokens}`;
      if (!usageByKey.has(key)) usageByKey.set(key, u);
    }
    return {
      usageRecords: [...usageByKey.values()],
      sessions: [...sessionsById.values()],
      cursors: { ...a.cursors, ...b.cursors },
      warnings: [...a.warnings, ...b.warnings],
    };
  },
};

/** Antigravity IDE: detection via IDE storage; token ledger not publicly documented locally - honest detected-no-usage. */
export const antigravityIdeAdapter: AgentAdapter = detectionOnlyAdapter("antigravity-ide", {
  adapterKey: "antigravity-ide",
  capability: "detection-only",
  paths: (ctx) => {
    const out: string[] = [];
    if (ctx.platform === "darwin") {
      out.push(platformJoin(ctx, macAppSupport(ctx), "Antigravity"), platformJoin(ctx, macAppSupport(ctx), "Antigravity IDE"));
    } else if (ctx.platform === "win32") {
      out.push(
        platformJoin(ctx, appDataDir(ctx), "Antigravity"),
        platformJoin(ctx, appDataDir(ctx), "Antigravity IDE"),
        platformJoin(ctx, localAppDataDir(ctx), "Antigravity"),
        platformJoin(ctx, localAppDataDir(ctx), "Programs", "Antigravity IDE"),
      );
    } else {
      out.push(platformJoin(ctx, xdgDataHome(ctx), "antigravity"), platformJoin(ctx, xdgConfigHome(ctx), "antigravity"));
    }
    out.push(
      platformJoin(ctx, ctx.homedir, ".antigravity"),
      platformJoin(ctx, ctx.homedir, ".antigravity-ide"),
      platformJoin(ctx, ctx.homedir, ".gemini", "antigravity"),
      platformJoin(ctx, ctx.homedir, ".gemini", "antigravity-cli"),
    );
    if (ctx.isWsl) {
      for (const suffix of [[".antigravity-ide"], [".gemini", "antigravity"], [".gemini", "antigravity-cli"]]) {
        for (const d of wslSuffixDirs(ctx, suffix)) out.push(d);
      }
      for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "Antigravity IDE"])) out.push(d);
      for (const d of wslUserDirs(ctx, ["AppData", "Local", "Programs", "Antigravity IDE"])) out.push(d);
    }
    return [...new Set(out)];
  },
  reasonInstalled: "Installed locally; Antigravity IDE does not expose a trustworthy local token ledger",
});
export function createAntigravityAdapter(id: "antigravity-cli" | "antigravity-ide" = "antigravity-cli"): AgentAdapter { return id === "antigravity-ide" ? antigravityIdeAdapter : antigravityCliAdapter; }
