import type { AgentId } from "@tokenlens/shared";
import { xdgDataHome, macAppSupport, appDataDir, localAppDataDir, platformJoin, type DiscoveryContext } from "../platform/paths.ts";
import { makeGenericSqliteAdapter, makeGenericJsonlAdapter, wslSuffixDirs } from "./generic.ts";
import type { AgentAdapter } from "./types.ts";

export function kiloCliDbPaths(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const push = (p: string) => { if (!out.includes(p)) out.push(p); };
  const ov = ctx.env.KILO_DATA_DIR?.trim();
  if (ov) { push(platformJoin(ctx, ov, "kilo.db")); push(platformJoin(ctx, ov, "sessions.db")); push(ov); }
  const bases: string[] = [];
  if (ctx.platform === "darwin") bases.push(platformJoin(ctx, macAppSupport(ctx), "kilo"), platformJoin(ctx, ctx.homedir, ".local", "share", "kilo"), platformJoin(ctx, ctx.homedir, ".kilo"));
  else if (ctx.platform === "win32") bases.push(platformJoin(ctx, appDataDir(ctx), "kilo"), platformJoin(ctx, localAppDataDir(ctx), "kilo"), platformJoin(ctx, ctx.homedir, ".kilo"));
  else bases.push(platformJoin(ctx, xdgDataHome(ctx), "kilo"), platformJoin(ctx, ctx.homedir, ".kilo"), platformJoin(ctx, ctx.homedir, ".local", "share", "kilo"));
  if (ctx.isWsl) {
    for (const d of wslSuffixDirs(ctx, [".kilo"])) bases.push(d);
    for (const d of wslSuffixDirs(ctx, ["AppData", "Local", "kilo"])) bases.push(d);
    for (const d of wslSuffixDirs(ctx, ["AppData", "Roaming", "kilo"])) bases.push(d);
  }
  for (const d of ctx.extraDirs ?? []) bases.push(d);
  for (const b of bases) {
    push(platformJoin(ctx, b, "kilo.db")); push(platformJoin(ctx, b, "sessions.db"));
    push(platformJoin(ctx, b, "sessions")); // jsonl dir form handled by jsonl adapter fallback below
  }
  return out;
}

const sqliteAdapter = makeGenericSqliteAdapter({ agentId: "kilo-cli" as AgentId, adapterKey: "kilo-sqlite", capability: "session-aggregate", dbPaths: (ctx) => kiloCliDbPaths(ctx).filter((p) => /\.db$/i.test(p)) });
const jsonlAdapter = makeGenericJsonlAdapter({
  agentId: "kilo-cli" as AgentId, adapterKey: "kilo-sqlite", capability: "session-aggregate",
  roots: (ctx) => {
    const out: string[] = [];
    for (const b of kiloCliDbPaths(ctx)) { if (!/\.db$/i.test(b)) out.push(b); }
    return out;
  },
});

export const kiloCliAdapter: AgentAdapter = {
  id: "kilo-cli", name: "Kilo CLI", adapterKey: "kilo-sqlite", capability: "session-aggregate",
  async detect(ctx) {
    const s = await sqliteAdapter.detect(ctx);
    if (s.status === "active") return s;
    const j = await jsonlAdapter.detect(ctx);
    if (j.status === "active") return j;
    // installed if any base dir exists
    return s.installed || j.installed ? { ...s, installed: true, status: "detected-no-usage", detectedPaths: [...new Set([...s.detectedPaths, ...j.detectedPaths])], reason: "Installed locally; no trustworthy local token records found in Kilo CLI storage" } : s;
  },
  async discoverSources(ctx) { return [...await sqliteAdapter.discoverSources(ctx), ...await jsonlAdapter.discoverSources(ctx)]; },
  async scan(ctx, prev) {
    const [a, b] = await Promise.all([sqliteAdapter.scan(ctx, prev), jsonlAdapter.scan(ctx, prev)]);
    return { usageRecords: [...a.usageRecords, ...b.usageRecords], sessions: [...a.sessions, ...b.sessions], cursors: { ...a.cursors, ...b.cursors }, warnings: [...a.warnings, ...b.warnings] };
  },
};
export function createKiloCliAdapter(): AgentAdapter { return kiloCliAdapter; }
