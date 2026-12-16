import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/**
 * Cross-platform discovery context + path resolution (Linux / macOS /
 * Windows / WSL). Everything is injectable for tests: platform, env,
 * homedir, isWsl. Uses os.homedir() + path.join semantics via a
 * platform-aware join (win32 separators when platform==='win32').
 */
export interface DiscoveryContext {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  homedir: string;
  isWsl: boolean;
  wslUsersRoot: string;
  extraDirs?: string[];
  /** Explicit roots override for tests / TOKENLENS_PROJECT_DIRS. */
  projectDirs?: string[];
}

export function detectWsl(
  env: Record<string, string | undefined> = process.env,
  procVersion?: string,
): boolean {
  if (env.WSL_DISTRO_NAME?.trim() || env.WSL_INTEROP?.trim()) return true;
  let text = procVersion;
  if (text === undefined) {
    try { text = readFileSync("/proc/version", "utf8"); } catch { text = ""; }
  }
  return /microsoft|wsl/i.test(text ?? "");
}

export function createDiscoveryContext(
  partial: Partial<DiscoveryContext> = {},
): DiscoveryContext {
  const env = (partial.env ?? process.env) as Record<string, string | undefined>;
  const platform = partial.platform ?? process.platform;
  return {
    platform,
    env,
    homedir: partial.homedir ?? env.HOME ?? homedir(),
    isWsl: partial.isWsl ?? (platform === "linux" ? detectWsl(env) : false),
    wslUsersRoot: partial.wslUsersRoot ?? "/mnt/c/Users",
    ...(partial.extraDirs ? { extraDirs: partial.extraDirs } : {}),
    ...(partial.projectDirs ? { projectDirs: partial.projectDirs } : {}),
  };
}

export function platformJoin(ctx: DiscoveryContext, ...parts: string[]): string {
  const clean = parts.filter((p) => p !== "" && p !== undefined);
  if (ctx.platform === "win32") return path.win32.join(...clean);
  return path.posix.join(...clean);
}

export const joinFor = (platform: NodeJS.Platform) => (...parts: string[]) =>
  platform === "win32" ? path.win32.join(...parts.filter(Boolean)) : path.posix.join(...parts.filter(Boolean));

export function homeDir(ctx: DiscoveryContext): string { return ctx.homedir; }

export function xdgDataHome(ctx: DiscoveryContext): string {
  return ctx.env.XDG_DATA_HOME?.trim() || platformJoin(ctx, ctx.homedir, ".local", "share");
}
export function xdgConfigHome(ctx: DiscoveryContext): string {
  return ctx.env.XDG_CONFIG_HOME?.trim() || platformJoin(ctx, ctx.homedir, ".config");
}
export function xdgCacheHome(ctx: DiscoveryContext): string {
  return ctx.env.XDG_CACHE_HOME?.trim() || platformJoin(ctx, ctx.homedir, ".cache");
}

export function appDataDir(ctx: DiscoveryContext): string {
  return ctx.env.APPDATA?.trim() || platformJoin(ctx, ctx.homedir, "AppData", "Roaming");
}
export function localAppDataDir(ctx: DiscoveryContext): string {
  return ctx.env.LOCALAPPDATA?.trim() || platformJoin(ctx, ctx.homedir, "AppData", "Local");
}
export function userProfileDir(ctx: DiscoveryContext): string {
  return ctx.env.USERPROFILE?.trim() || ctx.homedir;
}

/** macOS Application Support root. */
export function macAppSupport(ctx: DiscoveryContext): string {
  return platformJoin(ctx, ctx.homedir, "Library", "Application Support");
}
export function macCaches(ctx: DiscoveryContext): string {
  return platformJoin(ctx, ctx.homedir, "Library", "Caches");
}

export const SYSTEM_WSL_USERS = new Set([
  "all users", "default", "default user", "public",
]);

