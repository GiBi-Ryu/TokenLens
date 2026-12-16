import type { AgentId } from "@tokenlens/shared";
import { platformJoin, type DiscoveryContext } from "../platform/paths.ts";
import { ideExtensionRoot } from "../platform/ide-storage.ts";
import { makeGenericJsonlAdapter, detectionOnlyAdapter, wslSuffixDirs } from "./generic.ts";
import type { AgentAdapter } from "./types.ts";

export function copilotCliRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const push = (p: string) => { if (!out.includes(p)) out.push(p); };
  const ov = ctx.env.COPILOT_DATA_DIR?.trim(); if (ov) push(ov);
  push(platformJoin(ctx, ctx.homedir, ".copilot"));
  push(platformJoin(ctx, ctx.homedir, ".config", "github-copilot"));
  if (ctx.isWsl) for (const d of wslSuffixDirs(ctx, [".copilot"])) push(d);
  for (const d of ctx.extraDirs ?? []) push(d);
  return out;
}

export const copilotCliAdapter: AgentAdapter = makeGenericJsonlAdapter({ agentId: "copilot-cli" as AgentId, adapterKey: "copilot", capability: "session-aggregate", roots: copilotCliRoots });

/** Copilot IDE (VS Code extension): detection via ide storage; no local token ledger exposed. */
export const copilotIdeAdapter: AgentAdapter = detectionOnlyAdapter("copilot-ide", {
  adapterKey: "copilot", capability: "detection-only",
  paths: (ctx) => {
    const out: string[] = [];
    for (const ext of ["GitHub.copilot", "GitHub.copilot-chat"]) {
      for (const r of ideExtensionRoot(ctx, ext)) out.push(r.extensionRoot);
    }
    return out;
  },
  reasonInstalled: "Installed locally; Copilot IDE billing is server-side (no local token ledger)",
});
export function createCopilotAdapter(id: "copilot-cli" | "copilot-ide" = "copilot-cli"): AgentAdapter { return id === "copilot-ide" ? copilotIdeAdapter : copilotCliAdapter; }
