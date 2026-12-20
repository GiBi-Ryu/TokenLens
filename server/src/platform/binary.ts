import { readdirSync, statSync } from "node:fs";
import type { AgentId } from "@tokenlens/shared";
import {
  appDataDir,
  localAppDataDir,
  platformJoin,
  userProfileDir,
  wslUserDirs,
  type DiscoveryContext,
} from "./paths.ts";
import { getAgentInstallProbe } from "./agent-probes.ts";

function isFile(p: string): boolean {
  try { return statSync(p).isFile(); } catch { return false; }
}

function isDir(p: string): boolean {
  try { return statSync(p).isDirectory(); } catch { return false; }
}

function isWindowsLike(ctx: DiscoveryContext, p: string): boolean {
  return ctx.platform === "win32"
    || /^[A-Za-z]:[\\/]/.test(p)
    || /^\\\\/.test(p)
    || /^\/mnt\/[A-Za-z]\//.test(p);
}

function splitPathEnv(value: string | undefined, platform: NodeJS.Platform): string[] {
  const raw = value?.trim();
  if (!raw) return [];
  if (platform === "win32") {
    // Tests sometimes provide POSIX-list PATHs even on a mocked win32 ctx.
    if (!raw.includes(";") && raw.includes(":")) return raw.split(":").filter(Boolean);
    return raw.split(";").filter(Boolean);
  }
  // On POSIX/WSL, a semicolon list (Windows fallback PATH) is also accepted.
  if (!raw.includes(":") && raw.includes(";")) return raw.split(";").filter(Boolean);
  return raw.split(":").filter(Boolean);
}

function pushUnique(out: string[], ...values: Array<string | undefined | null>): void {
  for (const value of values) {
    const v = value?.trim();
    if (!v) continue;
    if (!out.includes(v)) out.push(v);
  }
}

function addPythonScriptDirs(out: string[], localAppData: string, appData: string, userProfile: string): void {
  const roots = [
    `${localAppData}/Programs/Python`,
    `${appData}/Python`,
    `${userProfile}/AppData/Local/Programs/Python`,
    `${userProfile}/AppData/Roaming/Python`,
  ];
  for (const root of roots) {
    try {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        pushUnique(out, `${root.replace(/\\/g, "/")}/${entry.name}/Scripts`);
      }
    } catch { /* missing */ }
  }
  pushUnique(out, `${localAppData}/Python/Scripts`, `${userProfile}/.pyenv/pyenv-win/shims`);
}

function addNodeVersionManagerDirs(
  out: string[],
  opts: {
    appData: string;
    localAppData: string;
    userProfile: string;
    env: Record<string, string | undefined>;
    win: boolean;
  },
): void {
  const { appData, localAppData, userProfile, env, win } = opts;
  // nvm
  if (env.NVM_HOME?.trim()) pushUnique(out, env.NVM_HOME.trim());
  if (env.NVM_SYMLINK?.trim()) pushUnique(out, env.NVM_SYMLINK.trim());
  pushUnique(out, `${appData}/nvm`, `${userProfile}/.nvm`);
  if (!win) {
    try {
      for (const entry of readdirSync(`${userProfile}/.nvm/versions/node`, { withFileTypes: true })) {
        if (entry.isDirectory()) pushUnique(out, `${userProfile}/.nvm/versions/node/${entry.name}/bin`);
      }
    } catch { /* missing */ }
  }
  // fnm
  if (env.FNM_DIR?.trim()) pushUnique(out, env.FNM_DIR.trim());
  pushUnique(
    out,
    `${appData}/fnm`,
    `${localAppData}/fnm`,
    `${userProfile}/.fnm/aliases/default/bin`,
    `${userProfile}/.local/share/fnm/aliases/default/bin`,
    `${userProfile}/Library/Application Support/fnm/aliases/default/bin`,
  );
  // volta
  if (env.VOLTA_HOME?.trim()) pushUnique(out, `${env.VOLTA_HOME.trim()}/bin`, env.VOLTA_HOME.trim());
  pushUnique(
    out,
    `${localAppData}/Volta/bin`,
    `${localAppData}/Volta/tools/image/node`,
    `${userProfile}/.volta/bin`,
  );
  try {
    for (const entry of readdirSync(`${localAppData}/Volta/tools/image/node`, { withFileTypes: true })) {
      if (entry.isDirectory()) pushUnique(out, `${localAppData}/Volta/tools/image/node/${entry.name}/bin`);
    }
  } catch { /* missing */ }
}

