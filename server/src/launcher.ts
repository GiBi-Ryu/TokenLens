import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { networkInterfaces } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DAEMON_DEFAULT_PORT,
  ensureStateDir,
  fetchHealth,
  getRunningDaemon,
  isTokenLensHealth,
  openBrowser,
  removeDaemonState,
  resolveStateDir,
  type RunningDaemon,
} from "./daemon.ts";
import {
  resolveBindHost,
  startServer,
  type ServerStats,
  type StartedServer,
  type StartServerOptions,
} from "./index.ts";
import { createSeaAssetResolver, isSeaRuntime } from "./sea.ts";
import {
  createTui,
  type TokenLensTui,
  type TuiPhase,
  type TuiReadable,
  type TuiRenderState,
  type TuiWritable,
} from "./tui.ts";
import { resolveTokenLensVersion } from "./version.ts";

/**
 * Unified in-process launcher for TokenLens.
 *
 * Runs the real `startServer()` in the launcher process (no child daemon, no
 * orphan processes), owns the live terminal UI, and coordinates shutdown from
 * both Ctrl+C (signals) and the authenticated `POST /api/shutdown` route used
 * by the localhost dashboard. The detached daemon CLI (`tokenlens start`)
 * remains available for headless/scripted use.
 */

export interface LaunchOptions {
  port?: number | undefined;
  strictPort?: boolean | undefined;
  host?: string | undefined;
  demoMode?: boolean | undefined;
  dataDir?: string | undefined;
  /** Override WSL auto-detection (tests / deterministic runs). */
  isWsl?: boolean | undefined;
  indexDbPath?: string | undefined;
  staticDir?: string | undefined;
  pollMs?: number | undefined;
  stateDir?: string | undefined;
  noOpen?: boolean | undefined;
  noTui?: boolean | undefined;
  /** Explicit TUI override (true forces TUI, false disables it). */
  tui?: boolean | undefined;
  version?: string | undefined;
  env?: Record<string, string | undefined> | undefined;
  stdout?: TuiWritable | undefined;
  stdin?: TuiReadable | undefined;
  openBrowserFn?: ((url: string) => unknown) | undefined;
  tickMs?: number | undefined;
  flashMs?: number | undefined;
  /** Install SIGINT/SIGTERM/SIGHUP/crash handlers (CLI default true). */
  manageProcessHandlers?: boolean | undefined;
  /** Wait for keypress on Windows TTY errors (default true). */
  pauseOnWindowsError?: boolean | undefined;
}

export interface LauncherSession {
  existing?: RunningDaemon | undefined;
  server?: StartedServer | undefined;
  port?: number | undefined;
  displayUrl?: string | undefined;
  connectUrl?: string | undefined;
  networkUrl?: string | undefined;
  stateDir: string;
  logPath: string;
  version: string;
  tui?: TokenLensTui | undefined;
  closed: Promise<number>;
  requestShutdown: (reason?: string) => Promise<void>;
  refreshStats: () => ServerStats;
  dispose: () => Promise<void>;
}

export interface FatalErrorInfo {
  stateDir?: string | undefined;
  logPath?: string | undefined;
  context?: string | undefined;
  noPause?: boolean | undefined;
  env?: Record<string, string | undefined> | undefined;
  stdin?: TuiReadable | undefined;
}

const SPAWN_READY_TIMEOUT_MS = 5_000;
const SHUTDOWN_SAFETY_TIMEOUT_MS = 5_000;
const PORT_PROBE_RANGE = 30;
const HEALTH_POLL_MS = 100;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function unrefTimer(timer: unknown): void {
  if (timer && typeof timer === "object" && "unref" in timer) {
    try {
      (timer as { unref: () => void }).unref();
    } catch {
      /* ignore */
    }
  }
}

