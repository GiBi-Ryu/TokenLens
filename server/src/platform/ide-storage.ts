import { existsSync, readdirSync } from "node:fs";
import { xdgConfigHome, macAppSupport, appDataDir, localAppDataDir, platformJoin, userProfileDir, wslUserDirs, type DiscoveryContext } from "./paths.ts";

export type IdeHostId =
  | "code"
  | "code-insiders"
  | "vscodium"
  | "cursor"
  | "windsurf"
  | "trae"
  | "kiro"
  | "vscode-server"
  | "vscode-server-insiders"
  | "cursor-server"
  | "windsurf-server"
  | "trae-server";

export interface IdeHostDef {
  id: IdeHostId;
  label: string;
  /** Folder segment under the OS app-config root. */
  folder: string;
}

export const IDE_HOSTS: IdeHostDef[] = [
  { id: "code", label: "VS Code", folder: "Code" },
  { id: "code-insiders", label: "VS Code Insiders", folder: "Code - Insiders" },
  { id: "vscodium", label: "VSCodium", folder: "VSCodium" },
  { id: "cursor", label: "Cursor", folder: "Cursor" },
  { id: "windsurf", label: "Windsurf", folder: "Windsurf" },
  { id: "trae", label: "Trae", folder: "Trae" },
  { id: "kiro", label: "Kiro", folder: "Kiro" },
  { id: "vscode-server", label: "VS Code Server", folder: ".vscode-server" },
  { id: "vscode-server-insiders", label: "VS Code Server Insiders", folder: ".vscode-server-insiders" },
  { id: "cursor-server", label: "Cursor Server", folder: ".cursor-server" },
  { id: "windsurf-server", label: "Windsurf Server", folder: ".windsurf-server" },
  { id: "trae-server", label: "Trae Server", folder: ".trae-server" },
];

function isServerHost(host: IdeHostDef): boolean {
  return host.id.endsWith("-server") || host.id.endsWith("-server-insiders");
}

const FLATPAK_APP_IDS: Record<string, string[]> = {
  code: ["com.visualstudio.code"],
  vscodium: ["com.vscodium.codium"],
  cursor: ["com.cursor.Cursor"],
  windsurf: ["com.exafunction.windsurf"],
  trae: ["com.trae.Trae"],
  kiro: ["com.kiro.Kiro"],
};

const SNAP_APP_NAMES: Record<string, string[]> = {
  code: ["code"],
  "code-insiders": ["code-insiders"],
  vscodium: ["codium"],
  cursor: ["cursor"],
  windsurf: ["windsurf"],
  trae: ["trae"],
  kiro: ["kiro"],
};

/** Extension install directories per host, relative to the home or app root. */
const EXTENSION_HOME_DIRS: Record<IdeHostId, string[]> = {
  code: [".vscode/extensions"],
  "code-insiders": [".vscode-insiders/extensions"],
  vscodium: [".vscodium/extensions"],
  cursor: [".cursor/extensions"],
  windsurf: [".windsurf/extensions"],
  trae: [".trae/extensions"],
  kiro: [".kiro/extensions"],
  "vscode-server": [".vscode-server/extensions"],
  "vscode-server-insiders": [".vscode-server-insiders/extensions"],
  "cursor-server": [".cursor-server/extensions"],
  "windsurf-server": [".windsurf-server/extensions"],
  "trae-server": [".trae-server/extensions"],
};

const FLATPAK_EXTENSION_DIRS: Record<string, string[]> = {
  code: ["~/.var/app/com.visualstudio.code/data/vscode/extensions"],
  vscodium: ["~/.var/app/com.vscodium.codium/data/codium/extensions"],
  cursor: ["~/.var/app/com.cursor.Cursor/data/cursor/extensions"],
  windsurf: ["~/.var/app/com.exafunction.windsurf/data/windsurf/extensions"],
  trae: ["~/.var/app/com.trae.Trae/data/trae/extensions"],
  kiro: ["~/.var/app/com.kiro.Kiro/data/kiro/extensions"],
};

const SNAP_EXTENSION_DIRS: Record<string, string[]> = {
  code: ["~/snap/code/common/.vscode/extensions", "~/snap/code/current/.vscode/extensions"],
  "code-insiders": ["~/snap/code-insiders/common/.vscode-insiders/extensions", "~/snap/code-insiders/current/.vscode-insiders/extensions"],
  vscodium: ["~/snap/codium/common/.vscodium/extensions", "~/snap/codium/current/.vscodium/extensions"],
  cursor: ["~/snap/cursor/common/.cursor/extensions", "~/snap/cursor/current/.cursor/extensions"],
  windsurf: ["~/snap/windsurf/common/.windsurf/extensions", "~/snap/windsurf/current/.windsurf/extensions"],
  trae: ["~/snap/trae/common/.trae/extensions", "~/snap/trae/current/.trae/extensions"],
  kiro: ["~/snap/kiro/common/.kiro/extensions", "~/snap/kiro/current/.kiro/extensions"],
};

