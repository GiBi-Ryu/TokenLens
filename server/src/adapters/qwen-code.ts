import type { AgentId } from "@tokenlens/shared";
import { platformJoin, type DiscoveryContext } from "../platform/paths.ts";
import { makeGenericJsonlAdapter, wslSuffixDirs } from "./generic.ts";
import type { AgentAdapter } from "./types.ts";

export function qwenRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const push = (p: string) => { if (!out.includes(p)) out.push(p); };
  const ov = ctx.env.QWEN_DATA_DIR?.trim(); if (ov) push(ov);
  push(platformJoin(ctx, ctx.homedir, ".qwen", "projects"));
  push(platformJoin(ctx, ctx.homedir, ".qwen", "tmp"));
  push(platformJoin(ctx, ctx.homedir, ".qwen"));
  if (ctx.isWsl) { for (const d of wslSuffixDirs(ctx, [".qwen", "projects"])) push(d); for (const d of wslSuffixDirs(ctx, [".qwen", "tmp"])) push(d); }
  for (const d of ctx.extraDirs ?? []) push(d);
  return out;
}
export const qwenCodeAdapter: AgentAdapter = makeGenericJsonlAdapter({ agentId: "qwen-code" as AgentId, adapterKey: "qwen-sessions", capability: "full-replay-and-tokens", roots: qwenRoots });
export function createQwenCodeAdapter(): AgentAdapter { return qwenCodeAdapter; }
