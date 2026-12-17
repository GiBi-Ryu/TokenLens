// Package a TokenLens Linux SEA binary into a portable release archive:
//   tokenlens-linux-<arch>/
//     tokenlens                     (native standalone executable, 0755)
//     launch-tokenlens.sh           (double-click terminal launcher, 0755)
//     TokenLens.desktop             (valid XDG desktop entry)
//     install-desktop-entry.sh      (installs launcher + .desktop entry)
//   tokenlens-linux-<arch>.tar.gz
//
// Usage: node scripts/package-linux.mjs [--arch x64|arm64] [--bin <path>]
//                                        [--out-dir <dir>] [--version <v>] [--no-archive]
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

function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

export function launchScriptContent() {
  return `#!/usr/bin/env bash
# TokenLens double-click launcher for Linux desktops.
#
# - If already running in a terminal (TTY), starts the live TUI immediately.
# - If launched from a file manager, opens the user's terminal emulator.
set -euo pipefail

SCRIPT_DIR="$(cd -P "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
BIN="$SCRIPT_DIR/tokenlens"

if [ ! -x "$BIN" ]; then
  chmod +x "$BIN" 2>/dev/null || true
fi

run_direct() {
  exec "$BIN" launch "$@"
}

if [ -t 0 ] && [ -t 1 ]; then
  run_direct "$@"
fi

if command -v x-terminal-emulator >/dev/null 2>&1; then
  exec x-terminal-emulator -e "$BIN" launch "$@"
fi
if command -v gnome-terminal >/dev/null 2>&1; then
  exec gnome-terminal -- "$BIN" launch "$@"
fi
if command -v konsole >/dev/null 2>&1; then
  exec konsole -e "$BIN" launch "$@"
fi
if command -v xfce4-terminal >/dev/null 2>&1; then
  exec xfce4-terminal -x "$BIN" launch "$@"
fi
if command -v kitty >/dev/null 2>&1; then
  exec kitty "$BIN" launch "$@"
fi
if command -v alacritty >/dev/null 2>&1; then
  exec alacritty -e "$BIN" launch "$@"
fi
if command -v foot >/dev/null 2>&1; then
  exec foot -- "$BIN" launch "$@"
fi
if command -v wezterm >/dev/null 2>&1; then
  exec wezterm start -- "$BIN" launch "$@"
fi
if command -v xterm >/dev/null 2>&1; then
  exec xterm -e "$BIN" launch "$@"
fi

# No terminal emulator found: run directly (plain status mode without a TTY).
run_direct "$@"
`;
}

export function desktopEntryContent() {
  return `[Desktop Entry]
Type=Application
Version=1.0
Name=TokenLens
GenericName=AI Coding Agent Token Observability
Comment=Visualize, monitor, and optimize local AI coding-agent token usage
Exec=tokenlens-launch
Icon=utilities-terminal
Terminal=true
Categories=Development;Utility;
Keywords=AI;tokens;observability;dashboard;
StartupNotify=true
`;
}

export function installDesktopEntryContent() {
  return `#!/usr/bin/env bash
# Install the TokenLens Linux launcher and application-menu shortcut.
set -euo pipefail

SCRIPT_DIR="$(cd -P "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
INSTALL_DIR="\${TOKENLENS_INSTALL_DIR:-$HOME/.local/share/tokenlens}"
BIN_DIR="\${TOKENLENS_BIN_DIR:-$HOME/.local/bin}"
APP_DIR="\${XDG_DATA_HOME:-$HOME/.local/share}/applications"

mkdir -p "$INSTALL_DIR" "$BIN_DIR" "$APP_DIR"
install -m 0755 "$SCRIPT_DIR/tokenlens" "$INSTALL_DIR/tokenlens"
install -m 0755 "$SCRIPT_DIR/launch-tokenlens.sh" "$INSTALL_DIR/launch-tokenlens.sh"

cat > "$BIN_DIR/tokenlens-launch" <<EOF
#!/usr/bin/env bash
exec "$INSTALL_DIR/launch-tokenlens.sh" "\\$@"
EOF
chmod 0755 "$BIN_DIR/tokenlens-launch"

sed "s|^Exec=.*|Exec=$INSTALL_DIR/launch-tokenlens.sh|" \\
  "$SCRIPT_DIR/TokenLens.desktop" > "$APP_DIR/TokenLens.desktop"
chmod 0644 "$APP_DIR/TokenLens.desktop"

if [ -d "$HOME/Desktop" ]; then
  cp "$APP_DIR/TokenLens.desktop" "$HOME/Desktop/TokenLens.desktop"
  chmod 0755 "$HOME/Desktop/TokenLens.desktop"
fi

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true
fi

echo "Installed TokenLens to $INSTALL_DIR"
echo "Desktop entry: $APP_DIR/TokenLens.desktop"
echo "CLI launcher:  $BIN_DIR/tokenlens-launch"
`;
}

