import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const scriptsDir = path.join(root, "scripts");
const isPosix = process.platform !== "win32";

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFixture(dir: string, name: string, content: string | Buffer, mode?: number): string {
  const filePath = path.join(dir, name);
  writeFileSync(filePath, content);
  if (mode !== undefined && isPosix) chmodSync(filePath, mode);
  return filePath;
}

function runScript(script: string, args: string[]): string {
  return execFileSync(process.execPath, [path.join(scriptsDir, script), ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
  });
}

function isExecutable(filePath: string): boolean {
  if (!isPosix) return existsSync(filePath);
  return (statSync(filePath).mode & 0o111) !== 0;
}

function makePeFixture(dir: string): string {
  const bytes = Buffer.alloc(0x100);
  bytes.write("MZ", 0, "latin1");
  bytes.writeUInt32LE(0x80, 0x3c);
  bytes.write("PE\0\0", 0x80, "latin1");
  bytes.write("fixture-windows-exe", 0x90, "latin1");
  return writeFixture(dir, "tokenlens-win-x64.exe", bytes);
}

describe("scripts/package-macos-app.mjs", () => {
  it("assembles a universal TokenLens.app with valid Info.plist and arch dispatch scripts", () => {
    const dir = tempDir("tokenlens-pkg-mac-");
    const arm64 = writeFixture(dir, "tokenlens-macos-arm64", "#!/bin/sh\necho arm64-fixture\n", 0o755);
    const x64 = writeFixture(dir, "tokenlens-macos-x64", "#!/bin/sh\necho x64-fixture\n", 0o755);
    const outDir = path.join(dir, "release");
    const args = [
      "--arm64", arm64,
      "--x64", x64,
      "--out-dir", outDir,
      "--version", "1.2.3",
      "--no-sign",
    ];
    if (!isPosix) args.push("--no-zip");
    const output = runScript("package-macos-app.mjs", args);
    expect(output).toContain("TokenLens.app");

    const app = path.join(outDir, "TokenLens.app");
    const contents = path.join(app, "Contents");
    const executable = path.join(contents, "MacOS", "TokenLens");
    const plistPath = path.join(contents, "Info.plist");
    const commandPath = path.join(contents, "Resources", "launch-tokenlens.command");
    const bundledArm64 = path.join(contents, "Resources", "bin", "tokenlens-macos-arm64");
    const bundledX64 = path.join(contents, "Resources", "bin", "tokenlens-macos-x64");

    for (const file of [executable, commandPath, bundledArm64, bundledX64, plistPath, path.join(contents, "PkgInfo")]) {
      expect(existsSync(file), `expected ${file}`).toBe(true);
    }
    expect(isExecutable(executable)).toBe(true);
    expect(isExecutable(commandPath)).toBe(true);
    expect(isExecutable(bundledArm64)).toBe(true);
    expect(isExecutable(bundledX64)).toBe(true);
    expect(readFileSync(bundledArm64, "utf8")).toContain("arm64-fixture");
    expect(readFileSync(bundledX64, "utf8")).toContain("x64-fixture");
    expect(readFileSync(path.join(contents, "PkgInfo"), "utf8")).toBe("APPL????");

    const plist = readFileSync(plistPath, "utf8");
    expect(plist).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(plist).toContain("<!DOCTYPE plist PUBLIC");
    expect(plist).toMatch(/<key>CFBundleExecutable<\/key>\s*<string>TokenLens<\/string>/);
    expect(plist).toMatch(/<key>CFBundlePackageType<\/key>\s*<string>APPL<\/string>/);
    expect(plist).toMatch(/<key>CFBundleShortVersionString<\/key>\s*<string>1\.2\.3<\/string>/);
    expect((plist.match(/<dict>/g) ?? []).length).toBe((plist.match(/<\/dict>/g) ?? []).length);
    expect((plist.match(/<plist/g) ?? []).length).toBe((plist.match(/<\/plist>/g) ?? []).length);

    const appLauncher = readFileSync(executable, "utf8");
    expect(appLauncher).not.toContain("\r");
    expect(appLauncher).toContain("uname -m");
    expect(appLauncher).toContain("arm64");
    expect(appLauncher).toContain("x86_64");
    expect(appLauncher).toContain("open -a Terminal");
    expect(appLauncher).toContain("TOKENLENS_APP_DIRECT");
    const command = readFileSync(commandPath, "utf8");
    expect(command).not.toContain("\r");
    expect(command).toContain("uname -m");
    expect(command).toContain('exec "$BIN" launch');
    if (isPosix) {
      expect(() => execFileSync("bash", ["-n", executable])).not.toThrow();
      expect(() => execFileSync("bash", ["-n", commandPath])).not.toThrow();
    }

    if (isPosix) {
      const zipPath = path.join(outDir, "TokenLens-macos-universal.zip");
      expect(existsSync(zipPath)).toBe(true);
      expect(readFileSync(zipPath).subarray(0, 4).toString("latin1")).toBe("PK\u0003\u0004");
    }
  });
});

