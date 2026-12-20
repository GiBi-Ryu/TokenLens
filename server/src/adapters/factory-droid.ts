import type { AgentId } from "@tokenlens/shared";
import { appDataDir, expandHomePath, localAppDataDir, macAppSupport, platformJoin, userProfileDir, xdgConfigHome, xdgDataHome, type DiscoveryContext } from "../platform/paths.ts";
import { makeGenericJsonlAdapter, wslSuffixDirs } from "./generic.ts";
import type { AgentAdapter } from "./types.ts";

export function factoryRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const push = (p: string) => { if (!out.includes(p)) out.push(p); };
  const ov = ctx.env.FACTORY_DATA_DIR?.trim() || ctx.env.DROID_DATA_DIR?.trim() || ctx.env.FACTORY_SESSIONS_DIR?.trim();
  if (ov) push(expandHomePath(ctx, ov));
  const home = ctx.env.FACTORY_HOME?.trim();
  if (home) {
    const expanded = expandHomePath(ctx, home);
    push(expanded); push(platformJoin(ctx, expanded, "sessions"));
  }
  push(platformJoin(ctx, ctx.homedir, ".factory", "sessions"));
  push(platformJoin(ctx, ctx.homedir, ".factory"));
  push(platformJoin(ctx, userProfileDir(ctx), ".factory", "sessions"));
  push(platformJoin(ctx, userProfileDir(ctx), ".factory"));
  push(platformJoin(ctx, xdgConfigHome(ctx), "factory"));
  push(platformJoin(ctx, xdgDataHome(ctx), "factory"));
  push(platformJoin(ctx, appDataDir(ctx), "factory"));
  push(platformJoin(ctx, localAppDataDir(ctx), "factory"));
  push(platformJoin(ctx, macAppSupport(ctx), "factory"));
  if (ctx.isWsl) for (const d of wslSuffixDirs(ctx, [".factory", "sessions"])) push(d);
  if (ctx.isWsl) for (const d of wslSuffixDirs(ctx, ["AppData", "Roaming", "factory"])) push(d);
  for (const d of ctx.extraDirs ?? []) push(d);
  return out;
}
export const factoryDroidAdapter: AgentAdapter = makeGenericJsonlAdapter({ agentId: "factory-droid" as AgentId, adapterKey: "factory-sessions", capability: "full-replay-and-tokens", roots: factoryRoots });
export function createFactoryDroidAdapter(): AgentAdapter { return factoryDroidAdapter; }
