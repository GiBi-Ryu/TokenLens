import { join } from "node:path";
import type { AgentId } from "@tokenlens/shared";
import { xdgDataHome, macAppSupport, appDataDir, localAppDataDir, platformJoin, wslUserDirs, type DiscoveryContext } from "../platform/paths.ts";
import { makeGenericSqliteAdapter, parseSqliteDb, wslSuffixDirs } from "./generic.ts";
import type { AgentAdapter } from "./types.ts";

export function gooseDbPaths(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const push = (p: string) => { if (!out.includes(p)) out.push(p); };
  const override = ctx.env.GOOSE_DATA_DIR?.trim();
  if (override) { push(join(override, "sessions.db")); push(join(override, "sessions", "sessions.db")); push(override); }
  if (ctx.platform === "darwin") {
    push(platformJoin(ctx, macAppSupport(ctx), "Block", "goose", "data", "sessions", "sessions.db"));
    push(platformJoin(ctx, ctx.homedir, ".local", "share", "goose", "sessions", "sessions.db"));
  } else if (ctx.platform === "win32") {
    push(platformJoin(ctx, appDataDir(ctx), "Block", "goose", "data", "sessions", "sessions.db"));
    push(platformJoin(ctx, localAppDataDir(ctx), "goose", "sessions", "sessions.db"));
  } else {
    push(platformJoin(ctx, xdgDataHome(ctx), "goose", "sessions", "sessions.db"));
    push(platformJoin(ctx, ctx.homedir, ".local", "share", "goose", "sessions", "sessions.db"));
  }
  if (ctx.isWsl) {
    for (const d of wslSuffixDirs(ctx, ["AppData", "Local", "goose", "sessions", "sessions.db"])) push(d);
    for (const d of wslSuffixDirs(ctx, [".local", "share", "goose", "sessions", "sessions.db"])) push(d);
    for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "Block", "goose", "data", "sessions", "sessions.db"])) push(d);
  }
  for (const d of ctx.extraDirs ?? []) push(join(d, "sessions.db"));
  return out;
}

export const gooseAdapter: AgentAdapter = makeGenericSqliteAdapter({
  agentId: "goose" as AgentId, adapterKey: "goose-sqlite", capability: "session-aggregate",
  dbPaths: gooseDbPaths,
});
export function createGooseAdapter(): AgentAdapter { return gooseAdapter; }
export { parseSqliteDb };
