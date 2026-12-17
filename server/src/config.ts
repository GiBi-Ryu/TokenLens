import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { normalizeLegacyAgentId } from "@tokenlens/shared";
import type { PricingOverride } from "@tokenlens/shared/pricing";
import {
  ACCENT_VALUES,
  DEFAULT_APPEARANCE,
  DEFAULT_POLL_INTERVAL_MS,
  DENSITY_VALUES,
  THEME_VALUES,
  createDefaultSettings,
  type AccentPreference,
  type AppearanceSettings,
  type DensityPreference,
  type ResetScope,
  type SettingsPatch,
  type ThemePreference,
  type TokenLensSettings,
} from "@tokenlens/shared/settings";
import { resolveStateDir } from "./daemon.ts";

/**
 * Persistent local settings (`settings.json`, mode 0600) inside TokenLens's
 * own OS state directory. This file is strictly local: no cloud sync, no
 * telemetry, and never touches any source agent database or transcript.
 */

export const SETTINGS_FILENAME = "settings.json";
export const MAX_POLL_INTERVAL_MS = 86_400_000;

export interface SettingsStoreOptions {
  stateDir?: string | undefined;
  dataDir?: string | undefined;
  settingsPath?: string | undefined;
  env?: Record<string, string | undefined> | undefined;
  platform?: string | undefined;
  homedir?: string | undefined;
  defaultPollIntervalMs?: number | undefined;
}

export type { ResetScope, SettingsPatch };

export function resolveDefaultPollIntervalMs(value?: number | undefined): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_POLL_INTERVAL_MS
    ? value
    : DEFAULT_POLL_INTERVAL_MS;
}

