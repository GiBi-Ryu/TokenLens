import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { estimateCostUsd } from "../pricing.ts";
import {
  decodeClaudeProjectDirName,
  discoverClaudeDirs,
  listClaudeSessions,
} from "./claude.ts";

const FIXTURE_PROJECTS = join(process.cwd(), "src/__fixtures__/claude/projects");

describe("Claude Code adapter", () => {
  it("parses the fixture session end-to-end (corrupted line skipped, system noise ignored)", () => {
    const sessions = listClaudeSessions({ roots: [FIXTURE_PROJECTS] });
    expect(sessions).toHaveLength(1);
    const session = sessions[0]!;

    expect(session.id).toBe("claude-fixture-1");
    expect(session.agent).toBe("claude-code");
    expect(session.title).toBe("Demo login fix");
    expect(session.projectPath).toBe("C:/demo/project");
    expect(session.primaryModel).toBe("claude-sonnet-4-5");
    expect(session.startedAt).toBe("2026-01-01T10:00:00.000Z");

    // user + 3 assistant turns; tool_result-only user entries and the
    // system entry do not become messages.
    expect(session.messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "assistant",
      "assistant",
    ]);
    expect(session.messages[0]?.text).toBe("Fix the demo login bug");

    const first = session.messages[1]!;
    expect(first.text).toBe("I will inspect the login code.");
    expect(first.reasoning).toBe("Need to check the login flow.");
    expect(first.toolCalls).toHaveLength(1);
    expect(first.toolCalls[0]).toMatchObject({
      id: "toolu_read1",
      name: "Read",
      status: "ok",
      filePath: "C:/demo/project/src/login.ts",
    });
    expect(first.toolCalls[0]?.outputPreview).toContain("export function login() {}");

    const edit = session.messages[2]!;
    expect(edit.toolCalls[0]).toMatchObject({ name: "Edit", status: "error" });
    expect(edit.toolCalls[0]?.outputPreview).toContain("edit failed");

    // Token math: input 27k, output 1k, cacheRead 17k, cacheWrite 1.5k.
    expect(session.totalTokens).toEqual({
      input: 27_000,
      output: 1_000,
      reasoning: 0,
      cacheRead: 17_000,
      cacheWrite: 1_500,
      total: 46_500,
    });
    const cacheHitRate =
      session.totalTokens.cacheRead /
      (session.totalTokens.input + session.totalTokens.cacheRead + session.totalTokens.cacheWrite);
    expect(cacheHitRate).toBeCloseTo(17_000 / 45_500, 10);

    // Per-turn context sizes are each turn's own token total.
    expect(session.messages[1]?.contextSize).toBe(15_500);
    expect(session.messages[2]?.contextSize).toBe(14_300);
    expect(session.messages[3]?.contextSize).toBe(16_700);

    // Cost: sonnet rates applied per message, summed on the session.
    expect(session.messages[1]?.estimatedCostUsd).toBeCloseTo(
      estimateCostUsd("claude-sonnet-4-5", session.messages[1]?.tokens),
      12,
    );
    expect(session.estimatedCostUsd).toBeCloseTo(
      session.messages.reduce((sum, m) => sum + (m.estimatedCostUsd ?? 0), 0),
      12,
    );
    expect(session.estimatedCostUsd).toBeCloseTo(0.106725, 10);

    expect(session.filesTouched).toEqual([
      { path: "/demo/project/src/login.ts", reads: 0, edits: 1 },
      { path: "C:/demo/project/src/login.ts", reads: 1, edits: 0 },
    ]);
  });

  it("decodes project folder names as the cwd fallback", () => {
    expect(decodeClaudeProjectDirName("C--Users-LENOVO-Desktop-app")).toBe(
      "C:/Users/LENOVO/Desktop/app",
    );
  });

  it("returns [] for a missing directory instead of throwing", () => {
    const missing = join(tmpdir(), "tokenlens-claude-missing-xyz");
    expect(discoverClaudeDirs({ roots: [missing] })).toEqual([]);
    expect(listClaudeSessions({ roots: [missing] })).toEqual([]);
  });

  describe("empty/unreadable files", () => {
    let dir: string;
    beforeAll(() => {
      dir = mkdtempSync(join(tmpdir(), "tokenlens-claude-empty-"));
      writeFileSync(join(dir, "empty.jsonl"), "");
      writeFileSync(join(dir, "garbage.jsonl"), "not json\n{broken\n");
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    it("survives empty and fully-corrupt files", () => {
      expect(listClaudeSessions({ roots: [dir] })).toEqual([]);
    });
  });
});

describe("claude adapter conformance (expanded)", () => {
  it("adapter scan emits NormalizedUsage with disjoint anthropic buckets", async () => {
    const { claudeAdapter } = await import("./claude.ts");
    const { createDiscoveryContext } = await import("../platform/paths.ts");
    const ctx = createDiscoveryContext({ platform: "linux", homedir: "/nope-claude-conf", env: { CLAUDE_DATA_DIR: join(process.cwd(), "src/__fixtures__/claude/projects") } });
    const det = await claudeAdapter.detect(ctx);
    expect(det.agentId).toBe("claude-code");
    const scan = await claudeAdapter.scan(ctx);
    expect(scan.sessions[0]?.agent).toBe("claude-code");
    for (const u of scan.usageRecords) {
      expect(u.totalTokens).toBe(u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens + u.reasoningTokens);
      expect(u.accounting).toBe("provider-reported");
      expect(u.id).toHaveLength(64);
    }
  });
});
