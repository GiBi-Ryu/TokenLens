import { describe, expect, it } from "vitest";
import { estimateCostUsd, findModelPricing } from "./pricing.ts";

const TOKENS = {
  input: 1_000_000,
  output: 1_000_000,
  reasoning: 0,
  cacheRead: 1_000_000,
  cacheWrite: 0,
  total: 3_000_000,
};

describe("findModelPricing", () => {
  it("prices the requested DeepSeek V4.1 Flash / V4 Pro rates", () => {
    expect(findModelPricing("deepseek-v4.1-flash")).toMatchObject({
      input: 0.15,
      output: 0.6,
      cacheRead: 0.003,
      isFallback: false,
    });
    expect(findModelPricing("DeepSeek-V4-Pro")).toMatchObject({
      input: 0.66,
      output: 1.98,
      cacheRead: 0.022,
    });
  });

  it("prices hy4-flash and subq-savant-1.4", () => {
    expect(findModelPricing("hy4-flash")).toMatchObject({
      input: 0.07,
      output: 0.281,
      cacheRead: 0.007,
    });
    expect(findModelPricing("opencode-go/subq-savant-1.4")).toMatchObject({
      input: 0.1,
      output: 0.4,
      cacheRead: 0.01,
      isFallback: false,
    });
  });

  it("treats explicit -free and :free models as $0 even when the base model is paid", () => {
    for (const model of [
      "subq-savant-1.4-free",
      "deepseek-v4.1-flash-free",
      "gpt-5:free",
      "some-provider/hy4-flash:free",
    ]) {
      const pricing = findModelPricing(model);
      expect(pricing.input).toBe(0);
      expect(pricing.output).toBe(0);
      expect(pricing.cacheRead).toBe(0);
      expect(pricing.cacheWrite).toBe(0);
      expect(pricing.isFallback).toBe(false);
      expect(estimateCostUsd(model, TOKENS)).toBe(0);
    }
  });

  it("matches case-insensitively and strips provider prefixes", () => {
    expect(findModelPricing("Anthropic/Claude-Sonnet-4-5").model).toBe("claude-sonnet-4");
    expect(findModelPricing("openai/gpt-5-codex").model).toBe("gpt-5-codex");
    expect(findModelPricing("google/gemini-2.5-flash").model).toBe("gemini-2.5-flash");
  });

  it("falls back to the generic rate for unknown models", () => {
    const pricing = findModelPricing("totally-unknown-model");
    expect(pricing.isFallback).toBe(true);
    expect(pricing.input).toBeGreaterThan(0);
    expect(estimateCostUsd("totally-unknown-model", TOKENS)).toBeGreaterThan(0);
  });
});

describe("estimateCostUsd", () => {
  it("bills reasoning tokens at the output rate", () => {
    const cost = estimateCostUsd("deepseek-v4.1-flash", {
      input: 0,
      output: 0,
      reasoning: 1_000_000,
      cacheRead: 0,
      cacheWrite: 0,
    });
    expect(cost).toBeCloseTo(0.6, 10);
  });

  it("sums input, output, cache read, and cache write at per-1M rates", () => {
    // claude-sonnet-4: 3*1M in, 15*1M out, 0.3*1M cacheRead, 3.75*1M cacheWrite (per 1M tokens each)
    const cost = estimateCostUsd("claude-sonnet-4", {
      input: 1_000_000,
      output: 1_000_000,
      reasoning: 0,
      cacheRead: 1_000_000,
      cacheWrite: 1_000_000,
    });
    expect(cost).toBeCloseTo(3 + 15 + 0.3 + 3.75, 10);
  });

  it("returns 0 for missing/empty token counts", () => {
    expect(estimateCostUsd("gpt-5", undefined)).toBe(0);
    expect(estimateCostUsd("gpt-5", null)).toBe(0);
    expect(estimateCostUsd("gpt-5", {})).toBe(0);
  });
});
