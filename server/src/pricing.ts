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
  // Qwen / Alibaba
  { model: "qwen3-max", input: 1.2, output: 6.0, cacheRead: 0.12, cacheWrite: 1.2 },
  { model: "qwen3", input: 0.3, output: 1.2, cacheRead: 0.03, cacheWrite: 0.3 },
  { model: "qwen2.5-coder", input: 0.28, output: 1.4, cacheRead: 0.03, cacheWrite: 0.28 },
  // Moonshot / Kimi
  { model: "kimi-k2", input: 0.6, output: 2.5, cacheRead: 0.15, cacheWrite: 0.6 },
  { model: "moonshot", input: 0.6, output: 2.5, cacheRead: 0.15, cacheWrite: 0.6 },
  // Meta / Muse Spark family (generic paid row; free variants -> $0 above)
  { model: "muse-spark", input: 0.5, output: 2.0, cacheRead: 0.05, cacheWrite: 0.5 },
  { model: "llama", input: 0.2, output: 0.2, cacheRead: 0.02, cacheWrite: 0.2 },
  // Mistral
  { model: "mistral-large", input: 2.0, output: 6.0, cacheRead: 0.2, cacheWrite: 2.0 },
  { model: "codestral", input: 0.3, output: 0.9, cacheRead: 0.03, cacheWrite: 0.3 },
  { model: "mistral", input: 0.2, output: 0.6, cacheRead: 0.02, cacheWrite: 0.2 },
  // xAI Grok
  { model: "grok", input: 2.0, output: 10.0, cacheRead: 0.2, cacheWrite: 2.0 },
  // Amazon Bedrock / Nova
  { model: "nova-pro", input: 0.8, output: 3.2, cacheRead: 0.08, cacheWrite: 0.8 },
  { model: "nova-lite", input: 0.06, output: 0.24, cacheRead: 0.015, cacheWrite: 0.06 },
  { model: "nova-micro", input: 0.035, output: 0.14, cacheRead: 0.009, cacheWrite: 0.035 },
  { model: "amazon-nova", input: 0.8, output: 3.2, cacheRead: 0.08, cacheWrite: 0.8 },
  // OpenAI generic
  { model: "gpt-4o", input: 2.5, output: 10.0, cacheRead: 1.25, cacheWrite: 2.5 },
  { model: "gpt-4o-mini", input: 0.15, output: 0.6, cacheRead: 0.075, cacheWrite: 0.15 },
  { model: "o4-mini", input: 1.1, output: 4.4, cacheRead: 0.275, cacheWrite: 1.1 },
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
  { rule: pricingRule("qwen3-max"), test: (n) => n.includes("qwen") && n.includes("max") },
  { rule: pricingRule("qwen2.5-coder"), test: (n) => n.includes("qwen") && n.includes("coder") },
  { rule: pricingRule("qwen3"), test: (n) => n.includes("qwen") },
  { rule: pricingRule("kimi-k2"), test: (n) => n.includes("kimi") },
  { rule: pricingRule("moonshot"), test: (n) => n.includes("moonshot") },
  { rule: pricingRule("muse-spark"), test: (n) => n.includes("muse") && n.includes("spark") },
  { rule: pricingRule("llama"), test: (n) => n.includes("llama") },
  { rule: pricingRule("mistral-large"), test: (n) => n.includes("mistral") && n.includes("large") },
  { rule: pricingRule("codestral"), test: (n) => n.includes("codestral") },
  { rule: pricingRule("mistral"), test: (n) => n.includes("mistral") || n.includes("devstral") || n.includes("magistral") },
  { rule: pricingRule("grok"), test: (n) => n.includes("grok") },
  { rule: pricingRule("nova-pro"), test: (n) => n.includes("nova") && n.includes("pro") },
  { rule: pricingRule("nova-lite"), test: (n) => n.includes("nova") && n.includes("lite") },
  { rule: pricingRule("nova-micro"), test: (n) => n.includes("nova") && n.includes("micro") },
  { rule: pricingRule("amazon-nova"), test: (n) => n.includes("nova") },
  { rule: pricingRule("gpt-4o-mini"), test: (n) => n.includes("gpt-4o") && n.includes("mini") },
  { rule: pricingRule("gpt-4o"), test: (n) => n.includes("gpt-4o") },
  { rule: pricingRule("o4-mini"), test: (n) => hasToken(n, "o4") || n.includes("o4-mini") },
  { rule: pricingRule("gpt-5"), test: (n) => n.includes("gpt-5") },
];

const PROVIDER_PATTERNS: Array<{ provider: string; test: (n: string, raw: string) => boolean }> = [
  { provider: "anthropic", test: (n) => n.includes("claude") },
  { provider: "openai", test: (n) => n.includes("gpt") || n.startsWith("o3") || n.startsWith("o4") || n.includes("codex") },
  { provider: "google", test: (n) => n.includes("gemini") },
  { provider: "deepseek", test: (n) => n.includes("deepseek") },
  { provider: "alibaba", test: (n) => n.includes("qwen") },
  { provider: "moonshot", test: (n) => n.includes("kimi") || n.includes("moonshot") },
  { provider: "meta", test: (n) => n.includes("llama") || (n.includes("muse") && !n.includes("claude")) },
  { provider: "mistral", test: (n) => n.includes("mistral") || n.includes("codestral") || n.includes("devstral") },
  { provider: "xai", test: (n) => n.includes("grok") },
  { provider: "amazon", test: (n) => n.includes("nova") || n.includes("titan") || n.includes("amazon") },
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
    if (explicit.includes("kimi") || explicit.includes("moonshot")) return "moonshot";
    if (explicit.includes("meta") || explicit.includes("muse")) return "meta";
    if (explicit.includes("mistral")) return "mistral";
    if (explicit.includes("xai") || explicit.includes("grok")) return "xai";
    if (explicit.includes("amazon") || explicit.includes("bedrock") || explicit.includes("nova")) return "amazon";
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
    : prefix === "moonshot" ? "moonshot"
    : prefix === "meta" ? "meta"
    : prefix === "mistral" ? "mistral"
    : prefix === "xai" ? "xai"
    : prefix === "amazon" ? "amazon"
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
