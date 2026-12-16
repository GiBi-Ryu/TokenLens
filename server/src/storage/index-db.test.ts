import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { IndexDb } from "./index-db.ts";
import { stableRecordId } from "../scanner/dedup.ts";
import type { AgentSession, NormalizedUsage } from "@tokenlens/shared";

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function rec(idKey: string, overrides: Partial<NormalizedUsage> = {}): NormalizedUsage {
  return {
    id: stableRecordId({ agentId: "claude-code", sessionId: "s1", messageId: idKey }),
    agentId: "claude-code", agentName: "Claude Code", sessionId: "s1", messageId: idKey,
    provider: "anthropic", model: "claude-sonnet-4", timestamp: "2026-01-01T10:00:00.000Z",
    inputTokens: 100, outputTokens: 50, cacheReadTokens: 20, cacheWriteTokens: 5, reasoningTokens: 0, totalTokens: 175,
    cost: 0.001, accounting: "provider-reported", granularity: "message", sourcePath: "/tmp/x.jsonl",
    ...overrides,
  } as NormalizedUsage;
}

describe("IndexDb", () => {
  it("upserts (correction overwrites, never doubles), queries, overview buckets", () => {
    const db = new IndexDb(":memory:");
    try {
      db.upsertUsage([rec("m1"), rec("m2", { timestamp: "2026-01-08T10:00:00.000Z", model: "gpt-5", provider: "openai", agentId: "codex-cli" as never, agentName: "Codex" })]);
      expect(db.counts().usage).toBe(2);
      // correction: same id, new total
      const corrected = rec("m1", { totalTokens: 999, inputTokens: 900 });
      db.upsertUsage([corrected]);
      expect(db.counts().usage).toBe(2);
      expect(db.queryUsage({ agent: "claude" })[0]?.totalTokens).toBe(999); // legacy alias
      expect(db.queryUsage({ provider: "openai" })).toHaveLength(1);
      expect(db.queryUsage({ accounting: "provider-reported" })).toHaveLength(2);
      const ov = db.overview({ granularity: "week" });
      expect(ov.totalTokens).toBeGreaterThan(0);
      expect(ov.byAgent?.length).toBe(2);
      expect(ov.byProvider?.some((p) => p.provider === "anthropic")).toBe(true);
      expect(ov.timeSeries?.length).toBeGreaterThanOrEqual(1);
      const ovMonth = db.overview({ granularity: "month" });
      expect(ovMonth.timeSeries?.length).toBe(1);
    } finally { db.close(); }
  });
  it("cursor persistence + restart recovery does not duplicate", () => {
    const dir = mkdtempSync(join(tmpdir(), "tokenlens-index-")); dirs.push(dir);
    const path = join(dir, "index.db");
    const db1 = new IndexDb(path);
    db1.upsertUsage([rec("m1")]);
    db1.setCursor({ canonicalPath: "/tmp/x.jsonl", mtimeMs: 123, size: 456, byteOffset: 456, remainder: "{\"parti" });
    db1.close();
    const db2 = new IndexDb(path);
    try {
      expect(db2.counts().usage).toBe(1);
      const cur = db2.getCursor("/tmp/x.jsonl");
      expect(cur?.byteOffset).toBe(456);
      expect(cur?.remainder).toContain("parti");
      db2.upsertUsage([rec("m1")]);
      expect(db2.counts().usage).toBe(1);
    } finally { db2.close(); }
  });
  it("sessions cache round-trip with legacy alias lookup", () => {
    const db = new IndexDb(":memory:");
    try {
      db.upsertSessions([{ id: "s1", agent: "claude-code", title: "T", projectPath: "/p", startedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T01:00:00Z", primaryModel: "claude-sonnet-4", totalTokens: { input: 1, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 2 }, estimatedCostUsd: 0.1, filesTouched: [], messages: [] }]);
      expect(db.listSessions({ agent: "claude" })).toHaveLength(1);
      expect(db.getSession("s1")?.title).toBe("T");
      expect(db.getSession("claude-code:s1")?.title).toBe("T");
      expect(db.getSession("claude:s1")?.title).toBe("T");
    } finally { db.close(); }
  });
  it("filters a single model strictly by exact key (no prefix or sibling match)", () => {
    const db = new IndexDb(":memory:");
    try {
      const timestamp = "2026-01-01T10:00:00.000Z";
      const model = (id: string, name: string, total: number, cost: number): NormalizedUsage =>
        rec(id, { model: name, timestamp, totalTokens: total, inputTokens: total, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, cost });
      const session = (id: string, name: string): AgentSession => ({
        id, agent: "claude-code", title: id, projectPath: "/tmp",
        startedAt: timestamp, updatedAt: timestamp, primaryModel: name,
        totalTokens: { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 },
        estimatedCostUsd: 0.001, filesTouched: [], messages: [],
      });

      db.upsertUsage([
        model("exact", "deepseek-v4.1-flash", 1000, 0.001),
        model("prefixed", "opencode-go/deepseek-v4.1-flash", 2000, 0.002),
        model("sibling", "deepseek-v4.1-flash-lite", 3000, 0.003),
      ]);
      db.upsertSessions([
        session("s-exact", "deepseek-v4.1-flash"),
        session("s-prefixed", "opencode-go/deepseek-v4.1-flash"),
        session("s-sibling", "deepseek-v4.1-flash-lite"),
      ]);

      expect(db.queryUsage({ model: "deepseek-v4.1-flash" }).map((r) => r.model)).toEqual(["deepseek-v4.1-flash"]);
      expect(db.countUsage({ model: "deepseek-v4.1-flash" })).toBe(1);
      expect(db.queryUsage({ model: "all" })).toHaveLength(3);

      const ov = db.overview({ model: "deepseek-v4.1-flash" });
      expect(ov.totalTokens).toBe(1000);
      expect(ov.totalSessions).toBe(1);
      expect(ov.byModel).toHaveLength(1);
      expect(ov.byModel[0]).toMatchObject({ model: "deepseek-v4.1-flash", agent: "claude-code", tokens: 1000 });
      expect(ov.dailyActivity).toEqual([{ date: "2026-01-01", tokens: 1000, sessions: 1 }]);

      expect(db.listSessions({ model: "deepseek-v4.1-flash" }).map((s) => s.id)).toEqual(["s-exact"]);
      expect(db.listSessions({ model: "all" })).toHaveLength(3);
    } finally { db.close(); }
  });
});
