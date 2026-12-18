import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createDiscoveryContext } from "./paths.ts";
import { ideGlobalStorageRoots, ideConfigRoots, jetbrainsStorageRoots } from "./ide-storage.ts";

describe("ide storage discovery", () => {
  it("linux: VS Code, Insiders, VSCodium, Cursor, Windsurf + servers", () => {
    const ctx = createDiscoveryContext({ platform: "linux", homedir: "/home/t", env: {}, isWsl: false });
    const roots = ideGlobalStorageRoots(ctx).map((r) => r.root);
    expect(roots.some((r) => r.endsWith("Code/User/globalStorage"))).toBe(true);
    expect(roots.some((r) => r.includes("Code - Insiders"))).toBe(true);
    expect(roots.some((r) => r.endsWith("VSCodium/User/globalStorage"))).toBe(true);
    expect(roots.some((r) => r.endsWith("Cursor/User/globalStorage"))).toBe(true);
    expect(roots.some((r) => r.endsWith("Windsurf/User/globalStorage"))).toBe(true);
    expect(roots.some((r) => r.includes(".vscode-server/data/User/globalStorage"))).toBe(true);
  });
  it("macos: Application Support roots", () => {
    const ctx = createDiscoveryContext({ platform: "darwin", homedir: "/Users/t", env: {}, isWsl: false });
    const roots = ideGlobalStorageRoots(ctx).map((r) => r.root);
    expect(roots.some((r) => r.includes("Library/Application Support/Code/User/globalStorage"))).toBe(true);
    expect(jetbrainsStorageRoots(ctx).some((r) => r.includes("Library/Application Support/JetBrains"))).toBe(true);
  });
  it("win32: AppData Roaming roots + JetBrains both", () => {
    const ctx = createDiscoveryContext({ platform: "win32", homedir: "C:\\Users\\T", env: { APPDATA: "C:\\Users\\T\\AppData\\Roaming", LOCALAPPDATA: "C:\\Users\\T\\AppData\\Local" }, isWsl: false });
    const roots = ideGlobalStorageRoots(ctx).map((r) => r.root.replace(/\\/g, "/"));
    expect(roots.some((r) => r.endsWith("Code/User/globalStorage"))).toBe(true);
    expect(jetbrainsStorageRoots(ctx).length).toBeGreaterThanOrEqual(2);
  });
  it("wsl: includes windows-side + vscode-server", () => {
    const usersRoot = mkdtempSync(join(tmpdir(), "tokenlens-ide-wsl-users-"));
    try {
      mkdirSync(join(usersRoot, "LENOVO"));
      const ctx = createDiscoveryContext({ platform: "linux", homedir: "/home/t", env: { WSL_DISTRO_NAME: "Ubuntu" }, isWsl: true, wslUsersRoot: usersRoot });
      const roots = ideConfigRoots(ctx).map((r) => r.root.replace(/\\/g, "/"));
      expect(roots.some((r) => r.startsWith(usersRoot.replace(/\\/g, "/")))).toBe(true);
      expect(ideGlobalStorageRoots(ctx).some((r) => r.root.includes(".vscode-server"))).toBe(true);
    } finally {
      rmSync(usersRoot, { recursive: true, force: true });
    }
  });
});
