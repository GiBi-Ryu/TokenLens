<div align="center">

# TokenLens

**Local-first observability for AI coding agents.**

Monitor token usage, estimate API costs, explore sessions, and inspect agent activity through a clean, private localhost dashboard.

[![MIT License](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](LICENSE)
[![Local-First](https://img.shields.io/badge/Architecture-Local--First-2ea44f?style=flat-square)](#safety--privacy)
[![Zero Telemetry](https://img.shields.io/badge/Telemetry-Zero-2ea44f?style=flat-square)](#safety--privacy)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org/)

[Features](#highlights) · [Quick Start](#quick-start) · [Build](#building-tokenlens) · [Launchers](#native-launchers) · [Privacy](#safety--privacy)

</div>

---

## Overview

TokenLens is a 100% local-first, zero-telemetry observability dashboard for AI coding agents.

It supports OpenCode, Claude Code, Codex CLI, Gemini CLI, and 50+ other terminal, IDE, and autonomous agents — **53 recognized agents in total**.

TokenLens reads local session data strictly read-only and presents token usage, estimated API costs, sessions, and replay context through a fast localhost dashboard.

No accounts. No cloud synchronization. No telemetry.

## Highlights

- **Live Overview** — Token totals, cache hit rate, estimated API value, daily activity heatmap, and usage breakdowns by model and project.
- **Sessions Explorer** — Explore individual sessions, inspect replay context, and navigate quickly using `Ctrl+K` command search.
- **Minimal Settings** — Dark, Light, and System appearance modes, five accent colors, Compact and Comfortable density, tracking toggles, polling configuration, local model pricing, custom pricing overrides, and About.
- **Native Launchers** — Double-clickable Windows, macOS, and Linux launchers with a live Neofetch-inspired terminal interface.
- **Live Terminal UI** — Real token usage without artificial caps, live server URL, network information, uptime, and keyboard shortcuts.
- **Synchronized Shutdown** — Stop TokenLens using `Ctrl+C` in the terminal or the dashboard's **Stop Server** button.

## Preview

<!-- Dashboard screenshot: Add your dashboard screenshot here. -->

<!-- Terminal TUI screenshot: Add your terminal launcher screenshot here. -->

---

## Quick Start

### Prerequisites

- Node.js 22+
- npm
- Git

For native executable builds using Node's Single Executable Applications (SEA), Node.js 25.5+ is required. Node.js 26 is recommended.

### Run from Source

Clone the repository and install dependencies:

```bash
git clone https://github.com/GiBi-Ryu/TokenLens.git
cd TokenLens
npm ci
```

Start the development environment:

```bash
npm run dev
```

Run tests and type checking:

```bash
npm test
npm run typecheck
```

Create a production build:

```bash
npm run build
```

The development command starts the Vite web development server and local API server together.

## Building TokenLens

TokenLens supports both a production web/CLI build and standalone native executables.

### 1. Web + CLI Production Bundle

Build the production frontend and CLI:

```bash
npm run build
```

Start the production application:

```bash
node dist/cli.mjs
```

Stop the running server:

```bash
node dist/cli.mjs stop
```

### 2. Standalone Native Executables

Build a standalone executable for the current operating system:

```bash
npm run build:exe
```

Package the platform-specific releases:

**Linux:**

```bash
node scripts/package-linux.mjs --arch x64
```

**Windows:**

```bash
node scripts/package-windows.mjs --arch x64
```

**macOS Universal App:**

```bash
node scripts/package-macos-app.mjs --arm64 <path> --x64 <path>
```

Replace the macOS paths with the corresponding ARM64 and x64 binaries.

### Windows and WSL Users

Each operating system must build its own native executable. A Windows binary cannot be produced by simply renaming a Linux or WSL executable.

For Windows, macOS, and Linux releases, GitHub Actions can automatically build the supported targets using `v*` release tags.

When switching from WSL to Windows PowerShell, reinstall dependencies cleanly before building:

```powershell
Remove-Item -Recurse -Force node_modules && npm install
```

---

## Build Output Locations

| Output | Description |
|---|---|
| `dist/web/` | Production Vite web UI bundle |
| `dist/cli.mjs` | Production Node CLI and API server bundle |
| `dist/executables/tokenlens-win-x64.exe` | Standalone Windows executable |
| `dist/executables/tokenlens-linux-x64` | Standalone Linux x64 executable |
| `dist/executables/tokenlens-linux-arm64` | Standalone Linux ARM64 executable |
| `dist/executables/tokenlens-macos-arm64` | Standalone macOS Apple Silicon executable |
| `dist/executables/tokenlens-macos-x64` | Standalone macOS Intel executable |
| `release/tokenlens-linux-x64.tar.gz` | Portable Linux x64 launcher bundle |
| `release/tokenlens-linux-arm64.tar.gz` | Portable Linux ARM64 launcher bundle |
| `release/TokenLens.app` | Universal macOS application bundle |
| `release/TokenLens-macos-universal.zip` | Distributable universal macOS archive |
| `release/tokenlens-win-x64.exe` | Release-ready Windows executable |

Individual standalone executables include matching `.sha256` checksum files.

Both `dist/` and `release/` are generated build directories and are not committed to the repository.

---

## Native Launchers

TokenLens includes native launchers designed to provide a consistent experience across operating systems.

| Platform | Launcher | Architecture |
|---|---|---|
| Windows | `tokenlens-win-x64.exe` | x64 |
| macOS | `TokenLens.app` | Universal ARM64 + Intel |
| Linux | `tokenlens-linux-x64.tar.gz` | x64 |
| Linux | `tokenlens-linux-arm64.tar.gz` | ARM64 |

### Windows

1. Download `tokenlens-win-x64.exe`.
2. Double-click the executable.
3. The terminal interface starts and the local dashboard opens in your default browser.

Windows SmartScreen may display a warning because the standalone executable is unsigned.

### macOS

1. Download `TokenLens-macos-universal.zip`.
2. Extract the archive.
3. Move `TokenLens.app` into Applications.
4. Double-click the application.

The universal bundle automatically selects the correct architecture for Intel and Apple Silicon Macs.

The application is ad-hoc signed, not notarized. Gatekeeper may require manual approval.

### Linux

1. Download the archive matching your architecture.
2. Extract the archive.
3. Double-click `launch-tokenlens.sh` or launch it from a terminal.

The package includes a desktop entry and an optional desktop installer for application-menu integration.

### Terminal Interface

The native launcher features a minimal, Neofetch-inspired terminal interface.

It displays:

- TokenLens ASCII branding.
- Live server status.
- Actual localhost address.
- Network access address when available.
- Real token usage with no artificial maximum or percentage.
- Server uptime.
- Application version.
- Interactive keyboard shortcuts.

Keyboard shortcuts:

| Key | Action |
|---|---|
| `o` | Open the dashboard in your default browser |
| `r` | Rescan local agent data |
| `Ctrl+C` | Stop TokenLens gracefully |

For complete launcher instructions, architecture details, troubleshooting, and release information, see **[docs/LAUNCHER.md](docs/LAUNCHER.md)**.

---

## Server Lifecycle

TokenLens manages its server and terminal launcher through a synchronized lifecycle.

There are two ways to stop the application:

**Terminal shutdown**

Press `Ctrl+C` while the launcher is running.

**Dashboard shutdown**

Use the **Stop Server** button in the dashboard navbar.

Both methods gracefully shut down the application, close active services, release the occupied port, and clean up resources.

Closing the browser tab does not stop TokenLens. The server continues running until explicitly stopped.

---

## Safety & Privacy

Privacy is a core design principle of TokenLens.

- **Read-only access:** All source parsers and database adapters operate strictly read-only.
- **Zero telemetry:** No analytics, usage tracking, or telemetry sent to external services.
- **Local-first:** Session data and application state remain on the user's machine.
- **No cloud synchronization:** TokenLens does not upload local session data.
- **Loopback by default:** The server binds to `127.0.0.1` by default.
- **Optional LAN access:** Network access requires an explicit host configuration.
- **Authenticated shutdown:** Shutdown requests are loopback-only and protected by a per-session token or the same-origin dashboard header.

LAN access can be explicitly enabled:

```bash
node dist/cli.mjs --host 0.0.0.0
```

Remote LAN clients cannot use the authenticated local shutdown control.

---

## Documentation

| Document | Description |
|---|---|
| [Launcher Guide](docs/LAUNCHER.md) | Native builds, installation, keyboard shortcuts, shutdown, and troubleshooting |
| [Design System](design_system.md) | UI design references and visual system |
| [Design Documentation](DESIGN.md) | Project design documentation |
| [Agent Instructions](AGENTS.md) | Development and repository instructions |

---

## License

TokenLens is released under the [MIT License](LICENSE).

You are free to use, modify, distribute, and contribute to the project under the terms of the license.

---

<div align="center">

**TokenLens**

Visualize · Monitor · Optimize

[GitHub Repository](https://github.com/GiBi-Ryu/TokenLens) · [MIT License](LICENSE)

</div>