export function cloneSettings(settings: TokenLensSettings): TokenLensSettings {
  const overrides: Record<string, PricingOverride> = {};
  for (const [key, value] of Object.entries(settings.pricingOverrides)) {
    overrides[key] = { ...value };
  }
  return {
    disabledAgents: [...settings.disabledAgents],
    pollIntervalMs: settings.pollIntervalMs,
    pricingOverrides: overrides,
    appearance: { ...settings.appearance },
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseAgentListLenient(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of value) {
    if (typeof raw !== "string") continue;
    const id = normalizeLegacyAgentId(raw);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function parseAgentListStrict(value: unknown): { ok: true; value: string[] } | { ok: false; error: string } {
  if (!Array.isArray(value)) {
    return { ok: false, error: "disabledAgents must be an array of agent ids" };
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of value) {
    if (typeof raw !== "string" || !raw.trim()) {
      return { ok: false, error: "disabledAgents entries must be non-empty strings" };
    }
    const id = normalizeLegacyAgentId(raw);
    if (!id) return { ok: false, error: `Unknown agent id: ${raw}` };
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return { ok: true, value: out };
}

function sanitizePricingOverrideLenient(value: unknown): PricingOverride | null {
  if (!isPlainObject(value)) return null;
  const input = value.inputPerMillion;
  const output = value.outputPerMillion;
  if (typeof input !== "number" || !Number.isFinite(input) || input < 0) return null;
  if (typeof output !== "number" || !Number.isFinite(output) || output < 0) return null;
  const cacheRead = value.cacheReadPerMillion;
  const cacheWrite = value.cacheWritePerMillion;
  const hasCacheRead = typeof cacheRead === "number" && Number.isFinite(cacheRead) && cacheRead >= 0;
  const hasCacheWrite = typeof cacheWrite === "number" && Number.isFinite(cacheWrite) && cacheWrite >= 0;
  return {
    inputPerMillion: input,
    outputPerMillion: output,
    ...(hasCacheRead ? { cacheReadPerMillion: cacheRead } : {}),
    ...(hasCacheWrite ? { cacheWritePerMillion: cacheWrite } : {}),
  };
}

function sanitizePricingOverridesLenient(value: unknown): Record<string, PricingOverride> {
  const out: Record<string, PricingOverride> = {};
  if (!isPlainObject(value)) return out;
  for (const [key, raw] of Object.entries(value)) {
    const trimmed = key.trim();
    if (!trimmed) continue;
    const parsed = sanitizePricingOverrideLenient(raw);
    if (parsed) out[trimmed] = parsed;
  }
  return out;
}

function parsePricingOverridesStrict(
  value: unknown,
): { ok: true; value: Record<string, PricingOverride> } | { ok: false; error: string } {
  if (!isPlainObject(value)) {
    return { ok: false, error: "pricingOverrides must be an object keyed by model id" };
  }
  const out: Record<string, PricingOverride> = {};
  for (const [rawKey, rawOverride] of Object.entries(value)) {
    const key = rawKey.trim();
    if (!key || key.length > 200) {
      return { ok: false, error: "pricingOverrides keys must be non-empty strings up to 200 characters" };
    }
    if (!isPlainObject(rawOverride)) {
      return { ok: false, error: `pricingOverrides.${key} must be an object` };
    }
    const allowedKeys = new Set([
      "inputPerMillion",
      "outputPerMillion",
      "cacheReadPerMillion",
      "cacheWritePerMillion",
    ]);
    for (const field of Object.keys(rawOverride)) {
      if (!allowedKeys.has(field)) {
        return { ok: false, error: `Unknown pricing field: ${key}.${field}` };
      }
    }
    const input = rawOverride.inputPerMillion;
    const output = rawOverride.outputPerMillion;
    if (typeof input !== "number" || !Number.isFinite(input) || input < 0) {
      return { ok: false, error: `pricingOverrides.${key}.inputPerMillion must be a non-negative finite number` };
    }
    if (typeof output !== "number" || !Number.isFinite(output) || output < 0) {
      return { ok: false, error: `pricingOverrides.${key}.outputPerMillion must be a non-negative finite number` };
    }
    const cacheRead = rawOverride.cacheReadPerMillion;
    const cacheWrite = rawOverride.cacheWritePerMillion;
    if (cacheRead !== undefined && (typeof cacheRead !== "number" || !Number.isFinite(cacheRead) || cacheRead < 0)) {
      return { ok: false, error: `pricingOverrides.${key}.cacheReadPerMillion must be a non-negative finite number` };
    }
    if (cacheWrite !== undefined && (typeof cacheWrite !== "number" || !Number.isFinite(cacheWrite) || cacheWrite < 0)) {
      return { ok: false, error: `pricingOverrides.${key}.cacheWritePerMillion must be a non-negative finite number` };
    }
    out[key] = {
      inputPerMillion: input,
      outputPerMillion: output,
      ...(cacheRead !== undefined ? { cacheReadPerMillion: cacheRead } : {}),
      ...(cacheWrite !== undefined ? { cacheWritePerMillion: cacheWrite } : {}),
    };
  }
  return { ok: true, value: out };
}

function sanitizeAppearanceLenient(
  value: unknown,
  fallback: AppearanceSettings,
): AppearanceSettings {
  if (!isPlainObject(value)) return { ...fallback };
  const theme = (THEME_VALUES as readonly unknown[]).includes(value.theme)
    ? (value.theme as ThemePreference)
    : fallback.theme;
  const accent = (ACCENT_VALUES as readonly unknown[]).includes(value.accent)
    ? (value.accent as AccentPreference)
    : fallback.accent;
  const density = (DENSITY_VALUES as readonly unknown[]).includes(value.density)
    ? (value.density as DensityPreference)
    : fallback.density;
  return { theme, accent, density };
}

function parseAppearanceStrict(
  value: unknown,
): { ok: true; value: Partial<AppearanceSettings> } | { ok: false; error: string } {
  if (!isPlainObject(value)) {
    return { ok: false, error: "appearance must be an object" };
  }
  const out: Partial<AppearanceSettings> = {};
  if (value.theme !== undefined) {
    if (!(THEME_VALUES as readonly unknown[]).includes(value.theme)) {
      return { ok: false, error: `Invalid theme: ${String(value.theme)}` };
    }
    out.theme = value.theme as ThemePreference;
  }
  if (value.accent !== undefined) {
    if (!(ACCENT_VALUES as readonly unknown[]).includes(value.accent)) {
      return { ok: false, error: `Invalid accent: ${String(value.accent)}` };
    }
    out.accent = value.accent as AccentPreference;
  }
  if (value.density !== undefined) {
    if (!(DENSITY_VALUES as readonly unknown[]).includes(value.density)) {
      return { ok: false, error: `Invalid density: ${String(value.density)}` };
    }
    out.density = value.density as DensityPreference;
  }
  for (const field of Object.keys(value)) {
    if (field !== "theme" && field !== "accent" && field !== "density") {
      return { ok: false, error: `Unknown appearance field: ${field}` };
    }
  }
  return { ok: true, value: out };
}

function sanitizeStoredSettings(
  raw: unknown,
  fallback: TokenLensSettings,
): TokenLensSettings {
  if (!isPlainObject(raw)) return cloneSettings(fallback);
  const disabledAgents = parseAgentListLenient(raw.disabledAgents) ?? fallback.disabledAgents;
  const pollIntervalMs =
    typeof raw.pollIntervalMs === "number" &&
    Number.isInteger(raw.pollIntervalMs) &&
    raw.pollIntervalMs >= 0 &&
    raw.pollIntervalMs <= MAX_POLL_INTERVAL_MS
      ? raw.pollIntervalMs
      : fallback.pollIntervalMs;
  const pricingOverrides = raw.pricingOverrides !== undefined
    ? sanitizePricingOverridesLenient(raw.pricingOverrides)
    : fallback.pricingOverrides;
  const appearance = raw.appearance !== undefined
    ? sanitizeAppearanceLenient(raw.appearance, fallback.appearance)
    : raw.theme !== undefined || raw.accent !== undefined || raw.density !== undefined
      ? sanitizeAppearanceLenient(
          {
            ...(raw.theme !== undefined ? { theme: raw.theme } : {}),
            ...(raw.accent !== undefined ? { accent: raw.accent } : {}),
            ...(raw.density !== undefined ? { density: raw.density } : {}),
          },
          fallback.appearance,
        )
      : fallback.appearance;
  return {
    disabledAgents: [...disabledAgents],
    pollIntervalMs,
    pricingOverrides,
    appearance: { ...appearance },
  };
}

/**
 * Validate and normalize a partial `PATCH /api/settings` payload.
 * All failures are reported without mutating any persisted state.
 */
export function parseSettingsPatch(
  raw: unknown,
): { ok: true; patch: SettingsPatch } | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: "Settings payload must be a JSON object" };
  }
  const allowedKeys = new Set([
    "disabledAgents",
    "pollIntervalMs",
    "pricingOverrides",
    "appearance",
    "theme",
    "accent",
    "density",
  ]);
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) {
      return { ok: false, error: `Unknown setting: ${key}` };
    }
  }

  const patch: SettingsPatch = {};
  if (raw.disabledAgents !== undefined) {
    const parsed = parseAgentListStrict(raw.disabledAgents);
    if (!parsed.ok) return parsed;
    patch.disabledAgents = parsed.value;
  }
  if (raw.pollIntervalMs !== undefined) {
    const value = raw.pollIntervalMs;
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < 0 ||
      value > MAX_POLL_INTERVAL_MS
    ) {
      return {
        ok: false,
        error: `pollIntervalMs must be an integer between 0 and ${MAX_POLL_INTERVAL_MS}`,
      };
    }
    patch.pollIntervalMs = value;
  }
  if (raw.pricingOverrides !== undefined) {
    const parsed = parsePricingOverridesStrict(raw.pricingOverrides);
    if (!parsed.ok) return parsed;
    patch.pricingOverrides = parsed.value;
  }

  const appearancePatch: Partial<AppearanceSettings> = {};
  if (raw.appearance !== undefined) {
    const parsed = parseAppearanceStrict(raw.appearance);
    if (!parsed.ok) return parsed;
    Object.assign(appearancePatch, parsed.value);
  }
  for (const field of ["theme", "accent", "density"] as const) {
    if (raw[field] === undefined) continue;
    const parsed = parseAppearanceStrict({ [field]: raw[field] });
    if (!parsed.ok) return parsed;
    Object.assign(appearancePatch, parsed.value);
  }
  if (Object.keys(appearancePatch).length > 0) {
    patch.appearance = appearancePatch;
  }

  return { ok: true, patch };
}