function formatUrlHost(host: string): string {
  if (host.includes(":") && !host.startsWith("[")) return `[${host}]`;
  return host;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorStack(error: unknown): string {
  if (error instanceof Error) return error.stack ?? `${error.name}: ${error.message}`;
  return String(error);
}

function formatLogArg(arg: unknown): string {
  if (arg instanceof Error) return errorStack(arg);
  if (typeof arg === "string") return arg;
  try {
    return JSON.stringify(arg);
  } catch {
    return String(arg);
  }
}

export function launcherLogPath(stateDir?: string | undefined): string {
  return path.join(resolveStateDir(stateDir), "launcher.log");
}

/** Append one diagnostic line to launcher.log (append-only; never throws). */
export function appendLauncherLog(logPath: string, message: string): void {
  try {
    mkdirSync(path.dirname(logPath), { recursive: true });
    appendFileSync(logPath, `[${new Date().toISOString()}] ${message}\n`, { encoding: "utf8", mode: 0o600 });
  } catch {
    /* logging must never break startup or shutdown */
  }
}

/** Route console diagnostics to launcher.log while the TUI owns stdout. */
export function redirectConsoleToLog(logPath: string): () => void {
  const original = {
    log: console.log,
    info: console.info,
    warn: console.warn,
    error: console.error,
    debug: console.debug,
  };
  const write = (level: string, args: unknown[]): void => {
    appendLauncherLog(logPath, `[${level}] ${args.map(formatLogArg).join(" ")}`);
  };
  console.log = (...args: unknown[]) => write("log", args);
  console.info = (...args: unknown[]) => write("info", args);
  console.warn = (...args: unknown[]) => write("warn", args);
  console.error = (...args: unknown[]) => write("error", args);
  console.debug = (...args: unknown[]) => write("debug", args);
  let restored = false;
  return () => {
    if (restored) return;
    restored = true;
    console.log = original.log;
    console.info = original.info;
    console.warn = original.warn;
    console.error = original.error;
    console.debug = original.debug;
  };
}

export function shouldOpenBrowser(options: LaunchOptions, env: Record<string, string | undefined>): boolean {
  if (options.noOpen) return false;
  if (env.TOKENLENS_NO_OPEN === "1" || env.TOKENLENS_OPEN_BROWSER === "0") return false;
  return true;
}

export function shouldUseTui(options: LaunchOptions): boolean {
  if (options.tui !== undefined) return options.tui;
  if (options.noTui) return false;
  const env = options.env ?? process.env;
  if (env.TOKENLENS_TUI === "0" || env.TOKENLENS_NO_TUI === "1") return false;
  if (env.TOKENLENS_TUI === "1") return true;
  const stdout = options.stdout ?? process.stdout;
  return Boolean(stdout.isTTY);
}

/** Locate built web assets for source/dev launches (SEA uses embedded assets). */
export function findLauncherStaticDir(moduleUrl: string = import.meta.url): string | undefined {
  const candidates: string[] = [];
  try {
    const here = path.dirname(fileURLToPath(moduleUrl));
    candidates.push(
      path.join(here, "web"),
      path.resolve(here, "..", "..", "dist", "web"),
      path.resolve(here, "..", "..", "web", "dist"),
    );
  } catch {
    /* CJS bundle */
  }
  candidates.push(
    path.resolve(process.cwd(), "dist", "web"),
    path.resolve(process.cwd(), "web", "dist"),
  );
  for (const candidate of candidates) {
    if (existsSync(path.join(candidate, "index.html"))) return candidate;
  }
  return undefined;
}

/** First non-internal IPv4 address of this machine (for explicit LAN mode). */
export function resolveLanIpv4(
  interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces(),
): string | undefined {
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.internal) continue;
      const family = String(entry.family).toLowerCase();
      if ((family === "ipv4" || family === "4") && entry.address && !entry.address.startsWith("127.")) {
        return entry.address;
      }
    }
  }
  return undefined;
}

export function resolveNetworkUrl(
  bindHost: string,
  port: number,
  interfaces?: ReturnType<typeof networkInterfaces>,
): string | undefined {
  const host = bindHost.trim().toLowerCase();
  if (!host || host === "127.0.0.1" || host === "localhost" || host === "::1" || host.startsWith("127.")) {
    return undefined;
  }
  if (host === "0.0.0.0" || host === "lan" || host === "::") {
    const lanIp = resolveLanIpv4(interfaces);
    return lanIp ? `http://${lanIp}:${port}` : undefined;
  }
  return `http://${formatUrlHost(bindHost)}:${port}`;
}

