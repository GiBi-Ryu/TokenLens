import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_APPEARANCE, DEFAULT_POLL_INTERVAL_MS } from "@tokenlens/shared/settings";
import {
  SettingsStore,
  parseResetScope,
  parseSettingsPatch,
} from "./config.ts";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "tokenlens-config-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});

describe("SettingsStore", () => {
  it("returns defaults when settings.json is absent or malformed", () => {
    const dir = tempDir();
    const store = new SettingsStore({ stateDir: dir });
    expect(store.filePath).toBe(path.join(dir, "settings.json"));
    expect(store.get()).toEqual({
      disabledAgents: [],
      pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
      pricingOverrides: {},
      appearance: { ...DEFAULT_APPEARANCE },
    });

    writeFileSync(store.filePath, "{not json");
    const reloaded = new SettingsStore({ stateDir: dir });
    expect(reloaded.get().disabledAgents).toEqual([]);
    expect(reloaded.get().pollIntervalMs).toBe(DEFAULT_POLL_INTERVAL_MS);
  });

  it("persists partial updates atomically with mode 0600 and reloads across instances", () => {
    const dir = tempDir();
    const store = new SettingsStore({ stateDir: dir });
    store.update({ pollIntervalMs: 60_000 });
    store.update({ disabledAgents: ["claude", "codex", "claude-code"] });
    store.update({
      pricingOverrides: {
        "gpt-5": { inputPerMillion: 2.5, outputPerMillion: 12, cacheReadPerMillion: 0.25 },
      },
    });
    store.update({ appearance: { theme: "light", accent: "violet", density: "comfortable" } });

    expect(existsSync(store.filePath)).toBe(true);
    if (process.platform !== "win32") {
      expect(statSync(store.filePath).mode & 0o777).toBe(0o600);
    }

    const disk = JSON.parse(readFileSync(store.filePath, "utf8")) as Record<string, unknown>;
    expect(disk).toMatchObject({
      disabledAgents: ["claude-code", "codex-cli"],
      pollIntervalMs: 60_000,
      pricingOverrides: {
        "gpt-5": { inputPerMillion: 2.5, outputPerMillion: 12, cacheReadPerMillion: 0.25 },
      },
      appearance: { theme: "light", accent: "violet", density: "comfortable" },
    });

    const reloaded = new SettingsStore({ stateDir: dir });
    expect(reloaded.get()).toEqual(store.get());
  });

  it("resets selected scopes without disturbing unrelated preferences", () => {
    const dir = tempDir();
    const store = new SettingsStore({ stateDir: dir });
    store.update({
      disabledAgents: ["claude-code"],
      pollIntervalMs: 30_000,
      pricingOverrides: {
        "claude-sonnet-4": { inputPerMillion: 1, outputPerMillion: 2 },
      },
      appearance: { theme: "light", accent: "rose", density: "comfortable" },
    });

    const pricingReset = store.reset("pricing");
    expect(pricingReset.pricingOverrides).toEqual({});
    expect(pricingReset.disabledAgents).toEqual(["claude-code"]);
    expect(pricingReset.pollIntervalMs).toBe(30_000);
    expect(pricingReset.appearance.accent).toBe("rose");

    const trackingReset = store.reset("tracking");
    expect(trackingReset.disabledAgents).toEqual([]);
    expect(trackingReset.pollIntervalMs).toBe(DEFAULT_POLL_INTERVAL_MS);
    expect(trackingReset.appearance.accent).toBe("rose");

    const appearanceReset = store.reset("appearance");
    expect(appearanceReset.appearance).toEqual(DEFAULT_APPEARANCE);

    const allReset = store.reset("all");
    expect(allReset).toEqual({
      disabledAgents: [],
      pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
      pricingOverrides: {},
      appearance: { ...DEFAULT_APPEARANCE },
    });
  });
});

describe("parseSettingsPatch", () => {
  it("normalizes legacy agent aliases and accepts partial settings", () => {
    const parsed = parseSettingsPatch({
      disabledAgents: ["claude", "codex", "claude-code"],
      pollIntervalMs: 300_000,
      pricingOverrides: {
        "claude-sonnet-4": {
          inputPerMillion: 0,
          outputPerMillion: 5.5,
          cacheReadPerMillion: 0.1,
          cacheWritePerMillion: 0.2,
        },
      },
      appearance: { theme: "system", accent: "amber", density: "compact" },
      density: "comfortable",
    });
    expect(parsed).toEqual({
      ok: true,
      patch: {
        disabledAgents: ["claude-code", "codex-cli"],
        pollIntervalMs: 300_000,
        pricingOverrides: {
          "claude-sonnet-4": {
            inputPerMillion: 0,
            outputPerMillion: 5.5,
            cacheReadPerMillion: 0.1,
            cacheWritePerMillion: 0.2,
          },
        },
        appearance: { theme: "system", accent: "amber", density: "comfortable" },
      },
    });
  });

  it("rejects invalid agents, poll intervals, prices, and unknown fields", () => {
    expect(parseSettingsPatch(null).ok).toBe(false);
    expect(parseSettingsPatch({ disabledAgents: "claude-code" }).ok).toBe(false);
    expect(parseSettingsPatch({ disabledAgents: ["not-an-agent"] }).ok).toBe(false);
    expect(parseSettingsPatch({ pollIntervalMs: -1 }).ok).toBe(false);
    expect(parseSettingsPatch({ pollIntervalMs: 1.5 }).ok).toBe(false);
    expect(parseSettingsPatch({ pollIntervalMs: "5000" }).ok).toBe(false);
    expect(parseSettingsPatch({ unknown: true }).ok).toBe(false);
    expect(
      parseSettingsPatch({
        pricingOverrides: { "gpt-5": { inputPerMillion: -1, outputPerMillion: 2 } },
      }).ok,
    ).toBe(false);
    expect(
      parseSettingsPatch({
        pricingOverrides: { "gpt-5": { inputPerMillion: Number.NaN, outputPerMillion: 2 } },
      }).ok,
    ).toBe(false);
    expect(
      parseSettingsPatch({
        pricingOverrides: { "gpt-5": { inputPerMillion: 1, outputPerMillion: 2, extra: 3 } },
      }).ok,
    ).toBe(false);
    expect(parseSettingsPatch({ appearance: { theme: "neon" } }).ok).toBe(false);
  });

  it("parses reset scopes", () => {
    expect(parseResetScope(undefined)).toEqual({ ok: true, scope: "all" });
    expect(parseResetScope({})).toEqual({ ok: true, scope: "all" });
    expect(parseResetScope({ scope: "pricing" })).toEqual({ ok: true, scope: "pricing" });
    expect(parseResetScope({ scope: "bogus" }).ok).toBe(false);
  });
});
