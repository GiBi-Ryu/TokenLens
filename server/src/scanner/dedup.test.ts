import { describe, expect, it } from "vitest";
import { canonicalPathKey, pathsEquivalent, stableRecordId, deduplicateUsage, deduplicateSessions } from "./dedup.ts";
import type { AgentSession, NormalizedUsage } from "@tokenlens/shared";

describe("dedup", () => {
  it("stable ids are deterministic and not timestamp-only", () => {
    const a = stableRecordId({ agentId: "claude-code", sessionId: "s", messageId: "m1" });
    const b = stableRecordId({ agentId: "claude-code", sessionId: "s", messageId: "m1" });
    expect(a).toBe(b);
    expect(a).not.toBe(stableRecordId({ agentId: "claude-code", sessionId: "s", messageId: "m2" }));
  });
  it("windows <-> wsl equivalence", () => {
    expect(pathsEquivalent("/mnt/c/Users/T/.codex/sessions/a.jsonl", "C:\\Users\\t\\.codex\\sessions\\a.jsonl")).toBe(true);
    expect(canonicalPathKey("/mnt/c/Users/T/x")).toContain("win:c:");
  });
  it("usage dedup: correction wins, count unchanged", () => {
    const base: NormalizedUsage = { id: "x", agentId: "goose", agentName: "Goose", sessionId: "s", timestamp: "2026-01-01T00:00:00Z", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, totalTokens: 2, accounting: "provider-reported", sourcePath: "/a" };
    const corrected = { ...base, totalTokens: 99 };
    const out = deduplicateUsage([base, corrected]);
    expect(out).toHaveLength(1);
    expect(out[0]?.totalTokens).toBe(99);
  });
  it("session dedup keeps richer snapshot (active vs archived)", () => {
    const mk = (n: number): AgentSession => ({ id: "s", agent: "codex-cli", title: "t", projectPath: "", startedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-02T00:00:00Z", primaryModel: "gpt-5", totalTokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: n }, estimatedCostUsd: 0, filesTouched: [], messages: Array.from({ length: n }, (_, i) => ({ id: `m${i}`, role: "assistant" as const, timestamp: "2026-01-01T00:00:00Z", text: "", toolCalls: [] })) });
    expect(deduplicateSessions([mk(1), mk(3)])).toHaveLength(1);
    expect(deduplicateSessions([mk(1), mk(3)])[0]?.messages).toHaveLength(3);
  });
});