export function parseResetScope(raw: unknown): { ok: true; scope: ResetScope } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, scope: "all" };
  if (!isPlainObject(raw)) {
    return { ok: false, error: "Reset payload must be a JSON object" };
  }
  if (raw.scope === undefined) return { ok: true, scope: "all" };
  const scope = raw.scope;
  if (scope === "all" || scope === "tracking" || scope === "pricing" || scope === "appearance") {
    return { ok: true, scope };
  }
  return { ok: false, error: `Invalid reset scope: ${String(scope)}` };
}

export class SettingsStore {
  readonly stateDir: string;
  readonly filePath: string;
  private readonly defaultPollIntervalMs: number;
  private current: TokenLensSettings;

  constructor(options: SettingsStoreOptions = {}) {
    this.defaultPollIntervalMs = resolveDefaultPollIntervalMs(options.defaultPollIntervalMs);
    if (options.settingsPath?.trim()) {
      this.filePath = path.resolve(options.settingsPath.trim());
      this.stateDir = path.dirname(this.filePath);
    } else {
      const explicitState = options.stateDir?.trim() ? path.resolve(options.stateDir.trim()) : undefined;
      const explicitData = options.dataDir?.trim() ? path.resolve(options.dataDir.trim()) : undefined;
      this.stateDir = explicitState ?? explicitData ?? resolveStateDir({
        ...(options.stateDir?.trim() ? { stateDir: options.stateDir.trim() } : {}),
        ...(options.platform ? { platform: options.platform } : {}),
        ...(options.env ? { env: options.env } : {}),
        ...(options.homedir ? { homedir: options.homedir } : {}),
      });
      this.filePath = path.join(this.stateDir, SETTINGS_FILENAME);
    }
    this.current = this.readFromDisk();
  }

