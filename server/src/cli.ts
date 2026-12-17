import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { TOKENLENS_VERSION, resolveBindHost, startServer } from "./index.ts";
import { createSeaAssetResolver, isSeaRuntime } from "./sea.ts";
import { runLauncher } from "./launcher.ts";
import {
  DAEMON_DEFAULT_PORT,
  getRunningDaemon,
  openBrowser,
  resolveStateDir,
  spawnDaemon,
  stopDaemon,
} from "./daemon.ts";

/**
 * TokenLens production CLI (bundled to dist/cli.mjs).
 * launch (or bare `tokenlens` in an interactive terminal): in-process
 *   launcher with the live Neofetch-style TUI and synchronized shutdown.
 * start/open: detached background daemon + browser.
 * serve: foreground server (the daemon spawner uses this internally).
 * stop/status: manage and inspect that daemon.
 * Only Node built-ins are used (node:util parseArgs for flags).
 */

export const VERSION = TOKENLENS_VERSION;

const HELP_LINES = [
  "TokenLens — local coding-agent token observability",
  "",
  "Usage:",
  "  tokenlens [options]          Interactive launcher in a terminal, otherwise start daemon",
  "  tokenlens launch [options]   Run the in-process launcher with the live terminal UI",
  "  tokenlens start [options]    Start the detached background daemon and open the dashboard",
  "  tokenlens serve [options]    Run the server in the foreground (internal)",
  "  tokenlens stop [options]     Stop the background daemon",
  "  tokenlens status [options]   Show daemon status (--json for machine output)",
  "  tokenlens open [options]     Open the dashboard, starting the daemon if needed",
  "  tokenlens --help             Show this help",
  "  tokenlens --version          Show the version",
  "",
  "Options:",
  `  --port <n>                   Port to listen on (default ${DAEMON_DEFAULT_PORT})`,
  "  --strict-port                Fail instead of auto-selecting the next free port",
  "  --host <host>                Host to bind (default 127.0.0.1; 0.0.0.0 enables LAN)",
  "  --demo                       Demo mode: bundled sample data, no local scanning",
  "  --dir <path>                 Data/home directory override for agent discovery",
  "  --index-db <path>            Path to TokenLens's own index database",
  "  --static-dir <path>          Path to built web assets (default: dist/web)",
  "  --poll-ms <n>                Background rescan interval in ms (0 disables)",
  "  --state-dir <path>           Daemon state directory (daemon.json/daemon.log)",
  "  --no-open                    Do not open a browser window",
  "  --no-tui                     Disable the live terminal UI in launch mode",
  "  --tui                        Force the live terminal UI in launch mode",
  "  --foreground                 Run in the foreground instead of detaching",
  "  --no-detach                  Same as --foreground",
  "  -h, --help                   Show this help",
  "  -v, --version                Show the version",
  "",
  "In an interactive terminal, `tokenlens` or `tokenlens launch` runs the",
  "server in-process with the live terminal UI (o open, r rescan, Ctrl+C stop).",
  "`tokenlens start` retains the detached background mode; closing the browser",
  "tab never stops the server. Stop it with Ctrl+C, `tokenlens stop`, or the",
  "authenticated Stop Server button in the localhost dashboard.",
  "",
  "Examples:",
  "  tokenlens",
  "  tokenlens launch --no-open",
  "  tokenlens --demo --port 4173",
  "  tokenlens --no-open",
  "  tokenlens stop",
  "  tokenlens status --json",
];
export const TOKENLENS_HELP = HELP_LINES.join("\n");

class UsageError extends Error {}

interface CliValues {
  port?: string | undefined;
  host?: string | undefined;
  demo?: boolean | undefined;
  open?: boolean | undefined;
  "no-open"?: boolean | undefined;
  detach?: boolean | undefined;
  "no-detach"?: boolean | undefined;
  foreground?: boolean | undefined;
  dir?: string | undefined;
  "data-dir"?: string | undefined;
  "state-dir"?: string | undefined;
  "index-db"?: string | undefined;
  "static-dir"?: string | undefined;
  "poll-ms"?: string | undefined;
  "shutdown-token"?: string | undefined;
  "strict-port"?: boolean | undefined;
  "no-tui"?: boolean | undefined;
  tui?: boolean | undefined;
  json?: boolean | undefined;
  help?: boolean | undefined;
  version?: boolean | undefined;
}