function linuxSandboxedConfigRoots(ctx: DiscoveryContext, host: IdeHostDef): string[] {
  if (ctx.platform !== "linux" && !ctx.isWsl) return [];
  const out: string[] = [];
  const push = (p: string) => { if (p && !out.includes(p)) out.push(p); };
  const flatpakBase = platformJoin(ctx, ctx.homedir, ".var", "app");
  const knownFlatpak = FLATPAK_APP_IDS[host.id] ?? [];
  for (const appId of knownFlatpak) {
    const p = platformJoin(ctx, flatpakBase, appId, "config", host.folder);
    // Include known app ids even before they exist (candidate lists are
    // filtered by adapters); custom app ids are discovered via readdir below.
    push(p);
  }
  try {
    for (const entry of readdirSync(flatpakBase, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (knownFlatpak.some((id) => id.toLowerCase() === entry.name.toLowerCase())) continue;
      // Only add custom app ids that plausibly belong to this IDE family.
      if (!/code|codium|cursor|windsurf|trae|kiro/i.test(entry.name)) continue;
      const p = platformJoin(ctx, flatpakBase, entry.name, "config", host.folder);
      if (existsSync(p)) push(p);
    }
  } catch { /* no flatpak root */ }
  for (const snap of SNAP_APP_NAMES[host.id] ?? []) {
    push(platformJoin(ctx, ctx.homedir, "snap", snap, "common", ".config", host.folder));
    push(platformJoin(ctx, ctx.homedir, "snap", snap, "current", ".config", host.folder));
  }
  return out;
}

/** IDE config roots for a ctx (excluding WSL windows enumeration). */
export function ideConfigRoots(ctx: DiscoveryContext): Array<{ host: IdeHostDef; root: string }> {
  const out: Array<{ host: IdeHostDef; root: string }> = [];
  const push = (host: IdeHostDef, root: string) => {
    if (!out.some((r) => r.host.id === host.id && r.root === root)) out.push({ host, root });
  };
  for (const host of IDE_HOSTS) {
    if (isServerHost(host)) {
      push(host, platformJoin(ctx, ctx.homedir, host.folder));
      continue;
    }
    if (ctx.platform === "darwin") {
      push(host, platformJoin(ctx, macAppSupport(ctx), host.folder));
    } else if (ctx.platform === "win32") {
      push(host, platformJoin(ctx, appDataDir(ctx), host.folder));
    } else {
      // linux / wsl native
      push(host, platformJoin(ctx, xdgConfigHome(ctx), host.folder));
      for (const sandboxed of linuxSandboxedConfigRoots(ctx, host)) push(host, sandboxed);
    }
  }
  if (ctx.isWsl) {
    // Windows-side IDE storage under /mnt/c/Users/* - appended with host defs
    for (const host of IDE_HOSTS) {
      if (isServerHost(host)) {
        for (const dir of wslUserDirs(ctx, [host.folder])) push(host, dir);
        continue;
      }
      for (const dir of wslUserDirs(ctx, ["AppData", "Roaming", host.folder])) {
        push(host, dir);
      }
    }
  }
  return out;
}

export function ideGlobalStorageRoots(ctx: DiscoveryContext, hostId?: IdeHostId): Array<{ host: IdeHostDef; root: string }> {
  return ideConfigRoots(ctx)
    .filter((r) => !hostId || r.host.id === hostId)
    .map((r) => {
      const root = isServerHost(r.host)
        ? platformJoin(ctx, r.root, "data", "User", "globalStorage")
        : platformJoin(ctx, r.root, "User", "globalStorage");
      return { host: r.host, root };
    });
}

export function ideWorkspaceStorageRoots(
  ctx: DiscoveryContext,
  hostIds?: IdeHostId[],
): Array<{ host: IdeHostDef; root: string }> {
  const allowed = hostIds ? new Set<string>(hostIds) : null;
  return ideConfigRoots(ctx)
    .filter((r) => !allowed || allowed.has(r.host.id))
    .map((r) => ({
      host: r.host,
      root: isServerHost(r.host)
        ? platformJoin(ctx, r.root, "data", "User", "workspaceStorage")
        : platformJoin(ctx, r.root, "User", "workspaceStorage"),
    }));
}

/** Visual Studio (not VS Code) user storage roots across OSes. */
export function visualStudioRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const push = (p: string) => { if (p && !out.includes(p)) out.push(p); };
  if (ctx.platform === "win32") {
    push(platformJoin(ctx, localAppDataDir(ctx), "Microsoft", "VisualStudio"));
    push(platformJoin(ctx, appDataDir(ctx), "Microsoft", "VisualStudio"));
  } else if (ctx.platform === "darwin") {
    push(platformJoin(ctx, macAppSupport(ctx), "VisualStudio"));
  } else {
    push(platformJoin(ctx, ctx.homedir, ".local", "share", "Microsoft", "VisualStudio"));
    push(platformJoin(ctx, xdgConfigHome(ctx), "Microsoft", "VisualStudio"));
  }
  if (ctx.isWsl) {
    for (const d of wslUserDirs(ctx, ["AppData", "Local", "Microsoft", "VisualStudio"])) push(d);
    for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "Microsoft", "VisualStudio"])) push(d);
  }
  return out;
}

