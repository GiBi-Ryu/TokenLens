<div align="center">

# TokenLens

### Your AI coding agents. One token dashboard.

See token usage, estimated API costs, sessions, and agent activity across your machine — without sending your data anywhere.

<p>
  <a href="https://github.com/GiBi-Ryu/TokenLens/releases/latest"><img src="https://img.shields.io/github/v/release/GiBi-Ryu/TokenLens?style=flat-square&label=latest%20release" alt="Latest release"></a>
  <a href="https://github.com/GiBi-Ryu/TokenLens/blob/main/LICENSE"><img src="https://img.shields.io/github/license/GiBi-Ryu/TokenLens?style=flat-square" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/local--first-yes-7C9B85?style=flat-square" alt="Local first">
  <img src="https://img.shields.io/badge/telemetry-zero-7C9B85?style=flat-square" alt="Zero telemetry">
  <img src="https://img.shields.io/badge/agents-53%20recognized-8B86C9?style=flat-square" alt="53 recognized agents">
</p>

<p>
  <a href="https://github.com/GiBi-Ryu/TokenLens/releases/latest"><strong>Download TokenLens</strong></a>
  &nbsp;·&nbsp;
  <a href="#features">Features</a>
  &nbsp;·&nbsp;
  <a href="#get-started">Get started</a>
  &nbsp;·&nbsp;
  <a href="#privacy-first-by-design">Privacy</a>
</p>

</div>

---

## See it in action

<!-- Terminal launcher preview — intentionally shown first. -->
<p align="center">
  <img src="https://i.ibb.co/v4HY9fkS/Screenshot-2026-12-20-165410.png" alt="TokenLens terminal launcher" width="100%">
  <br>
  <sub>01 / The live terminal launcher</sub>
</p>

<!-- Web dashboard preview. -->
<p align="center">
  <img src="https://i.ibb.co/KpPB7fNw/Screenshot-2026-12-20-165304.png" alt="TokenLens web dashboard" width="100%">
  <br>
  <sub>02 / The local dashboard</sub>
</p>

## What is TokenLens?

TokenLens is a local-first observability tool for AI coding agents. It scans supported tools' local session data and brings token usage, estimated API value, model activity, projects, and sessions into one dashboard.

It currently recognizes **53 agents** across terminal, IDE, and autonomous-agent workflows, including tools such as OpenCode, Claude Code, Codex CLI, and Gemini CLI.

No account. No cloud dashboard. No telemetry. Just your data, on your machine.

## Features

| | Feature | What you get |
|---|---|---|
| ◫ | **Usage overview** | Token totals, cache hit rate, estimated API value, and daily activity. |
| ⌘ | **Model + project breakdowns** | See where usage is coming from, grouped by model and project. |
| ◷ | **Session explorer** | Browse individual sessions and inspect replay context. |
| ⌕ | **Quick search** | Jump around with the `Ctrl + K` command search. |
| ◐ | **Personal settings** | Dark, light, or system theme; accent colors; layout density; tracking and polling options. |
| ▤ | **Pricing controls** | Local model pricing and custom pricing overrides for cost estimates. |
| >_ | **Live terminal launcher** | A Neofetch-inspired TUI with server status, local URL, uptime, version, and shortcuts. |
| ↻ | **One clean shutdown** | Stop the server from the terminal or the dashboard. |

## Get started

The easiest way to use TokenLens is to grab the executable for your operating system. No Node.js installation is needed for the standalone release builds.

<a href="https://github.com/GiBi-Ryu/TokenLens/releases/latest"><img src="https://img.shields.io/badge/GET_TOKENLENS-latest_release-8B86C9?style=for-the-badge" alt="Get TokenLens latest release"></a>

### Downloads

