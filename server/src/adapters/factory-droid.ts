import type { AgentId } from "@tokenlens/shared";
import { platformJoin, type DiscoveryContext } from "../platform/paths.ts";
import { makeGenericJsonlAdapter, wslSuffixDirs } from "./generic.ts";
import type { AgentAdapter } from "./types.ts";

export function factoryRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const push = (p: string) => { if (!out.includes(p)) out.push(p); };
  const ov = ctx.env.FACTORY_DATA_DIR?.trim() || ctx.env.DROID_DATA_DIR?.trim(); if (ov) push(ov);
  push(platformJoin(ctx, ctx.homedir, ".factory", "sessions"));
  push(platformJoin(ctx, ctx.homedir, ".factory"));
  if (ctx.isWsl) for (const d of wslSuffixDirs(ctx, [".factory", "sessions"])) push(d);
  for (const d of ctx.extraDirs ?? []) push(d);
  return out;
}
export const factoryDroidAdapter: AgentAdapter = makeGenericJsonlAdapter({ agentId: "factory-droid" as AgentId, adapterKey: "factory-sessions", capability: "full-replay-and-tokens", roots: factoryRoots });
export function createFactoryDroidAdapter(): AgentAdapter { return factoryDroidAdapter; }
