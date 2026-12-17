import type { AgentSession, NormalizedUsage, TokenUsage } from "./types.ts";

/**
 * Local model pricing table and estimation pipeline.
 *
 * Rates are USD per 1M tokens. This is an estimate only — it never writes
 * back to any source database. Reasoning tokens are billed at the output
 * rate, matching provider practice for reasoning models.
 *
 * Matching is case-insensitive and prefix/substring based on a normalized
 * model id (provider prefix stripped, separators collapsed to `-`), with
 * more specific models matched before generic families. Unknown models fall
 * back to a safe generic rate so live sessions never silently show $0.
 */

export interface ModelPricing {
  /** USD per 1M uncached input tokens. */
  input: number;
  /** USD per 1M output tokens (reasoning tokens included). */
  output: number;
  /** USD per 1M cache-read tokens. */
  cacheRead: number;
  /** USD per 1M cache-write tokens. */
  cacheWrite: number;
}

export type PricingCategory = "closed" | "open-weight" | "local";

export interface PricingRule extends ModelPricing {
  /** Canonical model label this rule prices. */
  model: string;
  /** Pricing tier used by the Settings Pricing filter. */
  category: PricingCategory;
  /** Canonical provider id (anthropic, openai, google, ...). */
  provider: string;
}

/** User-supplied custom rates (persisted by the local settings store). */
export interface PricingOverride {
  inputPerMillion: number;
  outputPerMillion: number;
  cacheReadPerMillion?: number | undefined;
  cacheWritePerMillion?: number | undefined;
}

export const GENERIC_FALLBACK_PRICING: ModelPricing = {
  input: 1.0,
  output: 4.0,
  cacheRead: 0.1,
  cacheWrite: 1.0,
};
export const FALLBACK_PRICING = GENERIC_FALLBACK_PRICING;

/**
 * Ordered pricing rules — specific models first. `cacheWrite` defaults to the
 * input rate where providers do not publish a separate cache-write price
 * (or charge written tokens as ordinary input).
 */