  private readFromDisk(): TokenLensSettings {
    const fallback = createDefaultSettings(this.defaultPollIntervalMs);
    try {
      const text = readFileSync(this.filePath, "utf8");
      return sanitizeStoredSettings(JSON.parse(text) as unknown, fallback);
    } catch {
      return fallback;
    }
  }

  get(): TokenLensSettings {
    return cloneSettings(this.current);
  }

  reload(): TokenLensSettings {
    this.current = this.readFromDisk();
    return this.get();
  }

  save(next: TokenLensSettings): TokenLensSettings {
    const sanitized = sanitizeStoredSettings(next, createDefaultSettings(this.defaultPollIntervalMs));
    mkdirSync(this.stateDir, { recursive: true });
    const tmp = path.join(
      this.stateDir,
      `.settings.json.tmp-${process.pid}-${randomBytes(4).toString("hex")}`,
    );
    writeFileSync(tmp, `${JSON.stringify(sanitized, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    renameSync(tmp, this.filePath);
    try {
      chmodSync(this.filePath, 0o600);
    } catch {
      /* Windows / filesystems without POSIX modes: best effort */
    }
    this.current = cloneSettings(sanitized);
    return this.get();
  }

  update(patch: SettingsPatch): TokenLensSettings {
    const next = cloneSettings(this.current);
    if (patch.disabledAgents !== undefined) {
      next.disabledAgents = [...new Set(patch.disabledAgents)];
    }
    if (patch.pollIntervalMs !== undefined) {
      next.pollIntervalMs = patch.pollIntervalMs;
    }
    if (patch.pricingOverrides !== undefined) {
      next.pricingOverrides = {};
      for (const [key, override] of Object.entries(patch.pricingOverrides)) {
        next.pricingOverrides[key] = { ...override };
      }
    }
    if (patch.appearance) {
      next.appearance = { ...next.appearance, ...patch.appearance };
    }
    return this.save(next);
  }

  reset(scope: ResetScope = "all"): TokenLensSettings {
    if (scope === "all") {
      return this.save(createDefaultSettings(DEFAULT_POLL_INTERVAL_MS));
    }
    const next = cloneSettings(this.current);
    if (scope === "tracking") {
      next.disabledAgents = [];
      next.pollIntervalMs = DEFAULT_POLL_INTERVAL_MS;
    } else if (scope === "pricing") {
      next.pricingOverrides = {};
    } else if (scope === "appearance") {
      next.appearance = { ...DEFAULT_APPEARANCE };
    }
    return this.save(next);
  }
}