describe("scripts/package-linux.mjs", () => {
  it("creates a portable bundle with valid .desktop entry, LF scripts, and archive layout", () => {
    const dir = tempDir("tokenlens-pkg-linux-");
    const binary = writeFixture(dir, "tokenlens-linux-x64", "#!/bin/sh\necho tokenlens-fixture\n", 0o755);
    const outDir = path.join(dir, "release");
    const output = runScript("package-linux.mjs", [
      "--arch", "x64",
      "--bin", binary,
      "--out-dir", outDir,
      "--version", "1.2.3",
    ]);
    expect(output).toContain("tokenlens-linux-x64.tar.gz");

    const stage = path.join(outDir, "tokenlens-linux-x64");
    const bin = path.join(stage, "tokenlens");
    const launcher = path.join(stage, "launch-tokenlens.sh");
    const desktop = path.join(stage, "TokenLens.desktop");
    const installer = path.join(stage, "install-desktop-entry.sh");
    const archive = path.join(outDir, "tokenlens-linux-x64.tar.gz");

    for (const file of [bin, launcher, desktop, installer, archive]) {
      expect(existsSync(file), `expected ${file}`).toBe(true);
    }
    expect(isExecutable(bin)).toBe(true);
    expect(isExecutable(launcher)).toBe(true);
    expect(isExecutable(installer)).toBe(true);
    expect(readFileSync(bin, "utf8")).toContain("tokenlens-fixture");

    const launcherText = readFileSync(launcher, "utf8");
    expect(launcherText).not.toContain("\r");
    expect(launcherText).toContain("#!/usr/bin/env bash");
    for (const terminal of [
      "x-terminal-emulator",
      "gnome-terminal",
      "konsole",
      "xfce4-terminal",
      "kitty",
      "alacritty",
      "foot",
      "wezterm",
      "xterm",
    ]) {
      expect(launcherText).toContain(terminal);
    }
    expect(launcherText).toContain("run_direct");
    expect(launcherText).toContain('exec "$BIN" launch');

    const installerText = readFileSync(installer, "utf8");
    expect(installerText).not.toContain("\r");
    expect(installerText).toContain("update-desktop-database");
    expect(installerText).toContain("TokenLens.desktop");

    const desktopText = readFileSync(desktop, "utf8");
    expect(desktopText).not.toContain("\r");
    expect(desktopText).toContain("[Desktop Entry]");
    expect(desktopText).toContain("Type=Application");
    expect(desktopText).toContain("Terminal=true");
    expect(desktopText).toContain("Categories=Development;Utility;");
    expect(desktopText).toContain("Exec=tokenlens-launch");
    expect(desktopText).toContain("Name=TokenLens");

    const archiveListing = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" });
    expect(archiveListing).toContain("tokenlens-linux-x64/tokenlens");
    expect(archiveListing).toContain("tokenlens-linux-x64/launch-tokenlens.sh");
    expect(archiveListing).toContain("tokenlens-linux-x64/TokenLens.desktop");
    expect(archiveListing).toContain("tokenlens-linux-x64/install-desktop-entry.sh");

    if (isPosix) {
      expect(() => execFileSync("bash", ["-n", launcher])).not.toThrow();
      expect(() => execFileSync("bash", ["-n", installer])).not.toThrow();

      // Non-TTY launch dispatches to the detected terminal emulator.
      const fakeBin = path.join(dir, "fake-bin");
      mkdirSync(fakeBin, { recursive: true });
      const capture = path.join(dir, "captured-args.txt");
      const fakeTerminal = path.join(fakeBin, "x-terminal-emulator");
      writeFileSync(fakeTerminal, `#!/bin/sh\nprintf '%s\\n' "$@" > "${capture}"\n`, { mode: 0o755 });
      chmodSync(fakeTerminal, 0o755);
      execFileSync("bash", [launcher], {
        stdio: "ignore",
        env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH ?? ""}` },
      });
      const captured = readFileSync(capture, "utf8").trim().split("\n");
      expect(captured[0]).toBe("-e");
      expect(realpathSync(captured[1]!)).toBe(realpathSync(bin));
      expect(captured[2]).toBe("launch");

      // install-desktop-entry.sh installs executables + a valid desktop entry.
      const fakeHome = path.join(dir, "home");
      mkdirSync(fakeHome, { recursive: true });
      execFileSync("bash", [installer], {
        stdio: "ignore",
        env: {
          ...process.env,
          HOME: fakeHome,
          TOKENLENS_INSTALL_DIR: path.join(fakeHome, ".local", "share", "tokenlens"),
          TOKENLENS_BIN_DIR: path.join(fakeHome, ".local", "bin"),
        },
      });
      expect(existsSync(path.join(fakeHome, ".local", "share", "tokenlens", "tokenlens"))).toBe(true);
      const installedLauncher = path.join(fakeHome, ".local", "bin", "tokenlens-launch");
      expect(existsSync(installedLauncher)).toBe(true);
      expect(readFileSync(installedLauncher, "utf8")).toContain('"$@"');
      const installedDesktop = readFileSync(
        path.join(fakeHome, ".local", "share", "applications", "TokenLens.desktop"),
        "utf8",
      );
      expect(installedDesktop).toContain(
        `Exec=${path.join(fakeHome, ".local", "share", "tokenlens", "launch-tokenlens.sh")}`,
      );
    }
  });
});

describe("scripts/package-windows.mjs", () => {
  it("validates PE images, copies the exe, and writes SHA-256", () => {
    const dir = tempDir("tokenlens-pkg-win-");
    const binary = makePeFixture(dir);
    const outDir = path.join(dir, "release");
    const output = runScript("package-windows.mjs", [
      "--arch", "x64",
      "--bin", binary,
      "--out-dir", outDir,
      "--version", "1.2.3",
    ]);
    expect(output).toContain("tokenlens-win-x64.exe");
    const packaged = path.join(outDir, "tokenlens-win-x64.exe");
    const checksum = `${packaged}.sha256`;
    expect(existsSync(packaged)).toBe(true);
    expect(existsSync(checksum)).toBe(true);
    const digest = createHash("sha256").update(readFileSync(packaged)).digest("hex");
    expect(readFileSync(checksum, "utf8")).toBe(`${digest}  tokenlens-win-x64.exe\n`);
  });

  it("rejects files that are not PE executables", () => {
    const dir = tempDir("tokenlens-pkg-win-bad-");
    const binary = writeFixture(dir, "not-pe.exe", "this is not a PE file");
    expect(() =>
      runScript("package-windows.mjs", ["--bin", binary, "--out-dir", path.join(dir, "release")]),
    ).toThrow();
  });
});

describe(".github/workflows/release.yml", () => {
  const workflowPath = path.join(root, ".github", "workflows", "release.yml");

  it("is valid YAML with all 5 native build targets, universal macOS assembly, smoke tests, and checksums", () => {
    const text = readFileSync(workflowPath, "utf8");
    expect(text).not.toContain("\t");
    for (const required of [
      "windows-latest",
      "macos-latest",
      "macos-15-intel",
      "ubuntu-24.04",
      "ubuntu-24.04-arm",
      "tokenlens-win-x64.exe",
      "tokenlens-macos-arm64",
      "tokenlens-macos-x64",
      "tokenlens-linux-x64",
      "tokenlens-linux-arm64",
      "macos-universal",
      "package-macos-app.mjs",
      "package-linux.mjs",
      "package-windows.mjs",
      "smoke-test.mjs",
      "SHA256SUMS.txt",
      'node-version: "26"',
      "TokenLens-macos-universal.zip",
    ]) {
      expect(text, `release.yml missing ${required}`).toContain(required);
    }

    let hasPyYaml = false;
    try {
      execFileSync("python3", ["-c", "import yaml"], { stdio: "ignore", timeout: 10_000 });
      hasPyYaml = true;
    } catch {
      hasPyYaml = false;
    }
    if (hasPyYaml) {
      const parsed = execFileSync(
        "python3",
        [
          "-c",
          [
            "import json, sys, yaml",
            "doc = yaml.safe_load(open(sys.argv[1], encoding='utf-8'))",
            "inc = doc['jobs']['build']['strategy']['matrix']['include']",
            "print(json.dumps({'jobs': list(doc['jobs'].keys()), 'oses': [x['os'] for x in inc], 'count': len(inc)}))",
          ].join("\n"),
          workflowPath,
        ],
        { encoding: "utf8", timeout: 10_000 },
      );
      const data = JSON.parse(parsed) as { jobs: string[]; oses: string[]; count: number };
      expect(data.count).toBe(5);
      expect(data.jobs).toEqual(expect.arrayContaining(["build", "macos-universal", "release"]));
      expect(data.oses).toEqual(
        expect.arrayContaining([
          "windows-latest",
          "macos-latest",
          "macos-15-intel",
          "ubuntu-24.04",
          "ubuntu-24.04-arm",
        ]),
      );
    }
  });
});
