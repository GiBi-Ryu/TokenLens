import type { AgentId } from "@tokenlens/shared";
import { appDataDir, expandHomePath, localAppDataDir, platformJoin, userProfileDir, wslUserDirs, xdgConfigHome, xdgDataHome, type DiscoveryContext } from "../platform/paths.ts";
import { makeGenericJsonlAdapter, wslSuffixDirs } from "./generic.ts";
import type { AgentAdapter } from "./types.ts";

export function qwenRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const push = (p: string) => { if (!out.includes(p)) out.push(p); };
  for (const key of ["QWEN_DATA_DIR", "QWEN_RUNTIME_DIR", "QWEN_HOME"] as const) {
    const value = ctx.env[key]?.trim();
    if (!value) continue;
    const expanded = expandHomePath(ctx, value);
    push(expanded);
    push(platformJoin(ctx, expanded, "projects"));
    push(platformJoin(ctx, expanded, "tmp"));
    push(platformJoin(ctx, expanded, "sessions"));
  }
  push(platformJoin(ctx, ctx.homedir, ".qwen", "projects"));
  push(platformJoin(ctx, ctx.homedir, ".qwen", "tmp"));
  push(platformJoin(ctx, ctx.homedir, ".qwen", "sessions"));
  push(platformJoin(ctx, ctx.homedir, ".qwen"));
  push(platformJoin(ctx, userProfileDir(ctx), ".qwen", "projects"));
  push(platformJoin(ctx, userProfileDir(ctx), ".qwen", "tmp"));
  push(platformJoin(ctx, userProfileDir(ctx), ".qwen", "sessions"));
  push(platformJoin(ctx, userProfileDir(ctx), ".qwen"));
  push(platformJoin(ctx, ctx.homedir, ".qwen-code", "projects"));
  push(platformJoin(ctx, ctx.homedir, ".qwen-code", "sessions"));
  push(platformJoin(ctx, ctx.homedir, ".qwen-code", "tmp"));
  push(platformJoin(ctx, ctx.homedir, ".config", "qwen"));
  push(platformJoin(ctx, ctx.homedir, ".local", "share", "qwen"));
  push(platformJoin(ctx, ctx.homedir, ".local", "share", "qwen-code"));
  push(platformJoin(ctx, xdgDataHome(ctx), "qwen", "projects"));
  push(platformJoin(ctx, xdgDataHome(ctx), "qwen-code", "projects"));
  push(platformJoin(ctx, xdgConfigHome(ctx), "qwen"));
  push(platformJoin(ctx, xdgConfigHome(ctx), "qwen-code"));
  push(platformJoin(ctx, appDataDir(ctx), "qwen", "projects"));
  push(platformJoin(ctx, appDataDir(ctx), "qwen-code", "projects"));
  push(platformJoin(ctx, localAppDataDir(ctx), "qwen", "projects"));
  push(platformJoin(ctx, localAppDataDir(ctx), "qwen-code", "projects"));
  push(platformJoin(ctx, localAppDataDir(ctx), "qwen-code", "sessions"));
  if (ctx.isWsl) {
    for (const parts of [[".qwen", "projects"], [".qwen", "tmp"], [".qwen", "sessions"], [".qwen"]]) {
      for (const d of wslSuffixDirs(ctx, parts)) push(d);
    }
    for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "qwen", "projects"])) push(d);
    for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "qwen-code"])) push(d);
    for (const d of wslUserDirs(ctx, ["AppData", "Local", "qwen-code", "projects"])) push(d);
  }
  for (const d of ctx.extraDirs ?? []) push(d);
  return out;
}
export const qwenCodeAdapter: AgentAdapter = makeGenericJsonlAdapter({ agentId: "qwen-code" as AgentId, adapterKey: "qwen-sessions", capability: "full-replay-and-tokens", roots: qwenRoots, extraInstallPaths: qwenInstallPaths });
export function qwenInstallPaths(ctx: DiscoveryContext): string[] {
  return [
    platformJoin(ctx, ctx.homedir, ".qwen-code"),
    platformJoin(ctx, ctx.homedir, ".qwen"),
    platformJoin(ctx, appDataDir(ctx), "qwen-code"),
    platformJoin(ctx, localAppDataDir(ctx), "qwen-code"),
    platformJoin(ctx, localAppDataDir(ctx), "qwen-code", "bin"),
    platformJoin(ctx, localAppDataDir(ctx), "qwen-code", "qwen-code", "bin"),
    ...(ctx.isWsl ? [
      ...wslUserDirs(ctx, [".qwen"]),
      ...wslUserDirs(ctx, ["AppData", "Roaming", "qwen-code"]),
      ...wslUserDirs(ctx, ["AppData", "Local", "qwen-code"]),
    ] : []),
  ];
}
export function createQwenCodeAdapter(): AgentAdapter { return qwenCodeAdapter; }
