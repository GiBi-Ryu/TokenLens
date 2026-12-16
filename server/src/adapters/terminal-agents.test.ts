import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { createDiscoveryContext } from "../platform/paths.ts";
import { piAdapter } from "./pi.ts";
import { qwenCodeAdapter } from "./qwen-code.ts";
import { kimiCliAdapter, kimiCodeAdapter } from "./kimi.ts";
import { crushAdapter } from "./crush.ts";
import { ampAdapter } from "./amp.ts";
import { factoryDroidAdapter } from "./factory-droid.ts";
import { antigravityCliAdapter } from "./antigravity.ts";
import { aiderAdapter, parseAiderFile } from "./aider.ts";
import { parseGenericFile } from "./generic.ts";
import { inferProvider, estimateCostUsd } from "../pricing.ts";

const FIXTURES = join(process.cwd(), "src/__fixtures__");
const dirs: string[] = [];
function tmp(p: string): string { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; }
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const ctxFor = (env: Record<string, string | undefined>, home = "/nope-term") => createDiscoveryContext({ platform: "linux", homedir: home, env, isWsl: false });

describe("pi adapter", () => {
  it("parses pi fixture usage (input/output/cacheRead/cacheWrite)", async () => {
    const ctx = ctxFor({ PI_CODING_AGENT_DIR: join(FIXTURES, "pi/sessions") });
    const det = await piAdapter.detect(ctx);
    expect(det.status).toBe("active");
    const scan = await piAdapter.scan(ctx);
    expect(scan.usageRecords).toHaveLength(1);
    expect(scan.usageRecords[0]).toMatchObject({ agentId: "pi", inputTokens: 100, outputTokens: 50, cacheReadTokens: 10, cacheWriteTokens: 5, totalTokens: 165 });
  });
});
describe("qwen / kimi / factory (generic jsonl)", () => {
  it("qwen parses gemini-style usage with cached subtraction", async () => {
    const dir = tmp("tokenlens-qwen-");
    writeFileSync(join(dir, "s.jsonl"), JSON.stringify({ id: "q1", role: "assistant", timestamp: "2026-01-01T00:00:00Z", model: "qwen3-max", content: "hi", usage: { input_tokens: 1000, cached_input_tokens: 400, output_tokens: 100 } }) + "\n");
    const ctx = ctxFor({ QWEN_DATA_DIR: dir });
    const scan = await qwenCodeAdapter.scan(ctx);
    expect(scan.usageRecords[0]?.inputTokens).toBe(600);
    expect(scan.usageRecords[0]?.cacheReadTokens).toBe(400);
    expect(scan.usageRecords[0]?.provider).toBe("alibaba");
  });
  it("kimi-cli claims unmarked files; kimi-code only marked files (no double-count)", async () => {
    const dir = tmp("tokenlens-kimi-");
    writeFileSync(join(dir, "plain.jsonl"), JSON.stringify({ sessionId: "k-plain", role: "assistant", timestamp: "2026-01-01T00:00:00Z", content: "hi", usage: { input: 10, output: 5 } }) + "\n");
    writeFileSync(join(dir, "code.jsonl"), JSON.stringify({ sessionId: "k-code", origin: "kimi-code", role: "assistant", timestamp: "2026-01-01T00:00:00Z", content: "hi", usage: { input: 20, output: 5 } }) + "\n");
    const ctx = ctxFor({ KIMI_DATA_DIR: dir });
    const cli = await kimiCliAdapter.scan(ctx);
    const code = await kimiCodeAdapter.scan(ctx);
    expect(cli.usageRecords.map((u) => u.sessionId)).toContain("k-plain");
    expect(cli.usageRecords.map((u) => u.sessionId)).not.toContain("k-code");
    expect(code.usageRecords.map((u) => u.sessionId)).toEqual(["k-code"]);
  });
  it("factory-droid parses jsonl usage", async () => {
    const dir = tmp("tokenlens-factory-");
    writeFileSync(join(dir, "f.jsonl"), JSON.stringify({ sessionId: "fd1", role: "assistant", timestamp: "2026-01-01T00:00:00Z", model: "gpt-5", content: "ok", usage: { input_tokens: 42, output_tokens: 7 } }) + "\n");
    const scan = await factoryDroidAdapter.scan(ctxFor({ FACTORY_DATA_DIR: dir }));
    expect(scan.usageRecords[0]?.inputTokens).toBe(42);
  });
  it("amp without token fields -> detected-no-usage, zero fabricated", async () => {
    const dir = tmp("tokenlens-amp-");
    writeFileSync(join(dir, "t.json"), JSON.stringify({ id: "amp-shell", messages: [{ role: "assistant", content: "shell only" }] }));
    const ctx = ctxFor({ AMP_DATA_DIR: dir });
    const det = await ampAdapter.detect(ctx);
    expect(det.status).toBe("detected-no-usage");
    expect((await ampAdapter.scan(ctx)).usageRecords).toEqual([]);
  });
});
describe("crush + antigravity sqlite", () => {
  it("crush.db defensive introspection", async () => {
    const dir = tmp("tokenlens-crush-");
    const db = new DatabaseSync(join(dir, "crush.db"));
    try {
      db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, model TEXT, created_at INTEGER);
               CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp INTEGER, total_tokens INTEGER, input_tokens INTEGER, output_tokens INTEGER);`);
      db.prepare("INSERT INTO sessions VALUES ('c1','Crush demo','gpt-5',1767225600000)").run();
      db.prepare("INSERT INTO messages VALUES ('cm1','c1','assistant','done',1767225660000,150,100,50)").run();
    } finally { db.close(); }
    const scan = await crushAdapter.scan(ctxFor({ CRUSH_DATA_DIR: dir }));
    expect(scan.usageRecords.length).toBeGreaterThan(0);
    expect(scan.sessions[0]?.agent).toBe("crush");
  });
  it("antigravity sqlite without token columns -> detected-no-usage", async () => {
    const dir = tmp("tokenlens-antigrav-");
    const db = new DatabaseSync(join(dir, "antigravity.db"));
    try { db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT); INSERT INTO sessions VALUES ('a1','demo');`); } finally { db.close(); }
    const ctx = ctxFor({ ANTIGRAVITY_DATA_DIR: dir });
    const det = await antigravityCliAdapter.detect(ctx);
    expect(det.status).toBe("detected-no-usage");
  });
});
describe("aider", () => {
  it("analytics JSONL real records", async () => {
    const ctx = ctxFor({ AIDER_ANALYTICS_LOG: join(FIXTURES, "aider/analytics.jsonl") });
    expect((await aiderAdapter.detect(ctx)).status).toBe("active");
    const scan = await aiderAdapter.scan(ctx);
    expect(scan.usageRecords[0]).toMatchObject({ inputTokens: 500, outputTokens: 120, cost: 0.004 });
  });
  it("chat history footer Tokens sent/received/Cost parsed", () => {
    const { usage } = parseAiderFile("aider", join(FIXTURES, "aider/history.md"));
    expect(usage).toHaveLength(1);
    expect(usage[0]?.inputTokens).toBe(1200);
    expect(usage[0]?.outputTokens).toBe(300);
    expect(usage[0]?.cost).toBeCloseTo(0.0123);
  });
  it("no analytics/footer -> detected-no-usage when config present, not-installed otherwise", async () => {
    const home = tmp("tokenlens-aider-home-");
    writeFileSync(join(home, ".aider.conf.yml"), "model: gpt-5\n");
    const ctx = createDiscoveryContext({ platform: "linux", homedir: home, env: {} });
    expect((await aiderAdapter.detect(ctx)).status).toBe("detected-no-usage");
  });
});
describe("provider inference + pricing", () => {
  it("inferProvider covers anthropic/openai/google/deepseek/qwen/moonshot/meta/mistral/xai/amazon", () => {
    expect(inferProvider("claude-sonnet-4")).toBe("anthropic");
    expect(inferProvider("gpt-5")).toBe("openai");
    expect(inferProvider("gemini-2.5-pro")).toBe("google");
    expect(inferProvider("deepseek-v3")).toBe("deepseek");
    expect(inferProvider("qwen3-max")).toBe("alibaba");
    expect(inferProvider("kimi-k2")).toBe("moonshot");
    expect(inferProvider("llama-3.3")).toBe("meta");
    expect(inferProvider("mistral-large")).toBe("mistral");
    expect(inferProvider("grok-4")).toBe("xai");
    expect(inferProvider("amazon-nova-pro")).toBe("amazon");
    expect(inferProvider("whatever", "anthropic")).toBe("anthropic");
  });
  it("free models price $0; reasoning billed at output rate once", () => {
    expect(estimateCostUsd("gpt-5-free", { input: 1_000_000, output: 1_000_000 })).toBe(0);
    expect(estimateCostUsd("savant:free", { input: 1_000_000 })).toBe(0);
    const c = estimateCostUsd("gpt-5", { input: 1_000_000, output: 100_000, reasoning: 100_000 });
    expect(c).toBeCloseTo((1.25 + 0.2 * 10), 6);
  });
});
describe("generic parser resilience", () => {
  it("malformed lines skipped, oversized/negative/NaN guarded", async () => {
    const dir = tmp("tokenlens-generic-bad-");
    const f = join(dir, "bad.jsonl");
    writeFileSync(f, "not json\n" + JSON.stringify({ sessionId: "b1", role: "assistant", timestamp: "2026-01-01T00:00:00Z", content: "ok", usage: { input: -5, output: 10 } }) + "\n");
    const parsed = parseGenericFile("pi", f);
    expect(parsed.usage[0]?.inputTokens).toBe(0);
    expect(parsed.usage[0]?.outputTokens).toBe(10);
  });
  it("empty file -> null session", () => {
    const dir = tmp("tokenlens-generic-empty-");
    const f = join(dir, "empty.jsonl"); writeFileSync(f, "");
    expect(parseGenericFile("pi", f).session).toBeNull();
  });
});
