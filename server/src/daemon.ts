import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  chmodSync,
} from "node:fs";
import { get as httpGet, request as httpRequest } from "node:http";
import { homedir } from "node:os";
import path from "node:path";
import { detectWsl } from "./platform/paths.ts";
import { isSeaRuntime } from "./sea.ts";
import { TOKENLENS_VERSION } from "./version.ts";

/**
 * Cross-platform detached-daemon lifecycle for TokenLens.
 *
 * The daemon is a plain `serve` invocation of the CLI, spawned detached
 * with stdout/stderr redirected to `daemon.log` in the state directory and
 * stdin ignored. Detaching + `unref()` means closing the terminal (or the
 * browser tab) never kills it, on Windows, macOS, Linux, and WSL alike.
 * A `daemon.json` state file (pid/port/token/version/mode, mode 0600)
 * makes re-runs single-instance and lets `tokenlens stop` shut the daemon
 * down cleanly over HTTP instead of by signal.
 *
 * This module only ever talks to 127.0.0.1 and to the TokenLens server's
 * own shutdown endpoint; it never touches agent session data.
 */

export { TOKENLENS_VERSION };
export const DAEMON_DEFAULT_PORT = 4173;
export const DAEMON_HOST = "127.0.0.1" as const;

export type DaemonMode = "local" | "demo";

export interface DaemonState {
  pid: number;
  port: number;
  host: string;
  startedAt: string;
  version: string;
  mode: DaemonMode;
  shutdownToken: string;
}

export interface DaemonHealth {
  ok?: boolean;
  service?: string;
  mode?: string;
  version?: string;
  port?: number;
  host?: string;
  pid?: number;
  [key: string]: unknown;
}

export interface RunningDaemon {
  state: DaemonState;
  health: DaemonHealth;
}

export type SpawnDaemonResult = RunningDaemon;

export type StopDaemonResult =
  | { stopped: true; pid: number; port: number }
  | { stopped: false; reason: "not-running" };

export interface ResolveStateDirOptions {
  stateDir?: string | undefined;
  platform?: string | undefined;
  env?: Record<string, string | undefined> | undefined;
  homedir?: string | undefined;
}

export interface SpawnDaemonOptions {
  stateDir?: string | undefined;
  port?: number | undefined;
  host?: string | undefined;
  demo?: boolean | undefined;
  demoMode?: boolean | undefined;
  mode?: DaemonMode | undefined;
  dataDir?: string | undefined;
  dir?: string | undefined;
  indexDbPath?: string | undefined;
  pollMs?: number | undefined;
  version?: string | undefined;
  staticDir?: string | undefined;
  shutdownToken?: string | undefined;
  /** Entry script to run with Node (defaults to detecting `process.argv[1]`). */
  scriptPath?: string | undefined;
  entryPath?: string | undefined;
  script?: string | undefined;
  /** Explicit executable override (standalone-binary / launcher use). */
  command?: string | undefined;
  args?: string[] | undefined;
  cwd?: string | undefined;
  env?: Record<string, string | undefined> | undefined;
  /** Overall startup deadline; the server must be healthy within this. */
  timeoutMs?: number | undefined;
}

export interface DaemonLookupOptions {
  stateDir?: string | undefined;
  timeoutMs?: number | undefined;
  healthTimeoutMs?: number | undefined;
}

const HEALTH_TIMEOUT_MS = 800;
const SPAWN_POLL_MS = 150;
const SPAWN_TIMEOUT_MS = 8_000;
const SHUTDOWN_GRACE_MS = 3_000;
const SIGTERM_GRACE_MS = 1_000;
const SIGKILL_GRACE_MS = 1_000;
const POLL_STEP_MS = 100;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function parsePort(value: unknown, fallback: number): number {
  const n = typeof value === "string" ? Number.parseInt(value, 10) : typeof value === "number" ? value : NaN;
  return Number.isFinite(n) && n > 0 && n <= 65_535 ? Math.floor(n) : fallback;
}

