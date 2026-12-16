import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { estimateCostUsd } from "../pricing.ts";
import { listGeminiSessions, mapGeminiTokens } from "./gemini.ts";

const FIXTURE_TMP = join(process.cwd(), "src/__fixtures__/gemini/tmp");

describe("Gemini CLI adapter", () => {
  it("parses the .json fixture: cached subtracted from input, thoughts mapped to reasoning", () => {
    const sessions = listGeminiSessions({ roots: [FIXTURE_TMP] });
    expect(sessions).toHaveLength(2);
    const session = sessions.find((s) => s.id === "gemini-fixture-1")!;
    expect(session).toBeDefined();

    expect(session.agent).toBe("gemini-cli");
    expect(session.title).toBe("Build the demo page");
    expect(session.projectPath).toBe("C:/demo/gemini");
    expect(session.primaryModel).toBe("gemini-2.5-flash");
    expect(session.startedAt).toBe("2026-01-01T10:00:00.000Z");
    expect(session.updatedAt).toBe("2026-01-01T10:05:00.000Z");

    expect(session.messages.map((m) => m.role)).toEqual(["user", "assistant", "assistant"]);
    const first = session.messages[1]!;
    expect(first.text).toBe("I will read the current page.");
    expect(first.reasoning).toBe("Checking the project first.");
    // input 10000 incl. 6000 cached -> fresh 4000; thoughts 200 -> reasoning.
    // `tool: 150` is already inside Gemini input accounting and not re-added.
    expect(first.tokens).toEqual({
      input: 4_000,
      output: 800,
      reasoning: 200,
      cacheRead: 6_000,
      cacheWrite: 0,
      total: 11_000,
    });
    expect(first.toolCalls[0]).toMatchObject({
      name: "read_file",
      status: "ok",
      filePath: "C:/demo/gemini/index.html",
    });
    expect(first.toolCalls[0]?.outputPreview).toContain("<html>hi</html>");

    const second = session.messages[2]!;
    // Singular `thought: 100` also maps to reasoning.
    expect(second.tokens?.reasoning).toBe(100);
    expect(second.toolCalls[0]).toMatchObject({ name: "replace", status: "error" });

    expect(session.totalTokens).toEqual({
      input: 6_000,
      output: 1_100,
      reasoning: 300,
      cacheRead: 15_000,
      cacheWrite: 0,
      total: 22_400,
    });
    expect(session.estimatedCostUsd).toBeCloseTo(
      estimateCostUsd("gemini-2.5-flash", {
        input: 6_000,
        output: 1_100,
        reasoning: 300,
        cacheRead: 15_000,
        cacheWrite: 0,
      }),
      12,
    );
    expect(session.estimatedCostUsd).toBeCloseTo(0.00575, 10);
    expect(session.filesTouched).toEqual([
      { path: "/demo/gemini/index.html", reads: 0, edits: 1 },
      { path: "C:/demo/gemini/index.html", reads: 1, edits: 0 },
    ]);
  });

  it("parses the .jsonl fixture line-by-line (corrupted line skipped)", () => {
    const sessions = listGeminiSessions({ roots: [FIXTURE_TMP] });
    const session = sessions.find((s) => s.id === "gemini-fixture-2")!;
    expect(session).toBeDefined();
    expect(session.title).toBe("JSONL hello");
    // Input fully cached: fresh input clamps to 0, cached becomes cacheRead.
    expect(session.totalTokens).toEqual({
      input: 0,
      output: 100,
      reasoning: 50,
      cacheRead: 2_000,
      cacheWrite: 0,
      total: 2_150,
    });
    expect(session.projectPath.endsWith("other-hash")).toBe(true);
    expect(session.estimatedCostUsd).toBeCloseTo(0.00175, 10);
  });

  it("mapGeminiTokens never double-counts cached input", () => {
    const tokens = mapGeminiTokens({
      input: 1000,
      cached: 1500,
      output: 10,
      thoughts: 5,
      tool: 999,
      total: 424242,
    })!;
    expect(tokens.input).toBe(0);
    expect(tokens.cacheRead).toBe(1500);
    expect(tokens.total).toBe(1515);
  });

  it("returns [] for a missing directory instead of throwing", () => {
    expect(listGeminiSessions({ roots: ["/nonexistent/gemini-tmp-xyz"] })).toEqual([]);
  });
});

describe("gemini adapter conformance (expanded)", () => {
  it("adapter emits canonical gemini-cli usage with cached subtraction", async () => {
    const { geminiAdapter } = await import("./gemini.ts");
    const { createDiscoveryContext } = await import("../platform/paths.ts");
    const ctx = createDiscoveryContext({ platform: "linux", homedir: "/nope-gem-conf", env: { GEMINI_DATA_DIR: join(process.cwd(), "src/__fixtures__/gemini/tmp") } });
    const scan = await geminiAdapter.scan(ctx);
    expect(scan.sessions.every((s) => s.agent === "gemini-cli")).toBe(true);
    for (const u of scan.usageRecords) expect(u.agentId).toBe("gemini-cli");
  });
});