function parsePortValue(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isInteger(n) || n <= 0 || n > 65_535 || String(n) !== raw.trim()) {
    throw new UsageError(`Invalid --port "${raw}": expected an integer between 1 and 65535`);
  }
  return n;
}

function parsePollMs(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0) throw new UsageError(`Invalid --poll-ms "${raw}": expected a non-negative integer`);
  return n;
}

/** Built web assets live next to the bundled CLI as dist/web/. */
export function findDefaultStaticDir(moduleUrl: string = import.meta.url): string {
  const here = path.dirname(fileURLToPath(moduleUrl));
  const candidates = [
    path.join(here, "web"),
    path.join(here, "..", "..", "dist", "web"),
    path.join(here, "..", "..", "web", "dist"),
  ];
  for (const candidate of candidates) {
    if (existsSync(path.join(candidate, "index.html"))) return candidate;
  }
  return candidates[0] as string;
}

function shouldOpenBrowser(values: CliValues): boolean {
  if (values["no-open"]) return false;
  if (values.open !== undefined) return values.open;
  if (process.env.TOKENLENS_NO_OPEN === "1") return false;
  if (process.env.TOKENLENS_OPEN_BROWSER === "0") return false;
  return true;
}

function dashboardUrl(port: number): string {
  return `http://127.0.0.1:${port}/`;
}

/**
 * CLI arguments for the current process.
 *
 * Plain Node: user arguments start at `process.argv[2]`. In a SEA executable
 * they still do, but some Node builds also expose the executable path at
 * `argv[1]`, so it is dropped defensively when it matches `process.execPath`
 * (a real user argument is never mistaken for it).
 */
export function resolveCliArgs(argv: string[] = process.argv): string[] {
  if (!isSeaRuntime()) return argv.slice(2);
  const tail = argv.slice(1);
  const first = tail[0];
  if (first !== undefined && path.resolve(first) === path.resolve(process.execPath)) {
    return tail.slice(1);
  }
  return tail;
}

async function serveForeground(values: CliValues): Promise<number> {
  const port = parsePortValue(values.port, (() => {
    const raw = Number.parseInt(process.env.TOKENLENS_PORT ?? "", 10);
    return Number.isFinite(raw) && raw > 0 ? raw : DAEMON_DEFAULT_PORT;
  })());
  const demoMode = values.demo ?? false;
  const stateDir = resolveStateDir(values["state-dir"]);
  const shutdownToken =
    values["shutdown-token"]?.trim() ||
    process.env.TOKENLENS_SHUTDOWN_TOKEN?.trim() ||
    randomBytes(32).toString("hex");
  const explicitStaticDir = values["static-dir"]?.trim()
    ? path.resolve(values["static-dir"].trim())
    : process.env.TOKENLENS_STATIC_DIR?.trim()
      ? path.resolve(process.env.TOKENLENS_STATIC_DIR.trim())
      : undefined;
  const seaRuntime = isSeaRuntime();
  // Standalone executable with no explicit --static-dir: serve the web app
  // embedded in the binary instead of reading dist/web from disk.
  const staticDir = explicitStaticDir ?? (seaRuntime ? undefined : findDefaultStaticDir());
  const staticAssetResolver = !explicitStaticDir && seaRuntime ? createSeaAssetResolver() : undefined;
  const dataDir = values.dir?.trim() || values["data-dir"]?.trim() || undefined;
  const pollMs = demoMode ? 0 : parsePollMs(values["poll-ms"]);
  const handle = await startServer({
    port,
    host: values.host?.trim() || "127.0.0.1",
    ...(staticDir ? { staticDir } : {}),
    ...(staticAssetResolver ? { staticAssetResolver } : {}),
    demoMode,
    ...(dataDir ? { dataDir } : {}),
    ...(values["index-db"]?.trim() ? { indexDbPath: path.resolve(values["index-db"].trim()) } : {}),
    ...(pollMs !== undefined ? { pollMs } : {}),
    allowShutdown: true,
    shutdownToken,
    stateDir,
    version: VERSION,
    installSignalHandlers: true,
  });
  console.log(`TokenLens ${demoMode ? "demo " : ""}server running at ${handle.url} (PID ${process.pid})`);
  await handle.closed;
  return 0;
}