export const MODEL_PRICING: PricingRule[] = [
  // ── Closed-source models ───────────────────────────────────────────────
  // Anthropic
  { model: "claude-fable-5-2", input: 8.0, output: 40.0, cacheRead: 0.2, cacheWrite: 10.0, category: "closed", provider: "anthropic" },
  { model: "claude-opus-5-5", input: 4.0, output: 20.0, cacheRead: 0.2, cacheWrite: 5.0, category: "closed", provider: "anthropic" },
  { model: "claude-sonnet-5-5", input: 2.0, output: 10.0, cacheRead: 0.1, cacheWrite: 2.5, category: "closed", provider: "anthropic" },
  { model: "claude-haiku-5-5", input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, category: "closed", provider: "anthropic" },
  { model: "claude-opus-5", input: 5.0, output: 25.0, cacheRead: 0.5, cacheWrite: 6.25, category: "closed", provider: "anthropic" },
  { model: "claude-opus-4-6", input: 5.0, output: 25.0, cacheRead: 0.5, cacheWrite: 6.25, category: "closed", provider: "anthropic" },
  { model: "claude-opus-4-5", input: 5.0, output: 25.0, cacheRead: 0.5, cacheWrite: 6.25, category: "closed", provider: "anthropic" },
  { model: "claude-sonnet-5", input: 2.0, output: 10.0, cacheRead: 0.2, cacheWrite: 2.5, category: "closed", provider: "anthropic" },
  { model: "claude-sonnet-4-6", input: 3.0, output: 15.0, cacheRead: 0.3, cacheWrite: 3.75, category: "closed", provider: "anthropic" },
  { model: "claude-sonnet-4-5", input: 3.0, output: 15.0, cacheRead: 0.3, cacheWrite: 3.75, category: "closed", provider: "anthropic" },
  { model: "claude-haiku-4-5", input: 1.0, output: 5.0, cacheRead: 0.1, cacheWrite: 1.25, category: "closed", provider: "anthropic" },
  // Anthropic legacy/generic family rows (preserved)
  { model: "claude-opus-4", input: 15.0, output: 75.0, cacheRead: 1.5, cacheWrite: 18.75, category: "closed", provider: "anthropic" },
  { model: "claude-sonnet-4", input: 3.0, output: 15.0, cacheRead: 0.3, cacheWrite: 3.75, category: "closed", provider: "anthropic" },
  { model: "claude-haiku", input: 1.0, output: 5.0, cacheRead: 0.1, cacheWrite: 1.25, category: "closed", provider: "anthropic" },
  // OpenAI
  // GPT-6 family (newest first)
  { model: "gpt-6.3-astra", input: 8.0, output: 40.0, cacheRead: 0.4, cacheWrite: 10.0, category: "closed", provider: "openai" },
  { model: "gpt-6.2-astra", input: 8.0, output: 40.0, cacheRead: 0.4, cacheWrite: 10.0, category: "closed", provider: "openai" },
  { model: "gpt-6-astra", input: 10.0, output: 50.0, cacheRead: 1.0, cacheWrite: 10.0, category: "closed", provider: "openai" },
  { model: "gpt-6.2-sol", input: 2.0, output: 10.0, cacheRead: 0.1, cacheWrite: 2.5, category: "closed", provider: "openai" },
  { model: "gpt-6.1-sol", input: 2.0, output: 10.0, cacheRead: 0.1, cacheWrite: 2.5, category: "closed", provider: "openai" },
  { model: "gpt-6-sol", input: 2.0, output: 10.0, cacheRead: 0.2, cacheWrite: 2.0, category: "closed", provider: "openai" },
  { model: "gpt-6.1-terra", input: 1.0, output: 5.0, cacheRead: 0.05, cacheWrite: 1.25, category: "closed", provider: "openai" },
  { model: "gpt-6-luna", input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, category: "closed", provider: "openai" },
  // GPT-5 family
  { model: "gpt-5.6-sol", input: 5.0, output: 30.0, cacheRead: 0.5, cacheWrite: 5.0, category: "closed", provider: "openai" },
  { model: "gpt-5.6-terra", input: 2.0, output: 12.0, cacheRead: 0.2, cacheWrite: 2.0, category: "closed", provider: "openai" },
  { model: "gpt-5.6-luna", input: 0.2, output: 1.2, cacheRead: 0.02, cacheWrite: 0.2, category: "closed", provider: "openai" },
  { model: "gpt-5.5-pro", input: 5.0, output: 30.0, cacheRead: 0.5, cacheWrite: 5.0, category: "closed", provider: "openai" },
  { model: "gpt-5.4", input: 2.5, output: 15.0, cacheRead: 0.25, cacheWrite: 2.5, category: "closed", provider: "openai" },
  { model: "gpt-5-pro", input: 15.0, output: 120.0, cacheRead: 1.5, cacheWrite: 15.0, category: "closed", provider: "openai" },
  { model: "gpt-5.1", input: 1.25, output: 10.0, cacheRead: 0.125, cacheWrite: 1.25, category: "closed", provider: "openai" },
  { model: "gpt-5-codex", input: 1.25, output: 10.0, cacheRead: 0.125, cacheWrite: 1.25, category: "closed", provider: "openai" },
  { model: "gpt-5", input: 1.25, output: 10.0, cacheRead: 0.125, cacheWrite: 1.25, category: "closed", provider: "openai" },
  { model: "gpt-5-mini", input: 0.25, output: 2.0, cacheRead: 0.025, cacheWrite: 0.25, category: "closed", provider: "openai" },
  { model: "gpt-5-nano", input: 0.05, output: 0.4, cacheRead: 0.005, cacheWrite: 0.05, category: "closed", provider: "openai" },
  { model: "gpt-4.1", input: 2.0, output: 8.0, cacheRead: 0.5, cacheWrite: 2.0, category: "closed", provider: "openai" },
  { model: "gpt-4.1-mini", input: 0.4, output: 1.6, cacheRead: 0.1, cacheWrite: 0.4, category: "closed", provider: "openai" },
  { model: "gpt-4.1-nano", input: 0.1, output: 0.4, cacheRead: 0.025, cacheWrite: 0.1, category: "closed", provider: "openai" },
  { model: "o3", input: 2.0, output: 8.0, cacheRead: 0.5, cacheWrite: 2.0, category: "closed", provider: "openai" },
  { model: "o3-mini", input: 1.1, output: 4.4, cacheRead: 0.275, cacheWrite: 1.1, category: "closed", provider: "openai" },
  { model: "o4-mini", input: 1.1, output: 4.4, cacheRead: 0.275, cacheWrite: 1.1, category: "closed", provider: "openai" },
  // OpenAI legacy rows (preserved)
  { model: "gpt-4o", input: 2.5, output: 10.0, cacheRead: 1.25, cacheWrite: 2.5, category: "closed", provider: "openai" },
  { model: "gpt-4o-mini", input: 0.15, output: 0.6, cacheRead: 0.075, cacheWrite: 0.15, category: "closed", provider: "openai" },
  // Google Gemini
  { model: "gemini-4-carbon", input: 4.0, output: 20.0, cacheRead: 0.2, cacheWrite: 4.0, category: "closed", provider: "google" },
  { model: "gemini-4-neon", input: 3.0, output: 15.0, cacheRead: 0.15, cacheWrite: 3.0, category: "closed", provider: "google" },
  { model: "gemini-4-hydrogen", input: 1.5, output: 7.5, cacheRead: 0.15, cacheWrite: 1.5, category: "closed", provider: "google" },
  { model: "gemini-3.8-flash", input: 0.75, output: 3.75, cacheRead: 0.075, cacheWrite: 0.75, category: "closed", provider: "google" },
  { model: "gemini-3.5-flash-lite", input: 0.3, output: 2.5, cacheRead: 0.03, cacheWrite: 0.3, category: "closed", provider: "google" },
  { model: "gemini-3.1-pro-preview", input: 2.0, output: 12.0, cacheRead: 0.2, cacheWrite: 2.0, category: "closed", provider: "google" },
  { model: "gemini-3-flash-preview", input: 0.5, output: 3.0, cacheRead: 0.05, cacheWrite: 0.5, category: "closed", provider: "google" },
  { model: "gemini-2.5-pro", input: 1.25, output: 10.0, cacheRead: 0.125, cacheWrite: 1.25, category: "closed", provider: "google" },
  { model: "gemini-2.5-flash", input: 0.3, output: 2.5, cacheRead: 0.03, cacheWrite: 0.3, category: "closed", provider: "google" },
  { model: "gemini-2.5-flash-lite", input: 0.1, output: 0.4, cacheRead: 0.01, cacheWrite: 0.1, category: "closed", provider: "google" },
  // xAI Grok
  { model: "grok-4.7", input: 2.0, output: 6.0, cacheRead: 0.5, cacheWrite: 2.0, category: "closed", provider: "xai" },
  { model: "grok-4.6", input: 2.0, output: 6.0, cacheRead: 0.5, cacheWrite: 2.0, category: "closed", provider: "xai" },
  { model: "grok-4.3", input: 1.25, output: 2.5, cacheRead: 0.2, cacheWrite: 1.25, category: "closed", provider: "xai" },
  { model: "grok-build-0.1", input: 1.0, output: 2.0, cacheRead: 0.2, cacheWrite: 1.0, category: "closed", provider: "xai" },
  { model: "grok-code-fast-1", input: 0.2, output: 1.5, cacheRead: 0.02, cacheWrite: 0.2, category: "closed", provider: "xai" },
  { model: "grok-4.1-fast", input: 0.2, output: 0.5, cacheRead: 0.02, cacheWrite: 0.2, category: "closed", provider: "xai" },
  { model: "grok", input: 2.0, output: 10.0, cacheRead: 0.2, cacheWrite: 2.0, category: "closed", provider: "xai" },
  // Alibaba Qwen (proprietary API)
  { model: "qwen4-max", input: 1.5, output: 4.5, cacheRead: 0.071, cacheWrite: 1.5, category: "closed", provider: "alibaba" },
  { model: "qwen3.8-max", input: 1.65, output: 4.95, cacheRead: 0.165, cacheWrite: 1.65, category: "closed", provider: "alibaba" },
  { model: "qwen3.8-flash", input: 0.15, output: 0.47, cacheRead: 0.015, cacheWrite: 0.15, category: "closed", provider: "alibaba" },
  { model: "qwen3.7-plus", input: 0.4, output: 1.6, cacheRead: 0.04, cacheWrite: 0.4, category: "closed", provider: "alibaba" },
  { model: "qwen3-max", input: 1.2, output: 6.0, cacheRead: 0.12, cacheWrite: 1.2, category: "closed", provider: "alibaba" },
  // Amazon Bedrock / Nova (preserved)
  { model: "nova-pro", input: 0.8, output: 3.2, cacheRead: 0.08, cacheWrite: 0.8, category: "closed", provider: "amazon" },
  { model: "nova-lite", input: 0.06, output: 0.24, cacheRead: 0.015, cacheWrite: 0.06, category: "closed", provider: "amazon" },
  { model: "nova-micro", input: 0.035, output: 0.14, cacheRead: 0.009, cacheWrite: 0.035, category: "closed", provider: "amazon" },
  { model: "amazon-nova", input: 0.8, output: 3.2, cacheRead: 0.08, cacheWrite: 0.8, category: "closed", provider: "amazon" },
  // SubQ (preserved paid row)
  { model: "subq-savant-1.4", input: 0.1, output: 0.4, cacheRead: 0.01, cacheWrite: 0.1, category: "closed", provider: "subq" },

  // ── Open-weight models ────────────────────────────────────────────────
  // DeepSeek
  { model: "deepseek-v4.1-flash", input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0.15, category: "open-weight", provider: "deepseek" },
  { model: "deepseek-v4-pro", input: 0.66, output: 1.98, cacheRead: 0.022, cacheWrite: 0.66, category: "open-weight", provider: "deepseek" },
  { model: "deepseek-v3.2", input: 0.28, output: 0.56, cacheRead: 0.028, cacheWrite: 0.28, category: "open-weight", provider: "deepseek" },
  { model: "deepseek-r1", input: 0.28, output: 0.56, cacheRead: 0.028, cacheWrite: 0.28, category: "open-weight", provider: "deepseek" },
  { model: "deepseek-v3", input: 0.27, output: 1.1, cacheRead: 0.07, cacheWrite: 0.27, category: "open-weight", provider: "deepseek" },
  // Zhipu / Z.ai GLM
  { model: "glm-5.3", input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 1.4, category: "open-weight", provider: "zhipu" },
  { model: "glm-5.2", input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 1.4, category: "open-weight", provider: "zhipu" },
  { model: "glm-5", input: 1.0, output: 3.2, cacheRead: 0.2, cacheWrite: 1.0, category: "open-weight", provider: "zhipu" },
  { model: "glm-5.3-flashx", input: 0.37, output: 1.25, cacheRead: 0.075, cacheWrite: 0.37, category: "open-weight", provider: "zhipu" },
  { model: "glm-5.3-flash", input: 0.15, output: 0.5, cacheRead: 0.03, cacheWrite: 0.15, category: "open-weight", provider: "zhipu" },
  { model: "glm-4.7", input: 0.6, output: 2.2, cacheRead: 0.11, cacheWrite: 0.6, category: "open-weight", provider: "zhipu" },
  { model: "glm-4.7-flashx", input: 0.07, output: 0.4, cacheRead: 0.01, cacheWrite: 0.07, category: "open-weight", provider: "zhipu" },
  // Moonshot / Kimi
  { model: "kimi-k3", input: 3.0, output: 15.0, cacheRead: 0.3, cacheWrite: 3.0, category: "open-weight", provider: "moonshot" },
  { model: "kimi-k3.1-pro", input: 2.0, output: 10.0, cacheRead: 0.2, cacheWrite: 2.0, category: "open-weight", provider: "moonshot" },
  { model: "kimi-k2.7-code", input: 0.95, output: 4.0, cacheRead: 0.19, cacheWrite: 0.95, category: "open-weight", provider: "moonshot" },
  { model: "kimi-k2.6", input: 0.95, output: 4.0, cacheRead: 0.16, cacheWrite: 0.95, category: "open-weight", provider: "moonshot" },
  { model: "kimi-k2.5", input: 0.6, output: 3.0, cacheRead: 0.1, cacheWrite: 0.6, category: "open-weight", provider: "moonshot" },
  { model: "kimi-k2", input: 0.6, output: 2.5, cacheRead: 0.15, cacheWrite: 0.6, category: "open-weight", provider: "moonshot" },
  { model: "moonshot", input: 0.6, output: 2.5, cacheRead: 0.15, cacheWrite: 0.6, category: "open-weight", provider: "moonshot" },
  // Alibaba Qwen (open-weight)
  { model: "qwen4-35b-a3b", input: 0.06, output: 0.36, cacheRead: 0.003, cacheWrite: 0.06, category: "open-weight", provider: "alibaba" },
  { model: "qwen3-coder-480b-a35b", input: 0.3, output: 1.0, cacheRead: 0.1, cacheWrite: 0.3, category: "open-weight", provider: "alibaba" },
  { model: "qwen3.5-35b-a3b", input: 0.14, output: 1.0, cacheRead: 0.05, cacheWrite: 0.14, category: "open-weight", provider: "alibaba" },
  { model: "qwen3.5-27b", input: 0.26, output: 2.6, cacheRead: 0.026, cacheWrite: 0.26, category: "open-weight", provider: "alibaba" },
  { model: "qwen3.5-9b", input: 0.1, output: 0.15, cacheRead: 0.01, cacheWrite: 0.1, category: "open-weight", provider: "alibaba" },
  { model: "qwen3", input: 0.3, output: 1.2, cacheRead: 0.03, cacheWrite: 0.3, category: "open-weight", provider: "alibaba" },
  { model: "qwen2.5-coder", input: 0.28, output: 1.4, cacheRead: 0.03, cacheWrite: 0.28, category: "open-weight", provider: "alibaba" },
  // MiniMax
  { model: "minimax-m2", input: 0.3, output: 1.2, cacheRead: 0.03, cacheWrite: 0.3, category: "open-weight", provider: "minimax" },
  // Meta Llama / Muse family (paid rows; free variants -> $0)
  { model: "llama-4-maverick", input: 0.35, output: 1.0, cacheRead: 0.035, cacheWrite: 0.35, category: "open-weight", provider: "meta" },
  { model: "llama-4-scout", input: 0.1, output: 0.3, cacheRead: 0.01, cacheWrite: 0.1, category: "open-weight", provider: "meta" },
  { model: "llama", input: 0.2, output: 0.2, cacheRead: 0.02, cacheWrite: 0.2, category: "open-weight", provider: "meta" },
  { model: "muse-ember-1.1", input: 0.07, output: 0.35, cacheRead: 0.002, cacheWrite: 0.07, category: "open-weight", provider: "meta" },
  { model: "muse-spark", input: 0.5, output: 2.0, cacheRead: 0.05, cacheWrite: 0.5, category: "open-weight", provider: "meta" },
  // Mistral
  { model: "mistral-large-4", input: 0.5, output: 1.5, cacheRead: 0.05, cacheWrite: 0.5, category: "open-weight", provider: "mistral" },
  { model: "mistral-large", input: 2.0, output: 6.0, cacheRead: 0.2, cacheWrite: 2.0, category: "open-weight", provider: "mistral" },
  { model: "codestral", input: 0.3, output: 0.9, cacheRead: 0.03, cacheWrite: 0.3, category: "open-weight", provider: "mistral" },
  { model: "mistral", input: 0.2, output: 0.6, cacheRead: 0.02, cacheWrite: 0.2, category: "open-weight", provider: "mistral" },
  // HY (preserved)
  { model: "hy4-flash", input: 0.07, output: 0.281, cacheRead: 0.007, cacheWrite: 0.07, category: "open-weight", provider: "hy" },

  // ── Local / Free models ───────────────────────────────────────────────
  { model: "subq-savant-1.4-free", input: 0, output: 0, cacheRead: 0, cacheWrite: 0, category: "local", provider: "local" },
  { model: "muse-ember-1.1-free", input: 0, output: 0, cacheRead: 0, cacheWrite: 0, category: "local", provider: "local" },
  { model: "qwen2.5-coder:7b", input: 0, output: 0, cacheRead: 0, cacheWrite: 0, category: "local", provider: "local" },
  { model: "ollama-local", input: 0, output: 0, cacheRead: 0, cacheWrite: 0, category: "local", provider: "local" },
];
export const MODEL_PRICING_TABLE = MODEL_PRICING;

