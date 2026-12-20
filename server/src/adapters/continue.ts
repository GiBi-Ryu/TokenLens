import type { AgentId } from "@tokenlens/shared";
import { platformJoin, xdgConfigHome, macAppSupport, appDataDir, userProfileDir, expandHomePath, type DiscoveryContext } from "../platform/paths.ts";
import { ideExtensionRoot, ideExtensionInstallRoots } from "../platform/ide-storage.ts";
import { makeGenericJsonlAdapter, wslSuffixDirs } from "./generic.ts";
import type { AgentAdapter } from "./types.ts";

export function continueRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const push = (p: string) => { if (!out.includes(p)) out.push(p); };
  const ov = ctx.env.CONTINUE_GLOBAL_DIR?.trim() || ctx.env.CONTINUE_DATA_DIR?.trim();
  if (ov) push(expandHomePath(ctx, ov));
  push(platformJoin(ctx, ctx.homedir, ".continue"));
  push(platformJoin(ctx, userProfileDir(ctx), ".continue"));
  for (const r of ideExtensionRoot(ctx, "Continue.continue")) push(r.extensionRoot);
  if (ctx.platform === "darwin") push(platformJoin(ctx, macAppSupport(ctx), "Continue"));
  else if (ctx.platform === "win32") push(platformJoin(ctx, appDataDir(ctx), "Continue"));
  else push(platformJoin(ctx, xdgConfigHome(ctx), "Continue"));
  if (ctx.isWsl) for (const d of wslSuffixDirs(ctx, [".continue"])) push(d);
  for (const d of ctx.extraDirs ?? []) push(d);
  return out;
}

export const continueAdapter: AgentAdapter = makeGenericJsonlAdapter({
  agentId: "continue" as AgentId, adapterKey: "continue", capability: "session-aggregate",
  roots: continueRoots,
  extraInstallPaths: (ctx) => ideExtensionInstallRoots(ctx, "Continue.continue"),
});
export function createContinueAdapter(): AgentAdapter { return continueAdapter; }