/**
 * Resolve the TokenLens state directory:
 * explicit argument / `TOKENLENS_STATE_DIR` first, otherwise the OS cache
 * dir (`%LOCALAPPDATA%\tokenlens` on Windows, `~/Library/Caches/tokenlens`
 * on macOS, `$XDG_CACHE_HOME/tokenlens` or `~/.cache/tokenlens` elsewhere,
 * including WSL).
 */
export function resolveStateDir(input?: string | ResolveStateDirOptions): string {
  const opts: ResolveStateDirOptions = typeof input === "string" ? { stateDir: input } : input ?? {};
  const env = opts.env ?? process.env;
  const wanted = opts.stateDir?.trim() || env.TOKENLENS_STATE_DIR?.trim();
  if (wanted) return path.resolve(wanted);

  const platform = opts.platform ?? process.platform;
  const home = opts.homedir ?? env.HOME ?? homedir();
  if (platform === "win32") {
    const join = path.win32.join.bind(path.win32);
    const base = env.LOCALAPPDATA?.trim() || join(home, "AppData", "Local");
    return join(base, "tokenlens");
  }
  if (platform === "darwin") {
    return path.join(home, "Library", "Caches", "tokenlens");
  }
  const cacheHome = env.XDG_CACHE_HOME?.trim() || path.join(home, ".cache");
  return path.join(cacheHome, "tokenlens");
}

export interface DaemonPaths {
  stateDir: string;
  statePath: string;
  jsonPath: string;
  logPath: string;
}

export function daemonPaths(input?: string | DaemonLookupOptions): DaemonPaths {
  const stateDir = resolveStateDir(typeof input === "string" ? input : input?.stateDir);
  const jsonPath = path.join(stateDir, "daemon.json");
  return { stateDir, statePath: jsonPath, jsonPath, logPath: path.join(stateDir, "daemon.log") };
}

export function daemonJsonPath(input?: string | DaemonLookupOptions): string {
  return daemonPaths(input).jsonPath;
}

export function daemonLogPath(input?: string | DaemonLookupOptions): string {
  return daemonPaths(input).logPath;
}

export function ensureStateDir(input?: string | DaemonLookupOptions): string {
  const { stateDir } = daemonPaths(input);
  mkdirSync(stateDir, { recursive: true });
  return stateDir;
}

function normalizeState(value: unknown): DaemonState | null {
  if (!value || typeof value !== "object") return null;
  const r = value as Record<string, unknown>;
  const pid = typeof r.pid === "number" ? r.pid : Number(r.pid);
  const port = typeof r.port === "number" ? r.port : Number(r.port);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) return null;
  return {
    pid,
    port,
    host: typeof r.host === "string" && r.host.trim() ? r.host.trim() : "127.0.0.1",
    startedAt: typeof r.startedAt === "string" && r.startedAt ? r.startedAt : new Date(0).toISOString(),
    version: typeof r.version === "string" && r.version ? r.version : TOKENLENS_VERSION,
    mode: r.mode === "demo" ? "demo" : "local",
    shutdownToken: typeof r.shutdownToken === "string" ? r.shutdownToken : "",
  };
}

/** Read `daemon.json`; malformed/invalid files are deleted and reported as absent. */
export function readDaemonState(input?: string | DaemonLookupOptions): DaemonState | null {
  const { jsonPath } = daemonPaths(input);
  let text: string;
  try {
    text = readFileSync(jsonPath, "utf8");
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    try { rmSync(jsonPath, { force: true }); } catch { /* ignore */ }
    return null;
  }
  const state = normalizeState(parsed);
  if (!state) {
    try { rmSync(jsonPath, { force: true }); } catch { /* ignore */ }
    return null;
  }
  return state;
}

