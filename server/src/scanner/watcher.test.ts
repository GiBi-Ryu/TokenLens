import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { BackgroundWatcher, cursorForFile, readIncrementalLines, shouldRescanSqlite } from "./watcher.ts";
import { IndexDb } from "../storage/index-db.ts";
import { readJsonLinesIncremental } from "../adapters/shared.ts";
import { stableRecordId } from "./dedup.ts";

const dirs: string[] = [];
function tmp(): string { const d = mkdtempSync(join(tmpdir(), "tokenlens-watch-")); dirs.push(d); return d; }
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

describe("incremental scanning", () => {
  it("partial line held until flushed, then parsed; only appended bytes read", () => {
    const dir = tmp(); const file = join(dir, "s.jsonl");
    writeFileSync(file, "{\"a\":1}\n{\"b\":2"); // second line incomplete (no newline)
    const first = readIncrementalLines(file);
    expect(first.lines).toEqual(["{\"a\":1}"]);
    expect(first.cursor.remainder).toBe("{\"b\":2");
    expect(first.cursor.byteOffset).toBeGreaterThan(0);
    appendFileSync(file, "}\n{\"c\":3}\n");
    const second = readIncrementalLines(file, first.cursor);
    expect(second.lines).toEqual(["{\"b\":2}", "{\"c\":3}"]);
    const parsed = readJsonLinesIncremental(file, first.cursor);
    expect(parsed.rows).toEqual([{ b: 2 }, { c: 3 }]);
  });
  it("truncation resets offset", () => {
    const dir = tmp(); const file = join(dir, "s.jsonl");
    writeFileSync(file, "{\"a\":1}\n{\"b\":2}\n");
    const first = readIncrementalLines(file);
    writeFileSync(file, "{\"x\":9}\n");
    const second = readIncrementalLines(file, first.cursor);
    expect(second.reset).toBe(true);
    expect(second.lines).toEqual(["{\"x\":9}"]);
  });
  it("large history parses incrementally (2000 lines)", () => {
    const dir = tmp(); const file = join(dir, "big.jsonl");
    const lines = Array.from({ length: 2000 }, (_, i) => JSON.stringify({ i, usage: { input_tokens: i, output_tokens: 1 } }));
    writeFileSync(file, lines.join("\n") + "\n");
    const first = readIncrementalLines(file);
    expect(first.lines).toHaveLength(2000);
    appendFileSync(file, JSON.stringify({ i: 2000 }) + "\n");
    const second = readIncrementalLines(file, first.cursor);
    expect(second.lines).toHaveLength(1);
  });
  it("sqlite rescan only when mtime/size or wal changed", () => {
    const dir = tmp(); const file = join(dir, "x.db");
    writeFileSync(file, "hello");
    expect(shouldRescanSqlite(file, null)).toBe(true);
    const cur = cursorForFile(file);
    expect(shouldRescanSqlite(file, cur)).toBe(false);
    appendFileSync(file, " world");
    expect(shouldRescanSqlite(file, cur)).toBe(true);
  });
  it("appended turn reflected in IndexDb without recounting prior turns (live-update)", async () => {
    const dir = tmp(); const file = join(dir, "live.jsonl");
    writeFileSync(file, JSON.stringify({ id: "m1", role: "assistant", timestamp: "2026-01-01T00:00:00Z", usage: { input_tokens: 10, output_tokens: 5 }, content: "one" }) + "\n");
    const db = new IndexDb(":memory:");
    const upsert = (rows: unknown[], cursor: ReturnType<typeof readIncrementalLines>["cursor"]) => {
      for (const r of rows as Array<Record<string, unknown>>) {
        const usage = r.usage as Record<string, number>;
        db.upsertUsage([{ id: stableRecordId({ agentId: "pi", sessionId: "live", messageId: String(r.id) }), agentId: "pi", agentName: "Pi", sessionId: "live", messageId: String(r.id), timestamp: String(r.timestamp), inputTokens: usage.input_tokens ?? 0, outputTokens: usage.output_tokens ?? 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, totalTokens: (usage.input_tokens ?? 0) + (usage.output_tokens ?? 0), accounting: "provider-reported", sourcePath: file }]);
      }
      db.setCursor(cursor, "pi");
    };
    try {
      const first = readIncrementalLines(file);
      const { rows } = readJsonLinesIncremental(file, null);
      upsert(rows, first.cursor);
      expect(db.counts().usage).toBe(1);
      appendFileSync(file, JSON.stringify({ id: "m2", role: "assistant", timestamp: "2026-01-01T00:01:00Z", usage: { input_tokens: 20, output_tokens: 5 }, content: "two" }) + "\n");
      const second = readIncrementalLines(file, db.getCursor(file) ?? first.cursor);
      const inc = readJsonLinesIncremental(file, first.cursor);
      upsert(inc.rows, second.cursor);
      expect(db.counts().usage).toBe(2);
      const total = db.overview({}).totalTokens;
      expect(total).toBe(40);
    } finally { db.close(); }
  });
  it("watcher single-flight + poll scanOnce", async () => {
    let calls = 0;
    const w = new BackgroundWatcher({ scan: async () => { calls += 1; await new Promise((r) => setTimeout(r, 20)); return { changed: true, totalUsageRecords: calls, totalSessions: 1 }; }, pollMs: 0 });
    const [a, b] = await Promise.all([w.scanOnce(), w.scanOnce()]);
    expect(calls).toBe(1);
    expect(a).toEqual(b);
    await w.stop();
  });
});