function windowsUserBinDirs(
  userHome: string,
  env: Record<string, string | undefined>,
): string[] {
  const appData = env.APPDATA?.trim() || `${userHome}/AppData/Roaming`;
  const localAppData = env.LOCALAPPDATA?.trim() || `${userHome}/AppData/Local`;
  const userProfile = env.USERPROFILE?.trim() || userHome;
  const out: string[] = [];
  pushUnique(
    out,
    `${appData}/npm`,
    `${localAppData}/Programs`,
    `${localAppData}/pnpm`,
    `${localAppData}/Microsoft/WindowsApps`,
    `${userProfile}/.bun/bin`,
    `${userProfile}/.local/bin`,
    `${userProfile}/.cargo/bin`,
    `${userProfile}/.amp/bin`,
    `${userProfile}/.config/manicode`,
    `${userProfile}/.config/freebuff-desktop`,
    `${appData}/manicode`,
    `${localAppData}/manicode`,
    `${appData}/Freebuff`,
    `${localAppData}/Freebuff`,
    `${userProfile}/.kimi-code/bin`,
    `${userProfile}/.kimi/bin`,
    `${userProfile}/.pi/agent/bin`,
    `${userProfile}/scoop/shims`,
    env.ChocolateyInstall?.trim()
      ? `${env.ChocolateyInstall.trim()}/bin`
      : env.ProgramData?.trim()
        ? `${env.ProgramData.trim()}/chocolatey/bin`
        : "C:/ProgramData/chocolatey/bin",
    `${localAppData}/Microsoft/WinGet/Links`,
    `${userProfile}/.volta/bin`,
    `${localAppData}/Volta/bin`,
    `${appData}/nvm`,
    env.NVM_HOME?.trim(),
    env.NVM_SYMLINK?.trim(),
    env.FNM_DIR?.trim(),
    `${appData}/fnm`,
    `${localAppData}/fnm`,
    `${localAppData}/qwen-code/bin`,
    `${localAppData}/qwen-code/qwen-code/bin`,
    `${appData}/Antigravity/bin`,
    `${localAppData}/Programs/Antigravity IDE/bin`,
    `${appData}/Antigravity/bin`,
    `${userProfile}/.gemini/antigravity/bin`,
    `${localAppData}/Programs/Kimi Code/bin`,
    `${localAppData}/Programs/Kimi/bin`,
    `${localAppData}/Programs/Freebuff/bin`,
    `${localAppData}/Programs/Codebuff/bin`,
    `${localAppData}/Programs/Codex/bin`,
    `${localAppData}/Programs/Zed/bin`,
    `${localAppData}/Programs/Crush/bin`,
    `${localAppData}/Programs/Goose/bin`,
    `${localAppData}/Programs/Hermes/bin`,
    `${localAppData}/Programs/OpenClaw/bin`,
  );
  addPythonScriptDirs(out, localAppData, appData, userProfile);
  addNodeVersionManagerDirs(out, { appData, localAppData, userProfile, env, win: true });
  return out;
}

const baseDirCache = new WeakMap<DiscoveryContext, string[]>();
interface DirEntryIndex {
  exact: Set<string>;
  lower: Map<string, string>;
}
interface BinaryCache {
  dirEntries: Map<string, DirEntryIndex | null>;
  results: Map<string, string | null>;
  installs: Map<string, AgentInstallObservation>;
}
const binaryCache = new WeakMap<DiscoveryContext, BinaryCache>();

