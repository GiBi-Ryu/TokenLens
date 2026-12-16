import type { AgentId } from "@tokenlens/shared";
import { platformJoin, xdgConfigHome, macAppSupport, appDataDir, localAppDataDir, type DiscoveryContext } from "../platform/paths.ts";
import { ideExtensionRoot } from "../platform/ide-storage.ts";
import { jetbrainsStorageRoots } from "../platform/ide-storage.ts";
import { detectionOnlyAdapter, makeGenericJsonlAdapter, wslSuffixDirs } from "./generic.ts";
import type { AgentAdapter } from "./types.ts";

function ideExtPaths(ctx: DiscoveryContext, extIds: string[]): string[] {
  const out: string[] = [];
  for (const ext of extIds) for (const r of ideExtensionRoot(ctx, ext)) out.push(r.extensionRoot);
  return out;
}
function homePaths(ctx: DiscoveryContext, rel: string[][]): string[] {
  return rel.map((parts) => platformJoin(ctx, ctx.homedir, ...parts));
}

export const amazonQAdapter: AgentAdapter = detectionOnlyAdapter("amazon-q", {
  adapterKey: "amazon-q", capability: "detection-only",
  paths: (ctx) => [...ideExtPaths(ctx, ["AmazonWebServices.amazon-q-vscode"]), ...homePaths(ctx, [[".amazonq"], [".aws", "amazonq"]]), ...(ctx.isWsl ? wslSuffixDirs(ctx, [".amazonq"]) : [])],
  reasonInstalled: "Installed locally; Amazon Q usage is cloud-side (no local token ledger)",
});
export const kiroAdapter: AgentAdapter = detectionOnlyAdapter("kiro", {
  adapterKey: "kiro", capability: "detection-only",
  paths: (ctx) => {
    const out = [...homePaths(ctx, [[".kiro"], ["Library", "Application Support", "Kiro"]])];
    if (ctx.platform === "darwin") out.push(platformJoin(ctx, macAppSupport(ctx), "Kiro"));
    else if (ctx.platform === "win32") out.push(platformJoin(ctx, appDataDir(ctx), "Kiro"), platformJoin(ctx, localAppDataDir(ctx), "Kiro"));
    else out.push(platformJoin(ctx, xdgConfigHome(ctx), "Kiro"));
    return out;
  },
  reasonInstalled: "Installed locally; Kiro does not expose a trustworthy local token ledger",
});
export const traeAdapter: AgentAdapter = detectionOnlyAdapter("trae", {
  adapterKey: "trae", capability: "detection-only",
  paths: (ctx) => [...homePaths(ctx, [[".trae"]])],
  reasonInstalled: "Installed locally; Trae usage is cloud-side (no local token ledger)",
});
export const tabbyAdapter: AgentAdapter = detectionOnlyAdapter("tabby", {
  adapterKey: "tabby", capability: "detection-only",
  paths: (ctx) => [...homePaths(ctx, [[".tabby"], [".tabby-client"]])],
  reasonInstalled: "Installed locally; Tabby does not expose a trustworthy local token ledger",
});
export const sourcegraphCodyAdapter: AgentAdapter = detectionOnlyAdapter("sourcegraph-cody", {
  adapterKey: "cody", capability: "detection-only",
  paths: (ctx) => [...ideExtPaths(ctx, ["sourcegraph.cody-ai"]), ...homePaths(ctx, [[".cody"]])],
  reasonInstalled: "Installed locally; Cody usage is cloud-side (no local token ledger)",
});
export const warpOzAdapter: AgentAdapter = detectionOnlyAdapter("warp-oz", {
  adapterKey: "warp", capability: "detection-only",
  paths: (ctx) => {
    const out = [...homePaths(ctx, [[".warp"], [".local", "share", "warp"]])];
    if (ctx.platform === "darwin") out.push(platformJoin(ctx, macAppSupport(ctx), "dev.warp.Warp-Stable"));
    else if (ctx.platform === "win32") out.push(platformJoin(ctx, localAppDataDir(ctx), "warp"), platformJoin(ctx, appDataDir(ctx), "warp"));
    return out;
  },
  reasonInstalled: "Installed locally; Warp/Oz does not expose a trustworthy local token ledger",
});
/** Plandex: attempt generic JSONL parse of known plandex dirs if present; otherwise detection-only. */
export const plandexAdapter: AgentAdapter = makeGenericJsonlAdapter({
  agentId: "plandex" as AgentId, adapterKey: "plandex", capability: "detection-only",
  roots: (ctx) => [...homePaths(ctx, [[".plandex"], ["plandex"]]), ...(ctx.isWsl ? wslSuffixDirs(ctx, [".plandex"]) : [])],
});
export const hermesAdapter: AgentAdapter = makeGenericJsonlAdapter({
  agentId: "hermes" as AgentId, adapterKey: "hermes", capability: "detection-only",
  roots: (ctx) => [...homePaths(ctx, [[".hermes"], [".config", "hermes"]]), ...(ctx.isWsl ? wslSuffixDirs(ctx, [".hermes"]) : [])],
});
export const openclawAdapter: AgentAdapter = makeGenericJsonlAdapter({
  agentId: "openclaw" as AgentId, adapterKey: "openclaw", capability: "detection-only",
  roots: (ctx) => [...homePaths(ctx, [[".openclaw"], [".config", "openclaw"]]), ...(ctx.isWsl ? wslSuffixDirs(ctx, [".openclaw"]) : [])],
});
export const codebuffAdapter: AgentAdapter = makeGenericJsonlAdapter({
  agentId: "codebuff" as AgentId, adapterKey: "codebuff", capability: "detection-only",
  roots: (ctx) => [...homePaths(ctx, [[".codebuff"], [".config", "codebuff"]]), ...(ctx.isWsl ? wslSuffixDirs(ctx, [".codebuff"]) : [])],
});

export const IDE_DETECTOR_ADAPTERS: AgentAdapter[] = [
  amazonQAdapter, kiroAdapter, traeAdapter, tabbyAdapter, sourcegraphCodyAdapter,
  warpOzAdapter, plandexAdapter, hermesAdapter, openclawAdapter, codebuffAdapter,
];