function isWildcardOrLoopback(host: string): boolean {
  const value = host.trim().toLowerCase();
  return (
    value === "127.0.0.1" ||
    value === "localhost" ||
    value === "::1" ||
    value === "0.0.0.0" ||
    value === "::" ||
    value.startsWith("127.")
  );
}

export function isAddressInUseError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: unknown; cause?: { code?: unknown } | null; message?: unknown };
  if (candidate.code === "EADDRINUSE") return true;
  if (candidate.cause && candidate.cause.code === "EADDRINUSE") return true;
  return typeof candidate.message === "string" && /EADDRINUSE|already in use/i.test(candidate.message);
}

function parseRequestedPort(options: LaunchOptions, env: Record<string, string | undefined>): number {
  if (options.port !== undefined) return options.port;
  const rawText = env.TOKENLENS_PORT?.trim();
  if (rawText) {
    const parsed = Number.parseInt(rawText, 10);
    if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 65_535) return parsed;
  }
  return DAEMON_DEFAULT_PORT;
}

function staticAssetOptions(
  options: LaunchOptions,
  env: Record<string, string | undefined>,
): { staticDir?: string; staticAssetResolver?: (urlPath: string) => { content: Buffer; contentType: string } | null } {
  const explicitRaw = options.staticDir?.trim() || env.TOKENLENS_STATIC_DIR?.trim();
  if (explicitRaw) {
    const staticDir = path.resolve(explicitRaw);
    if (!existsSync(path.join(staticDir, "index.html"))) {
      throw new Error(
        `Built web assets were not found at ${staticDir} (missing index.html). Run "npm run build" first or pass a valid --static-dir.`,
      );
    }
    return { staticDir };
  }
  if (isSeaRuntime()) {
    const resolver = createSeaAssetResolver();
    if (!resolver("/")) {
      throw new Error(
        "Embedded web assets are missing from this TokenLens executable. Rebuild it with \"npm run build:exe\".",
      );
    }
    return { staticAssetResolver: resolver };
  }
  const found = findLauncherStaticDir();
  if (!found) {
    throw new Error(
      "Built web assets were not found (expected dist/web/index.html). Run \"npm run build\" before launching TokenLens.",
    );
  }
  return { staticDir: found };
}

async function waitForHealthyServer(
  connectHost: string,
  port: number,
  timeoutMs = SPAWN_READY_TIMEOUT_MS,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  let lastError = "no response";
  for (;;) {
    const health = await fetchHealth(port, { timeoutMs: 800, host: connectHost });
    if (health && isTokenLensHealth(health) && Number(health.port) === port) {
      return health as Record<string, unknown>;
    }
    if (health) lastError = "unexpected /api/health response";
    else lastError = `no healthy response on ${connectHost}:${port}`;
    if (Date.now() >= deadline) {
      throw new Error(`TokenLens started but did not pass its health check (${lastError}) within ${timeoutMs}ms.`);
    }
    await sleep(HEALTH_POLL_MS);
  }
}

/** Trigger a read-only rescan through the already-running server. */
export function rescanServer(connectHost: string, port: number, timeoutMs = 15_000): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (error?: Error): void => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve();
    };
    let req: ReturnType<typeof httpRequest>;
    try {
      req = httpRequest(
        {
          host: connectHost,
          port,
          path: "/api/refresh",
          method: "POST",
          timeout: timeoutMs,
          headers: { "content-length": "0" },
        },
        (res) => {
          res.resume();
          res.on("end", () => {
            if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) done();
            else done(new Error(`Rescan failed with HTTP ${res.statusCode ?? "unknown"}`));
          });
          res.on("error", (error) => done(error));
        },
      );
    } catch (error) {
      done(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    req.on("timeout", () => {
      req.destroy();
      done(new Error("Rescan timed out"));
    });
    req.on("error", (error) => done(error));
    req.end();
  });
}

