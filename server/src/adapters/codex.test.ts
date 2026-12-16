import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { estimateCostUsd } from "../pricing.ts";
import { listCodexSessions, mapCodexUsage } from "./codex.ts";

const FIXTURE_SESSIONS = join(process.cwd(), "src/__fixtures__/codex/sessions");

describe("Codex CLI adapter", () => {
  it("prefers token_usage_record over token_count with zero double-counting", () => {
    const sessions = listCodexSessions({ roots: [FIXTURE_SESSIONS] });
    expect(sessions).toHaveLength(2);
    const session = sessions.find((s) => s.id === "codex-fixture-1")!;
    expect(session).toBeDefined();

    expect(session.title).toBe("Patch the demo");
    expect(session.projectPath).toBe("C:/demo/codex");
    expect(session.primaryModel).toBe("gpt-5-codex");

    // One user prompt; reasoning + both function calls + reply fold into a
    // single assistant turn.
    expect(session.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    const assistant = session.messages[1]!;
    expect(assistant.text).toBe("Patched.");
    expect(assistant.reasoning).toBe("Check the file first.");
    expect(assistant.toolCalls).toHaveLength(2);
    expect(assistant.toolCalls[0]).toMatchObject({
      name: "apply_patch",
      status: "ok",
      filePath: "C:/demo/codex/src/a.ts",
    });
    expect(assistant.toolCalls[0]?.outputPreview).toContain("patched");
    expect(assistant.toolCalls[1]).toMatchObject({ name: "exec_command", status: "error" });

    // Records: (10000 in / 4000 cached / 1000 out / 300 reasoning) +
    // (12000 / 10000 / 500 / 100). Fresh input = input - cached per record.
    // Reasoning is a subset of output_tokens, so visible output is stored.
    // The duplicated token_count events must add NOTHING.
    expect(session.totalTokens).toEqual({
      input: 8_000,
      output: 1_100,
      reasoning: 400,
      cacheRead: 14_000,
      cacheWrite: 0,
      total: 23_500,
    });
    expect(assistant.contextSize).toBe(23_500);
    expect(session.estimatedCostUsd).toBeCloseTo(
      estimateCostUsd("gpt-5-codex", {
        input: 8_000,
        output: 1_100,
        reasoning: 400,
        cacheRead: 14_000,
        cacheWrite: 0,
      }),
      12,
    );
    expect(session.estimatedCostUsd).toBeCloseTo(0.02675, 10);
    expect(session.filesTouched).toEqual([
      { path: "C:/demo/codex/src/a.ts", reads: 0, edits: 1 },
    ]);
  });

  it("falls back to legacy token_count last_token_usage when no records exist", () => {
    const sessions = listCodexSessions({ roots: [FIXTURE_SESSIONS] });
    const legacy = sessions.find((s) => s.id === "codex-legacy-1")!;
    expect(legacy).toBeDefined();
    expect(legacy.primaryModel).toBe("gpt-5");
    // Single last_token_usage: 5000 in / 1000 cached / 400 out / 100 reasoning.
    expect(legacy.totalTokens).toEqual({
      input: 4_000,
      output: 300,
      reasoning: 100,
      cacheRead: 1_000,
      cacheWrite: 0,
      total: 5_400,
    });
  });

  it("mapCodexUsage subtracts cached tokens from input and never goes negative", () => {
    expect(
      mapCodexUsage({
        input_tokens: 1000,
        cached_input_tokens: 2500,
        output_tokens: 100,
        reasoning_output_tokens: 40,
      }),
    ).toEqual({
      input: 0,
      output: 60,
      reasoning: 40,
      cacheRead: 2500,
      cacheWrite: 0,
      total: 2600,
    });
  });

  it("returns [] for a missing directory instead of throwing", () => {
    expect(listCodexSessions({ roots: ["/nonexistent/codex-sessions-xyz"] })).toEqual([]);
  });

  it("survives a file that is entirely corrupted JSONL", async () => {
    const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "tokenlens-codex-garbage-"));
    try {
      writeFileSync(join(dir, "rollout-garbage.jsonl"), "{nope\n[broken\n");
      expect(listCodexSessions({ roots: [dir] })).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("codex adapter conformance + total_token_usage diff fallback (expanded)", () => {
  it("cli adapter active; desktop adapter does not double-count shared sessions", async () => {
    const { codexCliAdapter, codexDesktopAdapter } = await import("./codex.ts");
    const { createDiscoveryContext } = await import("../platform/paths.ts");
    const ctx = createDiscoveryContext({ platform: "linux", homedir: "/nope-codex-conf", env: { CODEX_DATA_DIR: join(process.cwd(), "src/__fixtures__/codex/sessions") } });
    const cliScan = await codexCliAdapter.scan(ctx);
    const deskScan = await codexDesktopAdapter.scan(ctx);
    expect(cliScan.sessions.length).toBeGreaterThan(0);
    expect(cliScan.sessions.every((s) => s.agent === "codex-cli")).toBe(true);
    expect(deskScan.usageRecords).toEqual([]);
    expect(deskScan.sessions).toEqual([]);
  });
  it("total_token_usage positive diffs used only when last_token_usage absent", async () => {
    const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "tokenlens-codex-total-"));
    try {
      const lines = [
        { type: "session_meta", timestamp: "2026-01-01T10:00:00.000Z", payload: { session_id: "codex-total-1", cwd: "/demo" } },
        { type: "event_msg", timestamp: "2026-01-01T10:01:00.000Z", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 1000, cached_input_tokens: 200, output_tokens: 110, reasoning_output_tokens: 10 } } } },
        { type: "event_msg", timestamp: "2026-01-01T10:02:00.000Z", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 1000, cached_input_tokens: 200, output_tokens: 110, reasoning_output_tokens: 10 } } } },
        { type: "event_msg", timestamp: "2026-01-01T10:03:00.000Z", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 1500, cached_input_tokens: 300, output_tokens: 210, reasoning_output_tokens: 30 } } } },
      ];
      writeFileSync(join(dir, "rollout-total.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
      const { listCodexSessions } = await import("./codex.ts");
      const sessions = listCodexSessions({ roots: [dir] });
      const total = sessions.reduce((s, x) => s + x.totalTokens.total, 0);
      // first snapshot seeds baseline (no count), repeated snapshot adds 0, third adds diff: input500? fresh: (1500-300)-(1000-200)=400, cached100, output visible (210-30)-(110-10)=80, reasoning20 => 600
      expect(total).toBe(600);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
