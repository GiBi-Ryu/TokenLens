import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  getRunningDaemon,
  readDaemonState,
  resolveStateDir,
  spawnDaemon,
  stopDaemon,
} from "./daemon.ts";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0)) {
    try { await fn(); } catch { /* best effort */ }
  }
});

function tempStateDir(): string {
  return mkdtempSync(path.join(tmpdir(), "tokenlens-daemon-test-"));
}

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const address = srv.address();
      const port = typeof address === "object" && address ? address.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function writeState(stateDir: string, value: unknown): string {
  const p = path.join(stateDir, "daemon.json");
  writeFileSync(p, typeof value === "string" ? value : JSON.stringify(value));
  return p;
}

function fakeServeScript(dir: string): string {
  const script = `
import { createServer } from "node:http";
import { writeFileSync, rmSync } from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const port = Number(flag("--port") || 0);
const stateDir = flag("--state-dir") || process.env.TOKENLENS_STATE_DIR || "";
const token = flag("--shutdown-token") || process.env.TOKENLENS_SHUTDOWN_TOKEN || "";
const server = createServer((req, res) => {
  const send = (code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  if (req.url === "/api/health") { send(200, { ok: true, service: "tokenlens-server", mode: "local", port }); return; }
  if (req.url === "/api/shutdown" && req.method === "POST") {
    if (req.headers["x-tokenlens-shutdown"] !== token) { send(403, { ok: false }); return; }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, stopping: true }), () => {
      try { rmSync(path.join(stateDir, "daemon.json"), { force: true }); } catch {}
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 500).unref();
    });
    return;
  }
  send(404, { error: "Not found" });
});
server.listen(port, "127.0.0.1", () => {
  if (stateDir) {
    writeFileSync(path.join(stateDir, "daemon.json"), JSON.stringify({
      pid: process.pid, port, host: "127.0.0.1",
      startedAt: new Date().toISOString(), version: "0.1.0",
      mode: "local", shutdownToken: token,
    }));
  }
  console.log("fake tokenlens listening on " + port);
});
`;
  const p = path.join(dir, "fake-serve.mjs");
  writeFileSync(p, script);
  return p;
}

describe("resolveStateDir", () => {
  it("prefers an explicit dir, then TOKENLENS_STATE_DIR", () => {
    expect(resolveStateDir("/tmp/custom-state")).toBe(path.resolve("/tmp/custom-state"));
    expect(resolveStateDir({ env: { TOKENLENS_STATE_DIR: "/tmp/env-state" } })).toBe(path.resolve("/tmp/env-state"));
  });

  it("falls back to OS cache dirs per platform", () => {
    expect(resolveStateDir({ platform: "darwin", env: {}, homedir: "/Users/t" }))
      .toBe(path.join("/Users/t", "Library", "Caches", "tokenlens"));
    expect(resolveStateDir({ platform: "linux", env: {}, homedir: "/home/t" }))
      .toBe(path.join("/home/t", ".cache", "tokenlens"));
    expect(resolveStateDir({ platform: "linux", env: { XDG_CACHE_HOME: "/xdg" }, homedir: "/home/t" }))
      .toBe(path.join("/xdg", "tokenlens"));
    expect(resolveStateDir({ platform: "win32", env: {}, homedir: "C:\\Users\\t" }))
      .toBe(path.win32.join("C:\\Users\\t", "AppData", "Local", "tokenlens"));
  });
});

describe("getRunningDaemon stale cleanup", () => {
  it("deletes a malformed daemon.json and reports not-running", async () => {
    const stateDir = tempStateDir();
    const p = writeState(stateDir, "{not json");
    expect(readDaemonState(stateDir)).toBeNull();
    expect(existsSync(p)).toBe(false);
    await expect(getRunningDaemon(stateDir)).resolves.toBeNull();
  });

  it("removes state for a dead pid", async () => {
    const stateDir = tempStateDir();
    const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
    const pid = child.pid as number;
    await new Promise<void>((resolve) => child.once("exit", () => resolve()));
    writeState(stateDir, {
      pid, port: 45678, host: "127.0.0.1", startedAt: new Date().toISOString(),
      version: "0.1.0", mode: "local", shutdownToken: "deadbeef",
    });
    await expect(getRunningDaemon(stateDir)).resolves.toBeNull();
    expect(existsSync(path.join(stateDir, "daemon.json"))).toBe(false);
  });
});

describe("spawnDaemon/stopDaemon lifecycle", () => {
  it("spawns, is single-instance, and stops cleanly via token", async () => {
    const stateDir = tempStateDir();
    const scriptPath = fakeServeScript(stateDir);
    const port = await freePort();
    let spawnedPid: number | undefined;
    cleanups.push(async () => {
      await stopDaemon(stateDir).catch(() => undefined);
      if (spawnedPid) {
        try { process.kill(spawnedPid, "SIGKILL"); } catch { /* already gone */ }
      }
    });
    const running = await spawnDaemon({ stateDir, port, scriptPath });
    spawnedPid = running.state.pid;
    expect(running.state.port).toBe(port);
    expect(running.state.host).toBe("127.0.0.1");
    expect(running.state.mode).toBe("local");
    expect(running.state.shutdownToken.length).toBeGreaterThan(0);
    expect(running.health.service).toBe("tokenlens-server");
    const onDisk = JSON.parse(readFileSync(path.join(stateDir, "daemon.json"), "utf8")) as Record<string, unknown>;
    expect(onDisk.pid).toBe(spawnedPid);
    expect(onDisk.port).toBe(port);
    const again = await spawnDaemon({ stateDir, port, scriptPath });
    expect(again.state.pid).toBe(spawnedPid);
    const forbidden = await fetch(`http://127.0.0.1:${port}/api/shutdown`, { method: "POST" });
    expect(forbidden.status).toBe(403);
    const stopped = await stopDaemon(stateDir);
    expect(stopped).toEqual({ stopped: true, pid: spawnedPid, port });
    await expect(getRunningDaemon(stateDir)).resolves.toBeNull();
    await expect(stopDaemon(stateDir)).resolves.toEqual({ stopped: false, reason: "not-running" });
  }, 20_000);
});
