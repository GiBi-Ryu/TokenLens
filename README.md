# TokenLens

TokenLens is a **100% local-first, zero-telemetry** observability dashboard for
AI coding agents (OpenCode, Claude Code, Codex CLI, Gemini CLI, and 50+ other
terminal/IDE/autonomous agents). It reads local session data strictly
read-only and shows token usage, costs, sessions, and replay context in a
fast localhost dashboard.

## Quick start

```bash
npm ci
npm run dev        # Vite web dev server + local API server
npm test
npm run typecheck
npm run build
```

## Native launcher

TokenLens ships standalone, double-clickable native launchers with a live
Neofetch-inspired terminal UI and synchronized shutdown:

- **Windows**: `tokenlens-win-x64.exe`
- **macOS**: `TokenLens.app` (universal ARM64 + Intel bundle)
- **Linux**: `tokenlens-linux-x64.tar.gz` / `tokenlens-linux-arm64.tar.gz`

```bash
npm run build:exe                                      # build current host binary
node scripts/package-linux.mjs --arch x64              # Linux bundle
node scripts/package-windows.mjs --arch x64            # Windows release copy
node scripts/package-macos-app.mjs --arm64 <path> --x64 <path>
```

See **[docs/LAUNCHER.md](docs/LAUNCHER.md)** for full build instructions,
output locations, keyboard shortcuts (`o` open, `r` rescan, `Ctrl+C` stop),
dashboard Stop Server behavior, Gatekeeper/SmartScreen notes, troubleshooting,
and the release process.

## Safety

- All source parsers and database adapters are strictly read-only.
- No telemetry, cloud sync, or outbound network calls.
- The server binds loopback by default; LAN access requires an explicit
  `--host 0.0.0.0`/`--host lan` flag.
- Shutdown is loopback-only and authenticated with a per-session token or the
  same-origin dashboard header.

## License

TokenLens is released under the [MIT License](LICENSE).
