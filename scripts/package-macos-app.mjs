// Assemble the universal macOS TokenLens.app bundle from the two native
// architecture SEA binaries and package it as TokenLens-macos-universal.zip.
//
// Universal strategy: both architecture binaries are bundled under
// Contents/Resources/bin/ and the Contents/MacOS/TokenLens launcher dispatches
// by `uname -m`. This avoids modifying Node SEA Mach-O images with `lipo`
// (which is not safe for SEA's NODE_SEA section / code signature) and works
// natively on Apple Silicon and Intel with zero Rosetta dependency.
//
// Double-clicking the app from Finder opens Terminal.app running a .command
// helper so the live TUI is visible; invoking from an existing terminal runs
// the arch-matched binary directly.
//
// Usage: node scripts/package-macos-app.mjs [--arm64 <path>] [--x64 <path>]
//        [--out-dir release] [--app-name TokenLens.app] [--version <v>]
//        [--no-sign] [--no-zip]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readPackageVersion() {
  try {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    return typeof pkg.version === "string" && pkg.version.trim() ? pkg.version.trim() : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

export function infoPlistContent(version) {
  const safeVersion = escapeXml(version);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>TokenLens</string>
  <key>CFBundleExecutable</key>
  <string>TokenLens</string>
  <key>CFBundleIdentifier</key>
  <string>dev.tokenlens.app</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>TokenLens</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${safeVersion}</string>
  <key>CFBundleVersion</key>
  <string>${safeVersion}</string>
  <key>LSApplicationCategoryType</key>
  <string>public.app-category.developer-tools</string>
  <key>LSMinimumSystemVersion</key>
  <string>11.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSPrincipalClass</key>
  <string>NSApplication</string>
</dict>
</plist>
`;
}

export function macAppExecutableContent() {
  return `#!/bin/bash
# TokenLens.app universal entry point (Apple Silicon arm64 + Intel x86_64).
set -euo pipefail

SELF_DIR="$(cd -P "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
RESOURCES="$(cd -P "$SELF_DIR/../Resources" && pwd)"
ARCH="$(uname -m)"

case "$ARCH" in
  arm64) BIN="$RESOURCES/bin/tokenlens-macos-arm64" ;;
  x86_64) BIN="$RESOURCES/bin/tokenlens-macos-x64" ;;
  *)
    echo "TokenLens: unsupported macOS architecture: $ARCH" >&2
    exit 1
    ;;
esac

if [ ! -x "$BIN" ]; then
  chmod +x "$BIN" 2>/dev/null || true
fi

# Allow release smoke tests and existing terminal sessions to run directly.
if [ "\${TOKENLENS_APP_DIRECT:-0}" = "1" ] || { [ -t 0 ] && [ -t 1 ]; }; then
  exec "$BIN" "$@"
fi

COMMAND="$RESOURCES/launch-tokenlens.command"
if [ ! -x "$COMMAND" ]; then
  chmod +x "$COMMAND" 2>/dev/null || true
fi

if [ "$#" -gt 0 ]; then
  WRAPPER="\${TMPDIR:-/tmp}/tokenlens-launch-$$.command"
  {
    printf '#!/bin/bash\\n'
    printf 'exec "%s" launch' "$BIN"
    for arg in "$@"; do printf ' %q' "$arg"; done
    printf '\\n'
  } > "$WRAPPER"
  chmod +x "$WRAPPER"
  exec /usr/bin/open -a Terminal "$WRAPPER"
fi

exec /usr/bin/open -a Terminal "$COMMAND"
`;
}

export function macCommandScriptContent() {
  return `#!/bin/bash
# Launched by Terminal.app for a Finder double-click of TokenLens.app.
set -euo pipefail

DIR="$(cd -P "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
ARCH="$(uname -m)"

case "$ARCH" in
  arm64) BIN="$DIR/bin/tokenlens-macos-arm64" ;;
  x86_64) BIN="$DIR/bin/tokenlens-macos-x64" ;;
  *)
    echo "TokenLens: unsupported macOS architecture: $ARCH" >&2
    exit 1
    ;;
esac