/** Atomically write `daemon.json` (0600: it carries the shutdown token). */
export function writeDaemonState(
  state: DaemonState,
  input?: string | DaemonLookupOptions,
): DaemonState {
  const { stateDir, jsonPath } = daemonPaths(input);
  mkdirSync(stateDir, { recursive: true });
  const tmp = path.join(stateDir, `.daemon.json.tmp-${process.pid}-${randomBytes(4).toString("hex")}`);
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  renameSync(tmp, jsonPath);
  try { chmodSync(jsonPath, 0o600); } catch { /* Windows / best effort */ }
  return state;
}

/**
 * Remove `daemon.json`. When `expectedPid` is given the file is only
 * removed if it still describes that pid (never clobber a newer daemon).
 */
export function removeDaemonState(input?: string | DaemonLookupOptions, expectedPid?: number): boolean {
  const { jsonPath } = daemonPaths(input);
  if (expectedPid !== undefined) {
    const current = readDaemonState(input);
    if (!current || current.pid !== expectedPid) return false;
  }
  try {
    rmSync(jsonPath, { force: true });
    return true;
  } catch {
    return false;
  }
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: the process exists but belongs to another user.
    return (e as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

/** GET `/api/health`; resolves to the parsed JSON body, or null on any failure/timeout. */
export function fetchHealth(
  port: number,
  options?: { timeoutMs?: number | undefined; host?: string | undefined } | number,
): Promise<DaemonHealth | null> {
  const timeoutMs = typeof options === "number" ? options : options?.timeoutMs ?? HEALTH_TIMEOUT_MS;
  const host = (typeof options === "object" && options?.host?.trim()) || "127.0.0.1";
  return new Promise((resolve) => {
    let settled = false;
    const done = (v: DaemonHealth | null) => {
      if (!settled) { settled = true; resolve(v); }
    };
    let req: ReturnType<typeof httpGet>;
    try {
      req = httpGet({ host, port, path: "/api/health", timeout: timeoutMs }, (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > 1_048_576) { req.destroy(); done(null); return; }
          chunks.push(chunk);
        });
        res.on("end", () => {
          if (res.statusCode !== 200) { done(null); return; }
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
            done(parsed && typeof parsed === "object" ? (parsed as DaemonHealth) : null);
          } catch { done(null); }
        });
        res.on("error", () => done(null));
      });
    } catch {
      done(null);
      return;
    }
    req.on("timeout", () => { req.destroy(); done(null); });
    req.on("error", () => done(null));
  });
}

export function isTokenLensHealth(health: DaemonHealth | null | undefined): boolean {
  return Boolean(health && health.ok === true && health.service === "tokenlens-server");
}

async function fetchTokenLensHealth(port: number, timeoutMs: number, host = "127.0.0.1"): Promise<DaemonHealth | null> {
  const health = await fetchHealth(port, { timeoutMs, host });
  return isTokenLensHealth(health) ? health : null;
}

function lookupFrom(input?: string | DaemonLookupOptions): DaemonLookupOptions {
  return typeof input === "string" ? { stateDir: input } : input ?? {};
}

/**
 * Return the currently running daemon, if any. Reads `daemon.json`, checks
 * the pid is alive, and verifies TokenLens actually answers on the recorded
 * port. Stale state (dead pid, unresponsive or foreign server, corrupt
 * file) is removed and reported as “not running”.
 */
export async function getRunningDaemon(
  input?: string | DaemonLookupOptions,
): Promise<RunningDaemon | null> {
  const opts = lookupFrom(input);
  const state = readDaemonState(opts.stateDir);
  if (!state) return null;
  if (!isProcessAlive(state.pid)) {
    removeDaemonState(opts.stateDir, state.pid);
    return null;
  }
  const health = await fetchTokenLensHealth(
    state.port,
    opts.healthTimeoutMs ?? HEALTH_TIMEOUT_MS,
    state.host || "127.0.0.1",
  );
  if (!health) {
    removeDaemonState(opts.stateDir, state.pid);
    return null;
  }
  return { state, health };
}