function plainStatusWrite(stdout: TuiWritable, text: string): void {
  try {
    stdout.write(`${text}\n`);
  } catch {
    /* stream closed */
  }
}

function reasonStatus(reason: string): string {
  if (reason.startsWith("POST /api/shutdown") || /web dashboard/i.test(reason)) {
    return "Stop requested from web dashboard. Shutting down...";
  }
  return "Stopping TokenLens...";
}

function emptyStats(version: string): ServerStats {
  return {
    totalTokens: 0,
    totalSessions: 0,
    totalUsageRecords: 0,
    activeAgents: 0,
    version,
    mode: "local",
    lastScanAt: null,
  };
}

/**
 * Start the unified launcher. Resolves once the server is healthy and the TUI
 * is rendering; `session.closed` resolves with the exit code after shutdown.
 * If another TokenLens instance is already running, `session.existing` is set
 * and no duplicate server is started.
 */
export async function createLauncher(options: LaunchOptions = {}): Promise<LauncherSession> {
  const env = options.env ?? process.env;
  const version = options.version?.trim() || resolveTokenLensVersion();
  const stateDir = resolveStateDir(options.stateDir || env.TOKENLENS_STATE_DIR);
  const logPath = path.join(stateDir, "launcher.log");
  const stdout = options.stdout ?? (process.stdout as unknown as TuiWritable);
  const stdin = options.stdin ?? (process.stdin as unknown as TuiReadable);
  const startedAtMs = Date.now();

  try {
    ensureStateDir(stateDir);
  } catch (error) {
    throw new Error(
      `Cannot create TokenLens state directory "${stateDir}": ${errorMessage(error)}. Check permissions or pass --state-dir <writable-path>.`,
      { cause: error },
    );
  }

  // Single-instance protection: verify a live TokenLens server, not just a PID.
  const existing = await getRunningDaemon(stateDir);
  if (existing) {
    const existingPort = existing.state.port;
    const existingHost = existing.state.host || "127.0.0.1";
    return {
      existing,
      stateDir,
      logPath,
      version,
      port: existingPort,
      displayUrl: `http://localhost:${existingPort}`,
      connectUrl: `http://${formatUrlHost(existingHost)}:${existingPort}/`,
      closed: Promise.resolve(0),
      requestShutdown: async () => undefined,
      refreshStats: () => emptyStats(version),
      dispose: async () => undefined,
    };
  }

  const useTui = shouldUseTui(options);
  const assets = staticAssetOptions(options, env);
  const hostConfig = resolveBindHost(options.host);
  const requestedPort = parseRequestedPort(options, env);
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65_535) {
    throw new Error(`Invalid port ${String(requestedPort)}: expected an integer between 0 and 65535`);
  }

  // Mutable session pieces wired into TUI callbacks and server hooks.
  let server: StartedServer | undefined;
  let tui: TokenLensTui | undefined;
  let latestStats: ServerStats = emptyStats(version);
  let shutdownRequested = false;
  let finalized = false;
  let safetyTimer: ReturnType<typeof setTimeout> | null = null;
  let restoreConsole: (() => void) | undefined;
  let resolveClosed: (code: number) => void = () => undefined;
  const closedPromise = new Promise<number>((resolve) => {
    resolveClosed = resolve;
  });
  let displayUrl = "http://localhost:0";
  let connectUrl = "http://127.0.0.1:0/";
  let networkUrl: string | undefined;
  let connectHostForClient = "127.0.0.1";
  let actualPort = requestedPort;

  const applyStats = (stats: ServerStats): void => {
    latestStats = stats;
    tui?.update({
      totalTokens: stats.totalTokens,
      totalSessions: stats.totalSessions,
      activeAgents: stats.activeAgents,
    });
  };

  const refreshStats = (): ServerStats => {
    if (!server) return latestStats;
    const stats = server.getStats();
    applyStats(stats);
    return stats;
  };

  const finalize = (): void => {
    if (finalized) return;
    finalized = true;
    if (safetyTimer) clearTimeout(safetyTimer);
    safetyTimer = null;
    try {
      if (server) removeDaemonState(stateDir, process.pid);
    } catch {
      /* ignore */
    }
    restoreConsole?.();
    restoreConsole = undefined;
    if (tui) {
      try {
        tui.finish("TokenLens stopped cleanly.");
      } catch {
        /* ignore */
      }
    } else if (server) {
      plainStatusWrite(stdout, "> TokenLens stopped cleanly.");
    }
    resolveClosed(0);
  };

  const applyStoppingStatus = (reason: string): void => {
    if (!tui) return;
    const status = reasonStatus(reason);
    tui.setPhase("stopping", status);
  };

  const scheduleSafety = (reason: string): void => {
    if (safetyTimer !== null) return;
    safetyTimer = setTimeout(() => {
      appendLauncherLog(logPath, `[warn] shutdown safety timeout reached (${reason}); forcing cleanup`);
      try {
        server?.server.closeAllConnections?.();
      } catch {
        /* ignore */
      }
      finalize();
    }, SHUTDOWN_SAFETY_TIMEOUT_MS);
    unrefTimer(safetyTimer);
  };

  const handleServerShutdown = (reason: string): void => {
    if (shutdownRequested) return;
    shutdownRequested = true;
    appendLauncherLog(logPath, `shutdown requested (${reason})`);
    applyStoppingStatus(reason);
    scheduleSafety(reason);
  };

  const requestShutdown = async (reason = "SIGINT"): Promise<void> => {
    if (!server) return;
    if (!shutdownRequested) {
      shutdownRequested = true;
      appendLauncherLog(logPath, `shutdown requested (${reason})`);
      applyStoppingStatus(reason);
      scheduleSafety(reason);
    }
    try {
      await server.close();
    } catch (error) {
      appendLauncherLog(logPath, `[error] graceful close failed: ${errorStack(error)}`);
    }
    // `server.closed` resolves from shutdownInternal; ensure finalization even
    // if a caller closed the server directly.
    finalize();
  };

  const openDashboard = (): boolean => {
    const opener = options.openBrowserFn ?? openBrowser;
    try {
      const result = opener(`${displayUrl}/`);
      return result !== undefined;
    } catch (error) {
      appendLauncherLog(logPath, `[warn] could not open browser: ${errorStack(error)}`);
      return false;
    }
  };

  if (useTui) {
    restoreConsole = redirectConsoleToLog(logPath);
    tui = createTui({
      stdout,
      stdin,
      state: {
        phase: "initializing",
        status: "Initializing TokenLens...",
        version,
        startedAtMs,
        totalTokens: 0,
        totalSessions: 0,
        activeAgents: 0,
      },
      tickMs: options.tickMs,
      flashMs: options.flashMs,
      onOpen: () => openDashboard(),
      onRescan: async () => {
        await rescanServer(connectHostForClient, actualPort);
        refreshStats();
      },
      onQuit: () => {
        void requestShutdown("SIGINT");
      },
      onRefresh: () => {
        refreshStats();
      },
    });
    tui.start();
    tui.setPhase("starting", "Starting local server...");
  }

  const cleanupOnStartupFailure = async (): Promise<void> => {
    try {
      tui?.dispose();
    } catch {
      /* ignore */
    }
    try {
      server?.server.closeAllConnections?.();
    } catch {
      /* ignore */
    }
    try {
      if (server) await server.close();
    } catch {
      /* ignore */
    }
    restoreConsole?.();
    restoreConsole = undefined;
    try {
      removeDaemonState(stateDir, process.pid);
    } catch {
      /* ignore */
    }
  };

  try {
    const candidates: number[] = [];
    if (requestedPort === 0) {
      candidates.push(0);
    } else {
      for (let port = requestedPort; port <= Math.min(65_535, requestedPort + PORT_PROBE_RANGE); port += 1) {
        candidates.push(port);
      }
      if (!options.strictPort) candidates.push(0);
    }

    let lastPortError: unknown;
    for (const candidate of candidates) {
      const shutdownToken = randomBytes(32).toString("hex");
      const serverOptions: StartServerOptions = {
        port: candidate,
        ...(options.host ? { host: options.host } : {}),
        ...(assets.staticDir ? { staticDir: assets.staticDir } : {}),
        ...(assets.staticAssetResolver ? { staticAssetResolver: assets.staticAssetResolver } : {}),
        demoMode: options.demoMode ?? false,
        ...(options.dataDir ? { dataDir: options.dataDir } : {}),
        ...(options.isWsl !== undefined ? { isWsl: options.isWsl } : {}),
        ...(options.indexDbPath ? { indexDbPath: options.indexDbPath } : {}),
        ...(options.pollMs !== undefined ? { pollMs: options.pollMs } : {}),
        allowShutdown: true,
        shutdownToken,
        stateDir,
        version,
        installSignalHandlers: false,
        onShutdown: (reason) => handleServerShutdown(reason),
        onScan: (stats) => applyStats(stats),
        ...(options.env ? { env: options.env } : {}),
      };
      try {
        server = await startServer(serverOptions);
        break;
      } catch (error) {
        if (isAddressInUseError(error) && !options.strictPort && candidate !== 0) {
          lastPortError = error;
          appendLauncherLog(logPath, `port ${candidate} unavailable; trying next free port`);
          continue;
        }
        if (isAddressInUseError(error)) {
          lastPortError = error;
          break;
        }
        throw error;
      }
    }

    if (!server) {
      if (options.strictPort) {
        throw new Error(
          `Port ${requestedPort} is already in use on ${hostConfig.bindHost}. Choose another --port or omit --strict-port to select the next free port automatically.`,
          { cause: lastPortError },
        );
      }
      throw new Error(
        `Could not find a free local port starting at ${requestedPort}. ${errorMessage(lastPortError)}`,
        { cause: lastPortError },
      );
    }

    actualPort = server.port;
    connectHostForClient = server.connectHost;
    displayUrl = isWildcardOrLoopback(hostConfig.bindHost)
      ? `http://localhost:${actualPort}`
      : `http://${formatUrlHost(hostConfig.bindHost)}:${actualPort}`;
    connectUrl = `${server.url.replace(/\/$/, "")}/`;
    networkUrl = hostConfig.network
      ? resolveNetworkUrl(hostConfig.bindHost, actualPort)
      : undefined;
    const networkLabel = hostConfig.network
      ? networkUrl ?? `Bound to ${formatUrlHost(hostConfig.bindHost)} (no LAN IPv4 detected)`
      : "Local only (127.0.0.1)";

    // Real HTTP readiness verification before announcing the dashboard.
    await waitForHealthyServer(server.connectHost, actualPort);

    void server.closed.then(() => finalize(), (error) => {
      appendLauncherLog(logPath, `[error] server closed with error: ${errorStack(error)}`);
      finalize();
    });

    latestStats = server.getStats();
    const runningState: Partial<TuiRenderState> = {
      phase: "running" as TuiPhase,
      status: "TokenLens is running...",
      url: displayUrl,
      localAddress: displayUrl,
      ...(networkUrl ? { networkUrl } : {}),
      networkLabel,
      totalTokens: latestStats.totalTokens,
      totalSessions: latestStats.totalSessions,
      activeAgents: latestStats.activeAgents,
      version,
    };
    if (tui) {
      tui.update(runningState);
    } else {
      plainStatusWrite(stdout, `TokenLens is running at ${displayUrl} (PID ${process.pid})`);
    }

    if (shouldOpenBrowser(options, env)) {
      openDashboard();
    }

    appendLauncherLog(
      logPath,
      `started on ${displayUrl} (port ${actualPort}, pid ${process.pid}, mode ${options.demoMode ? "demo" : "local"})` +
        (networkUrl ? ` network ${networkUrl}` : ""),
    );

    return {
      server,
      port: actualPort,
      displayUrl,
      connectUrl,
      ...(networkUrl ? { networkUrl } : {}),
      stateDir,
      logPath,
      version,
      ...(tui ? { tui } : {}),
      closed: closedPromise,
      requestShutdown,
      refreshStats,
      dispose: async () => {
        if (!finalized) {
          await requestShutdown("dispose");
        }
      },
    };
  } catch (error) {
    await cleanupOnStartupFailure();
    throw error;
  }
}

