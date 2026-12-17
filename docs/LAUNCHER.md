# TokenLens Native Launcher Guide

TokenLens ships as a zero-telemetry, local-only dashboard for AI coding-agent
token usage. The native launcher turns the production server + built web app
into a double-clickable desktop experience with a live Neofetch-inspired
terminal UI, while keeping all data on the local machine.

Key properties:

- **No external runtime required** — standalone Node 26 SEA executables embed
  the CLI and the production web assets (`dist/web`).
- **No development server in production** — the launcher serves the built
  production bundle through `startServer()`, never Vite.
- **In-process lifecycle** — `tokenlens launch` (or a bare `tokenlens` in an
  interactive terminal) runs the server in the same process as the TUI:
  closing the browser tab never stops it, and Ctrl+C or the dashboard's
  **Stop Server** button shuts everything down synchronously (zero orphan
  processes, port released immediately).
- **Secure shutdown** — `POST /api/shutdown` is loopback-only, requires a
  per-session cryptographic token or a same-origin dashboard header, and is
  never exposed to LAN clients.
- **Detached mode preserved** — `tokenlens start` keeps the existing detached
  background daemon behavior for headless/scripted use.

## Building Each Platform

### Prerequisites

- Node.js **26** (Node **>= 25.5** is required for `node --build-sea`; CI uses
  Node 26 for every platform).
- `npm ci` in the repository root.
- POSIX shell + `zip`/`tar` for packaging jobs on macOS/Linux CI runners.

### Common local commands

```bash
npm ci
npm run typecheck
npm test
npm run build        # builds dist/web + dist/cli.mjs
npm run build:exe    # builds the standalone SEA binary for the current host
```

The current host executable is written to `dist/executables/`:

| Host | Output |
| --- | --- |
| Windows x64 | `dist/executables/tokenlens-win-x64.exe` |
| Windows arm64 (when built on Windows ARM64) | `dist/executables/tokenlens-win-arm64.exe` |
| macOS Apple Silicon | `dist/executables/tokenlens-macos-arm64` |
| macOS Intel | `dist/executables/tokenlens-macos-x64` |
| Linux x64 | `dist/executables/tokenlens-linux-x64` |
| Linux arm64 | `dist/executables/tokenlens-linux-arm64` |

Each binary gets a matching `.sha256` file.

### Windows (`tokenlens-win-x64.exe`)

```bash
npm run build
npm run build:exe
node scripts/package-windows.mjs --arch x64 --out-dir release
```

This validates the PE header and copies the executable to
`release/tokenlens-win-x64.exe` with a checksum. The executable uses the
console subsystem so double-clicking opens Windows Terminal/Console with the
live TUI. `win-arm64` is supported when built on a Windows ARM64 host.

### macOS (`TokenLens.app`, Universal ARM64 + x86_64)

Build the two native SEA binaries on their matching macOS runners/architectures:

```bash
# On Apple Silicon (macos-latest):
npm run build && npm run build:exe        # -> dist/executables/tokenlens-macos-arm64

# On Intel (macos-15-intel):
npm run build && npm run build:exe        # -> dist/executables/tokenlens-macos-x64
```

Then assemble the universal app bundle:

```bash
node scripts/package-macos-app.mjs \
  --arm64 dist/executables/tokenlens-macos-arm64 \
  --x64 dist/executables/tokenlens-macos-x64 \
  --out-dir release
```

**Universal architecture strategy:** Node SEA binaries contain `NODE_SEA`
Mach-O sections and code signatures; merging them with `lipo` is not a safe
operation for a production artifact. Instead, `TokenLens.app` bundles both
architecture executables under `Contents/Resources/bin/` and the
`Contents/MacOS/TokenLens` launcher dispatches automatically by `uname -m`.
This works natively on Apple Silicon and Intel with **no Rosetta required**.
The packaging script runs `codesign --force --deep --sign -` for an ad-hoc
signature and produces `release/TokenLens-macos-universal.zip`.

### Linux (`x64` and `arm64` bundles)