function pricingRule(model: string): PricingRule {
  const rule = MODEL_PRICING.find((entry) => entry.model === model);
  if (!rule) throw new Error(`Missing pricing rule for ${model}`);
  return rule;
}

/** Normalize a raw model id: lower-case, provider prefix removed, separators collapsed. */
export function normalizeModelId(model: string | null | undefined): string {
  if (!model) return "";
  const lastSegment = model.trim().toLowerCase().split("/").pop() ?? "";
  return lastSegment.replace(/[\s_]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
}

function hasToken(normalized: string, token: string): boolean {
  return normalized.split("-").includes(token);
}

/**
 * Explicit free tiers (`…-free`, `…:free`) are always $0, even when their
 * base model has a paid row — free-tier tokens must not inflate the
 * estimated API value.
 */
export function isFreeModel(normalized: string): boolean {
  return normalized.endsWith("-free") || normalized.endsWith(":free");
}

export const FREE_MODEL_PRICING: ModelPricing = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
};

/** Ordered match predicates over the normalized id; first hit wins. */
const MATCHERS: Array<{ rule: PricingRule; test: (n: string) => boolean }> = [
  // Local / free tier (explicit `-free` / `:free` short-circuits in findBaseModelPricing)
  { rule: pricingRule("qwen2.5-coder:7b"), test: (n) => n === "qwen2.5-coder:7b" },
  {
    rule: pricingRule("ollama-local"),
    test: (n) =>
      n === "ollama-local" ||
      n.startsWith("ollama-") ||
      n.endsWith(":latest") ||
      /:\d+(?:\.\d+)?[bm]$/.test(n),
  },

  // DeepSeek V4.1 Flash (also `deepseek-flash` and dated 1214 aliases)
  {
    rule: pricingRule("deepseek-v4.1-flash"),
    test: (n) =>
      n.includes("deepseek") &&
      n.includes("flash") &&
      (n.includes("v4.1") || n.includes("v4") || n.startsWith("deepseek-flash")),
  },
  // DeepSeek V4 Pro
  { rule: pricingRule("deepseek-v4-pro"), test: (n) => n.includes("deepseek") && n.includes("v4") && n.includes("pro") },
  // DeepSeek V3.2 and its legacy aliases (chat / reasoner / r1)
  {
    rule: pricingRule("deepseek-v3.2"),
    test: (n) =>
      n.includes("deepseek") &&
      (n.includes("v3.2") || n.includes("chat") || n.includes("reasoner") || n.includes("r1")),
  },
  // DeepSeek V3
  { rule: pricingRule("deepseek-v3"), test: (n) => n.includes("deepseek") && n.includes("v3") },
  // Any other DeepSeek model prices at the V3 row.
  { rule: pricingRule("deepseek-v3"), test: (n) => n.includes("deepseek") },

  // HY4 Flash (before the generic fallback; disjoint from the rules above)
  { rule: pricingRule("hy4-flash"), test: (n) => n.includes("hy4-flash") || hasToken(n, "hy4") },
  // SubQ Savant 1.4 (paid base model; explicit `-free` variants are handled above)
  { rule: pricingRule("subq-savant-1.4"), test: (n) => n.includes("subq-savant") || n.includes("savant") },
  // Muse Ember / Spark families
  { rule: pricingRule("muse-ember-1.1"), test: (n) => n.includes("muse") && n.includes("ember") },
  { rule: pricingRule("muse-spark"), test: (n) => n.includes("muse") && n.includes("spark") },

  // Anthropic Claude (specific versions before broad family rows)
  { rule: pricingRule("claude-fable-5-2"), test: (n) => n.includes("claude") && n.includes("fable") },
  {
    rule: pricingRule("claude-opus-5-5"),
    test: (n) => n.includes("claude") && n.includes("opus") && (n.includes("5-5") || n.includes("5.5")),
  },
  {
    rule: pricingRule("claude-opus-4-6"),
    test: (n) => n.includes("claude") && n.includes("opus") && (n.includes("4-6") || n.includes("4.6")),
  },
  {
    rule: pricingRule("claude-opus-4-5"),
    test: (n) => n.includes("claude") && n.includes("opus") && (n.includes("4-5") || n.includes("4.5")),
  },
  {
    rule: pricingRule("claude-opus-5"),
    test: (n) => n.includes("claude") && n.includes("opus") && n.includes("opus-5"),
  },
  { rule: pricingRule("claude-opus-4"), test: (n) => n.includes("claude") && n.includes("opus") },
  {
    rule: pricingRule("claude-sonnet-5-5"),
    test: (n) => n.includes("claude") && n.includes("sonnet") && (n.includes("5-5") || n.includes("5.5")),
  },
  {
    rule: pricingRule("claude-sonnet-4-6"),
    test: (n) => n.includes("claude") && n.includes("sonnet") && (n.includes("4-6") || n.includes("4.6")),
  },
  {
    rule: pricingRule("claude-sonnet-5"),
    test: (n) => n.includes("claude") && n.includes("sonnet") && n.includes("sonnet-5"),
  },
  // Existing behaviour: Claude Sonnet 4.5 (and older 4.x sonnets) resolve to `claude-sonnet-4`.
  { rule: pricingRule("claude-sonnet-4"), test: (n) => n.includes("claude") && n.includes("sonnet") },
  {
    rule: pricingRule("claude-haiku-5-5"),
    test: (n) => n.includes("claude") && n.includes("haiku") && (n.includes("5-5") || n.includes("5.5")),
  },
  {
    rule: pricingRule("claude-haiku-4-5"),
    test: (n) => n.includes("claude") && n.includes("haiku") && (n.includes("4-5") || n.includes("4.5")),
  },
  { rule: pricingRule("claude-haiku"), test: (n) => n.includes("claude") && n.includes("haiku") },

  // OpenAI GPT-6 family (specific versions before generic GPT-6)
  {
    rule: pricingRule("gpt-6.3-astra"),
    test: (n) => (n.includes("gpt-6.3") || n.includes("gpt-6-3")) && hasToken(n, "astra"),
  },
  {
    rule: pricingRule("gpt-6.2-astra"),
    test: (n) => (n.includes("gpt-6.2") || n.includes("gpt-6-2")) && hasToken(n, "astra"),
  },
  { rule: pricingRule("gpt-6-astra"), test: (n) => n.includes("gpt-6") && hasToken(n, "astra") },
  {
    rule: pricingRule("gpt-6.2-sol"),
    test: (n) => (n.includes("gpt-6.2") || n.includes("gpt-6-2")) && hasToken(n, "sol"),
  },
  {
    rule: pricingRule("gpt-6.1-sol"),
    test: (n) => (n.includes("gpt-6.1") || n.includes("gpt-6-1")) && hasToken(n, "sol"),
  },
  { rule: pricingRule("gpt-6-sol"), test: (n) => n.includes("gpt-6") && hasToken(n, "sol") },
  {
    rule: pricingRule("gpt-6.1-terra"),
    test: (n) => (n.includes("gpt-6.1") || n.includes("gpt-6-1")) && hasToken(n, "terra"),
  },
  { rule: pricingRule("gpt-6-luna"), test: (n) => n.includes("gpt-6") && hasToken(n, "luna") },
  // Any other GPT-6 variant prices at the base Sol row.
  { rule: pricingRule("gpt-6-sol"), test: (n) => n.includes("gpt-6") },

  // OpenAI GPT-5 family (specific variants before generic GPT-5)
  { rule: pricingRule("gpt-5.6-sol"), test: (n) => n.includes("gpt-5.6") && n.includes("sol") },
  { rule: pricingRule("gpt-5.6-terra"), test: (n) => n.includes("gpt-5.6") && n.includes("terra") },
  { rule: pricingRule("gpt-5.6-luna"), test: (n) => n.includes("gpt-5.6") && n.includes("luna") },
  { rule: pricingRule("gpt-5.5-pro"), test: (n) => n.includes("gpt-5.5") && n.includes("pro") },
  { rule: pricingRule("gpt-5.4"), test: (n) => n.includes("gpt-5.4") },
  { rule: pricingRule("gpt-5-pro"), test: (n) => n.includes("gpt-5") && n.includes("pro") },
  // GPT-5 Codex must win over GPT-5 (also covers gpt-5.x-codex variants)
  { rule: pricingRule("gpt-5-codex"), test: (n) => n.includes("gpt-5") && n.includes("codex") },
  { rule: pricingRule("gpt-5.1"), test: (n) => n.includes("gpt-5.1") },
  { rule: pricingRule("gpt-5-mini"), test: (n) => n.includes("gpt-5") && n.includes("mini") },
  { rule: pricingRule("gpt-5-nano"), test: (n) => n.includes("gpt-5") && n.includes("nano") },
  { rule: pricingRule("gpt-5"), test: (n) => n.includes("gpt-5") },
  // GPT-4.1
  { rule: pricingRule("gpt-4.1-mini"), test: (n) => n.includes("gpt-4.1") && n.includes("mini") },
  { rule: pricingRule("gpt-4.1-nano"), test: (n) => n.includes("gpt-4.1") && n.includes("nano") },
  { rule: pricingRule("gpt-4.1"), test: (n) => n.includes("gpt-4.1") },
  // o-series (mini variants before base; o3 as a whole token to avoid false matches)
  { rule: pricingRule("o3-mini"), test: (n) => hasToken(n, "o3") && hasToken(n, "mini") },
  { rule: pricingRule("o3"), test: (n) => hasToken(n, "o3") },
  { rule: pricingRule("o4-mini"), test: (n) => hasToken(n, "o4") || n.includes("o4-mini") },
  // OpenAI generic legacy
  { rule: pricingRule("gpt-4o-mini"), test: (n) => n.includes("gpt-4o") && n.includes("mini") },
  { rule: pricingRule("gpt-4o"), test: (n) => n.includes("gpt-4o") },

  // Google Gemini (specific versions before broad flash / pro fallbacks)
  { rule: pricingRule("gemini-4-carbon"), test: (n) => n.includes("gemini-4") && n.includes("carbon") },
  { rule: pricingRule("gemini-4-neon"), test: (n) => n.includes("gemini-4") && n.includes("neon") },
  { rule: pricingRule("gemini-4-hydrogen"), test: (n) => n.includes("gemini-4") && n.includes("hydrogen") },
  { rule: pricingRule("gemini-3.8-flash"), test: (n) => n.includes("gemini-3.8") && n.includes("flash") },
  {
    rule: pricingRule("gemini-3.5-flash-lite"),
    test: (n) => n.includes("gemini-3.5") && n.includes("flash") && n.includes("lite"),
  },
  { rule: pricingRule("gemini-3.1-pro-preview"), test: (n) => n.includes("gemini-3.1") && n.includes("pro") },
  { rule: pricingRule("gemini-3-flash-preview"), test: (n) => n.includes("gemini-3") && n.includes("flash") },
  {
    rule: pricingRule("gemini-2.5-flash-lite"),
    test: (n) => n.includes("gemini") && n.includes("2.5") && n.includes("flash") && n.includes("lite"),
  },
  { rule: pricingRule("gemini-2.5-pro"), test: (n) => n.includes("gemini") && n.includes("2.5") && n.includes("pro") },
  {
    rule: pricingRule("gemini-2.5-flash"),
    test: (n) => n.includes("gemini") && n.includes("2.5") && n.includes("flash"),
  },
  { rule: pricingRule("gemini-2.5-flash"), test: (n) => n.includes("gemini") && n.includes("flash") },
  { rule: pricingRule("gemini-2.5-pro"), test: (n) => n.includes("gemini") && n.includes("pro") },

  // xAI Grok
  { rule: pricingRule("grok-4.7"), test: (n) => n.includes("grok") && n.includes("4.7") },
  { rule: pricingRule("grok-4.6"), test: (n) => n.includes("grok") && n.includes("4.6") },
  { rule: pricingRule("grok-4.3"), test: (n) => n.includes("grok") && n.includes("4.3") },
  { rule: pricingRule("grok-build-0.1"), test: (n) => n.includes("grok") && n.includes("build") },
  { rule: pricingRule("grok-code-fast-1"), test: (n) => n.includes("grok") && n.includes("code") },
  { rule: pricingRule("grok-4.1-fast"), test: (n) => n.includes("grok") && n.includes("4.1") && n.includes("fast") },
  { rule: pricingRule("grok"), test: (n) => n.includes("grok") },

  // Alibaba Qwen (closed API models first, then open-weight sizes, then generic fallbacks)
  { rule: pricingRule("qwen4-max"), test: (n) => n.includes("qwen4") && n.includes("max") },
  { rule: pricingRule("qwen3.8-max"), test: (n) => n.includes("qwen3.8") && n.includes("max") },
  { rule: pricingRule("qwen3.8-flash"), test: (n) => n.includes("qwen3.8") && n.includes("flash") },
  { rule: pricingRule("qwen3.7-plus"), test: (n) => n.includes("qwen3.7") && n.includes("plus") },
  { rule: pricingRule("qwen4-35b-a3b"), test: (n) => n.includes("qwen4") && n.includes("35b") },
  {
    rule: pricingRule("qwen3-coder-480b-a35b"),
    test: (n) => n.includes("qwen") && n.includes("coder") && n.includes("480b"),
  },
  { rule: pricingRule("qwen3.5-35b-a3b"), test: (n) => n.includes("qwen3.5") && n.includes("35b") },
  { rule: pricingRule("qwen3.5-27b"), test: (n) => n.includes("qwen3.5") && n.includes("27b") },
  { rule: pricingRule("qwen3.5-9b"), test: (n) => n.includes("qwen3.5") && n.includes("9b") },
  { rule: pricingRule("qwen3-max"), test: (n) => n.includes("qwen") && n.includes("max") },
  { rule: pricingRule("qwen2.5-coder"), test: (n) => n.includes("qwen") && n.includes("coder") },
  { rule: pricingRule("qwen3"), test: (n) => n.includes("qwen") },

  // Zhipu / Z.ai GLM (specific flash variants before base rows)
  { rule: pricingRule("glm-5.3-flashx"), test: (n) => n.includes("glm-5.3") && n.includes("flashx") },
  { rule: pricingRule("glm-5.3-flash"), test: (n) => n.includes("glm-5.3") && n.includes("flash") },
  { rule: pricingRule("glm-5.3"), test: (n) => n.includes("glm-5.3") },
  { rule: pricingRule("glm-5.2"), test: (n) => n.includes("glm-5.2") },
  { rule: pricingRule("glm-5"), test: (n) => n.includes("glm-5") },
  { rule: pricingRule("glm-4.7-flashx"), test: (n) => n.includes("glm-4.7") && n.includes("flashx") },
  { rule: pricingRule("glm-4.7"), test: (n) => n.includes("glm-4.7") },
  { rule: pricingRule("glm-5"), test: (n) => n.includes("glm") },

  // Moonshot Kimi
  {
    rule: pricingRule("kimi-k3.1-pro"),
    test: (n) => n.includes("kimi") && (n.includes("k3.1") || n.includes("k3-1")),
  },
  { rule: pricingRule("kimi-k3"), test: (n) => n.includes("kimi") && n.includes("k3") },
  {
    rule: pricingRule("kimi-k2.7-code"),
    test: (n) => n.includes("kimi") && (n.includes("k2.7") || n.includes("k2-7")),
  },
  {
    rule: pricingRule("kimi-k2.6"),
    test: (n) => n.includes("kimi") && (n.includes("k2.6") || n.includes("k2-6")),
  },
  {
    rule: pricingRule("kimi-k2.5"),
    test: (n) => n.includes("kimi") && (n.includes("k2.5") || n.includes("k2-5")),
  },
  { rule: pricingRule("kimi-k2"), test: (n) => n.includes("kimi") },
  { rule: pricingRule("moonshot"), test: (n) => n.includes("moonshot") },

  // MiniMax
  { rule: pricingRule("minimax-m2"), test: (n) => n.includes("minimax") },

  // Meta Llama
  { rule: pricingRule("llama-4-maverick"), test: (n) => n.includes("llama") && n.includes("maverick") },
  { rule: pricingRule("llama-4-scout"), test: (n) => n.includes("llama") && n.includes("scout") },
  { rule: pricingRule("llama"), test: (n) => n.includes("llama") },

  // Mistral
  {
    rule: pricingRule("mistral-large-4"),
    test: (n) =>
      n.includes("mistral") &&
      n.includes("large") &&
      (n.includes("mistral-large-4") || hasToken(n, "4")),
  },
  { rule: pricingRule("mistral-large"), test: (n) => n.includes("mistral") && n.includes("large") },
  { rule: pricingRule("codestral"), test: (n) => n.includes("codestral") },
  { rule: pricingRule("mistral"), test: (n) => n.includes("mistral") || n.includes("devstral") || n.includes("magistral") },

  // Amazon Bedrock / Nova
  { rule: pricingRule("nova-pro"), test: (n) => n.includes("nova") && n.includes("pro") },
  { rule: pricingRule("nova-lite"), test: (n) => n.includes("nova") && n.includes("lite") },
  { rule: pricingRule("nova-micro"), test: (n) => n.includes("nova") && n.includes("micro") },
  { rule: pricingRule("amazon-nova"), test: (n) => n.includes("nova") },
];

