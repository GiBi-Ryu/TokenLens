import type { PricingOverride } from "@tokenlens/shared/pricing";
import {
  ACCENT_VALUES,
  DEFAULT_APPEARANCE,
  DEFAULT_POLL_INTERVAL_MS,
  DENSITY_VALUES,
  THEME_VALUES,
  type AccentPreference,
  type AppearanceSettings,
  type DensityPreference,
  type ResetScope,
  type RescanResponse,
  type SettingsPatch,
  type SettingsResponse,
  type ThemePreference,
  type TokenLensSettings,
} from "@tokenlens/shared/settings";

/**
 * Local preference persistence + local-only settings API client.
 *
 * Appearance preferences live in localStorage for instant, flash-free
 * rendering and are mirrored to the local server's `settings.json` when a
 * backend is available. Tracking and pricing preferences use the local
 * server when connected; demo/offline mode persists them in localStorage so
 * every Settings control remains functional without a backend.
 */

export const APPEARANCE_STORAGE_KEY = "tokenlens:preferences";
export const OFFLINE_SETTINGS_STORAGE_KEY = "tokenlens:offline-settings";

export interface AppearancePreferences extends AppearanceSettings {}

export interface OfflineSettings {
  disabledAgents: string[];
  pollIntervalMs: number;
  pricingOverrides: Record<string, PricingOverride>;
}

export const ACCENT_PRESETS: ReadonlyArray<{
  id: AccentPreference;
  label: string;
  color: string;
}> = [
  { id: "emerald", label: "Emerald", color: "#10B981" },
  { id: "blue", label: "Blue", color: "#38BDF8" },
  { id: "violet", label: "Violet", color: "#A78BFA" },
  { id: "amber", label: "Amber", color: "#F59E0B" },
  { id: "rose", label: "Rose", color: "#F43F5E" },
];

function storage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
    const g = globalThis as typeof globalThis & { localStorage?: Storage };
    return g.localStorage ?? null;
  } catch {
    return null;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isTheme(value: unknown): value is ThemePreference {
  return (THEME_VALUES as readonly unknown[]).includes(value);
}

function isAccent(value: unknown): value is AccentPreference {
  return (ACCENT_VALUES as readonly unknown[]).includes(value);
}

function isDensity(value: unknown): value is DensityPreference {
  return (DENSITY_VALUES as readonly unknown[]).includes(value);
}

export function sanitizeAppearance(raw: unknown): AppearancePreferences {
  const source = isPlainObject(raw) ? raw : {};
  return {
    theme: isTheme(source.theme) ? source.theme : DEFAULT_APPEARANCE.theme,
    accent: isAccent(source.accent) ? source.accent : DEFAULT_APPEARANCE.accent,
    density: isDensity(source.density) ? source.density : DEFAULT_APPEARANCE.density,
  };
}

export function hasStoredAppearancePreferences(): boolean {
  try {
    return storage()?.getItem(APPEARANCE_STORAGE_KEY) != null;
  } catch {
    return false;
  }
}

export function loadAppearancePreferences(): AppearancePreferences {
  try {
    const raw = storage()?.getItem(APPEARANCE_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_APPEARANCE };
    return sanitizeAppearance(JSON.parse(raw) as unknown);
  } catch {
    return { ...DEFAULT_APPEARANCE };
  }
}

export function saveAppearancePreferences(prefs: AppearancePreferences): AppearancePreferences {
  const clean = sanitizeAppearance(prefs);
  try {
    storage()?.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    /* storage disabled: keep in-memory state only */
  }
  return clean;
}

/** Reset appearance preferences to their defaults (dark / emerald / compact). */
export function resetPreferences(): AppearancePreferences {
  return saveAppearancePreferences({ ...DEFAULT_APPEARANCE });
}

export interface AppearanceApplyTarget {
  setAttribute(name: string, value: string): void;
}

export interface AppearanceApplyOptions {
  root?: AppearanceApplyTarget | null;
  matchMedia?: ((query: string) => { matches: boolean }) | null;
}

export function resolveThemePreference(
  theme: ThemePreference,
  prefersDark = true,
): "dark" | "light" {
  if (theme === "system") return prefersDark ? "dark" : "light";
  return theme;
}

/**
 * Apply theme / accent / density to `<html>` data attributes and return the
 * resolved concrete theme ("dark" | "light").
 */
export function applyAppearancePreferences(
  prefs: AppearancePreferences,
  options: AppearanceApplyOptions = {},
): "dark" | "light" {
  const clean = sanitizeAppearance(prefs);
  const root = options.root !== undefined
    ? options.root
    : typeof document !== "undefined"
      ? document.documentElement
      : null;
  let prefersDark = true;
  if (clean.theme === "system") {
    const matchMedia = options.matchMedia !== undefined
      ? options.matchMedia
      : typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia.bind(window)
        : null;
    try {
      if (matchMedia) prefersDark = matchMedia("(prefers-color-scheme: dark)").matches;
    } catch {
      prefersDark = true;
    }
  }
  const resolved = resolveThemePreference(clean.theme, prefersDark);
  root?.setAttribute("data-theme", resolved);
  root?.setAttribute("data-accent", clean.accent);
  root?.setAttribute("data-density", clean.density);
  return resolved;
}

/** Subscribe to OS light/dark changes while `theme === "system"`. */
export function subscribeSystemTheme(listener: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => undefined;
  }
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  if (typeof media.addEventListener === "function") {
    media.addEventListener("change", listener);
    return () => media.removeEventListener("change", listener);
  }
  if (typeof media.addListener === "function") {
    media.addListener(listener);
    return () => media.removeListener(listener);
  }
  return () => undefined;
}

