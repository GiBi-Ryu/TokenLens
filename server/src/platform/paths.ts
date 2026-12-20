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
  const envWslSignals = Boolean(env.WSL_DISTRO_NAME?.trim() || env.WSL_INTEROP?.trim());
  const autoWsl = partial.isWsl ?? (platform === "linux"
    ? (envWslSignals
      // Explicit synthetic/test homes should stay isolated unless WSL is
      // requested via env or isWsl; the real app calls with no partial home
      // and still gets /proc/version autodetection.
      || (partial.homedir === undefined && partial.wslUsersRoot === undefined && detectWsl(env)))
    : false);
  return {
    platform,
    env,
    homedir: partial.homedir ?? env.HOME ?? homedir(),
    isWsl: autoWsl,
    wslUsersRoot: partial.wslUsersRoot ?? DEFAULT_WSL_USERS_ROOT,
    ...(partial.extraDirs ? { extraDirs: partial.extraDirs } : {}),
    ...(partial.projectDirs ? { projectDirs: partial.projectDirs } : {}),
  };
}

export const DEFAULT_WSL_USERS_ROOT = "/mnt/c/Users";

function isWindowsStylePath(value: string | undefined): boolean {
  if (!value) return false;
  return /^[A-Za-z]:[\\/]/.test(value) || /^\\\\/.test(value) || value.includes("\\");
}

function joinForPlatform(platform: NodeJS.Platform, clean: string[]): string {
  if (clean.length === 0) return "";
  const first = clean[0];
  if (platform === "win32") {
    // Keep absolute POSIX roots (e.g. injectable temp dirs in tests or
    // portable env overrides) usable on a POSIX host while still producing
    // native Windows separators for real drive-letter paths.
    if (first?.startsWith("/") && !first.includes("\\")) return path.posix.join(...clean);
    return path.win32.join(...clean);
  }
  // A Windows host temp directory may be passed to a mocked non-Windows
  // context in tests (or a Windows override on a POSIX host). Preserve the
  // separator style of that root instead of mixing `/` and `\`.
  if (isWindowsStylePath(first)) return path.win32.join(...clean);
  return path.posix.join(...clean);
}

export function platformJoin(ctx: DiscoveryContext, ...parts: string[]): string {
  const clean = parts.filter((p) => p !== "" && p !== undefined);
  return joinForPlatform(ctx.platform, clean);
}

export const joinFor = (platform: NodeJS.Platform) => (...parts: string[]) =>
  {
    const clean = parts.filter((p) => p !== "" && p !== undefined);
    return joinForPlatform(platform, clean);
  };

/**
 * Join path segments while preserving the separator style of the base path.
 * Used by adapters that combine env override roots (which may be Windows
 * paths on any host) with relative subpaths.
 */
export function joinLoosePath(dir: string, ...parts: string[]): string {
  const windowsStyle = isWindowsStylePath(dir);
  const base = windowsStyle
    ? dir.replace(/\//g, "\\")
    : dir.replace(/\\/g, "/");
  const clean = [base, ...parts].filter((p) => p !== "");
  return windowsStyle ? path.win32.join(...clean) : path.posix.join(...clean);
}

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

/** Expand a leading `~` / `~/` / `~\` against the context home directory. */
export function expandHomePath(ctx: DiscoveryContext, raw: string): string {
  const value = raw.trim();
  if (!value) return value;
  if (value === "~") return ctx.homedir;
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return platformJoin(ctx, ctx.homedir, value.slice(2));
  }
  return value;
}

export const SYSTEM_WSL_USERS = new Set([
  "all users", "default", "default user", "public",
]);

function wslUsersRoots(ctx: DiscoveryContext): string[] {
  // A caller-supplied test/custom root is authoritative. The default
  // /mnt/c/Users root additionally enumerates other mounted Windows drives
  // (/mnt/d/Users, /mnt/e/Users, ...) when they exist.
  if (ctx.wslUsersRoot !== DEFAULT_WSL_USERS_ROOT) return [ctx.wslUsersRoot];
  const roots = [ctx.wslUsersRoot];
  try {
    for (const entry of readdirSync("/mnt", { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-zA-Z]$/.test(entry.name)) continue;
      if (entry.name.toLowerCase() === "c") continue;
      const candidate = `/mnt/${entry.name.toLowerCase()}/Users`;
      try {
        if (statSync(candidate).isDirectory()) roots.push(candidate);
      } catch { /* drive has no Users directory */ }
    }
  } catch { /* not running with mounted Windows drives */ }
  return roots;
}

export function listWslUsers(ctx: DiscoveryContext): string[] {
  const users = new Map<string, string>();
  for (const root of wslUsersRoots(ctx)) {
    try {
      const entries = readdirSync(root, { withFileTypes: true });
      for (const e of entries) {
        if (!e.isDirectory() || SYSTEM_WSL_USERS.has(e.name.toLowerCase()) || e.name === "desktop.ini") continue;
        const key = e.name.toLowerCase();
        if (!users.has(key)) users.set(key, e.name);
      }
    } catch { /* unreadable/missing users root */ }
  }
  return [...users.values()].sort((a, b) => a.localeCompare(b));
}

