import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { AgentSession, NormalizedUsage, OverviewStats } from "@tokenlens/shared";
import { SESSION_CSV_COLUMNS } from "@tokenlens/shared/export";
import { DEFAULT_APPEARANCE, DEFAULT_POLL_INTERVAL_MS } from "@tokenlens/shared/settings";
import { startServer, type StartedServer } from "./index.ts";
import { findModelPricing, estimateCostUsd } from "./pricing.ts";

const FIXTURES = path.join(process.cwd(), "src/__fixtures__");
const tempDirs: string[] = [];
const servers: StartedServer[] = [];
const savedEnv: Record<string, string | undefined> = {};
const ENV_KEYS = [
  "TOKENLENS_DIR",
  "TOKENLENS_POLL_MS",
  "OPENCODE_DB",
  "CLAUDE_DATA_DIR",
  "CODEX_DATA_DIR",
  "GEMINI_DATA_DIR",
] as const;

beforeAll(() => {
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
});

afterAll(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

afterEach(async () => {
  for (const server of servers.splice(0)) {
    try {
      await server.close();
    } catch {
      /* ignore */
    }
  }
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});

interface TestEnv {
  root: string;
  homeDir: string;
  stateDir: string;
  claudeProjects: string;
  opencodeDb: string;
}

const SPECIAL_TITLE = 'Fix "quotes", commas\nand newlines';

function createOpencodeFixture(dbPath: string): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE session_v2 (
        id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, slug TEXT,
        directory TEXT, title TEXT, version TEXT, cost REAL DEFAULT 0,
        tokens_input INTEGER DEFAULT 0, tokens_output INTEGER DEFAULT 0,
        tokens_reasoning INTEGER DEFAULT 0, tokens_cache_read INTEGER DEFAULT 0,
        tokens_cache_write INTEGER DEFAULT 0, agent TEXT, model TEXT,
        time_created INTEGER, time_updated INTEGER
      );
    `);
    db.prepare(
      `INSERT INTO session_v2 (id, project_id, slug, directory, title, version, cost,
         tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write,
         agent, model, time_created, time_updated)
       VALUES ('ses_pricing', 'p1', 'pricing-slug', '/demo/pricing', ?, '2', 0,
         1000000, 0, 0, 0, 0, 'build', ?, ?, ?)`,
    ).run(
      SPECIAL_TITLE,
      JSON.stringify({ id: "gpt-5" }),
      1_700_000_000_000,
      1_700_000_001_000,
    );
  } finally {
    db.close();
  }
}

function createFixtureEnv(withFixtures = true): TestEnv {
  const root = mkdtempSync(path.join(tmpdir(), "tokenlens-settings-api-"));
  tempDirs.push(root);
  const homeDir = path.join(root, "home");
  const stateDir = path.join(root, "state");
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  const claudeProjects = path.join(homeDir, ".claude", "projects");
  const opencodeDb = path.join(homeDir, "opencode.db");
  if (withFixtures) {
    cpSync(path.join(FIXTURES, "claude", "projects"), claudeProjects, { recursive: true });
    cpSync(path.join(FIXTURES, "codex", "sessions"), path.join(homeDir, ".codex", "sessions"), { recursive: true });
    cpSync(path.join(FIXTURES, "gemini", "tmp"), path.join(homeDir, ".gemini", "tmp"), { recursive: true });
    createOpencodeFixture(opencodeDb);
  }
  return { root, homeDir, stateDir, claudeProjects, opencodeDb };
}

async function startTestServer(
  env: TestEnv,
  extra: Parameters<typeof startServer>[0] = {},
): Promise<StartedServer> {
  const isolatedEnv: Record<string, string | undefined> = {
    ...process.env,
    HOME: env.homeDir,
    USERPROFILE: env.homeDir,
    APPDATA: path.join(env.homeDir, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(env.homeDir, "AppData", "Local"),
    ProgramFiles: path.join(env.homeDir, "Program Files"),
    "ProgramFiles(x86)": path.join(env.homeDir, "Program Files (x86)"),
    ProgramData: path.join(env.homeDir, "ProgramData"),
    XDG_DATA_HOME: path.join(env.homeDir, ".local", "share"),
    XDG_CONFIG_HOME: path.join(env.homeDir, ".config"),
    XDG_CACHE_HOME: path.join(env.homeDir, ".cache"),
    XDG_BIN_HOME: undefined,
    ChocolateyInstall: undefined,
    NVM_HOME: undefined,
    NVM_SYMLINK: undefined,
    FNM_DIR: undefined,
    VOLTA_HOME: undefined,
    WSL_DISTRO_NAME: undefined,
    WSL_INTEROP: undefined,
    TOKENLENS_DIR: env.homeDir,
    // Keep the "missing source directories" fixture isolated from agent
    // binaries that may be on the host PATH.
    PATH: "",
  };
  const server = await startServer({
    port: 0,
    host: "127.0.0.1",
    dataDir: env.homeDir,
    stateDir: env.stateDir,
    indexDbPath: path.join(env.stateDir, "index.db"),
    pollMs: 0,
    isWsl: false,
    extraDirs: [],
    env: isolatedEnv,
    version: "9.9.9-settings-test",
    ...extra,
  });
  servers.push(server);
  return server;
}

async function requestJson<T>(
  url: string,
  init?: RequestInit,
): Promise<{ status: number; body: T }> {
  const response = await fetch(url, init);
  const body = await response.json() as T;
  return { status: response.status, body };
}

function hashDirectory(dir: string): string {
  const hash = createHash("sha256");
  const walk = (current: string): void => {
    if (!existsSync(current)) return;
    const stat = statSync(current);
    if (stat.isFile()) {
      hash.update(current);
      hash.update(readFileSync(current));
      return;
    }
    if (!stat.isDirectory()) return;
    for (const name of readdirSync(current).sort()) {
      walk(path.join(current, name));
    }
  };
  walk(dir);
  return hash.digest("hex");
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

describe("settings API", () => {
  it("exposes settings, persists partial updates + appearance, and applies resets", async () => {
    const env = createFixtureEnv();
    const server = await startTestServer(env);
    const base = server.url;

    const initial = await requestJson<Record<string, unknown>>(`${base}/api/settings`);
    expect(initial.status).toBe(200);
    expect(initial.body.ok).toBe(true);
    expect(initial.body.demoMode).toBe(false);
    expect(initial.body.version).toBe("9.9.9-settings-test");
    expect(initial.body.stateDir).toBe(env.stateDir);
    expect(initial.body.settingsPath).toBe(path.join(env.stateDir, "settings.json"));
    expect(initial.body.indexDbConnected).toBe(true);
    expect(initial.body.settings).toEqual({
      disabledAgents: [],
      pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
      pricingOverrides: {},
      appearance: { ...DEFAULT_APPEARANCE },
    });

    const agents = initial.body.agents as Array<Record<string, unknown>>;
    expect(agents).toHaveLength(53);
    expect(agents.find((a) => a.id === "claude-code")?.status).toBe("active");
    expect(agents.find((a) => a.id === "opencode")?.status).toBe("active");
    const sources = initial.body.dataSources as Array<Record<string, unknown>>;
    expect(sources.some((s) => s.agentId === "claude-code" && s.status === "accessible")).toBe(true);
    expect((initial.body.tracking as Record<string, unknown>).activeAgentCount).toBeGreaterThanOrEqual(4);

    const patched = await requestJson<Record<string, unknown>>(`${base}/api/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        pollIntervalMs: 30_000,
        disabledAgents: ["claude-code"],
        appearance: { theme: "light", accent: "violet", density: "comfortable" },
      }),
    });
    expect(patched.status).toBe(200);
    expect(patched.body.settings).toMatchObject({
      pollIntervalMs: 30_000,
      disabledAgents: ["claude-code"],
      appearance: { theme: "light", accent: "violet", density: "comfortable" },
    });
    expect((patched.body.tracking as Record<string, unknown>).effectivePollIntervalMs).toBe(30_000);
    expect((patched.body.tracking as Record<string, unknown>).pollingActive).toBe(true);

    const disabledAgent = (patched.body.agents as Array<Record<string, unknown>>).find(
      (a) => a.id === "claude-code",
    );
    expect(disabledAgent?.disabled).toBe(true);

    const claudeSessions = await requestJson<{ sessions: AgentSession[]; count: number }>(
      `${base}/api/sessions?agent=claude-code`,
    );
    expect(claudeSessions.body.count).toBe(0);
    const allSessions = await requestJson<{ sessions: AgentSession[] }>(`${base}/api/sessions`);
    expect(allSessions.body.sessions.some((s) => s.agent === "claude-code")).toBe(false);

    const invalid = await requestJson<{ ok: boolean; error: string }>(`${base}/api/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pollIntervalMs: -4 }),
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.ok).toBe(false);

    const settingsFile = path.join(env.stateDir, "settings.json");
    expect(existsSync(settingsFile)).toBe(true);
    if (process.platform !== "win32") {
      expect(statSync(settingsFile).mode & 0o777).toBe(0o600);
    }
    const persisted = JSON.parse(readFileSync(settingsFile, "utf8")) as Record<string, unknown>;
    expect(persisted).toMatchObject({
      disabledAgents: ["claude-code"],
      pollIntervalMs: 30_000,
      appearance: { theme: "light", accent: "violet", density: "comfortable" },
    });

    await server.close();
    servers.pop();

    const restarted = await startTestServer(env, { pollMs: undefined });
    const afterRestart = await requestJson<Record<string, unknown>>(`${restarted.url}/api/settings`);
    expect(afterRestart.body.settings).toMatchObject({
      disabledAgents: ["claude-code"],
      pollIntervalMs: 30_000,
      appearance: { theme: "light", accent: "violet", density: "comfortable" },
    });

    const reset = await requestJson<Record<string, unknown>>(`${restarted.url}/api/settings/reset`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scope: "appearance" }),
    });
    expect(reset.status).toBe(200);
    expect(reset.body.settings).toMatchObject({
      appearance: { ...DEFAULT_APPEARANCE },
      disabledAgents: ["claude-code"],
      pollIntervalMs: 30_000,
    });
  }, 30_000);

  it("excludes disabled agents from scans without touching source fixtures, and restores on re-enable", async () => {
    const env = createFixtureEnv();
    const server = await startTestServer(env);
    const base = server.url;

    const before = await requestJson<{ sessions: AgentSession[]; count: number }>(
      `${base}/api/sessions?agent=claude-code`,
    );
    const initialClaudeCount = before.body.count;
    expect(initialClaudeCount).toBeGreaterThan(0);

    const disable = await requestJson<Record<string, unknown>>(`${base}/api/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ disabledAgents: ["claude-code"] }),
    });
    expect(disable.status).toBe(200);

    // Add a new Claude session to the temp fixture while the agent is disabled.
    const originalFile = path.join(
      env.claudeProjects,
      "-tmp-demo-project",
      "11111111-1111-4111-8111-111111111111.jsonl",
    );
    const newFile = path.join(
      env.claudeProjects,
      "-tmp-demo-project",
      "22222222-2222-4222-8222-222222222222.jsonl",
    );
    writeFileSync(
      newFile,
      readFileSync(originalFile, "utf8").replaceAll("claude-fixture-1", "claude-fixture-2"),
    );
    const fixtureHashBeforeRescan = hashDirectory(env.claudeProjects);
    const opencodeHashBefore = createHash("sha256").update(readFileSync(env.opencodeDb)).digest("hex");

    const rescan = await requestJson<Record<string, unknown>>(`${base}/api/rescan`, { method: "POST" });
    expect(rescan.status).toBe(200);
    expect(rescan.body.ok).toBe(true);

    const whileDisabled = await requestJson<{ sessions: AgentSession[]; count: number }>(
      `${base}/api/sessions?agent=claude-code`,
    );
    expect(whileDisabled.body.count).toBe(0);
    // Source fixtures are never mutated by scanning.
    expect(hashDirectory(env.claudeProjects)).toBe(fixtureHashBeforeRescan);
    expect(createHash("sha256").update(readFileSync(env.opencodeDb)).digest("hex")).toBe(opencodeHashBefore);

    const enable = await requestJson<Record<string, unknown>>(`${base}/api/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ disabledAgents: [] }),
    });
    expect(enable.status).toBe(200);
    const rescanAgain = await requestJson<Record<string, unknown>>(`${base}/api/rescan`, { method: "POST" });
    expect(rescanAgain.status).toBe(200);
    const afterEnable = await requestJson<{ sessions: AgentSession[]; count: number }>(
      `${base}/api/sessions?agent=claude-code`,
    );
    expect(afterEnable.body.count).toBe(initialClaudeCount + 1);
    expect(hashDirectory(env.claudeProjects)).toBe(fixtureHashBeforeRescan);
  }, 30_000);

  it("re-prices sessions/usage/overview with pricing overrides and resets with zero data loss", async () => {
    const env = createFixtureEnv();
    const server = await startTestServer(env);
    const base = server.url;
    const countsBefore = server.indexDb!.counts();
    const sessionsBefore = server.indexDb!.listSessions({}).map((s) => s.id).sort();

    const baselineSession = await requestJson<{ sessions: AgentSession[] }>(
      `${base}/api/sessions?agent=opencode&model=gpt-5`,
    );
    expect(baselineSession.body.sessions).toHaveLength(1);
    const baselineCost = baselineSession.body.sessions[0]!.estimatedCostUsd;
    expect(baselineCost).toBeCloseTo(1.25, 8);

    const baselineOverview = await requestJson<OverviewStats>(
      `${base}/api/overview?agent=opencode&model=gpt-5`,
    );
    expect(baselineOverview.body.estimatedCostUsd).toBeCloseTo(1.25, 8);

    const baselineUsage = await requestJson<{ usage: NormalizedUsage[] }>(
      `${base}/api/usage?agent=opencode&model=gpt-5`,
    );
    expect(baselineUsage.body.usage).toHaveLength(1);
    expect(baselineUsage.body.usage[0]!.cost).toBeCloseTo(1.25, 8);

    const overridden = await requestJson<Record<string, unknown>>(`${base}/api/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        pricingOverrides: {
          "gpt-5": {
            inputPerMillion: 10,
            outputPerMillion: 20,
            cacheReadPerMillion: 1,
            cacheWritePerMillion: 2,
          },
        },
        appearance: { theme: "light" },
      }),
    });
    expect(overridden.status).toBe(200);
    expect((overridden.body.pricing as Record<string, unknown>).overrideCount).toBe(1);

    const pricedSession = await requestJson<{ sessions: AgentSession[] }>(
      `${base}/api/sessions?agent=opencode&model=gpt-5`,
    );
    expect(pricedSession.body.sessions[0]!.estimatedCostUsd).toBeCloseTo(10, 8);

    const pricedOverview = await requestJson<OverviewStats>(
      `${base}/api/overview?agent=opencode&model=gpt-5`,
    );
    expect(pricedOverview.body.estimatedCostUsd).toBeCloseTo(10, 8);
    expect(pricedOverview.body.byAgent?.[0]?.costUsd).toBeCloseTo(10, 8);
    expect(pricedOverview.body.byModel?.[0]?.costUsd).toBeCloseTo(10, 8);

    const pricedUsage = await requestJson<{ usage: NormalizedUsage[] }>(
      `${base}/api/usage?agent=opencode&model=gpt-5`,
    );
    expect(pricedUsage.body.usage[0]!.cost).toBeCloseTo(10, 8);

    const resetPricing = await requestJson<Record<string, unknown>>(`${base}/api/settings/reset`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scope: "pricing" }),
    });
    expect(resetPricing.status).toBe(200);
    expect(resetPricing.body.settings).toMatchObject({
      pricingOverrides: {},
      appearance: { theme: "light" },
    });

    const defaultSession = await requestJson<{ sessions: AgentSession[] }>(
      `${base}/api/sessions?agent=opencode&model=gpt-5`,
    );
    expect(defaultSession.body.sessions[0]!.estimatedCostUsd).toBeCloseTo(1.25, 8);
    expect(findModelPricing("gpt-5")).toMatchObject({ input: 1.25, output: 10 });
    expect(estimateCostUsd("gpt-5", { input: 1_000_000 })).toBeCloseTo(1.25, 10);

    // Reset all preferences: indexed sessions/usage are completely untouched.
    const resetAll = await requestJson<Record<string, unknown>>(`${base}/api/settings/reset`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(resetAll.status).toBe(200);
    expect(resetAll.body.settings).toMatchObject({
      disabledAgents: [],
      pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
      pricingOverrides: {},
      appearance: { ...DEFAULT_APPEARANCE },
    });
    expect(server.indexDb!.counts()).toEqual(countsBefore);
    expect(server.indexDb!.listSessions({}).map((s) => s.id).sort()).toEqual(sessionsBefore);
    const afterResetOverview = await requestJson<OverviewStats>(`${base}/api/overview?agent=opencode&model=gpt-5`);
    expect(afterResetOverview.body.estimatedCostUsd).toBeCloseTo(1.25, 8);
  }, 30_000);

  it("exports valid RFC-4180 CSV and JSON while excluding disabled agents", async () => {
    const env = createFixtureEnv();
    const server = await startTestServer(env);
    const base = server.url;
    const claudeCount = (
      await requestJson<{ sessions: AgentSession[] }>(`${base}/api/sessions?agent=claude-code`)
    ).body.sessions.length;
    expect(claudeCount).toBeGreaterThan(0);

    await requestJson(`${base}/api/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ disabledAgents: ["claude-code"] }),
    });

    const csvResponse = await fetch(`${base}/api/export?format=csv`);
    expect(csvResponse.status).toBe(200);
    expect(csvResponse.headers.get("content-type")).toContain("text/csv");
    expect(csvResponse.headers.get("content-disposition")).toMatch(
      /attachment; filename="tokenlens-usage-\d{4}-\d{2}-\d{2}\.csv"/,
    );
    const csvText = await csvResponse.text();
    const rows = parseCsv(csvText);
    expect(rows[0]).toEqual([...SESSION_CSV_COLUMNS]);
    const headerIndex = new Map(rows[0]!.map((name, index) => [name, index]));
    const dataRows = rows.slice(1).filter((row) => row.length > 1 || row[0]);
    expect(dataRows.length).toBeGreaterThan(0);
    expect(dataRows.some((row) => row[headerIndex.get("agent")!] === "claude-code")).toBe(false);

    const opencodeRow = dataRows.find((row) => row[headerIndex.get("agent")!] === "opencode");
    expect(opencodeRow).toBeDefined();
    expect(opencodeRow![headerIndex.get("title")!]).toBe(SPECIAL_TITLE);
    expect(Number(opencodeRow![headerIndex.get("total_tokens")!])).toBe(1_000_000);
    expect(Number(opencodeRow![headerIndex.get("estimated_cost_usd")!])).toBeCloseTo(1.25, 8);

    const jsonResponse = await fetch(`${base}/api/export?format=json`);
    expect(jsonResponse.status).toBe(200);
    expect(jsonResponse.headers.get("content-type")).toContain("application/json");
    expect(jsonResponse.headers.get("content-disposition")).toMatch(
      /attachment; filename="tokenlens-usage-\d{4}-\d{2}-\d{2}\.json"/,
    );
    const payload = await jsonResponse.json() as {
      application: string;
      formatVersion: number;
      version: string;
      exportedAt: string;
      sessionCount: number;
      totalTokens: number;
      estimatedCostUsd: number;
      sessions: AgentSession[];
    };
    expect(payload.application).toBe("TokenLens");
    expect(payload.formatVersion).toBe(1);
    expect(payload.version).toBe("9.9.9-settings-test");
    expect(Number.isNaN(Date.parse(payload.exportedAt))).toBe(false);
    expect(payload.sessionCount).toBe(payload.sessions.length);
    expect(payload.sessionCount).toBe(dataRows.length);
    expect(payload.sessions.some((session) => session.agent === "claude-code")).toBe(false);
    expect(payload.sessions.find((session) => session.agent === "opencode")?.title).toBe(SPECIAL_TITLE);
    expect(payload.sessions.find((session) => session.agent === "opencode")?.estimatedCostUsd).toBeCloseTo(1.25, 8);

    const badFormat = await requestJson<{ ok: boolean; error: string }>(
      `${base}/api/export?format=xml`,
    );
    expect(badFormat.status).toBe(400);
    expect(badFormat.body.ok).toBe(false);
  }, 30_000);

  it("handles missing and inaccessible source directories gracefully", async () => {
    // Missing sources: empty temp home.
    const empty = createFixtureEnv(false);
    const emptyServer = await startTestServer(empty);
    const emptySettings = await requestJson<Record<string, unknown>>(
      `${emptyServer.url}/api/settings`,
    );
    expect(emptySettings.status).toBe(200);
    expect(emptySettings.body.ok).toBe(true);
    expect(emptySettings.body.dataSources).toEqual([]);
    expect((emptySettings.body.tracking as Record<string, unknown>).detectedAgentCount).toBe(0);
    const emptyCsv = await (await fetch(`${emptyServer.url}/api/export?format=csv`)).text();
    expect(emptyCsv).toBe(`${SESSION_CSV_COLUMNS.join(",")}\r\n`);
    const emptyJson = await (await fetch(`${emptyServer.url}/api/export?format=json`)).json() as {
      sessionCount: number;
      sessions: unknown[];
    };
    expect(emptyJson.sessionCount).toBe(0);
    expect(emptyJson.sessions).toEqual([]);

    // Inaccessible after detection (chmod 000) and then missing (renamed away).
    if (process.platform !== "win32") {
      const env = createFixtureEnv();
      const server = await startTestServer(env);
      const base = server.url;
      const initial = await requestJson<{ dataSources: Array<Record<string, unknown>> }>(
        `${base}/api/settings`,
      );
      expect(
        initial.body.dataSources.find((s) => s.agentId === "claude-code")?.status,
      ).toBe("accessible");

      chmodSync(env.claudeProjects, 0o000);
      try {
        const inaccessible = await requestJson<{ dataSources: Array<Record<string, unknown>> }>(
          `${base}/api/settings`,
        );
        const source = inaccessible.body.dataSources.find((s) => s.agentId === "claude-code");
        expect(source?.status).toBe("unavailable");
      } finally {
        chmodSync(env.claudeProjects, 0o755);
      }

      const moved = path.join(env.root, "moved-claude-projects");
      renameSync(env.claudeProjects, moved);
      const missing = await requestJson<{ dataSources: Array<Record<string, unknown>> }>(
        `${base}/api/settings`,
      );
      const missingSource = missing.body.dataSources.find((s) => s.agentId === "claude-code");
      // detections cache the path; probing reports it missing once it disappears.
      expect(missingSource?.status).toBe("missing");
    }
  }, 30_000);

  it("keeps demo mode settings functional without scanning or failing", async () => {
    const env = createFixtureEnv(false);
    const server = await startServer({
      port: 0,
      host: "127.0.0.1",
      demoMode: true,
      stateDir: env.stateDir,
      indexDbPath: ":memory:",
    });
    servers.push(server);
    const base = server.url;
    const settings = await requestJson<Record<string, unknown>>(`${base}/api/settings`);
    expect(settings.status).toBe(200);
    expect(settings.body.demoMode).toBe(true);
    expect((settings.body.tracking as Record<string, unknown>).mode).toBe("demo");
    expect(settings.body.dataSources).toEqual([]);

    const patched = await requestJson<Record<string, unknown>>(`${base}/api/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pollIntervalMs: 60_000, disabledAgents: ["codex-cli"] }),
    });
    expect(patched.status).toBe(200);
    expect(patched.body.settings).toMatchObject({
      pollIntervalMs: 60_000,
      disabledAgents: ["codex-cli"],
    });

    const rescan = await requestJson<Record<string, unknown>>(`${base}/api/rescan`, { method: "POST" });
    expect(rescan.status).toBe(200);
    expect(rescan.body.ok).toBe(true);
    expect(rescan.body.demo).toBe(true);

    const csv = await fetch(`${base}/api/export?format=csv`);
    expect(csv.status).toBe(200);
    expect(await csv.text()).toBe(`${SESSION_CSV_COLUMNS.join(",")}\r\n`);
    const json = await fetch(`${base}/api/export?format=json`);
    expect(json.status).toBe(200);
    const payload = await json.json() as { sessionCount: number; sessions: unknown[] };
    expect(payload.sessionCount).toBe(0);
    expect(payload.sessions).toEqual([]);
  }, 30_000);
});