function installSignalHandlers(
  getSession: () => LauncherSession | undefined,
  queuePending?: (signal: NodeJS.Signals) => void,
): () => void {
  const signals: NodeJS.Signals[] =
    process.platform === "win32" ? ["SIGINT", "SIGTERM", "SIGBREAK"] : ["SIGINT", "SIGTERM", "SIGHUP"];
  const handlers: Array<{ signal: NodeJS.Signals; handler: () => void }> = [];
  for (const signal of signals) {
    const handler = (): void => {
      const session = getSession();
      if (!session) {
        queuePending?.(signal);
        return;
      }
      void session.requestShutdown(signal);
    };
    try {
      process.on(signal, handler);
      handlers.push({ signal, handler });
    } catch {
      /* unsupported signal on this platform */
    }
  }
  return () => {
    for (const { signal, handler } of handlers) {
      try {
        process.off(signal, handler);
      } catch {
        /* ignore */
      }
    }
  };
}

function installCrashHandlers(session: LauncherSession, options: LaunchOptions): () => void {
  const env = options.env ?? process.env;
  let handling = false;
  const handle = (error: unknown): void => {
    if (handling) return;
    handling = true;
    appendLauncherLog(session.logPath, `[fatal] ${errorStack(error)}`);
    try {
      session.tui?.dispose();
    } catch {
      /* ignore */
    }
    void (async () => {
      try {
        await session.server?.close();
      } catch {
        /* ignore */
      }
      try {
        removeDaemonState(session.stateDir, process.pid);
      } catch {
        /* ignore */
      }
      presentFatalError(error, {
        stateDir: session.stateDir,
        logPath: session.logPath,
        context: "runtime",
        env,
        noPause: options.pauseOnWindowsError === false,
      });
      process.exit(1);
    })();
  };
  const onUncaught = (error: unknown): void => handle(error);
  const onRejection = (reason: unknown): void => handle(reason);
  process.on("uncaughtException", onUncaught);
  process.on("unhandledRejection", onRejection);
  return () => {
    process.off("uncaughtException", onUncaught);
    process.off("unhandledRejection", onRejection);
  };
}