```bash
npm run build
npm run build:exe
node scripts/package-linux.mjs --arch x64 --out-dir release
# On an arm64 host:
node scripts/package-linux.mjs --arch arm64 --out-dir release
```

Each bundle (`release/tokenlens-linux-<arch>.tar.gz`) contains:

- `tokenlens` — standalone native executable
- `launch-tokenlens.sh` — double-click launcher (direct TUI in a TTY, or opens
  the detected terminal emulator when started from a file manager)
- `TokenLens.desktop` — XDG desktop entry (`Terminal=true`, `Type=Application`,
  `Categories=Development;Utility;`)
- `install-desktop-entry.sh` — installs the bundle and app-menu/desktop shortcut

### CI release workflow

`.github/workflows/release.yml` builds all five native targets on Node 26:

| Runner | Target |
| --- | --- |
| `windows-latest` | `tokenlens-win-x64.exe` |
| `macos-latest` | `tokenlens-macos-arm64` |
| `macos-15-intel` | `tokenlens-macos-x64` |
| `ubuntu-24.04` | `tokenlens-linux-x64` + Linux x64 bundle |
| `ubuntu-24.04-arm` | `tokenlens-linux-arm64` + Linux arm64 bundle |

Every build job runs typecheck, tests, build, `build:exe`, and the real binary
smoke test (`scripts/smoke-test.mjs`) before uploading artifacts. A
`macos-universal` job merges the two macOS binaries into `TokenLens.app`,
verifies the plist/signature/scripts, smoke-tests the packaged binary, and
uploads `TokenLens-macos-universal.zip`. The `release` job attaches all
platform packages, standalone binaries, the portable launchers, and a unified
`SHA256SUMS.txt` to the GitHub Release.

## Output Locations

| Path | Contents |
| --- | --- |
| `dist/web/` | Production Vite build embedded into SEA executables |
| `dist/cli.mjs` | Bundled Node CLI (`npm run build:cli`) |
| `dist/sea/cli.cjs`, `dist/sea/sea-config.json` | SEA inputs |
| `dist/executables/tokenlens-*` | Standalone binaries for the current host (+ `.sha256`) |
| `release/TokenLens.app/` | Universal macOS app bundle |
| `release/TokenLens-macos-universal.zip` | Downloadable macOS app archive |
| `release/tokenlens-linux-x64.tar.gz`, `release/tokenlens-linux-arm64.tar.gz` | Portable Linux bundles |
| `release/tokenlens-linux-<arch>/` | Staged Linux bundle files |
| `release/tokenlens-win-x64.exe` (+ `.sha256`) | Packaged Windows executable |

Both `dist/` and `release/` are listed in `.gitignore` and are never committed.

## Running the Launcher

### Windows

1. Download `tokenlens-win-x64.exe`.
2. Double-click it. Windows may show a SmartScreen prompt for an unsigned
   binary — choose **More info → Run anyway** if you trust the download/checksum.
3. The console window shows the live TUI and your default browser opens the
   local dashboard.

### macOS

1. Download and unzip `TokenLens-macos-universal.zip`.
2. Move `TokenLens.app` to Applications (or run it from Downloads).
3. Double-click `TokenLens.app`. Finder launches Terminal.app automatically and
   runs the matching architecture binary with the live TUI (no Rosetta needed).
4. The app is ad-hoc signed, not notarized. If Gatekeeper blocks it, right-click
   the app and choose **Open**, or clear the quarantine attribute:

   ```bash
   xattr -dr com.apple.quarantine /Applications/TokenLens.app
   ```

When launched from an existing shell (or with `TOKENLENS_APP_DIRECT=1`), the
bundle runs the architecture-matched binary directly.

### Linux

1. Extract the archive for your architecture:

   ```bash
   tar -xzf tokenlens-linux-x64.tar.gz
   cd tokenlens-linux-x64
   ```

