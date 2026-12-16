import type { AgentId } from "@tokenlens/shared";
import { xdgDataHome, macAppSupport, appDataDir, localAppDataDir, platformJoin, type DiscoveryContext } from "../platform/paths.ts";
import { makeGenericSqliteAdapter, makeGenericJsonlAdapter, wslSuffixDirs, detectionOnlyAdapter } from "./generic.ts";
import type { AgentAdapter } from "./types.ts";

export function antigravityCliDbPaths(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const push = (p: string) => { if (!out.includes(p)) out.push(p); };
  const ov = ctx.env.ANTIGRAVITY_DATA_DIR?.trim(); if (ov) { push(platformJoin(ctx, ov, "antigravity.db")); push(platformJoin(ctx, ov, "sessions.db")); push(ov); }
  const bases: string[] = [];
  if (ctx.platform === "darwin") bases.push(platformJoin(ctx, macAppSupport(ctx), "Antigravity"), platformJoin(ctx, ctx.homedir, ".antigravity"));
  else if (ctx.platform === "win32") bases.push(platformJoin(ctx, appDataDir(ctx), "Antigravity"), platformJoin(ctx, localAppDataDir(ctx), "Antigravity"), platformJoin(ctx, ctx.homedir, ".antigravity"));
  else bases.push(platformJoin(ctx, xdgDataHome(ctx), "antigravity"), platformJoin(ctx, ctx.homedir, ".antigravity"));
  if (ctx.isWsl) for (const d of wslSuffixDirs(ctx, [".antigravity"])) bases.push(d);
  for (const b of bases) { push(platformJoin(ctx, b, "antigravity.db")); push(platformJoin(ctx, b, "sessions.db")); push(platformJoin(ctx, b, "sessions")); }
  return out;
}

const sqlitePart = makeGenericSqliteAdapter({ agentId: "antigravity-cli" as AgentId, adapterKey: "antigravity-sqlite", capability: "session-aggregate", dbPaths: (ctx) => antigravityCliDbPaths(ctx).filter((p) => /\.db$/i.test(p)) });
const jsonlPart = makeGenericJsonlAdapter({ agentId: "antigravity-cli" as AgentId, adapterKey: "antigravity-sqlite", capability: "session-aggregate", roots: (ctx) => antigravityCliDbPaths(ctx).filter((p) => !/\.db$/i.test(p)) });

export const antigravityCliAdapter: AgentAdapter = {
  id: "antigravity-cli", name: "Antigravity CLI", adapterKey: "antigravity-sqlite", capability: "session-aggregate",
  async detect(ctx) {
    const a = await sqlitePart.detect(ctx); if (a.status === "active") return a;
    const b = await jsonlPart.detect(ctx); if (b.status === "active") return b;
    return a.installed || b.installed ? { ...a, installed: true, status: "detected-no-usage", detectedPaths: [...new Set([...a.detectedPaths, ...b.detectedPaths])], reason: "Installed locally; no trustworthy local token records in Antigravity CLI storage" } : a;
  },
  async discoverSources(ctx) { return [...await sqlitePart.discoverSources(ctx), ...await jsonlPart.discoverSources(ctx)]; },
  async scan(ctx, prev) {
    const [a, b] = await Promise.all([sqlitePart.scan(ctx, prev), jsonlPart.scan(ctx, prev)]);
    return { usageRecords: [...a.usageRecords, ...b.usageRecords], sessions: [...a.sessions, ...b.sessions], cursors: { ...a.cursors, ...b.cursors }, warnings: [...a.warnings, ...b.warnings] };
  },
};

/** Antigravity IDE: detection via IDE storage; token ledger not publicly documented locally - honest detected-no-usage. */
export const antigravityIdeAdapter: AgentAdapter = detectionOnlyAdapter("antigravity-ide", {
  adapterKey: "antigravity-ide", capability: "detection-only",
  paths: (ctx) => {
    const out: string[] = [];
    if (ctx.platform === "darwin") out.push(platformJoin(ctx, macAppSupport(ctx), "Antigravity"));
    else if (ctx.platform === "win32") out.push(platformJoin(ctx, appDataDir(ctx), "Antigravity"));
    else out.push(platformJoin(ctx, xdgDataHome(ctx), "antigravity"));
    out.push(platformJoin(ctx, ctx.homedir, ".antigravity"));
    return out;
  },
  reasonInstalled: "Installed locally; Antigravity IDE does not expose a trustworthy local token ledger",
});
export function createAntigravityAdapter(id: "antigravity-cli" | "antigravity-ide" = "antigravity-cli"): AgentAdapter { return id === "antigravity-ide" ? antigravityIdeAdapter : antigravityCliAdapter; }