function wrapText(text: string, width: number): string[] {
  const out: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    if (rawLine.length === 0) {
      out.push("");
      continue;
    }
    let remaining = rawLine;
    while (remaining.length > width) {
      let cut = remaining.lastIndexOf(" ", width);
      if (cut <= 0) cut = width;
      out.push(remaining.slice(0, cut));
      remaining = remaining.slice(cut).replace(/^ /, "");
    }
    out.push(remaining);
  }
  return out.length > 0 ? out : [""];
}

export function formatFatalErrorBox(
  error: unknown,
  info: FatalErrorInfo = {},
): string {
  const message = errorMessage(error);
  const hints: string[] = [];
  if (isAddressInUseError(error) || /already in use|port conflict/i.test(message)) {
    hints.push("Port conflict: pass --port <n>, or omit --strict-port to pick the next free port.");
  }
  if (/\bEACCES\b|\bEPERM\b|permission denied/i.test(message)) {
    hints.push("Permission denied: choose a writable --state-dir or check filesystem permissions.");
  }
  if (/web assets.*not found|embedded web assets|dist\/web/i.test(message)) {
    hints.push("Run \"npm run build\" (source) or rebuild with \"npm run build:exe\" (standalone).");
  }
  if (info.stateDir && /ENOENT|ENOTDIR/i.test(message)) {
    hints.push(`Check that the state directory is usable: ${info.stateDir}`);
  }

  const title = ` TokenLens ${info.context === "runtime" ? "runtime error" : "failed to start"} `;
  const lines: string[] = [];
  lines.push(...wrapText(message, 76));
  if (info.logPath) lines.push(`Log: ${info.logPath}`);
  for (const hint of hints) lines.push(`Hint: ${hint}`);
  const innerWidth = Math.max(58, ...lines.map((line) => line.length), title.length);
  const top = `+-${title}${"-".repeat(Math.max(1, innerWidth - title.length + 1))}+`;
  const bottom = `+${"-".repeat(innerWidth + 2)}+`;
  const body = lines.map((line) => `| ${line.padEnd(innerWidth, " ")} |`);
  return [top, ...body, bottom].join("\n");
}