export function ideExtensionRoot(ctx: DiscoveryContext, extensionId: string, hostId?: IdeHostId): Array<{ host: IdeHostDef; root: string; extensionRoot: string }> {
  return ideGlobalStorageRoots(ctx, hostId).map((r) => ({
    host: r.host,
    root: r.root,
    extensionRoot: platformJoin(ctx, r.root, extensionId),
  }));
}

/** All candidate extension-install directories (VS Code family, servers, Flatpak, Snap, WSL). */
export function ideExtensionInstallDirs(ctx: DiscoveryContext, hostId?: IdeHostId): Array<{ host: IdeHostDef; root: string }> {
  const out: Array<{ host: IdeHostDef; root: string }> = [];
  const push = (host: IdeHostDef, root: string) => {
    if (root && !out.some((r) => r.host.id === host.id && r.root === root)) out.push({ host, root });
  };
  const hosts = hostId ? IDE_HOSTS.filter((h) => h.id === hostId) : IDE_HOSTS;
  for (const host of hosts) {
    for (const rel of EXTENSION_HOME_DIRS[host.id] ?? []) {
      push(host, platformJoin(ctx, ctx.homedir, ...rel.split("/")));
      if (ctx.platform === "win32") {
        push(host, platformJoin(ctx, userProfileDir(ctx), ...rel.split("/")));
      }
    }
    if (ctx.platform === "linux" || ctx.isWsl) {
      for (const rel of FLATPAK_EXTENSION_DIRS[host.id] ?? []) {
        push(host, platformJoin(ctx, ctx.homedir, ...rel.replace(/^~\//, "").split("/")));
      }
      for (const rel of SNAP_EXTENSION_DIRS[host.id] ?? []) {
        push(host, platformJoin(ctx, ctx.homedir, ...rel.replace(/^~\//, "").split("/")));
      }
    }
  }
  if (ctx.isWsl) {
    for (const host of hosts) {
      for (const rel of EXTENSION_HOME_DIRS[host.id] ?? []) {
        for (const dir of wslUserDirs(ctx, rel.split("/"))) push(host, dir);
      }
    }
  }
  return out;
}

/** Find installed extension directories whose folder name is `<extensionId>` or `<extensionId>-<version>`. */
export function ideExtensionInstallRoots(ctx: DiscoveryContext, extensionId: string, hostId?: IdeHostId): string[] {
  const needle = extensionId.toLowerCase();
  const out: string[] = [];
  for (const dir of ideExtensionInstallDirs(ctx, hostId)) {
    let entries;
    try { entries = readdirSync(dir.root, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const lower = entry.name.toLowerCase();
      if (lower !== needle && !lower.startsWith(`${needle}-`)) continue;
      const full = platformJoin(ctx, dir.root, entry.name);
      if (!out.includes(full)) out.push(full);
    }
  }
  return out;
}

export function firstIdeExtensionInstall(ctx: DiscoveryContext, extensionId: string, hostId?: IdeHostId): string | null {
  return ideExtensionInstallRoots(ctx, extensionId, hostId)[0] ?? null;
}

export function jetbrainsStorageRoots(ctx: DiscoveryContext): string[] {
  const roots: string[] = [];
  const push = (d: string) => { if (!roots.includes(d)) roots.push(d); };
  if (ctx.platform === "darwin") {
    push(platformJoin(ctx, macAppSupport(ctx), "JetBrains"));
    push(platformJoin(ctx, ctx.homedir, "Library", "Caches", "JetBrains"));
  } else if (ctx.platform === "win32") {
    push(platformJoin(ctx, appDataDir(ctx), "JetBrains"));
    push(platformJoin(ctx, localAppDataDir(ctx), "JetBrains"));
    push(platformJoin(ctx, ctx.homedir, "AppData", "Roaming", "JetBrains"));
  } else {
    push(platformJoin(ctx, ctx.homedir, ".local", "share", "JetBrains"));
    push(platformJoin(ctx, xdgConfigHome(ctx), "JetBrains"));
    push(platformJoin(ctx, ctx.homedir, ".var", "app", "com.jetbrains.JetBrains-Toolbox", "data", "JetBrains"));
  }
  if (ctx.isWsl) {
    for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "JetBrains"])) push(d);
    for (const d of wslUserDirs(ctx, ["AppData", "Local", "JetBrains"])) push(d);
  }
  return roots;
}
