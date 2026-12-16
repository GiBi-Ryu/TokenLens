import type { AgentId } from "@tokenlens/shared";
import { platformJoin, type DiscoveryContext } from "../platform/paths.ts";
import { ideGlobalStorageRoots } from "../platform/ide-storage.ts";
import { detectionOnlyAdapter, wslSuffixDirs } from "./generic.ts";
import type { AgentAdapter } from "./types.ts";

export function windsurfPaths(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const push = (p: string) => { if (!out.includes(p)) out.push(p); };
  push(platformJoin(ctx, ctx.homedir, ".codeium", "windsurf"));
  push(platformJoin(ctx, ctx.homedir, ".windsurf"));
  for (const r of ideGlobalStorageRoots(ctx, "windsurf")) push(r.root);
  if (ctx.isWsl) for (const d of wslSuffixDirs(ctx, [".codeium", "windsurf"])) push(d);
  return out;
}
export const windsurfAdapter: AgentAdapter = detectionOnlyAdapter("windsurf", {
  adapterKey: "windsurf", capability: "detection-only", paths: windsurfPaths,
  reasonInstalled: "Installed locally; Windsurf usage is cloud-side (no local token ledger)",
});
export function createWindsurfAdapter(): AgentAdapter { return windsurfAdapter; }
