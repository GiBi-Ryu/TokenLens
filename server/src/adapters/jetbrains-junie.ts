import type { AgentId } from "@tokenlens/shared";
import { readdirSync } from "node:fs";
import { existsSync } from "node:fs";
import { expandHomePath, platformJoin, userProfileDir, wslUserDirs, type DiscoveryContext } from "../platform/paths.ts";
import { jetbrainsStorageRoots } from "../platform/ide-storage.ts";
import { detectionOnlyAdapter, wslSuffixDirs } from "./generic.ts";
import { makeGenericJsonlAdapter } from "./generic.ts";
import type { AgentAdapter } from "./types.ts";

export function juniePaths(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const push = (p: string) => { if (!out.includes(p)) out.push(p); };
  for (const key of ["JUNIE_HOME", "JUNIE_DATA_DIR"] as const) {
    const v = ctx.env[key]?.trim();
    if (v) {
      const expanded = expandHomePath(ctx, v);
      push(expanded); push(platformJoin(ctx, expanded, "sessions"));
    }
  }
  for (const root of jetbrainsStorageRoots(ctx)) {
    push(platformJoin(ctx, root, "Junie"));
    push(platformJoin(ctx, root, "junie"));
    if (!existsSync(root)) continue;
    try {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        push(platformJoin(ctx, root, entry.name));
        push(platformJoin(ctx, root, entry.name, "plugins", "junie"));
        push(platformJoin(ctx, root, entry.name, "options"));
      }
      // JetBrains Toolbox installs nest product config deeper; find plugins/junie
      // directories up to a bounded depth without walking extension code.
      const walkJunie = (dir: string, depth: number): void => {
        if (depth > 5) return;
        let entries;
        try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const entry of entries) {
          if (!entry.isDirectory()) continue;
          if (["node_modules", ".git", "caches", "logs", "system", "tmp"].includes(entry.name.toLowerCase())) continue;
          const full = platformJoin(ctx, dir, entry.name);
          if (entry.name.toLowerCase() === "junie") { push(full); continue; }
          else if (entry.name.toLowerCase() === "sessions" && /junie/i.test(dir)) push(full);
          walkJunie(full, depth + 1);
        }
      };
      walkJunie(root, 0);
    } catch { /* unreadable JetBrains root */ }
  }
  push(platformJoin(ctx, ctx.homedir, ".junie"));
  push(platformJoin(ctx, ctx.homedir, ".junie", "sessions"));
  push(platformJoin(ctx, userProfileDir(ctx), ".junie"));
  push(platformJoin(ctx, userProfileDir(ctx), ".junie", "sessions"));
  if (ctx.isWsl) {
    for (const d of wslSuffixDirs(ctx, [".junie"])) push(d);
    for (const d of wslSuffixDirs(ctx, [".junie", "sessions"])) push(d);
    for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "JetBrains"])) push(d);
    for (const d of wslUserDirs(ctx, ["AppData", "Local", "JetBrains"])) push(d);
  }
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
