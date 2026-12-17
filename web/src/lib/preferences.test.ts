import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_APPEARANCE } from "@tokenlens/shared/settings";
import {
  APPEARANCE_STORAGE_KEY,
  OFFLINE_SETTINGS_STORAGE_KEY,
  applyAppearancePreferences,
  defaultOfflineSettings,
  getAppVersion,
  hasStoredAppearancePreferences,
  loadAppearancePreferences,
  loadOfflineSettings,
  resetOfflineSettings,
  resetPreferences,
  resolveThemePreference,
  saveAppearancePreferences,
  saveOfflineSettings,
  updateOfflineSettings,
} from "./preferences";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    },
  };
}

const originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  "localStorage",
);

let memoryStorage: Storage;

beforeEach(() => {
  memoryStorage = createMemoryStorage();
  Object.defineProperty(globalThis, "localStorage", {
    value: memoryStorage,
    configurable: true,
    writable: true,
  });
});

afterEach(() => {
  if (originalLocalStorageDescriptor) {
    Object.defineProperty(globalThis, "localStorage", originalLocalStorageDescriptor);
  } else {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  }
});

describe("appearance preferences", () => {
  it("defaults to Dark + Emerald + Compact when storage is empty", () => {
    expect(loadAppearancePreferences()).toEqual({
      theme: "dark",
      accent: "emerald",
      density: "compact",
    });
    expect(hasStoredAppearancePreferences()).toBe(false);
  });

  it("persists and reloads appearance preferences", () => {
    const saved = saveAppearancePreferences({
      theme: "light",
      accent: "violet",
      density: "comfortable",
    });
    expect(saved).toEqual({ theme: "light", accent: "violet", density: "comfortable" });
    expect(hasStoredAppearancePreferences()).toBe(true);
    expect(loadAppearancePreferences()).toEqual(saved);
    expect(JSON.parse(memoryStorage.getItem(APPEARANCE_STORAGE_KEY) ?? "{}")).toEqual(saved);
  });

  it("sanitizes invalid stored values back to defaults", () => {
    memoryStorage.setItem(
      APPEARANCE_STORAGE_KEY,
      JSON.stringify({ theme: "neon", accent: "chartreuse", density: "huge" }),
    );
    expect(loadAppearancePreferences()).toEqual(DEFAULT_APPEARANCE);
    memoryStorage.setItem(APPEARANCE_STORAGE_KEY, "{broken json");
    expect(loadAppearancePreferences()).toEqual(DEFAULT_APPEARANCE);
  });

  it("resetPreferences restores defaults and persists them", () => {
    saveAppearancePreferences({ theme: "system", accent: "rose", density: "comfortable" });
    const reset = resetPreferences();
    expect(reset).toEqual(DEFAULT_APPEARANCE);
    expect(loadAppearancePreferences()).toEqual(DEFAULT_APPEARANCE);
  });

  it("applies data attributes and resolves System via matchMedia", () => {
    const attrs: Record<string, string> = {};
    const root = {
      setAttribute: (name: string, value: string) => {
        attrs[name] = value;
      },
    };
    const dark = applyAppearancePreferences(
      { theme: "dark", accent: "blue", density: "comfortable" },
      { root },
    );
    expect(dark).toBe("dark");
    expect(attrs).toEqual({
      "data-theme": "dark",
      "data-accent": "blue",
      "data-density": "comfortable",
    });

    const light = applyAppearancePreferences(
      { theme: "light", accent: "amber", density: "compact" },
      { root },
    );
    expect(light).toBe("light");
    expect(attrs["data-theme"]).toBe("light");
    expect(attrs["data-accent"]).toBe("amber");
    expect(attrs["data-density"]).toBe("compact");

    const systemLight = applyAppearancePreferences(
      { theme: "system", accent: "emerald", density: "compact" },
      { root, matchMedia: () => ({ matches: false }) },
    );
    expect(systemLight).toBe("light");
    expect(attrs["data-theme"]).toBe("light");

    const systemDark = applyAppearancePreferences(
      { theme: "system", accent: "emerald", density: "compact" },
      { root, matchMedia: () => ({ matches: true }) },
    );
    expect(systemDark).toBe("dark");
    expect(attrs["data-theme"]).toBe("dark");
    expect(resolveThemePreference("system", false)).toBe("light");
    expect(resolveThemePreference("system", true)).toBe("dark");
  });
});

describe("offline settings fallback", () => {
  it("persists tracking and pricing preferences in localStorage", () => {
    expect(defaultOfflineSettings()).toEqual({
      disabledAgents: [],
      pollIntervalMs: 15_000,
      pricingOverrides: {},
    });
    const saved = saveOfflineSettings({
      disabledAgents: ["claude-code"],
      pollIntervalMs: 60_000,
      pricingOverrides: {
        "gpt-5": { inputPerMillion: 2, outputPerMillion: 8, cacheReadPerMillion: 0.2 },
      },
    });
    expect(loadOfflineSettings()).toEqual(saved);
    expect(JSON.parse(memoryStorage.getItem(OFFLINE_SETTINGS_STORAGE_KEY) ?? "{}")).toEqual(saved);

    const updated = updateOfflineSettings({ pollIntervalMs: 0 });
    expect(updated.disabledAgents).toEqual(["claude-code"]);
    expect(updated.pollIntervalMs).toBe(0);
    expect(updated.pricingOverrides["gpt-5"]?.inputPerMillion).toBe(2);
  });

  it("resets pricing and tracking scopes independently", () => {
    saveOfflineSettings({
      disabledAgents: ["codex-cli"],
      pollIntervalMs: 300_000,
      pricingOverrides: {
        "gpt-5": { inputPerMillion: 2, outputPerMillion: 8 },
      },
    });
    const pricingReset = resetOfflineSettings("pricing");
    expect(pricingReset.pricingOverrides).toEqual({});
    expect(pricingReset.disabledAgents).toEqual(["codex-cli"]);
    expect(pricingReset.pollIntervalMs).toBe(300_000);

    const trackingReset = resetOfflineSettings("tracking");
    expect(trackingReset.disabledAgents).toEqual([]);
    expect(trackingReset.pollIntervalMs).toBe(15_000);

    const allReset = resetOfflineSettings("all");
    expect(allReset).toEqual(defaultOfflineSettings());
  });

  it("provides a non-empty app version fallback", () => {
    expect(getAppVersion().length).toBeGreaterThan(0);
  });
});