async function waitForDismiss(stdin: TuiReadable, timeoutMs = 15_000): Promise<void> {
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stdin.off?.("data", onData);
      stdin.removeListener?.("data", onData);
      resolve();
    };
    const onData = (): void => finish();
    const timer = setTimeout(finish, timeoutMs);
    unrefTimer(timer);
    stdin.on?.("data", onData);
    stdin.resume?.();
  });
}

/** Print a clean error box and log the full stack trace. */
export async function presentFatalError(
  error: unknown,
  info: FatalErrorInfo = {},
): Promise<void> {
  const env = info.env ?? process.env;
  if (info.logPath) appendLauncherLog(info.logPath, `[fatal] ${errorStack(error)}`);
  try {
    process.stderr.write(`${formatFatalErrorBox(error, info)}\n`);
  } catch {
    /* ignore */
  }
  if (
    process.platform === "win32" &&
    !info.noPause &&
    env.TOKENLENS_NO_PAUSE !== "1" &&
    (info.stdin ?? process.stdin).isTTY
  ) {
    try {
      process.stderr.write("Press any key to close...\n");
    } catch {
      /* ignore */
    }
    await waitForDismiss(info.stdin ?? (process.stdin as unknown as TuiReadable));
  }
}

/**
 * CLI-facing launcher entry: creates the session, manages signals/crash
 * cleanup, waits for synchronized shutdown, and returns the process exit code.
 */
