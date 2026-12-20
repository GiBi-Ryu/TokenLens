import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentSession, NormalizedUsage } from "@tokenlens/shared";
import { startServer, type StartedServer } from "./index.ts";

function makeStaticDir(): { root: string; staticDir: string; home: string } {
  const root = mkdtempSync(path.join(tmpdir(), "tokenlens-prod-test-"));
  const staticDir = path.join(root, "dist-web");
  const home = path.join(root, "home");
  mkdirSync(path.join(staticDir, "assets"), { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(staticDir, "index.html"), "<!doctype html><title>TokenLens Test</title><div id=root></div>");
  writeFileSync(path.join(staticDir, "assets", "app.js"), "console.log('tokenlens-test');");
  writeFileSync(path.join(root, "secret.txt"), "TOP-SECRET-DO-NOT-SERVE");
  return { root, staticDir, home };
}

function isolatedEnv(home: string): Record<string, string | undefined> {
  return {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(home, "AppData", "Local"),
    XDG_DATA_HOME: path.join(home, ".local", "share"),
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_CACHE_HOME: path.join(home, ".cache"),
    WSL_DISTRO_NAME: undefined,
    WSL_INTEROP: undefined,
    PATH: "",
  };
}

async function closeQuietly(handle: StartedServer | undefined): Promise<void> {
  try { await handle?.close(); } catch { /* ignore */ }
}

describe("startServer production mode", () => {
  it("serves static assets, SPA fallback, health, and token shutdown", async () => {
    const { staticDir, home, root } = makeStaticDir();
    let handle: StartedServer | undefined;
    try {
      handle = await startServer({
        port: 0,
        staticDir,
        dataDir: home,
        env: isolatedEnv(home),
        isWsl: false,
        indexDbPath: ":memory:",
        pollMs: 0,
        allowShutdown: true,
        shutdownToken: "test-shutdown-token",
        version: "9.9.9-test",
      });
      const base = handle.url;
      expect(handle.host).toBe("127.0.0.1");
      expect(handle.port).toBeGreaterThan(0);
      const health = await (await fetch(`${base}/api/health`)).json() as Record<string, unknown>;
      expect(health.ok).toBe(true);
      expect(health.service).toBe("tokenlens-server");
      expect(health.mode).toBe("local");
      expect(health.version).toBe("9.9.9-test");
      expect(health.canShutdown).toBe(true);
      expect(health.shutdownToken).toBeUndefined();
      const rootRes = await fetch(`${base}/`);
      expect(rootRes.status).toBe(200);
      expect(rootRes.headers.get("content-type")).toContain("text/html");
      expect(await rootRes.text()).toContain("TokenLens Test");
      const jsRes = await fetch(`${base}/assets/app.js`);
      expect(jsRes.status).toBe(200);
      expect(jsRes.headers.get("content-type")).toContain("javascript");
      expect(await jsRes.text()).toContain("tokenlens-test");
      const spaRes = await fetch(`${base}/deep/spa/route`);
      expect(spaRes.status).toBe(200);
      expect(await spaRes.text()).toContain("TokenLens Test");
      const missingRes = await fetch(`${base}/missing.js`);
      expect(missingRes.status).toBe(404);
      const traversalRes = await fetch(`${base}/%2e%2e%2fsecret.txt`);
      expect(traversalRes.status).toBe(404);
      expect(await traversalRes.text()).not.toContain("TOP-SECRET");
      expect(existsSync(path.join(root, "secret.txt"))).toBe(true);
      const sessionsRes = await fetch(`${base}/api/sessions`);
      expect(sessionsRes.status).toBe(200);
      const sessionsBody = await sessionsRes.json() as { sessions: unknown[] };
      expect(Array.isArray(sessionsBody.sessions)).toBe(true);
      const forbidden = await fetch(`${base}/api/shutdown`, { method: "POST" });
      expect(forbidden.status).toBe(403);
      const stillUp = await fetch(`${base}/api/health`);
      expect(stillUp.status).toBe(200);
      const allowed = await fetch(`${base}/api/shutdown`, {
        method: "POST",
        headers: { "X-TokenLens-Shutdown": "test-shutdown-token" },
      });
      expect(allowed.status).toBe(200);
      await handle.closed;
      await expect(fetch(`${base}/api/health`)).rejects.toThrow();
    } finally {
      await closeQuietly(handle);
    }
  }, 30_000);

  it("dev-shaped server has no HTTP shutdown and no static fallback", async () => {
    const { home } = makeStaticDir();
    let handle: StartedServer | undefined;
    try {
      handle = await startServer({ port: 0, dataDir: home, env: isolatedEnv(home), isWsl: false, indexDbPath: ":memory:", pollMs: 0 });
      const base = handle.url;
      const health = await (await fetch(`${base}/api/health`)).json() as Record<string, unknown>;
      expect(health.canShutdown).toBe(false);
      expect(health.mode).toBe("local");
      const shutdown = await fetch(`${base}/api/shutdown`, { method: "POST" });
      expect(shutdown.status).toBe(404);
      const rootRes = await fetch(`${base}/`);
      expect(rootRes.status).toBe(404);
    } finally {
      await closeQuietly(handle);
    }
  }, 30_000);

  it("demo mode does not scan and the resolver hook serves virtual assets", async () => {
    let handle: StartedServer | undefined;
    try {
      handle = await startServer({
        port: 0,
        demoMode: true,
        indexDbPath: ":memory:",
        pollMs: 0,
        staticAssetResolver: (urlPath) => {
          if (urlPath === "/virtual.txt") return { content: Buffer.from("virtual-asset"), contentType: "text/plain" };
          if (urlPath === "/index.html") return { content: Buffer.from("<html>virtual-shell</html>"), contentType: "text/html" };
          return null;
        },
      });
      const base = handle.url;
      const health = await (await fetch(`${base}/api/health`)).json() as Record<string, unknown>;
      expect(health.mode).toBe("demo");
      expect(health.demoMode).toBe(true);
      const sessions = await (await fetch(`${base}/api/sessions`)).json() as { sessions: unknown[]; count: number };
      expect(sessions.sessions).toEqual([]);
      expect(sessions.count).toBe(0);
      const refresh = await (await fetch(`${base}/api/refresh`, { method: "POST" })).json() as Record<string, unknown>;
      expect(refresh.ok).toBe(true);
      expect(refresh.demo).toBe(true);
      const virtual = await fetch(`${base}/virtual.txt`);
      expect(virtual.status).toBe(200);
      expect(await virtual.text()).toBe("virtual-asset");
      const shell = await fetch(`${base}/some/dashboard/route`);
      expect(shell.status).toBe(200);
      expect(await shell.text()).toContain("virtual-shell");
    } finally {
      await closeQuietly(handle);
    }
  }, 30_000);

  it("filters /api/usage, /api/overview, and /api/sessions by exact model key", async () => {
    const { home } = makeStaticDir();
    let handle: StartedServer | undefined;
    try {
      handle = await startServer({ port: 0, dataDir: home, env: isolatedEnv(home), isWsl: false, indexDbPath: ":memory:", pollMs: 0 });
      expect(handle.indexDb).not.toBeNull();
      const timestamp = "2026-01-01T10:00:00.000Z";
      const usage = (id: string, model: string, total: number): NormalizedUsage => ({
        id, agentId: "opencode", agentName: "OpenCode", sessionId: `s-${id}`, messageId: id,
        provider: "deepseek", model, timestamp,
        inputTokens: total, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, totalTokens: total,
        cost: 0.001, costAccounting: "locally-estimated", accounting: "provider-reported", granularity: "message", sourcePath: "/tmp/test",
      });
      const session = (id: string, model: string): AgentSession => ({
        id, agent: "opencode", title: id, projectPath: "/tmp",
        startedAt: timestamp, updatedAt: timestamp, primaryModel: model,
        totalTokens: { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 },
        estimatedCostUsd: 0.001, filesTouched: [], messages: [],
      });
      const exactModel = "tokenlens-exact-model";
      handle.indexDb!.upsertUsage([
        usage("exact", exactModel, 1000),
        usage("prefixed", `opencode-go/${exactModel}`, 2000),
        usage("sibling", `${exactModel}-lite`, 3000),
      ]);
      handle.indexDb!.upsertSessions([
        session("s-exact", exactModel),
        session("s-prefixed", `opencode-go/${exactModel}`),
        session("s-sibling", `${exactModel}-lite`),
      ]);
      const base = handle.url;

      const usageRes = await (await fetch(`${base}/api/usage?model=${exactModel}`)).json() as {
        usage: NormalizedUsage[];
        count: number;
        total: number;
      };
      expect(usageRes.count).toBe(1);
      expect(usageRes.total).toBe(1);
      expect(usageRes.usage.map((r) => r.model)).toEqual([exactModel]);

      const overviewRes = await (await fetch(`${base}/api/overview?model=${exactModel}`)).json() as {
        totalTokens: number;
        totalSessions: number;
        byModel: Array<{ model: string; tokens: number }>;
        dailyActivity: Array<{ date: string; tokens: number; sessions: number }>;
      };
      expect(overviewRes.totalTokens).toBe(1000);
      expect(overviewRes.totalSessions).toBe(1);
      expect(overviewRes.byModel).toHaveLength(1);
      expect(overviewRes.byModel[0]).toMatchObject({ model: exactModel, tokens: 1000 });
      expect(overviewRes.dailyActivity).toEqual([{ date: "2026-01-01", tokens: 1000, sessions: 1 }]);

      const sessionsRes = await (await fetch(`${base}/api/sessions?model=${exactModel}`)).json() as {
        sessions: AgentSession[];
        count: number;
      };
      expect(sessionsRes.count).toBe(1);
      expect(sessionsRes.sessions.map((s) => s.id)).toEqual(["s-exact"]);

      const allUsageRes = await (await fetch(`${base}/api/usage?model=all`)).json() as { total: number };
      expect(allUsageRes.total).toBeGreaterThanOrEqual(3);
      const allSessionsRes = await (await fetch(`${base}/api/sessions?model=all`)).json() as { count: number };
      expect(allSessionsRes.count).toBeGreaterThanOrEqual(3);
    } finally {
      await closeQuietly(handle);
    }
  }, 30_000);
});