export function listWslUsers(ctx: DiscoveryContext): string[] {
  try {
    const entries = readdirSync(ctx.wslUsersRoot, { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory() && !SYSTEM_WSL_USERS.has(e.name.toLowerCase()) && e.name !== "desktop.ini")
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
  } catch { return []; }
}

/** WSL -> Windows user dirs for a relative suffix (posix segments). */
export function wslUserDirs(
  ctx: DiscoveryContext,
  suffixParts: string[],
  opts: { onlyExisting?: boolean } = {},
): string[] {
  const dirs = listWslUsers(ctx).map((u) => path.posix.join(ctx.wslUsersRoot, u, ...suffixParts));
  return opts.onlyExisting ? dirs.filter((d) => existsSync(d)) : dirs;
}

export function windowsAppDataFromWsl(ctx: DiscoveryContext, kind: "Roaming" | "Local"): string[] {
  return wslUserDirs(ctx, ["AppData", kind], { onlyExisting: false });
}

/**
 * Canonical source identity key: normalizes separators, resolves realpath
 * when accessible, and unifies /mnt/<drive>/... with <DRIVE>:\... and
 * case-insensitive Windows paths to `win:<drive>:/...`.
 */
export function canonicalPathKey(input: string): string {
  let p = input.replace(/\\/g, "/");
  try {
    const real = realpathSync(input);
    if (real) p = real.replace(/\\/g, "/");
  } catch { /* keep lexical */ }
  const mnt = /^\/mnt\/([a-zA-Z])\/(.*)$/.exec(p);
  if (mnt) return `win:${mnt[1]!.toLowerCase()}:/${mnt[2]!.replace(/\/{2,}/g, "/")}`.toLowerCase();
  const win = /^([a-zA-Z]):\/(.*)$/.exec(p);
  if (win) return `win:${win[1]!.toLowerCase()}:/${win[2]!.replace(/\/{2,}/g, "/")}`.toLowerCase();
  // collapse . .. lexically for unix paths
  const parts: string[] = [];
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") { if (parts.length === 0 && p.startsWith("/")) parts.push(""); continue; }
    if (seg === "..") { if (parts.length > 1) parts.pop(); continue; }
    parts.push(seg);
  }
  return parts.join("/") || "/";
}

export function canonicalizePath(p: string): string {
  try { return realpathSync(p).replace(/\\/g, "/"); } catch { return p.replace(/\\/g, "/"); }
}

export function isExisting(p: string): boolean { try { return existsSync(p); } catch { return false; } }
export function isExistingDir(p: string): boolean { try { return statSync(p).isDirectory(); } catch { return false; } }
export function isExistingFile(p: string): boolean { try { return statSync(p).isFile(); } catch { return false; } }

/** OpenCode all-9 candidate data directories (not db files). */
export function opencodeDataDirs(ctx: DiscoveryContext): string[] {
  const dirs: string[] = [];
  const push = (d?: string) => { if (d && !dirs.includes(d)) dirs.push(d); };
  const envDb = ctx.env.OPENCODE_DB?.trim();
  if (envDb) push(envDb);
  for (const key of ["TOKENLENS_DIR", "OPENCODE_DATA"] as const) {
    const v = ctx.env[key]?.trim();
    if (v) { push(v); push(platformJoin(ctx, v, "opencode")); }
  }
  if (ctx.platform === "linux") {
    push(platformJoin(ctx, xdgDataHome(ctx), "opencode"));
    push(platformJoin(ctx, ctx.homedir, ".local", "share", "opencode"));
  } else if (ctx.platform === "darwin") {
    push(platformJoin(ctx, macAppSupport(ctx), "opencode"));
    push(platformJoin(ctx, ctx.homedir, ".local", "share", "opencode"));
    push(platformJoin(ctx, xdgDataHome(ctx), "opencode"));
  } else if (ctx.platform === "win32") {
    push(platformJoin(ctx, appDataDir(ctx), "opencode"));
    push(platformJoin(ctx, localAppDataDir(ctx), "opencode"));
    push(platformJoin(ctx, userProfileDir(ctx), ".local", "share", "opencode"));
  }
  if (ctx.isWsl) {
    for (const suffix of [
      ["AppData", "Local", "opencode"],
      [".local", "share", "opencode"],
      ["AppData", "Roaming", "opencode"],
    ] as string[][]) {
      for (const d of wslUserDirs(ctx, suffix)) push(d);
    }
    // also native linux dirs when running under WSL
    push(platformJoin(ctx, xdgDataHome(ctx), "opencode"));
  }
  for (const d of ctx.extraDirs ?? []) push(d);
  return dirs;
}

export function tokenLensIndexDbPath(ctx: DiscoveryContext): string {
  const override = ctx.env.TOKENLENS_INDEX_DB?.trim();
  if (override) return override;
  if (ctx.platform === "darwin") return platformJoin(ctx, macCaches(ctx), "tokenlens", "index.db");
  if (ctx.platform === "win32") return platformJoin(ctx, localAppDataDir(ctx), "tokenlens", "index.db");
  return platformJoin(ctx, xdgCacheHome(ctx), "tokenlens", "index.db");
}
