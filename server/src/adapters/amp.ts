import type { AgentId } from "@tokenlens/shared";
import { platformJoin, xdgDataHome, macAppSupport, appDataDir, localAppDataDir, type DiscoveryContext } from "../platform/paths.ts";
import { makeGenericJsonlAdapter, wslSuffixDirs } from "./generic.ts";
import type { AgentAdapter } from "./types.ts";

export function ampRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const push = (...ps: string[]) => { for (const p of ps) if (!out.includes(p)) out.push(p); };
  const ov = ctx.env.AMP_DATA_DIR?.trim(); if (ov) push(ov);
  if (ctx.platform === "darwin") push(platformJoin(ctx, macAppSupport(ctx), "amp"), platformJoin(ctx, ctx.homedir, ".local", "share", "amp", "threads"));
  else if (ctx.platform === "win32") { push(platformJoin(ctx, appDataDir(ctx), "amp"), platformJoin(ctx, localAppDataDir(ctx), "amp")); }
  else push(platformJoin(ctx, xdgDataHome(ctx), "amp", "threads"), platformJoin(ctx, xdgDataHome(ctx), "amp"));
  push(platformJoin(ctx, ctx.homedir, ".amp"));
  push(platformJoin(ctx, ctx.homedir, ".local", "share", "amp", "threads"));
  if (ctx.isWsl) for (const d of wslSuffixDirs(ctx, [".amp"])) push(d);
  for (const d of ctx.extraDirs ?? []) push(d);
  return out;
}
export const ampAdapter: AgentAdapter = makeGenericJsonlAdapter({ agentId: "amp" as AgentId, adapterKey: "amp-sessions", capability: "session-aggregate", roots: ampRoots });
export function createAmpAdapter(): AgentAdapter { return ampAdapter; }