| Platform | Download | Notes |
|---|---|---|
| **Windows** | [`tokenlens-win-x64.exe`](https://github.com/GiBi-Ryu/TokenLens/releases/latest/download/tokenlens-win-x64.exe) | Windows x64 |
| **macOS** | [`TokenLens-macos-universal.zip`](https://github.com/GiBi-Ryu/TokenLens/releases/latest/download/TokenLens-macos-universal.zip) | Universal app for Apple Silicon and Intel |
| **Linux** | [`tokenlens-linux-x64.tar.gz`](https://github.com/GiBi-Ryu/TokenLens/releases/latest/download/tokenlens-linux-x64.tar.gz) | Linux x64 |
| **Linux** | [`tokenlens-linux-arm64.tar.gz`](https://github.com/GiBi-Ryu/TokenLens/releases/latest/download/tokenlens-linux-arm64.tar.gz) | Linux ARM64 |

Looking for individual native binaries, previous versions, or checksums? Head to **[all releases](https://github.com/GiBi-Ryu/TokenLens/releases)**. The latest release includes `SHA256SUMS.txt` for verifying downloads.

### Run it

<details>
<summary><strong>Windows</strong></summary>

1. Download `tokenlens-win-x64.exe` from the [latest release](https://github.com/GiBi-Ryu/TokenLens/releases/latest).
2. Double-click the executable.
3. The terminal interface starts and the dashboard opens in your default browser.

Windows SmartScreen may warn because the executable is unsigned. Only run it if you trust the source and have verified the download.

</details>

<details>
<summary><strong>macOS</strong></summary>

1. Download and extract `TokenLens-macos-universal.zip`.
2. Move `TokenLens.app` to Applications, or run it from Downloads.
3. Double-click the app. It selects the right build for Intel or Apple Silicon and launches the terminal interface.

The app is ad-hoc signed, not notarized. macOS Gatekeeper may require you to right-click the app and choose **Open** the first time.

</details>

<details>
<summary><strong>Linux</strong></summary>

1. Download the archive matching your architecture.
2. Extract it and enter the extracted folder:

   ```bash
   tar -xzf tokenlens-linux-x64.tar.gz
   cd tokenlens-linux-x64
   ```

   For ARM64, use `tokenlens-linux-arm64.tar.gz` and its matching folder name.
3. Start TokenLens:

   ```bash
   ./launch-tokenlens.sh
   ```

   You can also run `./tokenlens launch` from a terminal, or double-click `launch-tokenlens.sh` in a file manager.
4. Optional: install a desktop/menu shortcut:

   ```bash
   ./install-desktop-entry.sh
   ```

</details>

## Using the terminal launcher

The terminal UI stays connected to the local server and shows live status, the dashboard address, network information when available, uptime, version, and token usage.

| Key | Action |
|---|---|
| `o` | Open the dashboard in your default browser |
| `r` | Rescan local agent data |
| `Ctrl + C` | Stop TokenLens cleanly |

You can also stop it with the **Stop Server** control in the dashboard. Closing the browser tab alone does not stop the server.

## Build from source

Want to inspect the code or build it yourself? TokenLens uses a Node.js workspace setup.

**Requirements:** Node.js 22+ and npm. Native executable builds require Node.js 25.5+; Node.js 26 is recommended.

```bash
git clone https://github.com/GiBi-Ryu/TokenLens.git
cd TokenLens
npm ci
```

Start the development environment:

```bash
npm run dev
```

Run checks:

```bash
npm test
npm run typecheck
```

Build the production web app and CLI:

```bash
npm run build
```

Run the production build:

```bash
node dist/cli.mjs
```

Build a standalone executable for your current operating system:

```bash
npm run build:exe
```

Platform-specific packaging instructions and output locations are documented in the **[Native Launcher Guide](docs/LAUNCHER.md)**.

## Privacy first, by design

TokenLens is built to inspect local agent data without taking ownership of it.

- **Read-only access** — parsers and database adapters read local session data; they do not modify the source data.
- **Zero telemetry** — no analytics or usage telemetry is sent to an external service.
- **Local-first** — session data and application state stay on your machine.
- **No cloud sync** — TokenLens does not upload your local session data.
- **Localhost by default** — the server binds to `127.0.0.1` unless you explicitly configure another host.
- **LAN access is opt-in** — network access requires an explicit host configuration.

To intentionally expose the server on your local network when running the built CLI:

```bash
node dist/cli.mjs --host 0.0.0.0
```

Only enable network access on a network you trust.

## Documentation

- [Native Launcher Guide](docs/LAUNCHER.md) — installation, builds, shortcuts, and troubleshooting.
- [Design System](design_system.md) — interface foundations and design tokens.
- [Design Documentation](DESIGN.md) — project design notes.
- [Agent Instructions](AGENTS.md) — repository development guidance.

## Contributing

Issues, bug reports, and pull requests are welcome. For code changes, run the test suite and type checks before submitting:

```bash
npm test
npm run typecheck
```

## License

TokenLens is open source under the [MIT License](LICENSE).

---

<div align="center">

**Built for the agent-heavy workflow.**

[GitHub](https://github.com/GiBi-Ryu/TokenLens) · [Releases](https://github.com/GiBi-Ryu/TokenLens/releases) · [Issues](https://github.com/GiBi-Ryu/TokenLens/issues)

<sub>Visualize · Monitor · Optimize</sub>

</div>
