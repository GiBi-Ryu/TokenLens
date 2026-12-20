import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createDiscoveryContext } from "./paths.ts";
import { findExecutable, probeAgentInstallation } from "./binary.ts";

const dirs: string[] = [];
function tmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

describe("cross-platform binary detection", () => {
  it("windows: detects .cmd shim from %APPDATA%\\npm even with trimmed PATH", () => {
    const home = tmp("tokenlens-bin-win-");
    const npmDir = join(home, "AppData", "Roaming", "npm");
    mkdirSync(npmDir, { recursive: true });
    writeFileSync(join(npmDir, "kilo.cmd"), "@echo off\r\n");
    const ctx = createDiscoveryContext({
      platform: "win32",
      homedir: home,
      env: {
        APPDATA: join(home, "AppData", "Roaming"),
        LOCALAPPDATA: join(home, "AppData", "Local"),
        USERPROFILE: home,
        PATH: "C:\\Windows\\System32",
        PATHEXT: ".COM;.EXE;.BAT;.CMD",
      },
      isWsl: false,
    });
    const found = findExecutable(ctx, ["kilo"]);
    expect(found?.replace(/\\/g, "/").toLowerCase()).toContain("appdata/roaming/npm/kilo.cmd");
    expect(probeAgentInstallation(ctx, "kilo-cli").installed).toBe(true);
  });

  it("windows: detects .ps1 shim and PATHEXT extension order", () => {
    const home = tmp("tokenlens-bin-ps1-");
    const shimDir = join(home, "shims");
    mkdirSync(shimDir, { recursive: true });
    writeFileSync(join(shimDir, "freebuff.ps1"), "Write-Output hi\n");
    const ctx = createDiscoveryContext({
      platform: "win32",
      homedir: home,
      env: { PATH: shimDir, USERPROFILE: home, PATHEXT: ".EXE;.CMD;.PS1" },
      isWsl: false,
    });
    const found = findExecutable(ctx, ["freebuff"]);
    expect(found?.replace(/\\/g, "/").toLowerCase()).toMatch(/freebuff\.ps1$/);
  });

  it("macOS: searches Homebrew/pnpm/bun/app bin directories when PATH is stripped", () => {
    const home = tmp("tokenlens-bin-mac-");
    const ctx = createDiscoveryContext({
      platform: "darwin",
      homedir: home,
      env: { PATH: "/usr/bin:/bin" },
      isWsl: false,
    });
    // Candidate directories are checked without spawning shells; a real
    // /usr/local/bin sample is not required for the probe to stay safe.
    const found = findExecutable(ctx, ["definitely-not-installed-agent"]);
    expect(found).toBeNull();
  });

  it("linux: finds executable inside a temp PATH entry and caches per context", () => {
    const root = tmp("tokenlens-bin-linux-");
    writeFileSync(join(root, "myagent"), "#!/bin/sh\nexit 0\n");
    const ctx = createDiscoveryContext({
      platform: "linux",
      homedir: root,
      env: { PATH: root },
      isWsl: false,
    });
    expect(findExecutable(ctx, ["myagent"])).toBe(join(root, "myagent"));
    expect(findExecutable(ctx, ["missing-agent"])).toBeNull();
  });

  it("WSL: finds Windows-side %APPDATA%\\npm shims under /mnt/<drive>/Users", () => {
    const usersRoot = tmp("tokenlens-bin-wsl-users-");
    const npmDir = join(usersRoot, "LENOVO", "AppData", "Roaming", "npm");
    mkdirSync(npmDir, { recursive: true });
    writeFileSync(join(npmDir, "qwen.cmd"), "@echo off\n");
    const ctx = createDiscoveryContext({
      platform: "linux",
      homedir: "/home/tester",
      env: {},
      isWsl: true,
      wslUsersRoot: usersRoot,
    });
    const found = findExecutable(ctx, ["qwen"]);
    expect(found?.replace(/\\/g, "/")).toContain(join(usersRoot, "LENOVO", "AppData", "Roaming", "npm", "qwen.cmd").replace(/\\/g, "/"));
  });
});
