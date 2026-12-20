import type { AgentId } from "@tokenlens/shared";
import { appDataDir, expandHomePath, localAppDataDir, platformJoin, userProfileDir, wslUserDirs, xdgDataHome, type DiscoveryContext } from "../platform/paths.ts";
import { makeGenericJsonlAdapter, wslSuffixDirs } from "./generic.ts";
import { isExistingDir } from "./shared.ts";
import type { AgentAdapter } from "./types.ts";

export function piRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const push = (p: string) => { if (!out.includes(p)) out.push(p); };
  for (const k of ["PI_CODING_AGENT_DIR", "PI_DATA_DIR", "PI_HOME"] as const) {
    const v = ctx.env[k]?.trim();
    if (!v) continue;
    const expanded = expandHomePath(ctx, v);
    const nestedSessions = platformJoin(ctx, expanded, "sessions");
    if (k === "PI_HOME" || (k === "PI_CODING_AGENT_DIR" && isExistingDir(nestedSessions))) {
      push(nestedSessions);
    } else {
      push(expanded);
    }
    if (k === "PI_HOME") {
      push(platformJoin(ctx, expanded, "agent", "sessions"));
    }
  }
  push(platformJoin(ctx, ctx.homedir, ".pi", "agent", "sessions"));
  push(platformJoin(ctx, userProfileDir(ctx), ".pi", "agent", "sessions"));
  push(platformJoin(ctx, xdgDataHome(ctx), "pi", "agent", "sessions"));
  push(platformJoin(ctx, appDataDir(ctx), "pi", "agent", "sessions"));
  push(platformJoin(ctx, localAppDataDir(ctx), "pi", "agent", "sessions"));
  if (ctx.isWsl) {
    for (const d of wslSuffixDirs(ctx, [".pi", "agent", "sessions"])) push(d);
    for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "pi", "agent", "sessions"])) push(d);
  }
  for (const d of ctx.extraDirs ?? []) push(d);
  return out;
}
export const piAdapter: AgentAdapter = makeGenericJsonlAdapter({ agentId: "pi" as AgentId, adapterKey: "pi-sessions", capability: "full-replay-and-tokens", roots: piRoots });
export function createPiAdapter(): AgentAdapter { return piAdapter; }