/** Last `lines` lines of `daemon.log` (empty string when unavailable). */
export function readDaemonLogTail(input?: string | DaemonLookupOptions, lines = 20): string {
  const { logPath } = daemonPaths(typeof input === "string" ? input : input?.stateDir);
  try {
    const st = statSync(logPath);
    const maxBytes = 65_536;
    const start = Math.max(0, st.size - maxBytes);
    const len = st.size - start;
    const fd = openSync(logPath, "r");
    try {
      const buf = Buffer.alloc(len);
      let read = 0;
      while (read < len) {
        const n = readSync(fd, buf, read, len - read, start + read);
        if (n === 0) break;
        read += n;
      }
      const text = buf.subarray(0, read).toString("utf8");
      const all = text.split(/\r?\n/);
      return all.slice(-Math.max(1, lines)).join("\n").trim();
    } finally {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  } catch {
    return "";
  }
}

const SCRIPT_RE = /\.(?:mjs|cjs|js|ts|mts|cts)$/i;

/**
 * Decide how to spawn the `serve` command so it works both for
 * `node dist/cli.mjs serve …` and for a future standalone executable
 * (Step 7), where `process.execPath` is the binary itself.
 */
export function resolveDaemonSpawnCommand(
  options: SpawnDaemonOptions = {},
): { command: string; prefixArgs: string[] } {
  if (options.command) {
    return { command: options.command, prefixArgs: options.args ?? [] };
  }
  if (isSeaRuntime()) {
    // Standalone executable: process.execPath *is* the CLI. There is no
    // script path to pass -- argv[1] may be the executable itself or the
    // first user argument, so it must never be forwarded as a script.
    return { command: process.execPath, prefixArgs: [] };
  }
  const scriptPath = options.scriptPath ?? options.entryPath ?? options.script ?? process.argv[1];
  if (scriptPath && SCRIPT_RE.test(scriptPath)) {
    if (/\.tsx?$/i.test(scriptPath)) {
      // Plain Node cannot strip every TS construct in the source tree
      // (e.g. parameter properties); the dev-only tsx loader can. Built
      // .js/.mjs scripts (the production path) spawn exactly as
      // `node <script> serve ...`.
      return { command: process.execPath, prefixArgs: ["--import", "tsx", scriptPath] };
    }
    return { command: process.execPath, prefixArgs: [scriptPath] };
  }
  return { command: process.execPath, prefixArgs: [] };
}

/**
 * Spawn the detached TokenLens daemon (unless one is already running, in
 * which case the existing instance is returned) and wait until it answers
 * TokenLens health checks. Resolves with `{ state, health }`; throws with
 * the tail of `daemon.log` if the daemon never becomes healthy.
 */
export async function spawnDaemon(options: SpawnDaemonOptions = {}): Promise<RunningDaemon> {
  const stateDir = resolveStateDir(options.stateDir);
  const existing = await getRunningDaemon(stateDir);
  if (existing) return existing;

  ensureStateDir(stateDir);
  const { logPath } = daemonPaths(stateDir);
  const port = parsePort(options.port ?? process.env.TOKENLENS_PORT, DAEMON_DEFAULT_PORT);
  const demoMode = options.demoMode ?? options.demo ?? options.mode === "demo";
  const mode: DaemonMode = demoMode ? "demo" : "local";
  const version = options.version ?? TOKENLENS_VERSION;
  const shutdownToken = options.shutdownToken?.trim() || randomBytes(32).toString("hex");
  const dataDir = options.dataDir ?? options.dir;
  const requestedHost = options.host?.trim();
  const connectHost =
    !requestedHost || requestedHost === "0.0.0.0" || requestedHost === "lan"
      ? "127.0.0.1"
      : requestedHost === "::"
        ? "::1"
        : requestedHost;

  const flags: string[] = ["--port", String(port), "--state-dir", stateDir, "--shutdown-token", shutdownToken];
  if (demoMode) flags.push("--demo");
  if (dataDir) flags.push("--dir", dataDir);
  if (options.indexDbPath) flags.push("--index-db", options.indexDbPath);
  if (options.pollMs !== undefined) flags.push("--poll-ms", String(options.pollMs));
  if (options.staticDir) flags.push("--static-dir", options.staticDir);
  if (options.host && options.host.trim() && options.host.trim() !== "127.0.0.1") {
    flags.push("--host", options.host.trim());
  }

  const { command, prefixArgs } = resolveDaemonSpawnCommand(options);
  const args = [...prefixArgs, "serve", ...flags];
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...(options.env ?? {}),
    TOKENLENS_STATE_DIR: stateDir,
    TOKENLENS_SHUTDOWN_TOKEN: shutdownToken,
  };

  let logFd: number;
  let child: ChildProcess;
  try {
    logFd = openSync(logPath, "a");
    child = spawn(command, args, {
      detached: true,
      stdio: ["ignore", logFd, logFd],
      shell: false,
      windowsHide: true,
      ...(options.cwd ? { cwd: options.cwd } : {}),
      env,
    });
  } catch (e) {
    const tail = readDaemonLogTail(stateDir, 20);
    throw new Error(
      `TokenLens daemon failed to start: ${e instanceof Error ? e.message : String(e)}` +
        (tail ? `\n--- daemon.log (tail) ---\n${tail}` : ""),
    );
  }
  // The parent must not hold the log open or hang on the child.
  try { closeSync(logFd); } catch { /* ignore */ }

  let exited = false;
  child.on("error", () => { exited = true; });
  child.on("exit", () => { exited = true; });
  child.unref();

  const expectedState: DaemonState = {
    pid: child.pid ?? -1,
    port,
    host: connectHost,
    startedAt: new Date().toISOString(),
    version,
    mode,
    shutdownToken,
  };
  if (child.pid) {
    try {
      writeDaemonState(expectedState, stateDir);
    } catch (e) {
      throw new Error(
        `TokenLens daemon failed to record its state file: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  const timeoutMs = options.timeoutMs ?? SPAWN_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const health = await fetchTokenLensHealth(port, HEALTH_TIMEOUT_MS, connectHost);
    if (health) {
      const recorded = readDaemonState(stateDir);
      const state =
        recorded && (child.pid === undefined || recorded.pid === child.pid)
          ? recorded
          : recorded && recorded.port !== port
            ? recorded
            : expectedState;
      if (!recorded && child.pid) {
        try { writeDaemonState(expectedState, stateDir); } catch { /* best effort */ }
      }
      return { state, health };
    }
    if (exited || child.exitCode !== null || child.signalCode !== null) break;
    if (Date.now() >= deadline) break;
    await sleep(Math.min(SPAWN_POLL_MS, Math.max(0, deadline - Date.now())));
  }

  if (child.pid) removeDaemonState(stateDir, child.pid);
  const tail = readDaemonLogTail(stateDir, 20);
  throw new Error(
    `TokenLens daemon failed to start on http://${connectHost}:${port} within ${Math.round(timeoutMs / 1000)}s.` +
      (tail ? `\n--- daemon.log (tail) ---\n${tail}` : `\nSee ${logPath} for details.`),
  );
}

/** Alias: return the running daemon, spawning one when necessary. */
export const ensureDaemon = spawnDaemon;
/** Alias kept for callers that phrase spawning as “starting”. */
export const startDaemon = spawnDaemon;

function postShutdown(port: number, token: string, host = "127.0.0.1"): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v: boolean) => { if (!settled) { settled = true; resolve(v); } };
    let req: ReturnType<typeof httpRequest>;
    try {
      req = httpRequest(
        {
          host,
          port,
          path: "/api/shutdown",
          method: "POST",
          timeout: 3_000,
          headers: {
            "X-TokenLens-Shutdown": token,
            "x-tokenlens-request": "1",
            "content-length": "0",
          },
        },
        (res) => {
          res.resume();
          res.on("end", () => done(true));
          res.on("error", () => done(true));
        },
      );
    } catch {
      done(false);
      return;
    }
    req.on("timeout", () => { req.destroy(); done(false); });
    req.on("error", () => done(false));
    req.end();
  });
}

