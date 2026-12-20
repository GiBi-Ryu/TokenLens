import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createLauncher,
  formatFatalErrorBox,
  isAddressInUseError,
  resolveNetworkUrl,
  shouldOpenBrowser,
  shouldUseTui,
  type LauncherSession,
} from "./launcher.ts";
import { formatTokenCount, stripAnsi, type TuiReadable, type TuiWritable } from "./tui.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cliPath = path.join(root, "server", "src", "cli.ts");

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0)) {
    try { await fn(); } catch { /* best effort */ }
  }
  for (const dir of tempDirs.splice(0)) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

function tempEnv(prefix = "tokenlens-launcher-test-") {
  const rootDir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(rootDir);
  const stateDir = path.join(rootDir, "state");
  const homeDir = path.join(rootDir, "home");
  const staticDir = path.join(rootDir, "web");
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(path.join(staticDir, "assets"), { recursive: true });
  writeFileSync(
    path.join(staticDir, "index.html"),
    "<!doctype html><html><body>TokenLens launcher fixture</body></html>\n",
  );
  writeFileSync(path.join(staticDir, "assets", "app.js"), "console.log('fixture');\n");
  return { rootDir, stateDir, homeDir, staticDir };
}

function baseEnv(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    TOKENLENS_NO_OPEN: "1",
    ...extra,
  };
  for (const key of [
    "TOKENLENS_PORT",
    "TOKENLENS_STATE_DIR",
    "TOKENLENS_DIR",
    "TOKENLENS_INDEX_DB",
    "TOKENLENS_STATIC_DIR",
    "WSL_DISTRO_NAME",
    "WSL_INTEROP",
    "CLAUDE_DATA_DIR",
    "OPENCODE_DB",
    "OPENCODE_DATA",
    "CODEX_DATA_DIR",
    "CODEX_HOME",
    "GEMINI_DATA_DIR",
    "XDG_DATA_HOME",
    "XDG_CONFIG_HOME",
    "XDG_CACHE_HOME",
  ]) {
    delete env[key];
  }
  return env;
}

function trackSession(session: LauncherSession): LauncherSession {
  cleanups.push(async () => {
    try { await session.dispose(); } catch { /* ignore */ }
  });
  return session;
}

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function listen(server: Server, port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve) => {
    try { server.close(() => resolve()); } catch { resolve(); }
  });
}

async function waitForHealth(port: number, timeoutMs = 15_000): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  let lastError = "no response";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) });
      if (res.ok) {
        const json = await res.json() as Record<string, unknown>;
        if (json.ok === true && json.service === "tokenlens-server") return json;
      }
      lastError = `HTTP ${res.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for health on ${port}: ${lastError}`);
}

