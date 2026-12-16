import type { AgentId } from "@tokenlens/shared";
import { xdgDataHome, macAppSupport, appDataDir, localAppDataDir, platformJoin, type DiscoveryContext } from "../platform/paths.ts";
import { makeGenericSqliteAdapter, wslSuffixDirs } from "./generic.ts";
import type { AgentAdapter } from "./types.ts";

export function crushDbPaths(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const push = (p: string) => { if (!out.includes(p)) out.push(p); };
  const ov = ctx.env.CRUSH_DATA_DIR?.trim(); if (ov) { push(platformJoin(ctx, ov, "crush.db")); push(ov); }
  const bases: string[] = [];
  if (ctx.platform === "darwin") bases.push(platformJoin(ctx, macAppSupport(ctx), "crush"), platformJoin(ctx, ctx.homedir, ".crush"), platformJoin(ctx, ctx.homedir, ".local", "share", "crush"));
  else if (ctx.platform === "win32") bases.push(platformJoin(ctx, appDataDir(ctx), "crush"), platformJoin(ctx, localAppDataDir(ctx), "crush"), platformJoin(ctx, ctx.homedir, ".crush"));
  else bases.push(platformJoin(ctx, xdgDataHome(ctx), "crush"), platformJoin(ctx, ctx.homedir, ".crush"));
  if (ctx.isWsl) for (const d of wslSuffixDirs(ctx, [".crush"])) bases.push(d);
  for (const d of ctx.extraDirs ?? []) bases.push(d);
  for (const b of bases) push(platformJoin(ctx, b, "crush.db"));
  // project-local .crush/crush.db under explicit project dirs
  for (const p of ctx.projectDirs ?? []) push(platformJoin(ctx, p, ".crush", "crush.db"));
  const projEnv = ctx.env.TOKENLENS_PROJECT_DIRS?.trim();
  if (projEnv) for (const p of projEnv.split(/[;:]/).filter(Boolean)) push(platformJoin(ctx, p, ".crush", "crush.db"));
  return out;
}
export const crushAdapter: AgentAdapter = makeGenericSqliteAdapter({ agentId: "crush" as AgentId, adapterKey: "crush-sqlite", capability: "session-aggregate", dbPaths: crushDbPaths });
export function createCrushAdapter(): AgentAdapter { return crushAdapter; }