const PROVIDER_PATTERNS: Array<{ provider: string; test: (n: string, raw: string) => boolean }> = [
  { provider: "anthropic", test: (n) => n.includes("claude") },
  { provider: "openai", test: (n) => n.includes("gpt") || n.startsWith("o3") || n.startsWith("o4") || n.includes("codex") },
  { provider: "google", test: (n) => n.includes("gemini") },
  { provider: "deepseek", test: (n) => n.includes("deepseek") },
  { provider: "alibaba", test: (n) => n.includes("qwen") },
  { provider: "zhipu", test: (n) => n.includes("glm") || n.includes("zhipu") },
  { provider: "moonshot", test: (n) => n.includes("kimi") || n.includes("moonshot") },
  { provider: "minimax", test: (n) => n.includes("minimax") },
  { provider: "meta", test: (n) => n.includes("llama") || (n.includes("muse") && !n.includes("claude")) },
  { provider: "mistral", test: (n) => n.includes("mistral") || n.includes("codestral") || n.includes("devstral") },
  { provider: "xai", test: (n) => n.includes("grok") },
  { provider: "amazon", test: (n) => n.includes("nova") || n.includes("titan") || n.includes("amazon") },
  { provider: "hy", test: (n) => n.includes("hy4") },
  { provider: "subq", test: (n) => n.includes("subq") || n.includes("savant") },
  {
    provider: "local",
    test: (n) => n.includes("ollama") || n.endsWith(":latest") || /:\d+(?:\.\d+)?[bm]$/.test(n),
  },
];