async function waitForPortClosed(port: number, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const open = await new Promise<boolean>((resolve) => {
      const socket = connect({ host: "127.0.0.1", port });
      let settled = false;
      const done = (value: boolean) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resolve(value);
      };
      socket.once("connect", () => done(true));
      socket.once("error", () => done(false));
      socket.setTimeout(300, () => done(false));
    });
    if (!open) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Port ${port} never closed`);
}

class MockOut extends EventEmitter implements TuiWritable {
  isTTY = true;
  columns = 100;
  chunks: string[] = [];
  write(chunk: string): boolean {
    this.chunks.push(String(chunk));
    return true;
  }
  last(): string {
    return stripAnsi(this.chunks[this.chunks.length - 1] ?? "");
  }
  all(): string {
    return stripAnsi(this.chunks.join(""));
  }
}

class MockIn extends EventEmitter implements TuiReadable {
  isTTY = true;
  rawModes: boolean[] = [];
  setRawMode(mode: boolean): void {
    this.rawModes.push(mode);
  }
  resume(): void {}
  pause(): void {}
}

interface TrackedChild {
  child: ChildProcess;
  exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  stdout: () => string;
  stderr: () => string;
}

function spawnCli(args: string[], env: Record<string, string | undefined>): TrackedChild {
  const child = spawn(process.execPath, ["--import", "tsx", cliPath, ...args], {
    cwd: root,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
  child.stderr?.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    let settled = false;
    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      resolve({ code, signal });
    };
    child.once("exit", (code, signal) => finish(code, signal));
    child.once("error", (error) => {
      stderr += `\nspawn error: ${error.message}`;
      finish(-1, null);
    });
  });
  cleanups.push(async () => {
    if (child.exitCode === null) {
      try { child.kill("SIGKILL"); } catch { /* ignore */ }
    }
    await Promise.race([exit, new Promise((resolve) => setTimeout(resolve, 2000))]);
  });
  return { child, exit, stdout: () => stdout, stderr: () => stderr };
}

async function waitForChildExit(
  tracked: TrackedChild,
  timeoutMs = 15_000,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  const result = await Promise.race([
    tracked.exit,
    new Promise<{ timeout: true }>((resolve) => setTimeout(() => resolve({ timeout: true }), timeoutMs)),
  ]);
  if ("timeout" in result) {
    throw new Error(
      `Child did not exit within ${timeoutMs}ms\nstdout:\n${tracked.stdout()}\nstderr:\n${tracked.stderr()}`,
    );
  }
  return result;
}

describe("launcher helpers", () => {
  it("formats clean fatal error boxes with actionable hints", () => {
    const box = formatFatalErrorBox(new Error("Port 4173 is already in use on 127.0.0.1"), {
      logPath: "/tmp/tokenlens/launcher.log",
    });
    expect(box).toContain("TokenLens failed to start");
    expect(box).toContain("already in use");
    expect(box).toContain("Log: /tmp/tokenlens/launcher.log");
    expect(box).toContain("Hint: Port conflict");
    expect(box.split("\n")[0]?.startsWith("+")).toBe(true);
    expect(box.split("\n").at(-1)?.endsWith("+")).toBe(true);
  });

  it("resolves LAN URLs only for explicit non-loopback binds", () => {
    expect(resolveNetworkUrl("127.0.0.1", 4173)).toBeUndefined();
    expect(resolveNetworkUrl("::1", 4173)).toBeUndefined();
    expect(resolveNetworkUrl("10.0.0.5", 4173)).toBe("http://10.0.0.5:4173");
    const interfaces = {
      eth0: [
        {
          address: "192.168.1.50",
          netmask: "255.255.255.0",
          family: "IPv4" as const,
          mac: "00:00:00:00:00:00",
          internal: false,
          cidr: "192.168.1.50/24",
        },
      ],
    };
    expect(resolveNetworkUrl("0.0.0.0", 4173, interfaces)).toBe("http://192.168.1.50:4173");
  });

  it("detects EADDRINUSE causes and browser/TUI option gates", () => {
    expect(isAddressInUseError({ cause: { code: "EADDRINUSE" } })).toBe(true);
    expect(isAddressInUseError(new Error("Port 4173 is already in use"))).toBe(true);
    expect(isAddressInUseError(new Error("ENOENT"))).toBe(false);
    expect(shouldOpenBrowser({ noOpen: true }, {})).toBe(false);
    expect(shouldOpenBrowser({}, { TOKENLENS_NO_OPEN: "1" })).toBe(false);
    expect(shouldOpenBrowser({}, {})).toBe(true);
    expect(shouldUseTui({ noTui: true, tui: true, stdout: { isTTY: true, write: () => true } })).toBe(true);
    expect(shouldUseTui({ noTui: true, stdout: { isTTY: true, write: () => true } })).toBe(false);
    expect(shouldUseTui({ env: { TOKENLENS_TUI: "0" }, stdout: { isTTY: true, write: () => true } })).toBe(false);
    expect(shouldUseTui({ env: { TOKENLENS_TUI: "1" }, stdout: { isTTY: false, write: () => true } })).toBe(true);
  });
});

describe("createLauncher in-process lifecycle", () => {
  it("starts, passes real /api/health, serves static assets, and stops via authenticated web shutdown", async () => {
    const { stateDir, staticDir } = tempEnv();
    const session = trackSession(
      await createLauncher({
        demoMode: true,
        port: 0,
        noOpen: true,
        noTui: true,
        stateDir,
        staticDir,
        pollMs: 0,
        env: baseEnv(),
      }),
    );
    expect(session.server).toBeDefined();
    expect(session.port).toBeGreaterThan(0);
    expect(session.displayUrl).toBe(`http://localhost:${session.port}`);
    expect(session.connectUrl).toBe(`http://127.0.0.1:${session.port}/`);

    const base = `http://127.0.0.1:${session.port}`;
    const health = await (await fetch(`${base}/api/health`)).json() as Record<string, unknown>;
    expect(health.ok).toBe(true);
    expect(health.service).toBe("tokenlens-server");
    expect(health.mode).toBe("demo");
    expect(health.canShutdown).toBe(true);
    expect(health.totalTokens).toBe(0);
    expect(health.shutdownToken).toBeUndefined();

    const page = await fetch(`${base}/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("TokenLens launcher fixture");

    const daemonPath = path.join(stateDir, "daemon.json");
    expect(existsSync(daemonPath)).toBe(true);
    const daemon = JSON.parse(readFileSync(daemonPath, "utf8")) as { pid: number; port: number; shutdownToken: string };
    expect(daemon.pid).toBe(process.pid);
    expect(daemon.port).toBe(session.port);
    expect(daemon.shutdownToken.length).toBeGreaterThan(20);

    // Unauthenticated, header-only (no same-origin proof), and wrong-origin
    // shutdown attempts are rejected and never stop the server.
    expect((await fetch(`${base}/api/shutdown`, { method: "POST" })).status).toBe(403);
    expect(
      (await fetch(`${base}/api/shutdown`, { method: "POST", headers: { "x-tokenlens-request": "1" } })).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${base}/api/shutdown`, {
          method: "POST",
          headers: { "x-tokenlens-request": "1", origin: "http://evil.example" },
        })
      ).status,
    ).toBe(403);
    expect((await fetch(`${base}/api/health`)).status).toBe(200);

    const authorized = await fetch(`${base}/api/shutdown`, {
      method: "POST",
      headers: { "x-tokenlens-request": "1", origin: base },
    });
    expect(authorized.status).toBe(200);
    expect(await authorized.json()).toMatchObject({ ok: true, stopping: true });

    await expect(session.closed).resolves.toBe(0);
    expect(existsSync(daemonPath)).toBe(false);
    await waitForPortClosed(session.port as number);
  }, 30_000);

  it("accepts the per-session token and rejects a wrong token", async () => {
    const { stateDir, staticDir } = tempEnv();
    const session = trackSession(
      await createLauncher({
        demoMode: true,
        port: 0,
        noOpen: true,
        noTui: true,
        stateDir,
        staticDir,
        pollMs: 0,
        env: baseEnv(),
      }),
    );
    const base = `http://127.0.0.1:${session.port}`;
    const token = session.server?.shutdownToken;
    expect(token).toBeTruthy();
    const wrong = await fetch(`${base}/api/shutdown`, {
      method: "POST",
      headers: { "X-TokenLens-Shutdown": "wrong-token" },
    });
    expect(wrong.status).toBe(403);
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
    const right = await fetch(`${base}/api/shutdown`, {
      method: "POST",
      headers: { "X-TokenLens-Shutdown": token as string },
    });
    expect(right.status).toBe(200);
    await expect(session.closed).resolves.toBe(0);
  }, 30_000);

  it("broadcasts an SSE shutdown notification before closing dashboard streams", async () => {
    const { stateDir, staticDir } = tempEnv();
    const session = trackSession(
      await createLauncher({
        demoMode: true,
        port: 0,
        noOpen: true,
        noTui: true,
        stateDir,
        staticDir,
        pollMs: 0,
        env: baseEnv(),
      }),
    );
    const base = `http://127.0.0.1:${session.port}`;
    const sseResponse = await fetch(`${base}/api/events`);
    expect(sseResponse.status).toBe(200);
    expect(sseResponse.headers.get("content-type")).toContain("text/event-stream");
    const reader = sseResponse.body?.getReader();
    expect(reader).toBeDefined();
    const decoder = new TextDecoder();
    let sseText = "";
    const readAll = (async () => {
      if (!reader) return;
      for (;;) {
        const { value, done } = await reader.read();
        if (value) sseText += decoder.decode(value, { stream: true });
        if (done) break;
      }
    })();
    const authorized = await fetch(`${base}/api/shutdown`, {
      method: "POST",
      headers: { "x-tokenlens-request": "1", origin: base },
    });
    expect(authorized.status).toBe(200);
    await expect(session.closed).resolves.toBe(0);
    await Promise.race([
      readAll,
      new Promise((_, reject) => setTimeout(() => reject(new Error("SSE stream did not close")), 5000)),
    ]);
    expect(sseText).toContain('"type":"connected"');
    expect(sseText).toContain('"type":"shutdown"');
    expect(sseText).toContain("POST /api/shutdown");
  }, 30_000);

  it("falls back to the next free port on conflict and fails only with --strict-port", async () => {
    const { rootDir, stateDir, staticDir } = tempEnv();
    const occupied = await freePort();
    const blocker = createServer();
    await listen(blocker, occupied);
    cleanups.push(async () => { await closeServer(blocker); });

    const session = trackSession(
      await createLauncher({
        demoMode: true,
        port: occupied,
        noOpen: true,
        noTui: true,
        stateDir,
        staticDir,
        pollMs: 0,
        env: baseEnv(),
      }),
    );
    expect(session.port).not.toBe(occupied);
    expect(session.port as number).toBeGreaterThan(occupied);
    await waitForHealth(session.port as number);
    await session.requestShutdown("test");
    await expect(session.closed).resolves.toBe(0);

    const strictState = path.join(rootDir, "strict-state");
    await expect(
      createLauncher({
        demoMode: true,
        port: occupied,
        strictPort: true,
        noOpen: true,
        noTui: true,
        stateDir: strictState,
        staticDir,
        pollMs: 0,
        env: baseEnv(),
      }),
    ).rejects.toThrow(/already in use|strict/i);
    expect(existsSync(path.join(strictState, "daemon.json"))).toBe(false);
  }, 30_000);

  it("detects a live existing instance instead of starting a duplicate server", async () => {
    const { stateDir, staticDir } = tempEnv();
    const first = trackSession(
      await createLauncher({
        demoMode: true,
        port: 0,
        noOpen: true,
        noTui: true,
        stateDir,
        staticDir,
        pollMs: 0,
        env: baseEnv(),
      }),
    );
    const second = trackSession(
      await createLauncher({
        demoMode: true,
        port: 0,
        noOpen: true,
        noTui: true,
        stateDir,
        staticDir,
        pollMs: 0,
        env: baseEnv(),
      }),
    );
    expect(second.existing?.state.port).toBe(first.port);
    expect(second.server).toBeUndefined();
    await expect(second.closed).resolves.toBe(0);
    expect((await fetch(`http://127.0.0.1:${first.port}/api/health`)).status).toBe(200);
    await first.requestShutdown("test");
    await expect(first.closed).resolves.toBe(0);
  }, 30_000);

  it("creates missing state directories and cleans corrupt or stale daemon.json", async () => {
    const { rootDir, staticDir } = tempEnv();
    const freshState = path.join(rootDir, "brand", "new", "state");
    const first = trackSession(
      await createLauncher({
        demoMode: true,
        port: 0,
        noOpen: true,
        noTui: true,
        stateDir: freshState,
        staticDir,
        pollMs: 0,
        env: baseEnv(),
      }),
    );
    expect(existsSync(path.join(freshState, "daemon.json"))).toBe(true);
    await first.requestShutdown("test");
    await expect(first.closed).resolves.toBe(0);

    const stateDir = path.join(rootDir, "corrupt-state");
    mkdirSync(stateDir, { recursive: true });
    const daemonPath = path.join(stateDir, "daemon.json");
    writeFileSync(daemonPath, "{not valid json");
    const second = trackSession(
      await createLauncher({
        demoMode: true,
        port: 0,
        noOpen: true,
        noTui: true,
        stateDir,
        staticDir,
        pollMs: 0,
        env: baseEnv(),
      }),
    );
    const repaired = JSON.parse(readFileSync(daemonPath, "utf8")) as { pid: number; port: number };
    expect(repaired.pid).toBe(process.pid);
    expect(repaired.port).toBe(second.port);
    await second.requestShutdown("test");
    await expect(second.closed).resolves.toBe(0);

    // Stale daemon.json pointing at a dead PID is removed and launch proceeds.
    writeFileSync(
      daemonPath,
      JSON.stringify({
        pid: 99_999_999,
        port: 1,
        host: "127.0.0.1",
        startedAt: new Date().toISOString(),
        version: "0.1.0",
        mode: "local",
        shutdownToken: "stale",
      }),
    );
    const third = trackSession(
      await createLauncher({
        demoMode: true,
        port: 0,
        noOpen: true,
        noTui: true,
        stateDir,
        staticDir,
        pollMs: 0,
        env: baseEnv(),
      }),
    );
    expect(third.server).toBeDefined();
    await third.requestShutdown("test");
    await expect(third.closed).resolves.toBe(0);
  }, 30_000);

  it("updates the live TUI token total from real scanner updates", async () => {
    const { stateDir, staticDir, homeDir } = tempEnv("tokenlens-launch-live-");
    const out = new MockOut();
    const input = new MockIn();
    const session = trackSession(
      await createLauncher({
        demoMode: false,
        isWsl: false,
        dataDir: homeDir,
        indexDbPath: ":memory:",
        port: 0,
        noOpen: true,
        stateDir,
        staticDir,
        pollMs: 100,
        stdout: out,
        stdin: input,
        tickMs: 0,
        env: baseEnv({ TOKENLENS_NO_OPEN: "1" }),
      }),
    );
    expect(session.tui).toBeDefined();
    expect(out.last()).toContain("0 tokens");
    expect(out.last()).toContain("Local only (127.0.0.1)");
    expect(input.rawModes).toContain(true);

    // Write a real Claude Code session fixture after startup so the background
    // watcher discovers new tokens and pushes them to the TUI via onScan.
    const projectsDir = path.join(homeDir, ".claude", "projects", "-tmp-live");
    mkdirSync(projectsDir, { recursive: true });
    const lines = [
      JSON.stringify({
        type: "user",
        sessionId: "live-session",
        uuid: "u1",
        timestamp: "2026-01-01T10:00:00.000Z",
        cwd: "/tmp/live",
        message: { role: "user", content: "hello" },
      }),
      JSON.stringify({
        type: "assistant",
        sessionId: "live-session",
        uuid: "a1",
        timestamp: "2026-01-01T10:01:00.000Z",
        cwd: "/tmp/live",
        message: {
          role: "assistant",
          model: "claude-sonnet-4-5",
          content: [{ type: "text", text: "hi" }],
          usage: {
            input_tokens: 20_000,
            output_tokens: 4_800,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
          },
        },
      }),
    ];
    writeFileSync(path.join(projectsDir, "live.jsonl"), `${lines.join("\n")}\n`);

    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && (session.tui?.getState().totalTokens ?? 0) === 0) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const liveTotal = session.server?.getStats().totalTokens ?? 0;
    expect(liveTotal).toBeGreaterThanOrEqual(24_800);
    expect(session.tui?.getState().totalTokens).toBe(liveTotal);
    expect(session.server?.getStats().totalSessions).toBeGreaterThanOrEqual(1);
    expect(out.last()).toContain(`${formatTokenCount(liveTotal)} tokens`);
    expect(out.last()).toContain("active agent");
    expect(out.last()).not.toMatch(/%/);
    expect(out.last()).not.toMatch(/\/\s*1M/i);

    input.emit("data", "\x03");
    await expect(session.closed).resolves.toBe(0);
    expect(input.rawModes[input.rawModes.length - 1]).toBe(false);
    expect(out.all()).toContain("TokenLens stopped cleanly.");
    expect(out.all()).toContain("Stopping TokenLens...");
  }, 30_000);

  it("serves explicit LAN binds while keeping shutdown loopback-only", async () => {
    const { stateDir, staticDir } = tempEnv();
    const session = trackSession(
      await createLauncher({
        demoMode: true,
        host: "0.0.0.0",
        port: 0,
        noOpen: true,
        noTui: true,
        stateDir,
        staticDir,
        pollMs: 0,
        env: baseEnv(),
      }),
    );
    expect(session.server?.host).toBe("0.0.0.0");
    const health = await waitForHealth(session.port as number);
    expect(health.networkMode).toBe(true);
    expect(health.canShutdown).toBe(true);
    await session.requestShutdown("test");
    await expect(session.closed).resolves.toBe(0);
  }, 30_000);
});