async function waitForExit(pid: number, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  for (;;) {
    if (!isProcessAlive(pid)) return true;
    if (Date.now() >= deadline) return !isProcessAlive(pid);
    await sleep(Math.min(POLL_STEP_MS, Math.max(0, deadline - Date.now())));
  }
}

/**
 * Stop the running daemon cleanly: authenticated `POST /api/shutdown`
 * first (so the server flushes its index DB identically everywhere),
 * then SIGTERM/SIGKILL fallbacks. Returns `{ stopped: false }` when no
 * TokenLens daemon is running.
 */
export async function stopDaemon(
  input?: string | (DaemonLookupOptions & { forceWaitMs?: number | undefined }),
): Promise<StopDaemonResult> {
  const opts = lookupFrom(input as string | DaemonLookupOptions);
  const running = await getRunningDaemon(opts.stateDir);
  if (!running) return { stopped: false, reason: "not-running" };
  const { pid, port, shutdownToken } = running.state;

  await postShutdown(port, shutdownToken, running.state.host || "127.0.0.1");
  if (!(await waitForExit(pid, SHUTDOWN_GRACE_MS))) {
    try { process.kill(pid, "SIGTERM"); } catch { /* already gone / no permission */ }
    if (!(await waitForExit(pid, SIGTERM_GRACE_MS))) {
      // A daemon that ignored the graceful endpoint and SIGTERM should not
      // be left as an orphan holding the port and state file.
      try { process.kill(pid, "SIGKILL"); } catch { /* ignore */ }
      await waitForExit(pid, (input as { forceWaitMs?: number } | undefined)?.forceWaitMs ?? SIGKILL_GRACE_MS).catch(() => undefined);
    }
  }
  removeDaemonState(opts.stateDir, pid);
  return { stopped: true, pid, port };
}