function getBinaryCache(ctx: DiscoveryContext): BinaryCache {
  let cache = binaryCache.get(ctx);
  if (!cache) {
    cache = { dirEntries: new Map(), results: new Map(), installs: new Map() };
    binaryCache.set(ctx, cache);
  }
  return cache;
}

function readDirIndex(cache: BinaryCache, dir: string): DirEntryIndex | null {
  if (cache.dirEntries.has(dir)) return cache.dirEntries.get(dir) ?? null;
  let index: DirEntryIndex | null = null;
  try {
    const exact = new Set<string>();
    const lower = new Map<string, string>();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() && !entry.isSymbolicLink()) continue;
      exact.add(entry.name);
      lower.set(entry.name.toLowerCase(), entry.name);
    }
    index = { exact, lower };
  } catch {
    index = null;
  }
  cache.dirEntries.set(dir, index);
  return index;
}

/** All search directories for executables on this context, in priority order. */
export function executableSearchDirs(ctx: DiscoveryContext): string[] {
  const cached = baseDirCache.get(ctx);
  if (cached) return cached;
  const out: string[] = [];
  const env = ctx.env;
  pushUnique(out, ...splitPathEnv(env.PATH ?? env.Path, ctx.platform));

  if (ctx.platform === "win32") {
    pushUnique(out, ...windowsUserBinDirs(userProfileDir(ctx), env));
  } else if (ctx.platform === "darwin") {
    pushUnique(
      out,
      "/opt/homebrew/bin",
      "/usr/local/bin",
      platformJoin(ctx, ctx.homedir, ".bun", "bin"),
      platformJoin(ctx, ctx.homedir, "Library", "pnpm"),
      platformJoin(ctx, ctx.homedir, ".amp", "bin"),
      platformJoin(ctx, ctx.homedir, ".local", "bin"),
      platformJoin(ctx, ctx.homedir, ".cargo", "bin"),
      platformJoin(ctx, ctx.homedir, ".config", "manicode"),
      platformJoin(ctx, ctx.homedir, ".kimi-code", "bin"),
    );
  } else {
    const xdgBin = env.XDG_BIN_HOME?.trim();
    if (xdgBin) pushUnique(out, xdgBin);
    pushUnique(
      out,
      "/home/linuxbrew/.linuxbrew/bin",
      "/usr/local/bin",
      "/usr/bin",
      "/snap/bin",
      "/var/lib/flatpak/exports/bin",
      platformJoin(ctx, ctx.homedir, ".bun", "bin"),
      platformJoin(ctx, ctx.homedir, ".local", "bin"),
      platformJoin(ctx, ctx.homedir, ".cargo", "bin"),
      platformJoin(ctx, ctx.homedir, ".amp", "bin"),
      platformJoin(ctx, ctx.homedir, ".config", "manicode"),
      platformJoin(ctx, ctx.homedir, ".config", "freebuff-desktop"),
      platformJoin(ctx, ctx.homedir, ".kimi-code", "bin"),
      platformJoin(ctx, ctx.homedir, ".kimi", "bin"),
      platformJoin(ctx, ctx.homedir, ".local", "share", "pnpm"),
      platformJoin(ctx, ctx.homedir, ".local", "share", "flatpak", "exports", "bin"),
      platformJoin(ctx, ctx.homedir, "snap", "bin"),
      platformJoin(ctx, ctx.homedir, ".linuxbrew", "bin"),
    );
  }

  if (ctx.isWsl) {
    // GUI/detached WSL launches can inherit a stripped Linux PATH. Include the
    // Windows-side shim directories explicitly.
    pushUnique(out, "/mnt/c/ProgramData/chocolatey/bin");
    pushUnique(out, "/mnt/c/Program Files/nodejs");
    for (const userHome of wslUserDirs(ctx, [])) {
      pushUnique(out, ...windowsUserBinDirs(userHome, {}));
    }
  }

  baseDirCache.set(ctx, out);
  return out;
}

