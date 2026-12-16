import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { stopDaemon } from "./daemon.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const launcher = path.join(root, "launchers", "tokenlens.sh");
const installer = path.join(root, "launchers", "install.sh");
const cleanup: Array<() => Promise<void>> = [];
const isPosix = process.platform !== "win32";

afterEach(async () => {
  for (const fn of cleanup.splice(0)) {
    try { await fn(); } catch { /* best effort */ }
  }
});

function ensureCliBundle(): void {
  if (existsSync(path.join(root, "dist", "cli.mjs"))) return;
  execFileSync(process.execPath, ["scripts/build.mjs"], { cwd: root, timeout: 120_000 });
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

async function waitForOk(url: string, timeoutMs = 20_000): Promise<Response | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch { /* not up yet */ }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return null;
}

describe.skipIf(!isPosix)("launchers", () => {
  it("shell scripts are syntactically valid and LF-only", () => {
    for (const script of [launcher, installer]) {
      const text = readFileSync(script, "utf8");
      expect(text).not.toContain("\r");
      expect(() => execFileSync("bash", ["-n", script])).not.toThrow();
    }
  });

  it("install.sh --dry-run makes no network requests or changes", () => {
    const home = mkdtempSync(path.join(tmpdir(), "tokenlens-install-home-"));
    const output = execFileSync("bash", [installer, "--dry-run"], {
      encoding: "utf8",
      env: { ...process.env, HOME: home, TOKENLENS_INSTALL_DIR: path.join(home, ".local", "bin") },
    });
    expect(output).toContain("Dry run");
    expect(output).toMatch(/tokenlens-(macos|linux)-(arm64|x64)/);
    expect(existsSync(path.join(home, ".local"))).toBe(false);
  });

  it("launches the dashboard in the background, reports status, and stops", async () => {
    ensureCliBundle();
    const home = mkdtempSync(path.join(tmpdir(), "tokenlens-launcher-home-"));
    const stateDir = mkdtempSync(path.join(tmpdir(), "tokenlens-launcher-state-"));
    cleanup.push(async () => { await stopDaemon(stateDir); });

    const env = {
      ...process.env,
      HOME: home,
      TOKENLENS_STATE_DIR: stateDir,
      TOKENLENS_NO_OPEN: "1",
    };
    const run = (...args: string[]): string =>
      execFileSync("bash", [launcher, ...args], { cwd: root, env, encoding: "utf8", timeout: 60_000 });

    expect(run("--version")).toContain("tokenlens 0.1.0");

    const port = await freePort();
    // The launcher must return while the detached daemon keeps running.
    run("start", "--demo", "--no-open", "--port", String(port));
    const health = await waitForOk(`http://127.0.0.1:${port}/api/health`);
    expect(health).not.toBeNull();
    expect(((await health?.json()) as { mode?: string }).mode).toBe("demo");
    expect(await (await waitForOk(`http://127.0.0.1:${port}/`))?.text()).toContain("<html");

    expect(run("status")).toContain("TokenLens is running");
    expect(run("stop")).toContain("TokenLens stopped");
  }, 60_000);
});