exec "$BIN" launch "$@"
`;
}

export function buildMacApp(options = {}) {
  const version = String(options.version || readPackageVersion()).trim() || "0.0.0";
  const outDir = path.resolve(options.outDir || path.join(root, "release"));
  const appName = options.appName || "TokenLens.app";
  if (!appName.endsWith(".app")) throw new Error(`--app-name must end with .app (got "${appName}")`);
  const arm64Path = path.resolve(
    options.arm64Path || path.join(root, "dist", "executables", "tokenlens-macos-arm64"),
  );
  const x64Path = path.resolve(
    options.x64Path || path.join(root, "dist", "executables", "tokenlens-macos-x64"),
  );
  for (const [label, filePath] of [["arm64", arm64Path], ["x86_64", x64Path]]) {
    if (!existsSync(filePath)) {
      throw new Error(`macOS ${label} binary not found: ${filePath}. Build it on the matching macOS runner first.`);
    }
    const stat = statSync(filePath);
    if (!stat.isFile() || stat.size === 0) {
      throw new Error(`macOS ${label} binary is empty or not a file: ${filePath}`);
    }
  }

  const appDir = path.join(outDir, appName);
  rmSync(appDir, { recursive: true, force: true });
  const contentsDir = path.join(appDir, "Contents");
  const macosDir = path.join(contentsDir, "MacOS");
  const resourcesDir = path.join(contentsDir, "Resources");
  const binDir = path.join(resourcesDir, "bin");
  mkdirSync(macosDir, { recursive: true });
  mkdirSync(binDir, { recursive: true });

  const bundledArm64 = path.join(binDir, "tokenlens-macos-arm64");
  const bundledX64 = path.join(binDir, "tokenlens-macos-x64");
  copyFileSync(arm64Path, bundledArm64);
  copyFileSync(x64Path, bundledX64);
  chmodSync(bundledArm64, 0o755);
  chmodSync(bundledX64, 0o755);

  const executablePath = path.join(macosDir, "TokenLens");
  writeFileSync(executablePath, macAppExecutableContent(), "utf8");
  chmodSync(executablePath, 0o755);

  const commandPath = path.join(resourcesDir, "launch-tokenlens.command");
  writeFileSync(commandPath, macCommandScriptContent(), "utf8");
  chmodSync(commandPath, 0o755);

  const infoPlistPath = path.join(contentsDir, "Info.plist");
  writeFileSync(infoPlistPath, infoPlistContent(version), "utf8");
  writeFileSync(path.join(contentsDir, "PkgInfo"), "APPL????", "utf8");

  let signed = false;
  if (process.platform === "darwin" && options.sign !== false) {
    execFileSync("codesign", ["--force", "--deep", "--sign", "-", appDir], { stdio: "inherit" });
    signed = true;
  }

  let zipPath;
  if (options.createZip !== false) {
    zipPath = path.resolve(
      options.zipPath || path.join(outDir, options.zipName || "TokenLens-macos-universal.zip"),
    );
    rmSync(zipPath, { force: true });
    execFileSync("zip", ["-q", "-r", "-y", zipPath, appName], { cwd: outDir, stdio: "pipe" });
  }

  return {
    version,
    appDir,
    executable: executablePath,
    infoPlist: infoPlistPath,
    arm64Binary: bundledArm64,
    x64Binary: bundledX64,
    commandScript: commandPath,
    signed,
    zipPath,
    arm64Sha256: sha256File(bundledArm64),
    x64Sha256: sha256File(bundledX64),
  };
}

function parseCliArgs(argv) {
  const values = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/package-macos-app.mjs [--arm64 <path>] [--x64 <path>] [--out-dir <dir>] [--app-name TokenLens.app] [--version <v>] [--zip-name <name>] [--no-sign] [--no-zip]",
      );
      process.exit(0);
    }
    if (arg === "--no-sign") { values.sign = false; continue; }
    if (arg === "--no-zip") { values.createZip = false; continue; }
    const next = argv[i + 1];
    if (arg === "--arm64" && next) { values.arm64Path = next; i += 1; continue; }
    if (arg === "--x64" && next) { values.x64Path = next; i += 1; continue; }
    if (arg === "--out-dir" && next) { values.outDir = next; i += 1; continue; }
    if (arg === "--app-name" && next) { values.appName = next; i += 1; continue; }
    if (arg === "--version" && next) { values.version = next; i += 1; continue; }
    if (arg === "--zip-name" && next) { values.zipName = next; i += 1; continue; }
    throw new Error(`Unknown or incomplete argument: ${arg}`);
  }
  return values;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  try {
    const result = buildMacApp(parseCliArgs(process.argv.slice(2)));
    console.log(`[package-macos-app] assembled ${result.appDir}`);
    if (result.zipPath) console.log(`[package-macos-app] archive ${result.zipPath}`);
    console.log(`[package-macos-app] signed=${result.signed}`);
  } catch (error) {
    console.error(`[package-macos-app] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