function executableExtensions(ctx: DiscoveryContext): string[] {
  const defaults = [".exe", ".cmd", ".bat", ".com", ".ps1"];
  const raw = ctx.platform === "win32" ? ctx.env.PATHEXT : undefined;
  const exts: string[] = [];
  for (const ext of [...(raw ? raw.split(";") : []), ...defaults]) {
    const clean = ext.trim().toLowerCase();
    if (!clean.startsWith(".") || exts.includes(clean)) continue;
    exts.push(clean);
  }
  return exts;
}

function findInDirectory(
  cache: BinaryCache,
  ctx: DiscoveryContext,
  dir: string,
  basenames: string[],
  windowsShims: boolean,
): string | null {
  const trimmed = dir.replace(/[\\/]+$/, "");
  if (!trimmed) return null;
  const index = readDirIndex(cache, dir);
  if (!index) return null;
  const exts = windowsShims ? executableExtensions(ctx) : [];
  const variants: string[] = [];
  for (const name of basenames) {
    variants.push(name);
    for (const ext of exts) variants.push(`${name}${ext}`);
  }
  for (const variant of variants) {
    const matched = index.exact.has(variant)
      ? variant
      : windowsShims
        ? index.lower.get(variant.toLowerCase())
        : undefined;
    if (!matched) continue;
    const sep = trimmed.includes("\\") ? "\\" : "/";
    const candidate = `${trimmed}${sep}${matched}`;
    if (isFile(candidate)) return candidate;
  }
  return null;
}

export interface FindExecutableOptions {
  extraDirs?: string[];
  /** Explicit env override values checked before PATH (files only). */
  explicitPaths?: Array<string | undefined>;
}

/** Locate a CLI executable/shim without spawning a shell or package manager. */
export function findExecutable(
  ctx: DiscoveryContext,
  names: string[],
  options: FindExecutableOptions = {},
): string | null {
  const cleanNames = names.map((n) => n.trim()).filter(Boolean);
  if (!cleanNames.length && !options.explicitPaths?.length) return null;
  const cache = getBinaryCache(ctx);
  const resultKey = `${cleanNames.join("|")}\u0000${(options.extraDirs ?? []).join("|")}\u0000${(options.explicitPaths ?? []).join("|")}`;
  if (cache.results.has(resultKey)) return cache.results.get(resultKey) ?? null;
  for (const name of cleanNames) {
    if (/[\\/]/.test(name) && isFile(name)) {
      cache.results.set(resultKey, name);
      return name;
    }
  }
  for (const candidate of options.explicitPaths ?? []) {
    const p = candidate?.trim();
    if (p && isFile(p)) {
      cache.results.set(resultKey, p);
      return p;
    }
  }
  const dirs: string[] = [];
  pushUnique(dirs, ...(options.extraDirs ?? []), ...executableSearchDirs(ctx));
  for (const dir of dirs) {
    const windowsShims = ctx.platform === "win32" || ctx.isWsl || isWindowsLike(ctx, dir);
    const result = findInDirectory(cache, ctx, dir, cleanNames, windowsShims);
    if (result) {
      cache.results.set(resultKey, result);
      return result;
    }
  }
  cache.results.set(resultKey, null);
  return null;
}

