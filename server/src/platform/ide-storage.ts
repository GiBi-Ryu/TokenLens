import { xdgConfigHome, macAppSupport, appDataDir, platformJoin, wslUserDirs, type DiscoveryContext } from "./paths.ts";

export type IdeHostId = "code" | "code-insiders" | "vscodium" | "cursor" | "windsurf" | "vscode-server" | "vscode-server-insiders";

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
  { id: "vscode-server", label: "VS Code Server", folder: ".vscode-server" },
  { id: "vscode-server-insiders", label: "VS Code Server Insiders", folder: ".vscode-server-insiders" },
];

/** IDE config roots for a ctx (excluding WSL windows enumeration). */
export function ideConfigRoots(ctx: DiscoveryContext): Array<{ host: IdeHostDef; root: string }> {
  const out: Array<{ host: IdeHostDef; root: string }> = [];
  for (const host of IDE_HOSTS) {
    if (host.id === "vscode-server" || host.id === "vscode-server-insiders") {
      out.push({ host, root: platformJoin(ctx, ctx.homedir, host.folder) });
      continue;
    }
    if (ctx.platform === "darwin") {
      out.push({ host, root: platformJoin(ctx, macAppSupport(ctx), host.folder) });
    } else if (ctx.platform === "win32") {
      out.push({ host, root: platformJoin(ctx, appDataDir(ctx), host.folder) });
    } else {
      // linux / wsl native
      out.push({ host, root: platformJoin(ctx, xdgConfigHome(ctx), host.folder) });
    }
  }
  if (ctx.isWsl) {
    // Windows-side IDE storage under /mnt/c/Users/* - appended with host defs
    for (const host of IDE_HOSTS) {
      if (host.id === "vscode-server" || host.id === "vscode-server-insiders") continue;
      for (const dir of wslUserDirs(ctx, ["AppData", "Roaming", host.folder])) {
        out.push({ host, root: dir });
      }
    }
  }
  return out;
}

export function ideGlobalStorageRoots(ctx: DiscoveryContext, hostId?: IdeHostId): Array<{ host: IdeHostDef; root: string }> {
  return ideConfigRoots(ctx)
    .filter((r) => !hostId || r.host.id === hostId)
    .map((r) => {
      const isServer = r.host.id === "vscode-server" || r.host.id === "vscode-server-insiders";
      const root = isServer
        ? platformJoin(ctx, r.root, "data", "User", "globalStorage")
        : platformJoin(ctx, r.root, "User", "globalStorage");
      return { host: r.host, root };
    });
}

export function ideExtensionRoot(ctx: DiscoveryContext, extensionId: string, hostId?: IdeHostId): Array<{ host: IdeHostDef; root: string; extensionRoot: string }> {
  return ideGlobalStorageRoots(ctx, hostId).map((r) => ({
    host: r.host,
    root: r.root,
    extensionRoot: platformJoin(ctx, r.root, extensionId),
  }));
}

export function jetbrainsStorageRoots(ctx: DiscoveryContext): string[] {
  const roots: string[] = [];
  const push = (d: string) => { if (!roots.includes(d)) roots.push(d); };
  if (ctx.platform === "darwin") {
    push(platformJoin(ctx, macAppSupport(ctx), "JetBrains"));
  } else if (ctx.platform === "win32") {
    push(platformJoin(ctx, appDataDir(ctx), "JetBrains"));
    // local appdata handled by caller via localAppDataDir if needed
    const { localAppDataDir } = { localAppDataDir: (c: DiscoveryContext) => c.env.LOCALAPPDATA?.trim() || platformJoin(c, c.homedir, "AppData", "Local") };
    push(platformJoin(ctx, localAppDataDir(ctx), "JetBrains"));
  } else {
    push(platformJoin(ctx, ctx.homedir, ".local", "share", "JetBrains"));
    push(platformJoin(ctx, xdgConfigHome(ctx), "JetBrains"));
  }
  if (ctx.isWsl) {
    for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "JetBrains"])) push(d);
    for (const d of wslUserDirs(ctx, ["AppData", "Local", "JetBrains"])) push(d);
  }
  return roots;
}
