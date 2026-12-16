import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { stopDaemon } from "./daemon.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const stateDirs: string[] = [];

afterEach(async () => {
  for (const dir of stateDirs.splice(0)) {
    try { await stopDaemon(dir); } catch { /* best effort */ }
  }
});

function supportsBuildSea(): boolean {
  const [major = 0, minor = 0] = process.versions.node.split(".").map((part) => Number(part));
  return major > 25 || (major === 25 && minor >= 5);
}

/** Ensure dist/web exists so the build script never triggers a full web build. */
function ensureWebDist(): void {
  const webDir = path.join(root, "dist", "web");
  if (existsSync(path.join(webDir, "index.html"))) return;
  mkdirSync(path.join(webDir, "assets"), { recursive: true });
  writeFileSync(path.join(webDir, "index.html"), "<!doctype html><html><body>TokenLens test fixture</body></html>\n");
  writeFileSync(path.join(webDir, "assets", "index-fixture123.js"), "console.log('fixture');\n");
  writeFileSync(path.join(webDir, "assets", "index-fixture123.css"), "body { margin: 0; }\n");
}

function executableName(): string {
  const names: Record<string, string> = {
    "win32-x64": "tokenlens-win-x64.exe",
    "darwin-arm64": "tokenlens-macos-arm64",
    "darwin-x64": "tokenlens-macos-x64",
    "linux-x64": "tokenlens-linux-x64",
    "linux-arm64": "tokenlens-linux-arm64",
  };
  return names[`${process.platform}-${process.arch}`] ?? "tokenlens-unknown";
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

describe("scripts/build-sea.mjs", () => {
  it("--prepare-only generates cli.cjs and a sea-config embedding the web build", () => {
    ensureWebDist();
    const output = execFileSync(
      process.execPath,
      ["scripts/build-sea.mjs", "--prepare-only"],
      { cwd: root, encoding: "utf8", timeout: 120_000 },
    );
    expect(output).toContain("sea-config.json");

    const cliCjs = path.join(root, "dist", "sea", "cli.cjs");
    expect(existsSync(cliCjs)).toBe(true);
    expect(readFileSync(cliCjs, "utf8").length).toBeGreaterThan(0);

    const config = JSON.parse(
      readFileSync(path.join(root, "dist", "sea", "sea-config.json"), "utf8"),
    ) as {
      main: string;
      output: string;
      disableExperimentalSEAWarning: boolean;
      useCodeCache: boolean;
      useSnapshot: boolean;
      assets: Record<string, string>;
    };
    expect(config.main).toBe(cliCjs);
    expect(config.output).toContain("dist");
    expect(config.disableExperimentalSEAWarning).toBe(true);
    expect(config.useCodeCache).toBe(false);
    expect(config.useSnapshot).toBe(false);
    expect(config.assets["web/index.html"]).toBeTruthy();
    const assetKeys = Object.keys(config.assets);
    expect(assetKeys.some((key) => /^web\/assets\/.*\.(?:js|css)$/.test(key))).toBe(true);
    for (const key of assetKeys) expect(key.startsWith("web/")).toBe(true);
  }, 120_000);

  it.skipIf(!supportsBuildSea() || process.platform === "win32")(
    "builds a real executable that serves the dashboard end-to-end",
    async () => {
      ensureWebDist();
      execFileSync(process.execPath, ["scripts/build-sea.mjs"], {
        cwd: root,
        encoding: "utf8",
        timeout: 300_000,
      });
      const exe = path.join(root, "dist", "executables", executableName());
      expect(existsSync(exe)).toBe(true);
      expect(existsSync(`${exe}.sha256`)).toBe(true);

      const version = execFileSync(exe, ["--version"], { encoding: "utf8", timeout: 60_000 });
      expect(version).toContain("tokenlens 0.1.0");

      const stateDir = path.join(root, "dist", "sea", `smoke-state-${process.pid}-${Date.now()}`);
      mkdirSync(stateDir, { recursive: true });
      stateDirs.push(stateDir);
      const env = { ...process.env, TOKENLENS_STATE_DIR: stateDir, TOKENLENS_NO_OPEN: "1" };
      const port = await freePort();

      // The parent must exit 0 while the detached daemon keeps serving.
      execFileSync(exe, ["start", "--demo", "--no-open", "--port", String(port)], {
        env,
        encoding: "utf8",
        timeout: 60_000,
      });
      const health = await waitForOk(`http://127.0.0.1:${port}/api/health`);
      expect(health).not.toBeNull();
      const body = (await health?.json()) as { mode?: string; canShutdown?: boolean };
      expect(body.mode).toBe("demo");
      expect(body.canShutdown).toBe(true);

      const page = await waitForOk(`http://127.0.0.1:${port}/`);
      expect(await page?.text()).toContain("<html");

      const status = execFileSync(exe, ["status", "--json"], { env, encoding: "utf8", timeout: 60_000 });
      expect((JSON.parse(status) as { running: boolean }).running).toBe(true);

      const stopped = execFileSync(exe, ["stop"], { env, encoding: "utf8", timeout: 60_000 });
      expect(stopped).toContain("stopped");
    },
    300_000,
  );
});