async function startCommand(values: CliValues): Promise<number> {
  if (values.foreground || values.detach === false || values["no-detach"]) {
    return serveForeground(values);
  }
  const stateDir = resolveStateDir(values["state-dir"]);
  const requestedPort = values.port ? parsePortValue(values.port, DAEMON_DEFAULT_PORT) : undefined;
  if (values.host?.trim()) resolveBindHost(values.host.trim());
  const requestedMode = values.demo ? "demo" : "local";
  const running = await getRunningDaemon(stateDir);
  if (running) {
    const url = dashboardUrl(running.state.port);
    console.log(`TokenLens is already running at ${url} (PID ${running.state.pid})`);
    if (running.state.mode !== requestedMode) {
      console.log(`Note: it is running in ${running.state.mode} mode; run tokenlens stop first to switch modes.`);
    }
    if (shouldOpenBrowser(values)) openBrowser(url);
    return 0;
  }
  const dataDir = values.dir?.trim() || values["data-dir"]?.trim() || undefined;
  const pollMs = values.demo ? 0 : parsePollMs(values["poll-ms"]);
  const spawned = await spawnDaemon({
    stateDir,
    ...(requestedPort !== undefined ? { port: requestedPort } : {}),
    ...(values.host?.trim() ? { host: values.host.trim() } : {}),
    demoMode: values.demo ?? false,
    ...(dataDir ? { dataDir } : {}),
    ...(values["index-db"]?.trim() ? { indexDbPath: path.resolve(values["index-db"].trim()) } : {}),
    ...(pollMs !== undefined ? { pollMs } : {}),
    staticDir: values["static-dir"]?.trim()
      ? path.resolve(values["static-dir"].trim())
      : isSeaRuntime()
        ? undefined
        : findDefaultStaticDir(),
    version: VERSION,
  });
  const url = dashboardUrl(spawned.state.port);
  console.log(`TokenLens started at ${url} (PID ${spawned.state.pid})`);
  if (shouldOpenBrowser(values)) openBrowser(url);
  return 0;
}

/**
 * In-process interactive launcher (bare `tokenlens` in a TTY, or
 * `tokenlens launch`). Keeps the server in this process, renders the live
 * TUI, and exits 0 after Ctrl+C or an authenticated dashboard Stop Server.
 */
async function launchCommand(values: CliValues): Promise<number> {
  const dataDir = values.dir?.trim() || values["data-dir"]?.trim() || undefined;
  const pollMs = values.demo ? 0 : parsePollMs(values["poll-ms"]);
  const requestedPort = values.port !== undefined
    ? parsePortValue(values.port, DAEMON_DEFAULT_PORT)
    : undefined;
  if (values.host?.trim()) resolveBindHost(values.host.trim());
  return runLauncher({
    ...(requestedPort !== undefined ? { port: requestedPort } : {}),
    strictPort: values["strict-port"] ?? false,
    ...(values.host?.trim() ? { host: values.host.trim() } : {}),
    demoMode: values.demo ?? false,
    ...(dataDir ? { dataDir } : {}),
    ...(values["index-db"]?.trim() ? { indexDbPath: path.resolve(values["index-db"].trim()) } : {}),
    ...(values["static-dir"]?.trim() ? { staticDir: path.resolve(values["static-dir"].trim()) } : {}),
    ...(pollMs !== undefined ? { pollMs } : {}),
    ...(values["state-dir"]?.trim() ? { stateDir: path.resolve(values["state-dir"].trim()) } : {}),
    noOpen: !shouldOpenBrowser(values),
    ...(values["no-tui"] ? { noTui: true } : {}),
    ...(values.tui ? { tui: true } : {}),
    version: VERSION,
  });
}

async function stopCommand(values: CliValues): Promise<number> {
  const stateDir = resolveStateDir(values["state-dir"]);
  const result = await stopDaemon(stateDir);
  if (!result.stopped) {
    console.log("TokenLens is not running.");
    return 0;
  }
  console.log(`TokenLens stopped (PID ${result.pid}, port ${result.port}).`);
  return 0;
}