export function defaultOfflineSettings(): OfflineSettings {
  return {
    disabledAgents: [],
    pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
    pricingOverrides: {},
  };
}

function sanitizePricingOverride(raw: unknown): PricingOverride | null {
  if (!isPlainObject(raw)) return null;
  const input = raw.inputPerMillion;
  const output = raw.outputPerMillion;
  if (typeof input !== "number" || !Number.isFinite(input) || input < 0) return null;
  if (typeof output !== "number" || !Number.isFinite(output) || output < 0) return null;
  const cacheRead = raw.cacheReadPerMillion;
  const cacheWrite = raw.cacheWritePerMillion;
  return {
    inputPerMillion: input,
    outputPerMillion: output,
    ...(typeof cacheRead === "number" && Number.isFinite(cacheRead) && cacheRead >= 0
      ? { cacheReadPerMillion: cacheRead }
      : {}),
    ...(typeof cacheWrite === "number" && Number.isFinite(cacheWrite) && cacheWrite >= 0
      ? { cacheWritePerMillion: cacheWrite }
      : {}),
  };
}

export function sanitizeOfflineSettings(raw: unknown): OfflineSettings {
  const fallback = defaultOfflineSettings();
  if (!isPlainObject(raw)) return fallback;
  const disabledAgents = Array.isArray(raw.disabledAgents)
    ? [...new Set(raw.disabledAgents.filter((id): id is string => typeof id === "string" && id.trim() !== "").map((id) => id.trim()))]
    : [];
  const pollIntervalMs =
    typeof raw.pollIntervalMs === "number" &&
    Number.isInteger(raw.pollIntervalMs) &&
    raw.pollIntervalMs >= 0
      ? raw.pollIntervalMs
      : fallback.pollIntervalMs;
  const pricingOverrides: Record<string, PricingOverride> = {};
  if (isPlainObject(raw.pricingOverrides)) {
    for (const [key, value] of Object.entries(raw.pricingOverrides)) {
      const clean = sanitizePricingOverride(value);
      if (key.trim() && clean) pricingOverrides[key.trim()] = clean;
    }
  }
  return { disabledAgents, pollIntervalMs, pricingOverrides };
}