function spawnDetached(command: string, args: string[]): ChildProcess | undefined {
  try {
    const child = spawn(command, args, {
      detached: true,
      stdio: "ignore",
      shell: false,
      windowsHide: true,
    });
    child.on("error", () => { /* headless machines must never crash */ });
    child.unref();
    return child;
  } catch {
    return undefined;
  }
}

/**
 * Open `url` in the user's default browser, cross-platform. Never throws:
 * failures (headless/SSH, missing opener) are silently ignored.
 */
export function openBrowser(
  url: string,
  options?: { platform?: string | undefined; env?: Record<string, string | undefined> | undefined },
): ChildProcess | undefined {
  const platform = options?.platform ?? process.platform;
  const env = options?.env ?? process.env;
  try {
    if (platform === "darwin") {
      return spawnDetached("open", [url]);
    }
    if (platform === "win32") {
      return spawnDetached("cmd", ["/c", "start", "", url]);
    }
    if (platform === "linux" && detectWsl(env)) {
      try {
        const child = spawn("wslview", [url], {
          detached: true,
          stdio: "ignore",
          shell: false,
          windowsHide: true,
        });
        child.on("error", (err) => {
          if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
            spawnDetached("cmd.exe", ["/c", "start", "", url]);
          }
        });
        child.unref();
        return child;
      } catch {
        return spawnDetached("cmd.exe", ["/c", "start", "", url]);
      }
    }
    return spawnDetached("xdg-open", [url]);
  } catch {
    return undefined;
  }
}

// Friendly aliases (no behaviour change).
export const getStateDir = resolveStateDir;
export const defaultStateDir = resolveStateDir;
export const readState = readDaemonState;
export const writeState = writeDaemonState;
export const removeState = removeDaemonState;
export const isPidAlive = isProcessAlive;
export const checkHealth = fetchHealth;
export const getDaemonLogTail = readDaemonLogTail;