export async function runLauncher(options: LaunchOptions = {}): Promise<number> {
  const env = options.env ?? process.env;
  const stateDir = resolveStateDir(options.stateDir || env.TOKENLENS_STATE_DIR);
  const logPath = path.join(stateDir, "launcher.log");
  let session: LauncherSession | undefined;
  let cleanupSignals: (() => void) | undefined;
  let cleanupCrash: (() => void) | undefined;
  let pendingSignal: NodeJS.Signals | undefined;
  const manageHandlers = options.manageProcessHandlers !== false;

  try {
    // Register signal handlers before createLauncher starts listening so a
    // SIGINT arriving right after /api/health becomes ready cannot hit Node's
    // default handler and terminate with code=null, signal=SIGINT.
    if (manageHandlers) {
      cleanupSignals = installSignalHandlers(
        () => session,
        (signal) => { pendingSignal ??= signal; },
      );
    }
    session = await createLauncher(options);
    if (session.existing) {
      const port = session.existing.state.port;
      const host = session.existing.state.host || "127.0.0.1";
      const displayUrl = `http://localhost:${port}`;
      const openUrl = host === "0.0.0.0" || host === "::" ? `http://127.0.0.1:${port}/` : `http://${formatUrlHost(host)}:${port}/`;
      plainStatusWrite(options.stdout ?? (process.stdout as unknown as TuiWritable), `TokenLens is already running at ${displayUrl} (PID ${session.existing.state.pid})`);
      if (shouldOpenBrowser(options, env)) {
        const opener = options.openBrowserFn ?? openBrowser;
        try {
          opener(openUrl);
        } catch {
          /* best effort */
        }
      }
      return 0;
    }

    if (manageHandlers) {
      cleanupCrash = installCrashHandlers(session, options);
      if (pendingSignal) {
        const signal = pendingSignal;
        pendingSignal = undefined;
        void session.requestShutdown(signal);
      }
    }
    const code = await session.closed;
    return code;
  } catch (error) {
    try {
      await session?.dispose();
    } catch {
      /* ignore */
    }
    cleanupSignals?.();
    cleanupCrash?.();
    await presentFatalError(error, {
      stateDir,
      logPath,
      context: "launch",
      env,
      noPause: options.pauseOnWindowsError === false,
      ...(options.stdin ? { stdin: options.stdin } : {}),
    });
    return 1;
  } finally {
    cleanupSignals?.();
    cleanupCrash?.();
  }
}