2. Start it in either way:
   - From a terminal: `./launch-tokenlens.sh` or `./tokenlens launch`.
   - Double-click `launch-tokenlens.sh` in a file manager: it detects there is
     no TTY and opens the first available terminal emulator (`x-terminal-emulator`,
     `gnome-terminal`, `konsole`, `xfce4-terminal`, `kitty`, `alacritty`, `foot`,
     `wezterm`, or `xterm`).
3. Install an application-menu/desktop shortcut (optional):

   ```bash
   ./install-desktop-entry.sh
   ```

   This installs the bundle under `~/.local/share/tokenlens`, a
   `~/.local/bin/tokenlens-launch` wrapper, and `TokenLens.desktop` under
   `~/.local/share/applications` (plus `~/Desktop` when it exists).

### Interactive TUI and keyboard shortcuts

The live terminal UI is a two-column Neofetch-inspired composition:

- Left: geometric shield emblem (cream `T` + green hexagonal lens ring),
  `TokenLens` wordmark, and the `Visualize • Monitor • Optimize` tagline.
- Right: live status/URL, real **Token Usage** total from TokenLens's SQLite
  index (no artificial cap, percentage, or progress bar), aligned connection
  metadata (`Local Address`, `Network Access`, live `Uptime`), and version.
- Bottom: live status line with a prompt.

Keyboard shortcuts while the TUI is active:

| Key | Action |
| --- | --- |
| `o` | Open the dashboard in the default browser |
| `r` | Run a read-only rescan of local agent data and refresh the TUI |
| `Ctrl+C` | Stop TokenLens cleanly (flushes watchers, SSE, HTTP, DB, state) |

The TUI adapts to terminal width (stacking into a compact single-column layout
below 76 columns), honors `NO_COLOR`, falls back to ASCII on legacy terminals,
and always restores cursor visibility and raw-terminal mode on exit/crash.

### CLI commands

```bash
tokenlens                    # interactive TUI in a terminal; detached start otherwise
tokenlens launch             # interactive in-process launcher (live TUI)
tokenlens launch --no-tui    # in-process launcher with plain status output
tokenlens start              # detached background daemon (existing behavior)
tokenlens start --foreground # foreground server
tokenlens status             # daemon status (--json for machine output)
tokenlens stop               # stop the background daemon
tokenlens --help
tokenlens --version
```

Useful options: `--port <n>`, `--strict-port`, `--host <host>` (default
`127.0.0.1`; `0.0.0.0`/`lan` explicitly enables LAN access), `--demo`,
`--no-open`, `--state-dir <path>`, `--static-dir <path>`, `--dir <path>`,
`--index-db <path>`, `--poll-ms <n>`.

## Stopping the Server

There are two synchronized ways to stop TokenLens:

1. **Terminal — `Ctrl+C`** (or `SIGTERM`/`SIGHUP`):
   - The TUI shows `> Stopping TokenLens...`.
   - The server broadcasts an SSE `shutdown` event so any open browser tab
     switches immediately to the “TokenLens server stopped” screen.
   - Shutdown runs in order: watchers/pollers → SSE streams → HTTP server
     (keep-alive connections closed, port released) → index DB close →
     remove `daemon.json` → restore terminal cursor/raw mode → print
     `> TokenLens stopped cleanly.` → exit `0`.
2. **Dashboard — Stop Server button** (top-right navbar; two-click
   arm/confirm):
   - Sends `POST /api/shutdown` with the same-origin `x-tokenlens-request: 1`
     header from the localhost dashboard.
   - The server returns `200 { ok: true, stopping: true }`, updates the
     terminal to `Stop requested from web dashboard. Shutting down...`, performs
     the same cleanup, restores the terminal, and exits the launcher process `0`.
   - The port is immediately free and TokenLens can be restarted on the same
     port right away.

**Closing the browser tab never stops TokenLens.** The server keeps running
and you can reopen the dashboard or press `o` in the TUI.

