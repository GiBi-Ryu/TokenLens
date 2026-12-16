import type { TokenUsage } from "@tokenlens/shared";

/**
 * Local model pricing table (Step 4).
 *
 * Rates are USD per 1M tokens, applied locally when a stored session/message
 * cost is 0 or missing (e.g. OpenCode Go subscription sessions record
 * `cost: 0`). This is an *estimate* only — it never writes back to the
 * source database. Reasoning tokens are billed at the output rate, matching
 * provider practice for reasoning models.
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

export interface PricingRule extends ModelPricing {
  /** Canonical model label this rule prices. */
  model: string;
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
  // DeepSeek
  { model: "deepseek-v4.1-flash", input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0.15 },
  { model: "deepseek-v4-pro", input: 0.66, output: 1.98, cacheRead: 0.022, cacheWrite: 0.66 },
  { model: "deepseek-r1", input: 0.55, output: 2.19, cacheRead: 0.14, cacheWrite: 0.55 },
  { model: "deepseek-v3", input: 0.27, output: 1.1, cacheRead: 0.07, cacheWrite: 0.27 },
  // HY (hy4-flash) and SubQ Savant
  { model: "hy4-flash", input: 0.07, output: 0.281, cacheRead: 0.007, cacheWrite: 0.07 },
  { model: "subq-savant-1.4", input: 0.1, output: 0.4, cacheRead: 0.01, cacheWrite: 0.1 },
  // Muse Ember
  { model: "muse-ember-1.1", input: 0.07, output: 0.35, cacheRead: 0.002, cacheWrite: 0.07 },
  // Claude (Sonnet 4 / Opus 4 / Haiku 4.5-era list rates)
  { model: "claude-opus-4", input: 15.0, output: 75.0, cacheRead: 1.5, cacheWrite: 18.75 },
  { model: "claude-sonnet-4", input: 3.0, output: 15.0, cacheRead: 0.3, cacheWrite: 3.75 },
  { model: "claude-haiku", input: 1.0, output: 5.0, cacheRead: 0.1, cacheWrite: 1.25 },
  // OpenAI
  { model: "gpt-5-codex", input: 1.25, output: 10.0, cacheRead: 0.125, cacheWrite: 1.25 },
  { model: "gpt-5", input: 1.25, output: 10.0, cacheRead: 0.125, cacheWrite: 1.25 },
  { model: "o3", input: 2.0, output: 8.0, cacheRead: 0.5, cacheWrite: 2.0 },
  // Gemini
  { model: "gemini-2.5-pro", input: 1.25, output: 10.0, cacheRead: 0.125, cacheWrite: 1.25 },
  { model: "gemini-2.5-flash", input: 0.3, output: 2.5, cacheRead: 0.03, cacheWrite: 0.3 },
];
export const MODEL_PRICING_TABLE = MODEL_PRICING;

function pricingRule(model: string): PricingRule {
  const rule = MODEL_PRICING.find((entry) => entry.model === model);
  if (!rule) throw new Error(`Missing pricing rule for ${model}`);
  return rule;
}

function normalizeModelId(model: string | null | undefined): string {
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
function isFreeModel(normalized: string): boolean {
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
  // DeepSeek V4.1 Flash (also bare "deepseek-v4-flash")
  { rule: pricingRule("deepseek-v4.1-flash"), test: (n) => n.includes("deepseek") && n.includes("flash") && (n.includes("v4.1") || n.includes("v4")) },
  // DeepSeek V4 Pro
  { rule: pricingRule("deepseek-v4-pro"), test: (n) => n.includes("deepseek") && n.includes("v4") && n.includes("pro") },
  // DeepSeek R1 (before V3 so "deepseek-r1" variants win over generic DeepSeek)
  { rule: pricingRule("deepseek-r1"), test: (n) => n.includes("deepseek") && (hasToken(n, "r1") || n.includes("-r1")) },
  // DeepSeek V3
  { rule: pricingRule("deepseek-v3"), test: (n) => n.includes("deepseek") && n.includes("v3") },
  // Any other DeepSeek model prices at the V3 row.
  { rule: pricingRule("deepseek-v3"), test: (n) => n.includes("deepseek") },
  // HY4 Flash (before the generic fallback; disjoint from the rules above)
  { rule: pricingRule("hy4-flash"), test: (n) => n.includes("hy4-flash") || hasToken(n, "hy4") },
  // SubQ Savant 1.4 (paid base model; explicit `-free` variants are handled above)
  { rule: pricingRule("subq-savant-1.4"), test: (n) => n.includes("subq-savant") || n.includes("savant") },
  // Muse Ember 1.1
  { rule: pricingRule("muse-ember-1.1"), test: (n) => n.includes("muse") && n.includes("ember") },
  // Claude families
  { rule: pricingRule("claude-opus-4"), test: (n) => n.includes("claude") && n.includes("opus") },
  { rule: pricingRule("claude-sonnet-4"), test: (n) => n.includes("claude") && n.includes("sonnet") },
  { rule: pricingRule("claude-haiku"), test: (n) => n.includes("claude") && n.includes("haiku") },
  // GPT-5 Codex must win over GPT-5
  { rule: pricingRule("gpt-5-codex"), test: (n) => n.includes("gpt-5") && n.includes("codex") },
  { rule: pricingRule("gpt-5"), test: (n) => n.includes("gpt-5") },
  // o3 as a whole token (avoid matching unrelated ids containing "o3")
  { rule: pricingRule("o3"), test: (n) => hasToken(n, "o3") },
  // Gemini 2.5
  { rule: pricingRule("gemini-2.5-pro"), test: (n) => n.includes("gemini") && n.includes("2.5") && n.includes("pro") },
  { rule: pricingRule("gemini-2.5-flash"), test: (n) => n.includes("gemini") && n.includes("flash") },
  { rule: pricingRule("gemini-2.5-pro"), test: (n) => n.includes("gemini") && n.includes("pro") },
];

export interface ResolvedPricing extends ModelPricing {
  model: string;
  isFallback: boolean;
}

/** Resolve the pricing row for a model id (case-insensitive, prefix tolerant). */
export function findModelPricing(model: string | null | undefined): ResolvedPricing {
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
export const resolveModelPricing = findModelPricing;
export const getModelPricing = findModelPricing;

export type EstimableTokens = Partial<TokenUsage>;

function count(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Estimate USD cost for `tokens` on `model` at per-1M rates. Reasoning
 * tokens are billed at the output rate. Returns 0 only when there are no
 * billable tokens; unknown models use the generic fallback rate.
 */
export function estimateCostUsd(
  model: string | null | undefined,
  tokens: EstimableTokens | null | undefined,
): number {
  if (!tokens) return 0;
  const rate = findModelPricing(model);
  const perMillion = 1_000_000;
  return (
    (count(tokens.input) * rate.input +
      (count(tokens.output) + count(tokens.reasoning)) * rate.output +
      count(tokens.cacheRead) * rate.cacheRead +
      count(tokens.cacheWrite) * rate.cacheWrite) /
    perMillion
  );
}
