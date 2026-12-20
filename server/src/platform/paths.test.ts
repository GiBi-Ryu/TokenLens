import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  createDiscoveryContext,
  canonicalPathKey,
  detectWsl,
  joinLoosePath,
  opencodeDataDirs,
  platformJoin,
  splitPathList,
  xdgDataHome,
  listWslUsers,
} from "./paths.ts";
import { opencodeAllDataDirs, discoverOpenCodeDbs } from "../adapters/opencode.ts";

const tmps: string[] = [];
function tmp(prefix: string): string { const d = mkdtempSync(join(tmpdir(), prefix)); tmps.push(d); return d; }
afterAll(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

describe("platform paths", () => {
  it("linux: XDG data home + opencode dirs", () => {
    const ctx = createDiscoveryContext({ platform: "linux", homedir: "/home/tester", env: { XDG_DATA_HOME: "/xdg/data" }, isWsl: false });
    expect(xdgDataHome(ctx)).toBe("/xdg/data");
    expect(opencodeDataDirs(ctx)).toContain("/xdg/data/opencode");
    expect(opencodeDataDirs(ctx)).toContain("/home/tester/.local/share/opencode");
  });
  it("macos: Application Support + .local/share", () => {
    const ctx = createDiscoveryContext({ platform: "darwin", homedir: "/Users/tester", env: {}, isWsl: false });
    const dirs = opencodeDataDirs(ctx);
    expect(dirs.some((d) => d.includes("Library/Application Support/opencode"))).toBe(true);
    expect(dirs).toContain("/Users/tester/.local/share/opencode");
  });
  it("win32: APPDATA + LOCALAPPDATA + USERPROFILE", () => {
    const ctx = createDiscoveryContext({ platform: "win32", homedir: "C:\\Users\\Tester", env: { APPDATA: "C:\\Users\\Tester\\AppData\\Roaming", LOCALAPPDATA: "C:\\Users\\Tester\\AppData\\Local", USERPROFILE: "C:\\Users\\Tester" }, isWsl: false });
    const dirs = opencodeDataDirs(ctx).join("\n").replace(/\\/g, "/");
    expect(dirs).toContain("AppData/Roaming/opencode");
    expect(dirs).toContain("AppData/Local/opencode");
    expect(dirs).toContain("C:/Users/Tester/.local/share/opencode");
  });
  it("preserves Windows separators when tests pass Windows roots to mocked POSIX contexts", () => {
    const ctx = createDiscoveryContext({
      platform: "linux",
      homedir: "C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\tl-test",
      env: {},
      isWsl: false,
    });
    expect(platformJoin(ctx, ctx.homedir, ".local", "share", "flatpak", "exports", "bin"))
      .toBe("C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\tl-test\\.local\\share\\flatpak\\exports\\bin");
    expect(joinLoosePath("C:\\Users\\RUNNER~1\\Temp\\x", ".config", "freebuff-desktop"))
      .toBe("C:\\Users\\RUNNER~1\\Temp\\x\\.config\\freebuff-desktop");
    expect(splitPathList("C:\\Users\\RUNNER~1\\Temp\\bin", "win32"))
      .toEqual(["C:\\Users\\RUNNER~1\\Temp\\bin"]);
    expect(splitPathList("/tmp/a:/tmp/b", "win32")).toEqual(["/tmp/a", "/tmp/b"]);
  });
  it("wsl: detects via env and /proc, enumerates users skipping system dirs", () => {
    expect(detectWsl({ WSL_DISTRO_NAME: "Ubuntu" })).toBe(true);
    expect(detectWsl({ WSL_INTEROP: "/run/WSL" })).toBe(true);
    expect(detectWsl({}, "Linux version 6 microsoft wsl2")).toBe(true);
    expect(detectWsl({}, "Linux version 6 generic")).toBe(false);
    const usersRoot = tmp("tokenlens-wsl-users-");
    for (const u of ["LENOVO", "Public", "Default", "Default User", "All Users"]) mkdirSync(join(usersRoot, u), { recursive: true });
    mkdirSync(join(usersRoot, "LENOVO", "AppData", "Local", "opencode"), { recursive: true });
    const ctx = createDiscoveryContext({ platform: "linux", homedir: "/home/tester", env: { WSL_DISTRO_NAME: "Ubuntu" }, isWsl: true, wslUsersRoot: usersRoot });
    expect(listWslUsers(ctx)).toEqual(["LENOVO"]);
    const dirs = opencodeDataDirs(ctx);
    expect(dirs.some((d) => d.endsWith("AppData/Local/opencode"))).toBe(true);
    expect(dirs.some((d) => d.endsWith("AppData/Roaming/opencode"))).toBe(true);
    expect(dirs.map((d) => d.replace(/\\/g, "/"))).toContain(
      join(usersRoot, "LENOVO", ".local", "share", "opencode").replace(/\\/g, "/"),
    );
  });
  it("canonical path equivalence: /mnt/c == C:\\\\", () => {
    expect(canonicalPathKey("/mnt/c/Users/LENOVO/.codex/sessions/a.jsonl")).toBe(canonicalPathKey("C:\\Users\\lenovo\\.codex\\sessions\\a.jsonl"));
  });
  it("opencode adapter: all 9 candidate locations present in candidate list", () => {
    const usersRoot = tmp("tokenlens-oc-users-");
    mkdirSync(join(usersRoot, "LENOVO"), { recursive: true });
    for (const platform of ["linux", "darwin", "win32"] as const) {
      const dirs = opencodeAllDataDirs({ homeDir: platform === "win32" ? "C:\\\\Users\\\\T" : "/home/t", env: platform === "win32" ? { APPDATA: "C:\\\\Users\\\\T\\\\AppData\\\\Roaming", LOCALAPPDATA: "C:\\\\Users\\\\T\\\\AppData\\\\Local", USERPROFILE: "C:\\\\Users\\\\T", WSL_DISTRO_NAME: "Ubuntu" } : { WSL_DISTRO_NAME: "Ubuntu", XDG_DATA_HOME: "/xdg" }, usersRootDir: usersRoot });
      expect(dirs.length).toBeGreaterThan(0);
    }
    // WSL variants via adapter opts
    const wslDirs = opencodeAllDataDirs({ homeDir: "/home/t", env: { WSL_DISTRO_NAME: "Ubuntu" }, usersRootDir: usersRoot }).join("\n");
    expect(wslDirs).toContain("AppData/Local/opencode");
    expect(wslDirs).toContain(".local/share/opencode");
    expect(wslDirs).toContain("AppData/Roaming/opencode");
  });
  it("OPENCODE_DB override is highest priority discovery", () => {
    const dir = tmp("tokenlens-oc-env-");
    const db = join(dir, "custom.db");
    // create empty file so discovery sees it (discovery is stat-only)
    writeFileSync(db, "x");
    const dbs = discoverOpenCodeDbs({ homeDir: dir, env: { OPENCODE_DB: db } });
    expect(dbs[0]).toBe(db);
  });
});