Security note: `/api/shutdown` rejects non-loopback clients (even if they
present a token), requires either the per-session cryptographic shutdown token
or the same-origin dashboard header, and is never enabled unauthenticated on a
LAN interface. When LAN access is explicitly enabled with `--host 0.0.0.0`,
remote dashboards do not see an enabled Stop Server button.

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| Port conflict (`EADDRINUSE`) | The launcher automatically tries the next free port (up to 30 ports ahead, then an OS-assigned port). Use `--strict-port` to fail instead, or pass `--port <n>`. |
| “Already running” on launch | A live TokenLens instance was verified via `daemon.json` PID + `/api/health`. TokenLens opens the existing dashboard and exits instead of starting a duplicate. Stop it with `tokenlens stop`, Ctrl+C in the original terminal, or the dashboard button. |
| Corrupt or stale `daemon.json` | Malformed files and dead-PID/unresponsive state are cleaned automatically at startup. No manual deletion is normally needed. |
| Permission error creating state dir | Pass a writable `--state-dir <path>`; on Windows check `%LOCALAPPDATA%`, on macOS `~/Library/Caches/tokenlens`, on Linux `$XDG_CACHE_HOME/tokenlens` or `~/.cache/tokenlens`. |
| `Built web assets were not found` | Run `npm run build` before launching from source, or rebuild the standalone executable with `npm run build:exe`. |
| macOS Gatekeeper blocks `TokenLens.app` | The app is ad-hoc signed and not notarized. Right-click → Open, or run `xattr -dr com.apple.quarantine TokenLens.app`. |
| Windows SmartScreen prompt | Unsigned standalone `.exe`: choose **More info → Run anyway** after verifying `SHA256SUMS.txt`. On startup failure the console pauses with “Press any key to close...” so you can read the error. |
| Linux double-click does nothing | Install at least one supported terminal emulator, or run `./launch-tokenlens.sh` from a terminal. `./install-desktop-entry.sh` installs a proper `.desktop` entry. |
| Dashboard button missing | The Stop Server button is only shown when `/api/health` reports `canShutdown: true` (loopback client, CLI/launcher mode). It is intentionally hidden for remote LAN clients and in dev/demo-env modes. |
| Where are the logs? | The state directory contains `launcher.log` (in-process launcher/TUI diagnostics and full stack traces) and `daemon.log` (detached `tokenlens serve` output). While the TUI is active, noisy console output is redirected to `launcher.log`. Use `--no-tui` for plain stdout output. |

State directory defaults:

- Windows: `%LOCALAPPDATA%\tokenlens`
- macOS: `~/Library/Caches/tokenlens`
- Linux/WSL: `$XDG_CACHE_HOME/tokenlens` or `~/.cache/tokenlens`

Override with `TOKENLENS_STATE_DIR` or `--state-dir`.

## Creating Future Releases

1. **Bump the version** in the root `package.json` (workspace packages and
   `package-lock.json` should be kept in sync with the chosen version). The
   build bundles version from `package.json`; do not hardcode versions.
2. **Verify locally**:

   ```bash
   npm ci
   npm run typecheck
   npm test
   npm run build
   npm run build:exe
   node scripts/smoke-test.mjs --exe dist/executables/tokenlens-<os>-<arch>
   ```

3. **Commit** the version bump and any changes.
4. **Tag and push** a `v*` release tag:

   ```bash
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

5. **Watch GitHub Actions**: the `Release` workflow runs the five native
   build+smoke jobs, the `macos-universal` assembly job, and then the `release`
   job. Manual `workflow_dispatch` runs build/package artifacts without
   publishing a GitHub Release.
6. **Verify the release** on the GitHub Releases page:
   - `tokenlens-win-x64.exe`
   - `TokenLens-macos-universal.zip` (contains `TokenLens.app`)
   - `tokenlens-macos-arm64`, `tokenlens-macos-x64`
   - `tokenlens-linux-x64.tar.gz`, `tokenlens-linux-arm64.tar.gz`
   - `tokenlens-linux-x64`, `tokenlens-linux-arm64`
   - `tokenlens.sh`, `install.sh`
   - `SHA256SUMS.txt` (verify with `sha256sum -c SHA256SUMS.txt`)

For local universal macOS packaging, download both macOS binaries from a
release/workflow run and re-run `scripts/package-macos-app.mjs` as shown
above.