/** Locate a desktop app install (Windows Programs/LOCALAPPDATA, macOS .app). */
export function findDesktopAppInstall(ctx: DiscoveryContext, names: string[]): string | null {
  const clean = names.map((n) => n.trim()).filter(Boolean);
  if (!clean.length) return null;
  const candidates: string[] = [];
  if (ctx.platform === "darwin") {
    for (const name of clean) {
      pushUnique(candidates, `/Applications/${name}.app`, platformJoin(ctx, ctx.homedir, "Applications", `${name}.app`));
    }
  } else if (ctx.platform === "win32") {
    const local = localAppDataDir(ctx);
    const roaming = appDataDir(ctx);
    const profile = userProfileDir(ctx);
    const programFiles = ctx.env.ProgramFiles?.trim() || "C:\\Program Files";
    const programFilesX86 = ctx.env["ProgramFiles(x86)"]?.trim() || "C:\\Program Files (x86)";
    for (const name of clean) {
      const variants = [...new Set([name, name.toLowerCase()])];
      pushUnique(
        candidates,
        ...variants.flatMap((variant) => [
          platformJoin(ctx, local, "Programs", variant),
          platformJoin(ctx, local, "Programs", variant, "bin"),
          platformJoin(ctx, local, variant),
          platformJoin(ctx, roaming, variant),
          platformJoin(ctx, profile, "AppData", "Local", "Programs", variant),
          platformJoin(ctx, programFiles, variant),
          platformJoin(ctx, programFilesX86, variant),
        ]),
      );
    }
  }
  if (ctx.isWsl) {
    for (const userHome of wslUserDirs(ctx, [])) {
      for (const name of clean) {
        for (const variant of [...new Set([name, name.toLowerCase()])]) {
          pushUnique(
            candidates,
            `${userHome}/AppData/Local/Programs/${variant}`,
            `${userHome}/AppData/Local/${variant}`,
            `${userHome}/AppData/Roaming/${variant}`,
          );
        }
      }
    }
  }
  for (const candidate of candidates) {
    if (isDir(candidate) || isFile(candidate)) return candidate;
  }
  // Electron apps sometimes use a packaging folder name that contains the
  // product name (for example `@codebufffreebuff-desktop`). Check common app
  // roots for a case-insensitive substring match as a final fallback.
  const roots: string[] = [];
  if (ctx.platform === "darwin") {
    roots.push("/Applications", platformJoin(ctx, ctx.homedir, "Applications"));
  } else if (ctx.platform === "win32") {
    const local = localAppDataDir(ctx);
    const roaming = appDataDir(ctx);
    const programFiles = ctx.env.ProgramFiles?.trim() || "C:\\Program Files";
    const programFilesX86 = ctx.env["ProgramFiles(x86)"]?.trim() || "C:\\Program Files (x86)";
    roots.push(
      platformJoin(ctx, local, "Programs"),
      programFiles,
      programFilesX86,
    );
    void roaming;
  }
  if (ctx.isWsl) {
    for (const userHome of wslUserDirs(ctx, [])) {
      roots.push(`${userHome}/AppData/Local/Programs`);
    }
  }
  const needles = clean.map((n) => n.toLowerCase()).filter((n) => n.length >= 4);
  for (const root of roots) {
    let entries: string[];
    try {
      entries = readdirSync(root).sort();
    } catch {
      continue;
    }
    for (const entry of entries) {
      const lower = entry.toLowerCase();
      if (!needles.some((needle) => lower.includes(needle))) continue;
      const candidate = root.includes("\\") ? `${root.replace(/\\+$/, "")}\\${entry}` : `${root.replace(/\/+$/, "")}/${entry}`;
      if (isDir(candidate) || isFile(candidate)) return candidate;
    }
  }
  return null;
}

export interface AgentInstallObservation {
  installed: boolean;
  executable: string | null;
  desktopApp: string | null;
}

/** Binary/desktop-install check for one AgentId (no data-directory scanning). */
export function probeAgentInstallation(ctx: DiscoveryContext, agentId: AgentId): AgentInstallObservation {
  const cache = getBinaryCache(ctx);
  const cached = cache.installs.get(agentId);
  if (cached) return cached;
  const probe = getAgentInstallProbe(agentId);
  if (probe.cloudOnly) {
    const result = { installed: false, executable: null, desktopApp: null };
    cache.installs.set(agentId, result);
    return result;
  }
  const extraDirs = probe.extraBinDirs?.(ctx) ?? [];
  const executable = probe.binaries.length
    ? findExecutable(ctx, probe.binaries, { extraDirs })
    : null;
  const desktopApp = probe.desktopApps?.length
    ? findDesktopAppInstall(ctx, probe.desktopApps)
    : null;
  const result = {
    installed: Boolean(executable || desktopApp),
    executable,
    desktopApp,
  };
  cache.installs.set(agentId, result);
  return result;
}

/** Filter a candidate list down to paths that currently exist. */
export function anyExistingPath(paths: string[]): string[] {
  return paths.filter((p) => isDir(p) || isFile(p));
}