export function loadOfflineSettings(): OfflineSettings {
  try {
    const raw = storage()?.getItem(OFFLINE_SETTINGS_STORAGE_KEY);
    if (!raw) return defaultOfflineSettings();
    return sanitizeOfflineSettings(JSON.parse(raw) as unknown);
  } catch {
    return defaultOfflineSettings();
  }
}

export function saveOfflineSettings(next: OfflineSettings): OfflineSettings {
  const clean = sanitizeOfflineSettings(next);
  try {
    storage()?.setItem(OFFLINE_SETTINGS_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    /* storage disabled */
  }
  return clean;
}

export function updateOfflineSettings(patch: Partial<OfflineSettings>): OfflineSettings {
  const current = loadOfflineSettings();
  return saveOfflineSettings({
    disabledAgents: patch.disabledAgents ?? current.disabledAgents,
    pollIntervalMs: patch.pollIntervalMs ?? current.pollIntervalMs,
    pricingOverrides: patch.pricingOverrides ?? current.pricingOverrides,
  });
}

export function resetOfflineSettings(
  scope: ResetScope = "all",
): OfflineSettings {
  const current = loadOfflineSettings();
  if (scope === "all") return saveOfflineSettings(defaultOfflineSettings());
  if (scope === "tracking") {
    return saveOfflineSettings({
      ...current,
      disabledAgents: [],
      pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
    });
  }
  if (scope === "pricing") {
    return saveOfflineSettings({ ...current, pricingOverrides: {} });
  }
  return current;
}

export function getAppVersion(): string {
  try {
    if (typeof __TOKENLENS_VERSION__ === "string" && __TOKENLENS_VERSION__) {
      return __TOKENLENS_VERSION__;
    }
  } catch {
    /* test/runtime without Vite define */
  }
  return "0.1.0";
}

/** Merge server-persisted appearance defaults when localStorage has no entry. */
export function adoptServerAppearanceIfUnset(
  settings: TokenLensSettings | null | undefined,
): AppearancePreferences | null {
  if (!settings || hasStoredAppearancePreferences()) return null;
  const clean = saveAppearancePreferences(sanitizeAppearance(settings.appearance));
  applyAppearancePreferences(clean);
  return clean;
}

async function parseErrorResponse(response: Response, fallback: string): Promise<string> {
  try {
    const payload = await response.json() as { error?: unknown };
    if (typeof payload.error === "string" && payload.error) return payload.error;
  } catch {
    /* ignore */
  }
  return `${fallback} (${response.status})`;
}

export async function fetchServerSettings(): Promise<SettingsResponse | null> {
  try {
    const response = await fetch("/api/settings", {
      headers: { accept: "application/json" },
      cache: "no-store",
    });
    if (!response.ok) return null;
    const payload = await response.json() as SettingsResponse;
    return payload && payload.ok === true && payload.settings ? payload : null;
  } catch {
    return null;
  }
}

export async function patchServerSettings(patch: SettingsPatch): Promise<SettingsResponse> {
  const response = await fetch("/api/settings", {
    method: "PATCH",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(patch),
  });
  if (!response.ok) throw new Error(await parseErrorResponse(response, "Could not save settings"));
  return await response.json() as SettingsResponse;
}

export async function resetServerSettings(
  scope: ResetScope = "all",
): Promise<SettingsResponse> {
  const response = await fetch("/api/settings/reset", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ scope }),
  });
  if (!response.ok) throw new Error(await parseErrorResponse(response, "Could not reset settings"));
  return await response.json() as SettingsResponse;
}

export async function rescanServer(): Promise<RescanResponse> {
  const response = await fetch("/api/rescan?full=true", {
    method: "POST",
    headers: { accept: "application/json" },
  });
  if (!response.ok) throw new Error(await parseErrorResponse(response, "Could not rescan local agents"));
  return await response.json() as RescanResponse;
}
