import type { AgentId } from "@tokenlens/shared";
import { xdgDataHome, macAppSupport, localAppDataDir, platformJoin, expandHomePath, type DiscoveryContext } from "../platform/paths.ts";
import { makeGenericSqliteAdapter, wslSuffixDirs } from "./generic.ts";
import type { AgentAdapter } from "./types.ts";

export function zedDbPaths(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const push = (...ps: string[]) => { for (const p of ps) if (!out.includes(p)) out.push(p); };
  const pushBase = (base: string) => {
    if (/\.(db|sqlite)$/i.test(base)) { push(base); return; }
    push(
      platformJoin(ctx, base, "threads", "threads.db"),
      platformJoin(ctx, base, "db", "threads.db"),
      platformJoin(ctx, base, "db", "threads", "threads.db"),
      platformJoin(ctx, base, "threads.db"),
    );
  };
  const ov = ctx.env.ZED_DATA_DIR?.trim();
  if (ov) pushBase(expandHomePath(ctx, ov));
  if (ctx.platform === "darwin") {
    pushBase(platformJoin(ctx, macAppSupport(ctx), "Zed"));
    pushBase(platformJoin(ctx, ctx.homedir, "Library", "Application Support", "Zed"));
  } else if (ctx.platform === "win32") {
    // Zed on Windows uses %LOCALAPPDATA%\Zed, NOT %APPDATA%\Zed.
    pushBase(platformJoin(ctx, localAppDataDir(ctx), "Zed"));
    pushBase(platformJoin(ctx, ctx.env.USERPROFILE?.trim() || ctx.homedir, "AppData", "Local", "Zed"));
  } else {
    pushBase(platformJoin(ctx, xdgDataHome(ctx), "zed"));
    pushBase(platformJoin(ctx, ctx.homedir, ".local", "share", "zed"));
    pushBase(platformJoin(ctx, ctx.homedir, ".var", "app", "dev.zed.Zed", "data", "zed"));
  }
  // Portable/legacy fallbacks.
  pushBase(platformJoin(ctx, ctx.homedir, ".local", "share", "zed"));
  if (ctx.isWsl) {
    for (const d of wslSuffixDirs(ctx, ["AppData", "Local", "Zed", "threads", "threads.db"])) push(d);
    for (const d of wslSuffixDirs(ctx, ["AppData", "Local", "Zed", "db", "threads.db"])) push(d);
  }
  for (const d of ctx.extraDirs ?? []) pushBase(expandHomePath(ctx, d));
  return [...new Set(out)];
}
export const zedAdapter: AgentAdapter = makeGenericSqliteAdapter({ agentId: "zed" as AgentId, adapterKey: "zed-sqlite", capability: "session-aggregate", dbPaths: zedDbPaths });
export function createZedAdapter(): AgentAdapter { return zedAdapter; }
