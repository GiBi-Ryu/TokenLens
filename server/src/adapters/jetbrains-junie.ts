import type { AgentId } from "@tokenlens/shared";
import { platformJoin, type DiscoveryContext } from "../platform/paths.ts";
import { jetbrainsStorageRoots } from "../platform/ide-storage.ts";
import { detectionOnlyAdapter, wslSuffixDirs } from "./generic.ts";
import { makeGenericJsonlAdapter } from "./generic.ts";
import type { AgentAdapter } from "./types.ts";

export function juniePaths(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const push = (p: string) => { if (!out.includes(p)) out.push(p); };
  for (const root of jetbrainsStorageRoots(ctx)) {
    push(platformJoin(ctx, root, "Junie"));
    push(platformJoin(ctx, root, "junie"));
  }
  push(platformJoin(ctx, ctx.homedir, ".junie"));
  if (ctx.isWsl) for (const d of wslSuffixDirs(ctx, [".junie"])) push(d);
  return out;
}

const jsonlPart = makeGenericJsonlAdapter({ agentId: "junie" as AgentId, adapterKey: "junie", capability: "detection-only", roots: juniePaths });
export const jetbrainsJunieAdapter: AgentAdapter = {
  id: "junie", name: "JetBrains Junie", adapterKey: "junie", capability: "detection-only",
  async detect(ctx) {
    const j = await jsonlPart.detect(ctx);
    if (j.status === "active") return { ...j, capability: "tokens-only" };
    const det = detectionOnlyAdapter("junie" as AgentId, { adapterKey: "junie", capability: "detection-only", paths: juniePaths, reasonInstalled: "Installed locally; Junie does not expose a trustworthy local token ledger" });
    return det.detect(ctx);
  },
  async discoverSources(ctx) { return jsonlPart.discoverSources(ctx); },
  async scan(ctx, prev) { return jsonlPart.scan(ctx, prev); },
};
export const junieAdapter = jetbrainsJunieAdapter;
export function createJetbrainsJunieAdapter(): AgentAdapter { return jetbrainsJunieAdapter; }