async function statusCommand(values: CliValues): Promise<number> {
  const stateDir = resolveStateDir(values["state-dir"]);
  const running = await getRunningDaemon(stateDir);
  if (values.json) {
    if (running) {
      const { shutdownToken: _redacted, ...publicState } = running.state;
      console.log(JSON.stringify({ running: true, url: dashboardUrl(running.state.port), state: publicState, health: running.health }, null, 2));
    } else {
      console.log(JSON.stringify({ running: false, stateDir }, null, 2));
    }
    return 0;
  }
  if (!running) {
    console.log("TokenLens is not running.");
    return 0;
  }
  const { state, health } = running;
  console.log(`TokenLens is running at ${dashboardUrl(state.port)}`);
  console.log(`  PID:       ${state.pid}`);
  console.log(`  Mode:      ${state.mode}`);
  console.log(`  Version:   ${state.version}`);
  console.log(`  Started:   ${state.startedAt}`);
  if (typeof health.totalSessions === "number") console.log(`  Sessions:  ${health.totalSessions}`);
  if (typeof health.totalUsageRecords === "number") console.log(`  Usage:     ${health.totalUsageRecords} record(s)`);
  return 0;
}

export async function runCli(args: string[]): Promise<number> {
  let values: CliValues;
  let positionals: string[];
  try {
    const parsed = parseArgs({
      args,
      allowPositionals: true,
      strict: true,
      options: {
        port: { type: "string" },
        host: { type: "string" },
        demo: { type: "boolean" },
        open: { type: "boolean" },
        "no-open": { type: "boolean" },
        detach: { type: "boolean" },
        "no-detach": { type: "boolean" },
        foreground: { type: "boolean" },
        dir: { type: "string" },
        "data-dir": { type: "string" },
        "state-dir": { type: "string" },
        "index-db": { type: "string" },
        "static-dir": { type: "string" },
        "poll-ms": { type: "string" },
        "shutdown-token": { type: "string" },
        "strict-port": { type: "boolean" },
        "no-tui": { type: "boolean" },
        tui: { type: "boolean" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    });
    values = parsed.values as CliValues;
    positionals = parsed.positionals;
  } catch (e) {
    throw new UsageError(e instanceof Error ? e.message : String(e));
  }
  const command = positionals[0];
  if (values.help || command === "help") {
    console.log(TOKENLENS_HELP);
    return 0;
  }
  if (values.version || command === "version" || command === "--version") {
    console.log(`tokenlens ${VERSION}`);
    return 0;
  }
  if (positionals.length > 1) {
    throw new UsageError(`Unexpected extra arguments: ${positionals.slice(1).join(" ")}`);
  }
  // `tokenlens` with no subcommand in an interactive terminal launches the
  // live TUI in-process. Non-TTY/scripted invocations keep the detached
  // daemon behavior; `tokenlens start` always stays detached.
  const explicitDetach = Boolean(values.detach || values["no-detach"] || values.foreground);
  const interactiveDefault =
    process.stdout.isTTY && process.stdin.isTTY && !explicitDetach;
  const defaultCommand =
    command ?? (values.tui && !values["no-tui"] ? "launch" : interactiveDefault ? "launch" : "start");
  switch (defaultCommand) {
    case "launch":
      return launchCommand(values);
    case "start":
    case "open":
      return startCommand(values);
    case "serve":
      return serveForeground(values);
    case "stop":
      return stopCommand(values);
    case "status":
      return statusCommand(values);
    default:
      throw new UsageError(`Unknown command "${command}"`);
  }
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  try {
    return await runCli(argv);
  } catch (e) {
    if (e instanceof UsageError) {
      console.error(`tokenlens: ${e.message}\n\n${TOKENLENS_HELP}`);
      return 2;
    }
    console.error(`tokenlens: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

if (isSeaRuntime()) {
  // Standalone executable: no script path exists, so always run the CLI.
  // Zero arguments (e.g. double-clicking tokenlens.exe) defaults to `start`.
  void main(resolveCliArgs()).then((code) => {
    process.exitCode = code;
  });
} else {
  const entryPath = process.argv[1];
  if (entryPath && /(?:^|[\\/])cli\.(?:ts|js|mjs|cjs)$/.test(entryPath)) {
    try {
      const thisFile = path.resolve(fileURLToPath(import.meta.url));
      if (path.resolve(entryPath) === thisFile) {
        void main().then((code) => {
          process.exitCode = code;
        });
      }
    } catch { /* non-fatal: library use */ }
  }
}
