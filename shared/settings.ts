import type { DetectionResult } from "./types.ts";
import {
  GENERIC_FALLBACK_PRICING,
  MODEL_PRICING_TABLE,
  type ModelPricing,
  type PricingOverride,
  type PricingRule,
} from "./pricing.ts";

export const POLL_INTERVAL_OPTIONS = [5000, 15000, 30000, 60000, 300000, 0] as const;
export const DEFAULT_POLL_INTERVAL_MS = 15_000;

export const THEME_VALUES = ["dark", "light", "system"] as const;
export type ThemePreference = (typeof THEME_VALUES)[number];

export const ACCENT_VALUES = ["emerald", "blue", "violet", "amber", "rose"] as const;
export type AccentPreference = (typeof ACCENT_VALUES)[number];

export const DENSITY_VALUES = ["compact", "comfortable"] as const;
export type DensityPreference = (typeof DENSITY_VALUES)[number];

export interface AppearanceSettings {
  theme: ThemePreference;
  accent: AccentPreference;
  density: DensityPreference;
}

export const DEFAULT_APPEARANCE: AppearanceSettings = {
  theme: "dark",
  accent: "emerald",
  density: "compact",
};

export interface TokenLensSettings {
  disabledAgents: string[];
  pollIntervalMs: number;
  pricingOverrides: Record<string, PricingOverride>;
  appearance: AppearanceSettings;
}

export interface SettingsPatch {
  disabledAgents?: string[];
  pollIntervalMs?: number;
  pricingOverrides?: Record<string, PricingOverride>;
  appearance?: Partial<AppearanceSettings>;
}

export type ResetScope = "all" | "tracking" | "pricing" | "appearance";

export function createDefaultSettings(
  pollIntervalMs: number = DEFAULT_POLL_INTERVAL_MS,
): TokenLensSettings {
  return {
    disabledAgents: [],
    pollIntervalMs,
    pricingOverrides: {},
    appearance: { ...DEFAULT_APPEARANCE },
  };
}

export const DEFAULT_SETTINGS: TokenLensSettings = createDefaultSettings();

export type SourceAccessibility = "accessible" | "missing" | "unavailable";

export interface AgentSourceStatus {
  agentId: string;
  agentName: string;
  path: string;
  status: SourceAccessibility;
  readOnly: true;
  detail?: string | undefined;
}

export interface AgentTrackingStatus {
  id: string;
  name: string;
  category: string;
  adapter: string;
  status: DetectionResult["status"];
  installed: boolean;
  capability: string;
  detectedPaths: string[];
  disabled: boolean;
  reason?: string | undefined;
  versionHint?: string | undefined;
  sessionCount: number;
  usageCount: number;
  totalTokens: number;
  costUsd: number;
  sources: AgentSourceStatus[];
}

export interface TrackingSummary {
  mode: "live" | "demo" | "offline";
  pollingActive: boolean;
  effectivePollIntervalMs: number;
  activeAgentCount: number;
  detectedAgentCount: number;
  disabledAgentCount: number;
  lastScanAt: string | null;
  indexDbConnected: boolean;
  totalSessions: number;
  totalUsageRecords: number;
}

export interface SettingsPricingInfo {
  models: PricingRule[];
  fallback: ModelPricing;
  overrideCount: number;
}

export interface SettingsResponse {
  ok: true;
  version: string;
  mode: string;
  demoMode: boolean;
  stateDir: string;
  settingsPath: string;
  indexDbPath: string;
  indexDbConnected: boolean;
  lastScanAt: string | null;
  settings: TokenLensSettings;
  defaults: TokenLensSettings;
  tracking: TrackingSummary;
  agents: AgentTrackingStatus[];
  dataSources: AgentSourceStatus[];
  pricing: SettingsPricingInfo;
  pollIntervalOptions: readonly number[];
}

export interface RescanResponse {
  ok: boolean;
  demo?: boolean;
  demoMode?: boolean;
  mode?: string;
  count?: number;
  sessionCount?: number;
  totalSessions?: number;
  totalUsageRecords?: number;
  detections?: DetectionResult[];
  sources?: unknown[];
  lastScanAt?: string | null;
  refreshedAt?: string | null;
  error?: string;
}

export function settingsPricingSummary(
  overrides: Record<string, PricingOverride>,
): SettingsPricingInfo {
  return {
    models: MODEL_PRICING_TABLE,
    fallback: GENERIC_FALLBACK_PRICING,
    overrideCount: Object.keys(overrides).length,
  };
}
