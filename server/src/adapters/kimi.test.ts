import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { createDiscoveryContext } from "../platform/paths.ts";
import { kimiCliAdapter, kimiCodeAdapter } from "./kimi.ts";

const dirs: string[] = [];
function tmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

describe("Kimi Code / Kimi CLI adapter", () => {
  it("parses KIMI_CODE_HOME state.json + agents/main/wire.jsonl, ignores truncated tail, subagents and credentials", async () => {
    const root = tmp("tokenlens-kimi-home-");
    const sessionDir = join(root, "sessions", "kimi-s1");
    const mainDir = join(sessionDir, "agents", "main");
    const subDir = join(sessionDir, "agents", "agent-1");
    mkdirSync(mainDir, { recursive: true });
    mkdirSync(subDir, { recursive: true });
    mkdirSync(join(sessionDir, "credentials"), { recursive: true });
    mkdirSync(join(sessionDir, "mcp-oauth"), { recursive: true });
    mkdirSync(join(root, "database"), { recursive: true });

    writeFileSync(join(sessionDir, "state.json"), JSON.stringify({
      version: 2,
      sessionId: "kimi-s1",
      title: "Kimi v2 state",
      cwd: "/demo/kimi",
      model: "kimi-k2.6",
      messages: [
        { role: "user", content: "hello kimi", timestamp: "2026-01-01T00:00:00.000Z" },
        { role: "assistant", content: "hi", timestamp: "2026-01-01T00:00:01.000Z" },
      ],
    }));
    writeFileSync(join(mainDir, "wire.jsonl"), [
      JSON.stringify({ type: "metadata", protocolVersion: "1.4", sessionId: "kimi-s1" }),
      JSON.stringify({
        type: "usage.record",
        model: "kimi-k2.6",
        timestamp: "2026-01-01T00:00:01.000Z",
        usage: { inputOther: 100, output: 20, inputCacheRead: 40, inputCacheCreation: 5 },
      }),
      // Truncated trailing JSONL line must be ignored gracefully.
      "{\"type\":\"usage.record\",\"model\":\"kimi-k2.6\",\"usage\":{\"inputOther\":",
    ].join("\n"));
    // Subagent wire and credential files must never contribute usage.
    writeFileSync(join(subDir, "wire.jsonl"), JSON.stringify({
      type: "usage.record", model: "kimi-k2.6", usage: { inputOther: 999999, output: 999999 },
    }) + "\n");
    writeFileSync(join(sessionDir, "credentials", "auth.json"), JSON.stringify({
      usage: { inputOther: 888888, output: 888888 },
    }));
    writeFileSync(join(sessionDir, "mcp-oauth", "tokens.json"), JSON.stringify({
      usage: { inputOther: 777777, output: 777777 },
    }));
    writeFileSync(join(root, "session_index.jsonl"), JSON.stringify({
      sessionId: "kimi-s1", title: "Index title", cwd: "/demo/kimi", updated_at: "2026-01-01T00:00:02.000Z",
    }) + "\n");
    const db = new DatabaseSync(join(root, "database", "session-index-v5.sqlite"));
    try {
      db.exec(`CREATE TABLE session_summary (
        id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        archived INTEGER NOT NULL, archived_at INTEGER, parent_id TEXT, project_id TEXT,
        cwd TEXT, title TEXT, last_prompt TEXT, client_kind TEXT, visibility_mask INTEGER NOT NULL DEFAULT 0,
        extra TEXT NOT NULL
      );`);
    } finally { db.close(); }

    const ctx = createDiscoveryContext({
      platform: "linux", homedir: "/nope-kimi", env: { KIMI_CODE_HOME: root }, isWsl: false,
    });
    const det = await kimiCodeAdapter.detect(ctx);
    expect(det).toMatchObject({ status: "active", installed: true });
    const scan = await kimiCodeAdapter.scan(ctx);
    expect(scan.sessions).toHaveLength(1);
    expect(scan.sessions[0]).toMatchObject({ id: "kimi-s1", title: "Kimi v2 state", projectPath: "/demo/kimi" });
    expect(scan.usageRecords).toHaveLength(1);
    expect(scan.usageRecords[0]).toMatchObject({
      agentId: "kimi-code", sessionId: "kimi-s1",
      inputTokens: 100, outputTokens: 20, cacheReadTokens: 40, cacheWriteTokens: 5, totalTokens: 165,
    });
    // Both products share the `kimi` executable; Kimi CLI must not be falsely not-installed.
    const cliDet = await kimiCliAdapter.detect(ctx);
    expect(cliDet.installed).toBe(true);
    expect(cliDet.status).toBe("detected-no-usage");
  });

  it("reads state.json v2 usageStatus totals when wire usage is absent", async () => {
    const root = tmp("tokenlens-kimi-state-");
    const s = join(root, "sessions", "s-state");
    mkdirSync(s, { recursive: true });
    writeFileSync(join(s, "state.json"), JSON.stringify({
      version: 2,
      sessionId: "s-state",
      title: "State only",
      cwd: "/demo/state",
      usageStatus: {
        total: { inputOther: 50, output: 7, inputCacheRead: 10, inputCacheCreation: 2 },
      },
    }));
    const ctx = createDiscoveryContext({ platform: "linux", homedir: "/nope", env: { KIMI_CODE_HOME: root }, isWsl: false });
    const scan = await kimiCodeAdapter.scan(ctx);
    expect(scan.usageRecords).toHaveLength(1);
    expect(scan.usageRecords[0]).toMatchObject({ inputTokens: 50, outputTokens: 7, cacheReadTokens: 10, cacheWriteTokens: 2, totalTokens: 69 });
  });

  it("legacy ~/.kimi/sessions parses as Kimi CLI and dedupes migrated sessions in favor of ~/.kimi-code", async () => {
    const home = tmp("tokenlens-kimi-legacy-");
    const legacyDir = join(home, ".kimi", "sessions", "legacy-1");
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(join(legacyDir, "session.jsonl"), JSON.stringify({
      sessionId: "legacy-1", role: "assistant", timestamp: "2026-01-01T00:00:00Z",
      content: "legacy", usage: { input: 10, output: 2 },
    }) + "\n");
    const ctxLegacy = createDiscoveryContext({ platform: "linux", homedir: home, env: {}, isWsl: false });
    const legacyScan = await kimiCliAdapter.scan(ctxLegacy);
    expect(legacyScan.sessions.map((s) => s.id)).toEqual(["legacy-1"]);
    expect(legacyScan.usageRecords[0]?.totalTokens).toBe(12);

    // Migrated copy in ~/.kimi-code wins; legacy copy is not double-counted.
    const currentDir = join(home, ".kimi-code", "sessions", "legacy-1");
    mkdirSync(currentDir, { recursive: true });
    writeFileSync(join(currentDir, "state.json"), JSON.stringify({
      version: 2, sessionId: "legacy-1", title: "Migrated",
      usage: { inputOther: 30, output: 4 },
    }));
    const ctxMigrated = createDiscoveryContext({ platform: "linux", homedir: home, env: {}, isWsl: false });
    const codeScan = await kimiCodeAdapter.scan(ctxMigrated);
    const cliScan = await kimiCliAdapter.scan(ctxMigrated);
    expect(codeScan.sessions.map((s) => s.id)).toContain("legacy-1");
    expect(codeScan.usageRecords.find((u) => u.sessionId === "legacy-1")?.totalTokens).toBe(34);
    expect(cliScan.usageRecords.filter((u) => u.sessionId === "legacy-1")).toEqual([]);
  });
});