/** Infer canonical provider id from model id, honoring an explicit provider. */
export function inferProvider(
  model: string | null | undefined,
  explicitProvider?: string | null,
): string | undefined {
  const explicit = (explicitProvider ?? "").trim().toLowerCase();
  if (explicit) {
    if (explicit.includes("anthropic") || explicit === "claude") return "anthropic";
    if (explicit.includes("openai")) return "openai";
    if (explicit.includes("google") || explicit === "gemini") return "google";
    if (explicit.includes("deepseek")) return "deepseek";
    if (explicit.includes("qwen") || explicit.includes("alibaba")) return "alibaba";
    if (explicit.includes("zhipu") || explicit.includes("z-ai") || explicit === "zai") return "zhipu";
    if (explicit.includes("kimi") || explicit.includes("moonshot")) return "moonshot";
    if (explicit.includes("minimax")) return "minimax";
    if (explicit.includes("meta") || explicit.includes("muse")) return "meta";
    if (explicit.includes("mistral")) return "mistral";
    if (explicit.includes("xai") || explicit.includes("grok")) return "xai";
    if (explicit.includes("amazon") || explicit.includes("bedrock") || explicit.includes("nova")) return "amazon";
    if (explicit.includes("ollama") || explicit.includes("local")) return "local";
    if (explicit === "hy") return "hy";
    if (explicit.includes("subq")) return "subq";
    return explicit;
  }
  const raw = (model ?? "").trim();
  if (!raw) return undefined;
  const prefix = raw.split("/")[0]?.toLowerCase() ?? "";
  const byPrefix =
    prefix === "anthropic" ? "anthropic"
    : prefix === "openai" ? "openai"
    : prefix === "google" ? "google"
    : prefix === "deepseek" ? "deepseek"
    : prefix === "zhipu" || prefix === "z-ai" || prefix === "zai" ? "zhipu"
    : prefix === "moonshot" ? "moonshot"
    : prefix === "minimax" ? "minimax"
    : prefix === "meta" ? "meta"
    : prefix === "mistral" ? "mistral"
    : prefix === "xai" ? "xai"
    : prefix === "amazon" ? "amazon"
    : prefix === "ollama" || prefix === "local" ? "local"
    : prefix === "subq" ? "subq"
    : undefined;
  if (byPrefix) return byPrefix;
  const normalized = normalizeModelId(raw);
  for (const p of PROVIDER_PATTERNS) if (p.test(normalized, raw)) return p.provider;
  return undefined;
}

