import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadAllSessions } from "./index.ts";

const FIXTURES = join(process.cwd(), "src/__fixtures__");
const CLAUDE_PROJECTS = join(FIXTURES, "claude/projects");
const CODEX_SESSIONS = join(FIXTURES, "codex/sessions");
const GEMINI_TMP = join(FIXTURES, "gemini/tmp");

let workDir: string;
let opencodeDbPath: string;
let brokenDbPath: string;
let emptyHome: string;

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), "tokenlens-registry-test-"));
  emptyHome = mkdtempSync(join(tmpdir(), "tokenlens-registry-home-"));
  opencodeDbPath = join(workDir, "opencode.db");
  const db = new DatabaseSync(opencodeDbPath);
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
         tokens_input, tokens_output, agent, model, time_created, time_updated)
       VALUES ('ses_registry', 'p1', 'slug', '/demo/registry', 'Registry fixture', '2', 0,
         1000, 100, 'build', ?, ?, ?)`,
    ).run(
      JSON.stringify({ id: "hy4-flash" }),
      1_700_000_000_000,
      1_700_000_001_000,
    );
  } finally {
    db.close();
  }
  brokenDbPath = join(workDir, "broken.db");
  writeFileSync(brokenDbPath, "this is not a sqlite database");
});

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
  rmSync(emptyHome, { recursive: true, force: true });
});

describe("loadAllSessions registry", () => {
  it("merges all four agents, dedupes overlaps, sorts newest-first, reports sources", () => {
    const { sessions, sources } = loadAllSessions({
      opencode: { dbPath: opencodeDbPath },
      // Same Claude root twice on purpose: must still yield one session.
      claude: { roots: [CLAUDE_PROJECTS, CLAUDE_PROJECTS] },
      codex: { roots: [CODEX_SESSIONS] },
      gemini: { roots: [GEMINI_TMP] },
      env: {},
    });

    expect(sources.map((s) => s.agent)).toEqual(["opencode", "claude-code", "codex-cli", "gemini-cli"]);
    expect(sources.every((s) => s.found)).toBe(true);
    const countFor = (agent: string): number =>
      sources.find((s) => s.agent === agent)?.sessionCount ?? -1;
    expect(countFor("opencode")).toBe(1);
    expect(countFor("claude-code")).toBe(1);
    expect(countFor("codex-cli")).toBe(2);
    expect(countFor("gemini-cli")).toBe(2);

    expect(sessions).toHaveLength(6);
    expect(new Set(sessions.map((s) => `${s.agent}:${s.id}`)).size).toBe(6);
    expect(new Set(sessions.map((s) => s.agent))).toEqual(
      new Set(["opencode", "claude-code", "codex-cli", "gemini-cli"]),
    );
    // Newest first by updatedAt (gemini-fixture-2 is the newest fixture).
    expect(sessions[0]?.id).toBe("gemini-fixture-2");
    for (let i = 1; i < sessions.length; i += 1) {
      expect(sessions[i - 1]!.updatedAt >= sessions[i]!.updatedAt).toBe(true);
    }
    // hy4-flash pricing flows through OpenCode cost estimation.
    const opencode = sessions.find((s) => s.agent === "opencode")!;
    expect(opencode.estimatedCostUsd).toBeCloseTo(
      (1000 * 0.07 + 100 * 0.281) / 1_000_000,
      12,
    );
  });

  it("returns empty sessions and not-found sources when nothing exists anywhere", () => {
    const missing = join(workDir, "does-not-exist");
    const { sessions, sources } = loadAllSessions({
      opencode: { homeDir: emptyHome },
      claude: { roots: [missing], homeDir: emptyHome },
      codex: { roots: [missing], homeDir: emptyHome },
      gemini: { roots: [missing], homeDir: emptyHome },
      env: {},
      homeDir: emptyHome,
    });
    expect(sessions).toEqual([]);
    expect(sources).toHaveLength(4);
    expect(sources.every((s) => !s.found && s.sessionCount === 0)).toBe(true);
  });

  it("survives a broken OpenCode database without losing the other agents", () => {
    const { sessions, sources } = loadAllSessions({
      opencode: { dbPath: brokenDbPath },
      claude: { roots: [CLAUDE_PROJECTS] },
      codex: { roots: [CODEX_SESSIONS] },
      gemini: { roots: [GEMINI_TMP] },
      env: {},
    });
    expect(sources.find((s) => s.agent === "opencode")?.sessionCount).toBe(0);
    expect(sessions.length).toBeGreaterThan(0);
    expect(sessions.some((s) => s.agent === "claude-code")).toBe(true);
    expect(sessions.some((s) => s.agent === "codex-cli")).toBe(true);
    expect(sessions.some((s) => s.agent === "gemini-cli")).toBe(true);
  });
});
