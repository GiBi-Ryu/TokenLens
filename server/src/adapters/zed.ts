import type { AgentId } from "@tokenlens/shared";
import { xdgDataHome, macAppSupport, localAppDataDir, platformJoin, type DiscoveryContext } from "../platform/paths.ts";
import { makeGenericSqliteAdapter, wslSuffixDirs } from "./generic.ts";
import type { AgentAdapter } from "./types.ts";

export function zedDbPaths(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const push = (...ps: string[]) => { for (const p of ps) if (!out.includes(p)) out.push(p); };
  const ov = ctx.env.ZED_DATA_DIR?.trim(); if (ov) { push(platformJoin(ctx, ov, "threads", "threads.db")); push(platformJoin(ctx, ov, "threads.db")); }
  if (ctx.platform === "darwin") push(platformJoin(ctx, macAppSupport(ctx), "Zed", "threads", "threads.db"));
  else if (ctx.platform === "win32") push(platformJoin(ctx, localAppDataDir(ctx), "Zed", "threads", "threads.db"));
  else push(platformJoin(ctx, xdgDataHome(ctx), "zed", "threads", "threads.db"), platformJoin(ctx, ctx.homedir, ".local", "share", "zed", "threads", "threads.db"));
  if (ctx.isWsl) for (const d of wslSuffixDirs(ctx, ["AppData", "Local", "Zed", "threads", "threads.db"])) push(d);
  for (const d of ctx.extraDirs ?? []) push(platformJoin(ctx, d, "threads.db"));
  return out;
}
export const zedAdapter: AgentAdapter = makeGenericSqliteAdapter({ agentId: "zed" as AgentId, adapterKey: "zed-sqlite", capability: "session-aggregate", dbPaths: zedDbPaths });
export function createZedAdapter(): AgentAdapter { return zedAdapter; }