export interface ResolvedPricing extends ModelPricing {
  model: string;
  isFallback: boolean;
}

function findBaseModelPricing(model: string | null | undefined): ResolvedPricing {
  const normalized = normalizeModelId(model);
  if (normalized) {
    if (isFreeModel(normalized)) {
      return { model: "free", ...FREE_MODEL_PRICING, isFallback: false };
    }
    for (const matcher of MATCHERS) {
      if (matcher.test(normalized)) {
        return { ...matcher.rule, isFallback: false };
      }
    }
  }
  return { model: "generic-fallback", ...GENERIC_FALLBACK_PRICING, isFallback: true };
}

export type EstimableTokens = Partial<TokenUsage>;

function count(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

/** Estimate USD cost for token counts at resolved per-1M rates. */
export function estimateCostWithRates(
  tokens: EstimableTokens | null | undefined,
  rates: ModelPricing,
): number {
  if (!tokens) return 0;
  const perMillion = 1_000_000;
  return (
    (count(tokens.input) * rates.input +
      (count(tokens.output) + count(tokens.reasoning)) * rates.output +
      count(tokens.cacheRead) * rates.cacheRead +
      count(tokens.cacheWrite) * rates.cacheWrite) /
    perMillion
  );
}

function overrideRates(base: ResolvedPricing, override: PricingOverride): ResolvedPricing {
  return {
    model: base.model,
    input: override.inputPerMillion,
    output: override.outputPerMillion,
    cacheRead: override.cacheReadPerMillion ?? base.cacheRead,
    cacheWrite: override.cacheWritePerMillion ?? base.cacheWrite,
    isFallback: base.isFallback,
  };
}

export interface PricingResolver {
  readonly hasOverrides: boolean;
  hasOverride(model: string | null | undefined): boolean;
  find(model: string | null | undefined): ResolvedPricing;
  estimate(model: string | null | undefined, tokens: EstimableTokens | null | undefined): number;
}

/**
 * Build a resolver for an override map once. Override keys may be canonical
 * rule names (e.g. `claude-sonnet-4`) or exact normalized model ids.
 */
export function createPricingResolver(
  overrides?: Record<string, PricingOverride> | null,
): PricingResolver {
  const map = new Map<string, PricingOverride>();
  if (overrides) {
    for (const [key, value] of Object.entries(overrides)) {
      const normalizedKey = normalizeModelId(key);
      if (normalizedKey && value) map.set(normalizedKey, value);
    }
  }

  const hasOverride = (model: string | null | undefined): boolean => {
    if (map.size === 0 || !model) return false;
    const normalized = normalizeModelId(model);
    if (!normalized || isFreeModel(normalized)) return false;
    if (map.has(normalized)) return true;
    const base = findBaseModelPricing(model);
    if (base.model === "free" || base.model === "generic-fallback") return false;
    return map.has(normalizeModelId(base.model));
  };

  const find = (model: string | null | undefined): ResolvedPricing => {
    const base = findBaseModelPricing(model);
    if (map.size === 0 || base.model === "free") return base;
    const normalized = normalizeModelId(model);
    const exact = normalized ? map.get(normalized) : undefined;
    if (exact) return overrideRates(base, exact);
    if (base.model !== "generic-fallback") {
      const baseOverride = map.get(normalizeModelId(base.model));
      if (baseOverride) return overrideRates(base, baseOverride);
    }
    return base;
  };

  const estimate = (
    model: string | null | undefined,
    tokens: EstimableTokens | null | undefined,
  ): number => estimateCostWithRates(tokens, find(model));

  return { hasOverrides: map.size > 0, hasOverride, find, estimate };
}

/**
 * Resolve built-in pricing (or override-aware pricing when an override map
 * is supplied) for a model id.
 */
export function findModelPricing(
  model: string | null | undefined,
  overrides?: Record<string, PricingOverride> | null,
): ResolvedPricing {
  if (!overrides || Object.keys(overrides).length === 0) return findBaseModelPricing(model);
  return createPricingResolver(overrides).find(model);
}
export const resolveModelPricing = findModelPricing;
export const getModelPricing = findModelPricing;

/**
 * Estimate USD cost for `tokens` on `model` at per-1M rates. Reasoning
 * tokens are billed at the output rate. Returns 0 only when there are no
 * billable tokens; unknown models use the generic fallback rate.
 */
export function estimateCostUsd(
  model: string | null | undefined,
  tokens: EstimableTokens | null | undefined,
  overrides?: Record<string, PricingOverride> | null,
): number {
  if (!tokens) return 0;
  if (!overrides || Object.keys(overrides).length === 0) {
    return estimateCostWithRates(tokens, findBaseModelPricing(model));
  }
  return estimateCostWithRates(tokens, findModelPricing(model, overrides));
}

function usageTokens(record: NormalizedUsage): TokenUsage {
  return {
    input: record.inputTokens,
    output: record.outputTokens,
    reasoning: record.reasoningTokens,
    cacheRead: record.cacheReadTokens,
    cacheWrite: record.cacheWriteTokens,
    total: record.totalTokens,
  };
}

/** Re-price usage records for models with active overrides; others are untouched. */
export function applyPricingOverridesToUsage(
  records: NormalizedUsage[],
  overrides?: Record<string, PricingOverride> | null,
): NormalizedUsage[] {
  if (!overrides || Object.keys(overrides).length === 0) return records;
  const resolver = createPricingResolver(overrides);
  if (!resolver.hasOverrides) return records;
  return records.map((record) => {
    if (!resolver.hasOverride(record.model)) return record;
    return {
      ...record,
      cost: resolver.estimate(record.model, usageTokens(record)),
      costAccounting: "locally-estimated",
    };
  });
}

/**
 * Re-price sessions for models with active overrides. Per-message token
 * records are re-estimated individually (so mixed-model sessions stay
 * accurate); sessions without per-message tokens fall back to the primary
 * model's override. Non-overridden models keep their existing stored costs.
 */
export function applyPricingOverridesToSessions(
  sessions: AgentSession[],
  overrides?: Record<string, PricingOverride> | null,
): AgentSession[] {
  if (!overrides || Object.keys(overrides).length === 0) return sessions;
  const resolver = createPricingResolver(overrides);
  if (!resolver.hasOverrides) return sessions;
  return sessions.map((session) => {
    const tokenMessages = session.messages.filter(
      (message) => message.tokens && message.tokens.total > 0,
    );
    if (tokenMessages.length === 0) {
      if (!resolver.hasOverride(session.primaryModel)) return session;
      return {
        ...session,
        estimatedCostUsd: resolver.estimate(session.primaryModel, session.totalTokens),
      };
    }
    const anyMessageOverridden = tokenMessages.some((message) =>
      resolver.hasOverride(message.model ?? session.primaryModel),
    );
    if (!anyMessageOverridden) return session;

    let estimatedCostUsd = 0;
    const messages = session.messages.map((message) => {
      if (!message.tokens || message.tokens.total <= 0) return message;
      const model = message.model ?? session.primaryModel;
      const cost = resolver.hasOverride(model)
        ? resolver.estimate(model, message.tokens)
        : typeof message.estimatedCostUsd === "number" && Number.isFinite(message.estimatedCostUsd)
          ? message.estimatedCostUsd
          : resolver.estimate(model, message.tokens);
      estimatedCostUsd += cost;
      if (cost === message.estimatedCostUsd) return message;
      return { ...message, estimatedCostUsd: cost };
    });
    return { ...session, messages, estimatedCostUsd };
  });
}
