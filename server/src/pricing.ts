import type { AgentSession, NormalizedUsage, TokenUsage } from "@tokenlens/shared";
import {
  applyPricingOverridesToSessions as applySharedPricingOverridesToSessions,
  applyPricingOverridesToUsage as applySharedPricingOverridesToUsage,
  createPricingResolver,
  type EstimableTokens,
  type PricingOverride,
  type ResolvedPricing,
} from "@tokenlens/shared/pricing";

/**
 * Server-side pricing facade.
 *
 * The canonical local pricing table and matching pipeline live in
 * `@tokenlens/shared/pricing` (shared with the web UI). This module owns the
 * process-wide active override map loaded from `settings.json` and is the
 * entry point every adapter already imports.
 */

export type {
  EstimableTokens,
  ModelPricing,
  PricingCategory,
  PricingOverride,
  PricingRule,
  ResolvedPricing,
} from "@tokenlens/shared/pricing";
export {
  FALLBACK_PRICING,
  FREE_MODEL_PRICING,
  GENERIC_FALLBACK_PRICING,
  MODEL_PRICING,
  MODEL_PRICING_TABLE,
  estimateCostWithRates,
  inferProvider,
  isFreeModel,
  normalizeModelId,
} from "@tokenlens/shared/pricing";

let activeOverrides: Record<string, PricingOverride> = {};
let activeResolver = createPricingResolver();

/** Replace the active custom pricing overrides (empty/undefined restores defaults). */
export function setPricingOverrides(
  overrides: Record<string, PricingOverride> | null | undefined,
): void {
  activeOverrides = overrides ? { ...overrides } : {};
  activeResolver = createPricingResolver(activeOverrides);
}

export function getPricingOverrides(): Record<string, PricingOverride> {
  return { ...activeOverrides };
}

export function clearPricingOverrides(): void {
  setPricingOverrides({});
}

export function hasActivePricingOverrides(): boolean {
  return activeResolver.hasOverrides;
}

/** True when an active override applies to this model (or its matched rule). */
export function hasPricingOverride(model: string | null | undefined): boolean {
  return activeResolver.hasOverride(model);
}

/** Resolve the pricing row for a model id (case-insensitive, override-aware). */
export function findModelPricing(model: string | null | undefined): ResolvedPricing {
  return activeResolver.find(model);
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
): number {
  return activeResolver.estimate(model, tokens);
}

function tokenShape(record: NormalizedUsage): TokenUsage {
  return {
    input: record.inputTokens,
    output: record.outputTokens,
    reasoning: record.reasoningTokens,
    cacheRead: record.cacheReadTokens,
    cacheWrite: record.cacheWriteTokens,
    total: record.totalTokens,
  };
}

/** Re-price one usage record if its model has an active override. */
export function overrideUsageCost(record: NormalizedUsage): number {
  if (!activeResolver.hasOverride(record.model)) return record.cost ?? 0;
  return activeResolver.estimate(record.model, tokenShape(record));
}

export function applyPricingOverridesToUsage(
  records: NormalizedUsage[],
): NormalizedUsage[] {
  return applySharedPricingOverridesToUsage(records, activeOverrides);
}

export function applyPricingOverridesToSessions(
  sessions: AgentSession[],
): AgentSession[] {
  return applySharedPricingOverridesToSessions(sessions, activeOverrides);
}