export function buildLinuxPackage(options = {}) {
  const arch = String(options.arch || (process.arch === "arm64" ? "arm64" : "x64")).trim();
  if (arch !== "x64" && arch !== "arm64") {
    throw new Error(`Unsupported Linux architecture "${arch}" (expected x64 or arm64)`);
  }
  const outDir = path.resolve(options.outDir || path.join(root, "release"));
  const binPath = path.resolve(
    options.binPath || path.join(root, "dist", "executables", `tokenlens-linux-${arch}`),
  );
  if (!existsSync(binPath)) {
    throw new Error(`Linux executable not found: ${binPath}. Run "npm run build:exe" first.`);
  }
  const stat = statSync(binPath);
  if (!stat.isFile() || stat.size === 0) {
    throw new Error(`Linux executable is empty or not a file: ${binPath}`);
  }

  const stageName = `tokenlens-linux-${arch}`;
  const stageDir = path.join(outDir, stageName);
  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });

  const tokenlensBin = path.join(stageDir, "tokenlens");
  copyFileSync(binPath, tokenlensBin);
  chmodSync(tokenlensBin, 0o755);

  const launcherPath = path.join(stageDir, "launch-tokenlens.sh");
  const desktopPath = path.join(stageDir, "TokenLens.desktop");
  const installerPath = path.join(stageDir, "install-desktop-entry.sh");
  writeFileSync(launcherPath, launchScriptContent(), "utf8");
  writeFileSync(desktopPath, desktopEntryContent(), "utf8");
  writeFileSync(installerPath, installDesktopEntryContent(), "utf8");
  chmodSync(launcherPath, 0o755);
  chmodSync(installerPath, 0o755);
  chmodSync(desktopPath, 0o644);

  const files = {
    binary: tokenlensBin,
    launcher: launcherPath,
    desktopEntry: desktopPath,
    installer: installerPath,
  };

  let archivePath;
  if (options.createArchive !== false) {
    archivePath = path.join(outDir, `${stageName}.tar.gz`);
    rmSync(archivePath, { force: true });
    execFileSync("tar", ["-czf", archivePath, "-C", outDir, stageName], { stdio: "pipe" });
  }

  return {
    arch,
    version: options.version || readPackageVersion(),
    source: binPath,
    stageDir,
    files,
    archivePath,
    sha256: sha256File(tokenlensBin),
  };
}

function parseCliArgs(argv) {
  const values = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/package-linux.mjs [--arch x64|arm64] [--bin <path>] [--out-dir <dir>] [--version <v>] [--no-archive]",
      );
      process.exit(0);
    }
    if (arg === "--no-archive") {
      values.createArchive = false;
      continue;
    }
    const next = argv[i + 1];
    if (arg === "--arch" && next) { values.arch = next; i += 1; continue; }
    if (arg === "--bin" && next) { values.binPath = next; i += 1; continue; }
    if (arg === "--out-dir" && next) { values.outDir = next; i += 1; continue; }
    if (arg === "--version" && next) { values.version = next; i += 1; continue; }
    throw new Error(`Unknown or incomplete argument: ${arg}`);
  }
  return values;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  try {
    const result = buildLinuxPackage(parseCliArgs(process.argv.slice(2)));
    console.log(`[package-linux] staged ${result.stageDir}`);
    if (result.archivePath) console.log(`[package-linux] archive ${result.archivePath}`);
    console.log(`[package-linux] sha256 ${result.sha256}`);
  } catch (error) {
    console.error(`[package-linux] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