/** WSL -> Windows user dirs for a relative suffix (posix segments). */
export function wslUserDirs(
  ctx: DiscoveryContext,
  suffixParts: string[],
  opts: { onlyExisting?: boolean } = {},
): string[] {
  const dirs: string[] = [];
  const roots = wslUsersRoots(ctx);
  for (const root of roots) {
    let users: string[];
    try {
      users = readdirSync(root, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !SYSTEM_WSL_USERS.has(e.name.toLowerCase()) && e.name !== "desktop.ini")
        .map((e) => e.name)
        .sort((a, b) => a.localeCompare(b));
    } catch { continue; }
    for (const user of users) {
      const dir = path.posix.join(root, user, ...suffixParts);
      if (!dirs.includes(dir)) dirs.push(dir);
    }
  }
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
function safeRealpathForCanonical(input: string): string {
  try {
    const real = realpathSync(input);
    if (real) return real.replace(/\\/g, "/");
  } catch { /* fall through to nearest-existing-ancestor resolution */ }
  const normalized = input.replace(/\\/g, "/");
  // macOS /var -> /private/var and WSL mount symlinks are resolved even when
  // the leaf file does not exist yet (one parent realpath only; walking every
  // ancestor is prohibitively slow on cross-filesystem WSL /mnt/c paths).
  if (normalized.startsWith("/")) {
    const lastSlash = normalized.lastIndexOf("/");
    if (lastSlash > 0) {
      const parent = normalized.slice(0, lastSlash) || "/";
      const leaf = normalized.slice(lastSlash + 1);
      try {
        const realParent = realpathSync(parent).replace(/\\/g, "/");
        return leaf ? `${realParent.replace(/\/$/, "")}/${leaf}` : realParent;
      } catch { /* keep lexical */ }
    }
  }
  return normalized;
}

export function canonicalPathKey(input: string): string {
  let p = safeRealpathForCanonical(input);
  const mnt = /^\/mnt\/([a-zA-Z])\/(.*)$/.exec(p);
  if (mnt) return canonicalWindowsPathKey(mnt[1]!, mnt[2]!);
  const win = /^([a-zA-Z]):\/(.*)$/.exec(p.replace(/^\/\/\?\//, ""));
  if (win) return canonicalWindowsPathKey(win[1]!, win[2]!);
  // collapse . .. lexically for unix paths
  const parts: string[] = [];
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") { if (parts.length === 0 && p.startsWith("/")) parts.push(""); continue; }
    if (seg === "..") { if (parts.length > 1) parts.pop(); continue; }
    parts.push(seg);
  }
  const joined = parts.join("/") || "/";
  return joined.length > 1 ? joined.replace(/\/+$/, "") : joined;
}

function canonicalWindowsPathKey(drive: string, rest: string): string {
  const segments: string[] = [];
  for (const seg of rest.replace(/\\/g, "/").split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") { if (segments.length > 0) segments.pop(); continue; }
    segments.push(seg);
  }
  const suffix = segments.join("/").replace(/\/+$/, "");
  return `win:${drive.toLowerCase()}:/${suffix}`.toLowerCase();
}

/**
 * Translate an absolute Windows path read from a project config file into a
 * path usable by the current context (WSL -> /mnt/<drive>/...). Already-local
 * paths are returned unchanged.
 */
export function localizeConfigPath(ctx: DiscoveryContext, rawPath: string): string {
  const value = expandHomePath(ctx, rawPath.trim());
  if (!value) return value;
  if (ctx.platform !== "win32" && ctx.isWsl) {
    const win = /^([A-Za-z]):[\\/](.*)$/.exec(value);
    if (win) {
      return `/mnt/${win[1]!.toLowerCase()}/${win[2]!.replace(/\\/g, "/")}`;
    }
  }
  return value;
}

/**
 * Split a PATH / directory-list value without breaking Windows drive letters.
 * Windows lists use `;`; POSIX lists use `:` unless the value clearly contains
 * Windows-style `;` separators. `C:\foo;D:\bar` therefore stays intact.
 */
export function splitPathList(
  raw: string | undefined,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const value = raw?.trim();
  if (!value) return [];
  void platform;
  // Semicolon lists are always Windows-style (including WSL fallback PATHs).
  if (value.includes(";")) return value.split(";").map((v) => v.trim()).filter(Boolean);
  // Colon lists: split on `:` except a drive-letter prefix such as `C:\` or
  // `C:/` at the start of a segment. This keeps a single Windows drive path
  // intact on every host while still splitting mocked POSIX lists.
  const out: string[] = [];
  let current = "";
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!;
    if (ch !== ":") { current += ch; continue; }
    const next = value[i + 1] ?? "";
    if (/^[A-Za-z]$/.test(current) && (next === "\\" || next === "/")) {
      current += ch;
      continue;
    }
    if (current.trim()) out.push(current.trim());
    current = "";
  }
  if (current.trim()) out.push(current.trim());
  return out;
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
  const envSqlite = ctx.env.OPENCODE_SQLITE_DB?.trim();
  if (envSqlite) {
    const expanded = expandHomePath(ctx, envSqlite);
    if (/\.db$/i.test(expanded)) {
      push(expanded);
    } else {
      push(expanded);
      push(platformJoin(ctx, expanded, "opencode.db"));
    }
  }
  const storageRoot = ctx.env.OPENCODE_STORAGE_ROOT?.trim();
  if (storageRoot) {
    const expanded = expandHomePath(ctx, storageRoot);
    push(expanded);
    if (/[/\\]storage[/\\]?$/i.test(expanded)) push(expanded.replace(/[/\\]storage[/\\]?$/i, ""));
    else push(platformJoin(ctx, expanded, "storage"));
  }
  const envDb = ctx.env.OPENCODE_DB?.trim();
  if (envDb) push(expandHomePath(ctx, envDb));
  for (const key of ["TOKENLENS_DIR", "OPENCODE_DATA"] as const) {
    const v = ctx.env[key]?.trim();
    if (v) {
      const expanded = expandHomePath(ctx, v);
      push(expanded); push(platformJoin(ctx, expanded, "opencode"));
    }
  }
  if (ctx.platform === "linux") {
    push(platformJoin(ctx, xdgDataHome(ctx), "opencode"));
    push(platformJoin(ctx, ctx.homedir, ".local", "share", "opencode"));
    push(platformJoin(ctx, xdgConfigHome(ctx), "opencode"));
    push(platformJoin(ctx, xdgConfigHome(ctx), "ai.opencode.desktop"));
    push(platformJoin(ctx, ctx.homedir, ".local", "share", "opencode-console"));
  } else if (ctx.platform === "darwin") {
    push(platformJoin(ctx, macAppSupport(ctx), "opencode"));
    push(platformJoin(ctx, macAppSupport(ctx), "ai.opencode.desktop"));
    push(platformJoin(ctx, ctx.homedir, ".local", "share", "opencode"));
    push(platformJoin(ctx, xdgDataHome(ctx), "opencode"));
  } else if (ctx.platform === "win32") {
    push(platformJoin(ctx, appDataDir(ctx), "opencode"));
    push(platformJoin(ctx, appDataDir(ctx), "ai.opencode.desktop"));
    push(platformJoin(ctx, localAppDataDir(ctx), "opencode"));
    push(platformJoin(ctx, localAppDataDir(ctx), "ai.opencode.desktop"));
    push(platformJoin(ctx, userProfileDir(ctx), ".local", "share", "opencode"));
    push(platformJoin(ctx, userProfileDir(ctx), ".config", "opencode"));
  }
  if (ctx.env.XDG_DATA_HOME?.trim()) push(platformJoin(ctx, xdgDataHome(ctx), "opencode"));
  if (ctx.isWsl) {
    for (const suffix of [
      ["AppData", "Local", "opencode"],
      ["AppData", "Local", "ai.opencode.desktop"],
      [".local", "share", "opencode"],
      ["AppData", "Roaming", "opencode"],
      ["AppData", "Roaming", "ai.opencode.desktop"],
    ] as string[][]) {
      for (const d of wslUserDirs(ctx, suffix)) push(d);
    }
    // also native linux dirs when running under WSL
    push(platformJoin(ctx, xdgDataHome(ctx), "opencode"));
  }
  for (const d of ctx.extraDirs ?? []) push(d);
  return dirs;
}

/**
 * Flatpak app config directories for a relative app path, e.g.
 * `~/.var/app/<app-id>/config/<relativeParts>`.
 */
export function linuxFlatpakConfigDirs(ctx: DiscoveryContext, relativeParts: string[]): string[] {
  if (ctx.platform !== "linux" && !ctx.isWsl) return [];
  const out: string[] = [];
  const base = platformJoin(ctx, ctx.homedir, ".var", "app");
  try {
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      out.push(platformJoin(ctx, base, entry.name, "config", ...relativeParts));
    }
  } catch { /* no Flatpak installs */ }
  return out;
}

export function tokenLensIndexDbPath(ctx: DiscoveryContext): string {
  const override = ctx.env.TOKENLENS_INDEX_DB?.trim();
  if (override) return override;
  if (ctx.platform === "darwin") return platformJoin(ctx, macCaches(ctx), "tokenlens", "index.db");
  if (ctx.platform === "win32") return platformJoin(ctx, localAppDataDir(ctx), "tokenlens", "index.db");
  return platformJoin(ctx, xdgCacheHome(ctx), "tokenlens", "index.db");
}
