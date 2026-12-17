// Cross-platform end-to-end smoke test for a compiled TokenLens executable.
//
// Usage: node scripts/smoke-test.mjs --exe <path-to-binary>
//
// Verifies:
//   - --version / --help
//   - detached daemon start / health / HTML / single-instance / status / stop
//   - in-process `launch` readiness, single-instance detection, unauthenticated
//     shutdown refusal (403), authenticated dashboard shutdown (200 + exit 0),
//     immediate restart on the same port, and Ctrl+C/SIGINT shutdown
//   - automatic next-free-port fallback when the requested port is occupied
import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { createServer, connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageJson = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const expectedVersion = String(packageJson.version || "0.1.0");

function log(message) {
  console.log(`[smoke] ${message}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseArgs(argv) {
  let exe;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--exe" && argv[i + 1]) {
      exe = argv[i + 1];
      i += 1;
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      console.log("Usage: node scripts/smoke-test.mjs --exe <path-to-binary>");
      process.exit(0);
    }
    if (!arg.startsWith("-") && !exe) {
      exe = arg;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }
  if (!exe) throw new Error("Missing required --exe <path-to-binary>");
  return { exe: path.resolve(exe) };
}

async function freePort() {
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

async function fetchJson(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(5000) });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-json */
  }
  return { status: response.status, text, json };
}

async function waitForHealth(port, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "no response";
  while (Date.now() < deadline) {
    try {
      const res = await fetchJson(`http://127.0.0.1:${port}/api/health`);
      if (res.status === 200 && res.json && res.json.ok === true && res.json.service === "tokenlens-server") {
        return res.json;
      }
      lastError = `HTTP ${res.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(120);
  }
  throw new Error(`Timed out waiting for health on 127.0.0.1:${port} (${lastError})`);
}

async function waitForPortClosed(port, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const open = await new Promise((resolve) => {
      const socket = connect({ host: "127.0.0.1", port });
      let settled = false;
      const done = (isOpen) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resolve(isOpen);
      };
      socket.once("connect", () => done(true));
      socket.once("error", () => done(false));
      socket.setTimeout(300, () => done(false));
    });
    if (!open) return;
    await sleep(100);
  }
  throw new Error(`Port ${port} is still accepting connections`);
}

async function waitForJsonFile(filePath, predicate, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (existsSync(filePath)) {
        const parsed = JSON.parse(readFileSync(filePath, "utf8"));
        if (predicate(parsed)) return parsed;
      }
    } catch {
      /* file may be mid-write */
    }
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${filePath}`);
}

function spawnTracked(exe, args, env) {
  const child = spawn(exe, args, {
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk) => {
    stdout += chunk.toString("utf8");
    if (stdout.length > 32_000) stdout = stdout.slice(-32_000);
  });
  child.stderr?.on("data", (chunk) => {
    stderr += chunk.toString("utf8");
    if (stderr.length > 32_000) stderr = stderr.slice(-32_000);
  });
  const exit = new Promise((resolve) => {
    let settled = false;
    const finish = (code, signal) => {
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
  return {
    child,
    exit,
    output: () => ({ stdout, stderr }),
  };
}

async function waitForExitWithTimeout(tracked, timeoutMs, label) {
  const result = await Promise.race([
    tracked.exit,
    new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), timeoutMs)),
  ]);
  if (result.timeout) {
    try {
      tracked.child.kill("SIGKILL");
    } catch {
      /* ignore */
    }
    const out = tracked.output();
    throw new Error(`${label} did not exit within ${timeoutMs}ms\nstdout:\n${out.stdout}\nstderr:\n${out.stderr}`);
  }
  return result;
}

async function webShutdown(port) {
  const origin = `http://127.0.0.1:${port}`;
  const response = await fetch(`${origin}/api/shutdown`, {
    method: "POST",
    headers: {
      "x-tokenlens-request": "1",
      origin,
      "sec-fetch-site": "same-origin",
    },
  });
  const text = await response.text();
  if (response.status !== 200) {
    throw new Error(`Authenticated web shutdown failed: HTTP ${response.status} ${text}`);
  }
  return text;
}

async function main() {
  const { exe } = parseArgs(process.argv.slice(2));
  if (!existsSync(exe)) throw new Error(`Executable not found: ${exe}`);
  log(`testing ${exe}`);

  const versionOut = execFileSync(exe, ["--version"], { encoding: "utf8", timeout: 60_000 }).trim();
  if (!versionOut.includes(expectedVersion)) {
    throw new Error(`Unexpected --version output: ${versionOut} (expected ${expectedVersion})`);
  }
  const helpOut = execFileSync(exe, ["--help"], { encoding: "utf8", timeout: 60_000 });
  if (!helpOut.includes("tokenlens launch") || !helpOut.includes("--no-open")) {
    throw new Error("--help output is missing launch/--no-open documentation");
  }
  log(`--version / --help ok (${versionOut})`);

  const children = [];
  const tempDirs = [];
  let occupyingServer = null;
  try {
    // 1. Detached daemon mode still works.
    {
      const stateDir = mkdtempSync(path.join(tmpdir(), "tokenlens-smoke-detached-"));
      tempDirs.push(stateDir);
      const port = await freePort();
      const env = { ...process.env, TOKENLENS_STATE_DIR: stateDir, TOKENLENS_NO_OPEN: "1" };
      log("detached start/status/second-start/stop");
      execFileSync(exe, ["start", "--demo", "--no-open", "--port", String(port)], {
        env,
        encoding: "utf8",
        timeout: 60_000,
      });
      const health = await waitForHealth(port);
      if (health.mode !== "demo" || health.canShutdown !== true) {
        throw new Error(`Unexpected detached health: ${JSON.stringify(health)}`);
      }
      const page = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(5000) });
      if (page.status !== 200 || !(await page.text()).toLowerCase().includes("<html")) {
        throw new Error("Dashboard HTML was not served");
      }
      const status1 = JSON.parse(execFileSync(exe, ["status", "--json"], { env, encoding: "utf8", timeout: 30_000 }));
      if (!status1.running) throw new Error("status --json did not report running");
      execFileSync(exe, ["start", "--demo", "--no-open", "--port", String(port)], {
        env,
        encoding: "utf8",
        timeout: 30_000,
      });
      const status2 = JSON.parse(execFileSync(exe, ["status", "--json"], { env, encoding: "utf8", timeout: 30_000 }));
      if (status2.state.pid !== status1.state.pid) {
        throw new Error("Second detached start changed the daemon PID");
      }
      const stopped = execFileSync(exe, ["stop"], { env, encoding: "utf8", timeout: 30_000 });
      if (!/stopped/i.test(stopped)) throw new Error(`Unexpected stop output: ${stopped}`);
      await waitForPortClosed(port);
      log("detached daemon ok");
    }

    // 2. In-process launch: web shutdown, single-instance, restart, signals.
    {
      const stateDir = mkdtempSync(path.join(tmpdir(), "tokenlens-smoke-launch-"));
      tempDirs.push(stateDir);
      const port = await freePort();
      const env = { ...process.env, TOKENLENS_STATE_DIR: stateDir, TOKENLENS_NO_OPEN: "1" };
      log("launch: startup, single-instance, auth, web shutdown, restart, SIGINT");

      const first = spawnTracked(
        exe,
        ["launch", "--demo", "--no-open", "--no-tui", "--strict-port", "--port", String(port)],
        env,
      );
      children.push(first);
      const health = await waitForHealth(port);
      if (health.canShutdown !== true) throw new Error("canShutdown should be true for loopback health");
      const page = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(5000) });
      if (page.status !== 200) throw new Error(`GET / returned ${page.status}`);

      const statePath = path.join(stateDir, "daemon.json");
      const daemon = await waitForJsonFile(statePath, (state) => state.port === port);
      if (daemon.pid !== first.child.pid) {
        throw new Error(`daemon.json pid ${daemon.pid} != launcher pid ${first.child.pid}`);
      }

      // Single-instance: second launch exits 0 quickly and leaves the first intact.
      const second = spawnTracked(
        exe,
        ["launch", "--demo", "--no-open", "--no-tui", "--port", String(port)],
        env,
      );
      const secondExit = await waitForExitWithTimeout(second, 15_000, "second launch");
      if (secondExit.code !== 0) {
        throw new Error(`Second launch exited ${secondExit.code}: ${second.output().stderr}`);
      }
      if (!/already running/i.test(second.output().stdout)) {
        throw new Error(`Second launch output did not report existing instance: ${second.output().stdout}`);
      }
      await waitForHealth(port);

      // Unauthenticated / wrong-auth shutdown is rejected and server stays up.
      const unauth = await fetchJson(`http://127.0.0.1:${port}/api/shutdown`, {
        method: "POST",
        headers: { "x-tokenlens-request": "1" },
      });
      if (unauth.status !== 403) {
        throw new Error(`Expected 403 for non-same-origin shutdown, got ${unauth.status}`);
      }
      await waitForHealth(port);

      // Authenticated localhost dashboard shutdown stops the server and exits 0.
      await webShutdown(port);
      const firstExit = await waitForExitWithTimeout(first, 15_000, "launch shutdown");
      if (firstExit.code !== 0) {
        throw new Error(`Launcher exited ${firstExit.code} after web shutdown: ${first.output().stderr}`);
      }
      await waitForPortClosed(port);
      if (existsSync(statePath)) throw new Error("daemon.json was not removed after web shutdown");
      log("web shutdown ok (exit 0, port free, state removed)");

      // Immediate restart on the exact same port.
      const restarted = spawnTracked(
        exe,
        ["launch", "--demo", "--no-open", "--no-tui", "--strict-port", "--port", String(port)],
        env,
      );
      children.push(restarted);
      await waitForHealth(port);
      if (process.platform === "win32") {
        const stop = execFileSync(exe, ["stop"], { env, encoding: "utf8", timeout: 30_000 });
        if (!/stopped/i.test(stop)) throw new Error(`Unexpected stop output: ${stop}`);
      } else {
        restarted.child.kill("SIGINT");
      }
      const restartedExit = await waitForExitWithTimeout(restarted, 15_000, "restarted launch");
      if (restartedExit.code !== 0) {
        throw new Error(`Restarted launcher exited ${restartedExit.code}: ${restarted.output().stderr}`);
      }
      await waitForPortClosed(port);
      log("restart + synchronized shutdown ok");
    }

    // 3. Automatic next-free-port fallback when the requested port is occupied.
    {
      const stateDir = mkdtempSync(path.join(tmpdir(), "tokenlens-smoke-port-"));
      tempDirs.push(stateDir);
      const occupiedPort = await freePort();
      occupyingServer = createServer();
      await new Promise((resolve, reject) => {
        occupyingServer.once("error", reject);
        occupyingServer.listen(occupiedPort, "127.0.0.1", resolve);
      });
      const env = { ...process.env, TOKENLENS_STATE_DIR: stateDir, TOKENLENS_NO_OPEN: "1" };
      log(`port fallback (occupied ${occupiedPort})`);
      const fallback = spawnTracked(
        exe,
        ["launch", "--demo", "--no-open", "--no-tui", "--port", String(occupiedPort)],
        env,
      );
      children.push(fallback);
      const daemon = await waitForJsonFile(
        path.join(stateDir, "daemon.json"),
        (state) => state.port !== occupiedPort && state.pid === fallback.child.pid,
        15_000,
      );
      const actualPort = daemon.port;
      await waitForHealth(actualPort);
      await webShutdown(actualPort);
      const fallbackExit = await waitForExitWithTimeout(fallback, 15_000, "fallback launch");
      if (fallbackExit.code !== 0) {
        throw new Error(`Fallback launcher exited ${fallbackExit.code}: ${fallback.output().stderr}`);
      }
      await waitForPortClosed(actualPort);
      log(`port fallback ok (${occupiedPort} -> ${actualPort})`);
    }

    log("all smoke checks passed");
  } finally {
    for (const child of children) {
      try {
        if (child.child.exitCode === null) child.child.kill("SIGKILL");
      } catch {
        /* ignore */
      }
    }
    if (occupyingServer) {
      try {
        occupyingServer.close();
      } catch {
        /* ignore */
      }
    }
    for (const dir of tempDirs) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  }
}

main().catch((error) => {
  console.error(`[smoke] FAILED: ${error instanceof Error ? error.stack || error.message : String(error)}`);
  process.exit(1);
});