describe("launcher child-process lifecycle", () => {
  it("synchronizes web shutdown, exits 0, restarts on the same port, and handles SIGINT", async () => {
    const { stateDir, staticDir, rootDir } = tempEnv("tokenlens-launcher-proc-");
    const port = await freePort();
    const indexDbPath = path.join(rootDir, "index.db");
    const env = baseEnv({ TOKENLENS_STATE_DIR: stateDir, TOKENLENS_NO_OPEN: "1" });
    const launchArgs = [
      "launch",
      "--demo",
      "--no-open",
      "--no-tui",
      "--strict-port",
      "--port",
      String(port),
      "--state-dir",
      stateDir,
      "--static-dir",
      staticDir,
      "--index-db",
      indexDbPath,
      "--poll-ms",
      "0",
    ];

    const first = spawnCli(launchArgs, env);
    await waitForHealth(port);
    const daemon = JSON.parse(readFileSync(path.join(stateDir, "daemon.json"), "utf8")) as { pid: number; port: number };
    expect(daemon.pid).toBe(first.child.pid);
    expect(daemon.port).toBe(port);

    // Second process detects the first and exits 0 without starting a server.
    const second = spawnCli(launchArgs, env);
    const secondExit = await waitForChildExit(second);
    expect(secondExit.code).toBe(0);
    expect(second.stdout()).toMatch(/already running/i);
    expect((await fetch(`http://127.0.0.1:${port}/api/health`)).status).toBe(200);

    // Dashboard-authenticated shutdown stops the server and exits the launcher 0.
    const origin = `http://127.0.0.1:${port}`;
    const shutdown = await fetch(`${origin}/api/shutdown`, {
      method: "POST",
      headers: { "x-tokenlens-request": "1", origin },
    });
    expect(shutdown.status).toBe(200);
    const firstExit = await waitForChildExit(first);
    expect(firstExit.code).toBe(0);
    expect(first.stdout()).toContain("TokenLens stopped cleanly.");
    await waitForPortClosed(port);
    expect(existsSync(path.join(stateDir, "daemon.json"))).toBe(false);

    // Immediate restart on the exact same port proves port + lock cleanup.
    const restarted = spawnCli(launchArgs, env);
    await waitForHealth(port);
    if (process.platform === "win32") {
      const stop = spawnCli(["stop", "--state-dir", stateDir], env);
      const stopExit = await waitForChildExit(stop);
      expect(stopExit.code).toBe(0);
    } else {
      restarted.child.kill("SIGINT");
    }
    const restartedExit = await waitForChildExit(restarted);
    expect(
      restartedExit.code,
      `restarted child exited with code ${restartedExit.code}, signal ${restartedExit.signal}\nstdout:\n${restarted.stdout()}\nstderr:\n${restarted.stderr()}`,
    ).toBe(0);
    await waitForPortClosed(port);
    expect(existsSync(path.join(stateDir, "daemon.json"))).toBe(false);
  }, 45_000);

  it("automatically falls back to the next free port in a real process", async () => {
    const { stateDir, staticDir, rootDir } = tempEnv("tokenlens-launcher-port-");
    const occupied = await freePort();
    const blocker = createServer();
    await listen(blocker, occupied);
    cleanups.push(async () => { await closeServer(blocker); });
    const env = baseEnv({ TOKENLENS_STATE_DIR: stateDir, TOKENLENS_NO_OPEN: "1" });
    const child = spawnCli(
      [
        "launch",
        "--demo",
        "--no-open",
        "--no-tui",
        "--port",
        String(occupied),
        "--state-dir",
        stateDir,
        "--static-dir",
        staticDir,
        "--index-db",
        path.join(rootDir, "index.db"),
        "--poll-ms",
        "0",
      ],
      env,
    );
    const daemonPath = path.join(stateDir, "daemon.json");
    const deadline = Date.now() + 15_000;
    let actualPort = 0;
    while (Date.now() < deadline) {
      try {
        const state = JSON.parse(readFileSync(daemonPath, "utf8")) as { port: number; pid: number };
        if (state.pid === child.child.pid && state.port !== occupied) {
          actualPort = state.port;
          break;
        }
      } catch {
        /* not written yet */
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(actualPort).toBeGreaterThan(occupied);
    await waitForHealth(actualPort);
    const origin = `http://127.0.0.1:${actualPort}`;
    const res = await fetch(`${origin}/api/shutdown`, {
      method: "POST",
      headers: { "x-tokenlens-request": "1", origin },
    });
    expect(res.status).toBe(200);
    const exited = await waitForChildExit(child);
    expect(exited.code).toBe(0);
    await waitForPortClosed(actualPort);
  }, 40_000);
});

