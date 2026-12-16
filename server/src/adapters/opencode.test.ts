import { mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { estimateCostUsd } from "../pricing.ts";
import {
  discoverOpenCodeDb,
  listOpenCodeSessions,
  toForwardSlashes,
} from "./opencode.ts";

let workDir: string;
let v2DbPath: string;
let v1DbPath: string;

function buildV2Db(path: string): void {
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT);
      CREATE TABLE session_v2 (
        id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, slug TEXT,
        directory TEXT, path TEXT, title TEXT, version TEXT,
        cost REAL DEFAULT 0, tokens_input INTEGER DEFAULT 0, tokens_output INTEGER DEFAULT 0,
        tokens_reasoning INTEGER DEFAULT 0, tokens_cache_read INTEGER DEFAULT 0,
        tokens_cache_write INTEGER DEFAULT 0, agent TEXT, model TEXT,
        time_created INTEGER, time_updated INTEGER
      );
      CREATE TABLE session_message (
        id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER,
        time_created INTEGER, data TEXT
      );
      CREATE TABLE session_part (
        message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT,
        call_id TEXT, time_created INTEGER, data TEXT,
        PRIMARY KEY (message_id, ordinal)
      );
    `);
    const insertSession = db.prepare(
      `INSERT INTO session_v2 (id, project_id, parent_id, slug, directory, title, version, cost,
         tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write,
         agent, model, time_created, time_updated)
       VALUES (?, 'p1', ?, ?, ?, ?, '2', 0, 0, 0, 0, 0, 0, 'build', ?, ?, ?)`,
    );
    const model = JSON.stringify({ id: "deepseek-v4.1-flash", providerID: "opencode-go" });
    insertSession.run(
      "ses_root",
      null,
      "root-slug",
      "C:\\demo\\opencode",
      "Root V2 session",
      model,
      1_700_000_000_000,
      1_700_000_010_000,
    );
    insertSession.run(
      "ses_child",
      "ses_root",
      "child-slug",
      "C:\\demo\\opencode",
      "Child session",
      model,
      1_700_000_001_000,
      1_700_000_009_000,
    );
    const insertMessage = db.prepare(
      "INSERT INTO session_message (id, session_id, type, seq, time_created, data) VALUES (?, 'ses_root', ?, ?, ?, ?)",
    );
    insertMessage.run(
      "msg_u1",
      "user",
      1,
      1_700_000_000_000,
      JSON.stringify({ time: { created: 1_700_000_000_000 }, text: "Hello V2" }),
    );
    insertMessage.run(
      "msg_a1",
      "assistant",
      2,
      1_700_000_001_000,
      JSON.stringify({
        time: { created: 1_700_000_001_000 },
        agent: "build",
        model: { id: "deepseek-v4.1-flash", providerID: "opencode-go" },
        cost: 0,
        tokens: { input: 1000, output: 500, reasoning: 100, cache: { read: 2000, write: 100 } },
      }),
    );
    insertMessage.run(
      "msg_syn",
      "synthetic",
      3,
      1_700_000_002_000,
      JSON.stringify({ time: { created: 1_700_000_002_000 }, text: "<background-result>noise</background-result>" }),
    );
    const insertPart = db.prepare(
      "INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, data) VALUES ('msg_a1', 'ses_root', ?, ?, ?, ?, ?)",
    );
    insertPart.run(1, "text", null, 1_700_000_001_000, JSON.stringify({ type: "text", text: "Done" }));
    insertPart.run(
      2,
      "tool",
      "call_read",
      1_700_000_001_100,
      JSON.stringify({
        type: "tool",
        id: "call_read",
        name: "read",
        state: {
          status: "completed",
          input: { path: "C:\\demo\\opencode\\a.ts" },
          content: [{ type: "text", text: "file body" }],
        },
      }),
    );
    insertPart.run(
      3,
      "tool",
      "call_edit",
      1_700_000_001_200,
      JSON.stringify({
        type: "tool",
        id: "call_edit",
        name: "edit",
        state: {
          status: "completed",
          input: { path: "/demo/opencode/a.ts" },
          content: [{ type: "text", text: "edited" }],
        },
      }),
    );
  } finally {
    db.close();
  }
}

function buildV1Db(path: string): void {
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      CREATE TABLE session (
        id TEXT PRIMARY KEY, project_id TEXT, directory TEXT, title TEXT,
        version TEXT, time_created INTEGER, time_updated INTEGER
      );
      CREATE TABLE message (
        id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT
      );
      CREATE TABLE part (
        id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT,
        time_created INTEGER, time_updated INTEGER, data TEXT
      );
    `);
    db.prepare(
      "INSERT INTO session VALUES ('ses_v1', 'p1', ?, 'Legacy V1 session', '1', ?, ?)",
    ).run("C:\\demo\\v1", 1_700_000_000_000, 1_700_000_001_000);
    const insertMessage = db.prepare(
      "INSERT INTO message VALUES (?, 'ses_v1', ?, ?, ?)",
    );
    insertMessage.run(
      "m1",
      1_700_000_000_000,
      1_700_000_000_000,
      JSON.stringify({ role: "user", time: { created: 1_700_000_000_000 }, text: "hello legacy" }),
    );
    insertMessage.run(
      "m2",
      1_700_000_000_500,
      1_700_000_000_500,
      JSON.stringify({
        role: "assistant",
        time: { created: 1_700_000_000_500 },
        model: { id: "muse-ember-1.1" },
        cost: 0,
        tokens: { input: 10000, output: 2000, reasoning: 0, cache: { read: 3000, write: 0 } },
      }),
    );
    const insertPart = db.prepare(
      "INSERT INTO part VALUES (?, 'm2', 'ses_v1', ?, ?, ?)",
    );
    insertPart.run("pr1", 1_700_000_000_500, 1_700_000_000_500, JSON.stringify({ type: "text", text: "legacy done" }));
    insertPart.run(
      "pr2",
      1_700_000_000_600,
      1_700_000_000_600,
      JSON.stringify({
        type: "tool",
        id: "call_v1",
        name: "write",
        state: {
          status: "completed",
          input: { path: "C:\\demo\\v1\\b.ts" },
          content: [{ type: "text", text: "wrote" }],
        },
      }),
    );
    // Synthetic-flagged text part must not leak into display text (type lives in data for V1).
    insertPart.run(
      "pr3",
      1_700_000_000_700,
      1_700_000_000_700,
      JSON.stringify({ type: "text", synthetic: true, text: "SYNTHETIC NOISE" }),
    );
  } finally {
    db.close();
  }
}

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), "tokenlens-opencode-test-"));
  v2DbPath = join(workDir, "v2.db");
  v1DbPath = join(workDir, "v1.db");
  buildV2Db(v2DbPath);
  buildV1Db(v1DbPath);
});

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

describe("OpenCode adapter (V2 schema)", () => {
  it("maps sessions, estimates zero stored cost, normalizes backslashes, skips synthetic + child rows", () => {
    const sessions = listOpenCodeSessions({ dbPath: v2DbPath });
    expect(sessions.map((s) => s.id)).toEqual(["ses_root"]);
    const session = sessions[0]!;
    expect(session.agent).toBe("opencode");
    expect(session.title).toBe("Root V2 session");
    expect(session.projectPath).toBe("C:/demo/opencode");
    expect(session.primaryModel).toBe("deepseek-v4.1-flash");
    expect(session.messages.map((m) => m.role)).toEqual(["user", "assistant"]);

    const assistant = session.messages[1]!;
    expect(assistant.text).toBe("Done");
    expect(assistant.contextSize).toBe(3700);
    // Stored cost 0 -> estimated: 1000*0.15 + 600*0.60 + 2000*0.003 + 100*0.15 per 1M
    expect(assistant.estimatedCostUsd).toBeCloseTo(
      estimateCostUsd("deepseek-v4.1-flash", assistant.tokens),
      12,
    );
    expect(session.estimatedCostUsd).toBeCloseTo(0.000531, 10);
    expect(session.totalTokens).toEqual({
      input: 1000,
      output: 500,
      reasoning: 100,
      cacheRead: 2000,
      cacheWrite: 100,
      total: 3700,
    });
    expect(session.filesTouched).toEqual(
      expect.arrayContaining([
        { path: "C:/demo/opencode/a.ts", reads: 1, edits: 0 },
        { path: "/demo/opencode/a.ts", reads: 0, edits: 1 },
      ]),
    );
  });

  it("includes child sessions only when explicitly requested", () => {
    const withChildren = listOpenCodeSessions({ dbPath: v2DbPath, includeChildSessions: true });
    expect(withChildren.map((s) => s.id).sort()).toEqual(["ses_child", "ses_root"]);
  });

  it("leaves the SQLite file mtime untouched (read-only guarantee)", () => {
    const past = new Date("2020-01-02T03:04:05.000Z");
    utimesSync(v2DbPath, past, past);
    const before = statSync(v2DbPath).mtimeMs;
    listOpenCodeSessions({ dbPath: v2DbPath });
    expect(statSync(v2DbPath).mtimeMs).toBe(before);
  });
});

describe("OpenCode adapter (legacy V1 schema)", () => {
  it("reads session/message/part when session_v2 is absent", () => {
    const sessions = listOpenCodeSessions({ dbPath: v1DbPath });
    expect(sessions).toHaveLength(1);
    const session = sessions[0]!;
    expect(session.title).toBe("Legacy V1 session");
    expect(session.projectPath).toBe("C:/demo/v1");
    expect(session.primaryModel).toBe("muse-ember-1.1");
    expect(session.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    const assistant = session.messages[1]!;
    // Only the real text part; the synthetic-flagged part is excluded.
    expect(assistant.text).toBe("legacy done");
    expect(assistant.toolCalls[0]).toMatchObject({
      name: "write",
      filePath: "C:/demo/v1/b.ts",
    });
    // Session totals fall back to summing message tokens (no token columns in V1).
    expect(session.totalTokens.total).toBe(15_000);
    // muse-ember-1.1: 10000*0.07 + 2000*0.35 + 3000*0.002 per 1M
    expect(session.estimatedCostUsd).toBeCloseTo(0.001406, 10);
    expect(session.filesTouched).toEqual([{ path: "C:/demo/v1/b.ts", reads: 0, edits: 1 }]);
  });
});

describe("OpenCode discovery safety", () => {
  it("returns no DB (and no sessions) for a missing home directory", () => {
    const emptyHome = mkdtempSync(join(tmpdir(), "tokenlens-opencode-home-"));
    try {
      const discovery = discoverOpenCodeDb({ homeDir: emptyHome, env: {} });
      expect(discovery.dbPath).toBeNull();
      expect(listOpenCodeSessions({ homeDir: emptyHome, env: {} })).toEqual([]);
    } finally {
      rmSync(emptyHome, { recursive: true, force: true });
    }
  });

  it("prices explicit free-tier OpenCode models at $0", () => {
    writeFileSync(join(workDir, "note.txt"), "fixture");
    expect(toForwardSlashes("C:\\a\\b")).toBe("C:/a/b");
    expect(estimateCostUsd("subq-savant-1.4-free", { input: 1_000_000, output: 1_000_000 })).toBe(0);
  });
});

describe("OpenCode multi-channel + legacy JSON (expanded)", () => {
  it("merges opencode.db + opencode-beta.db deduped by session id", async () => {
    const { listAllOpenCodeSessions, discoverOpenCodeDbs } = await import("./opencode.ts");
    const dir = mkdtempSync(join(tmpdir(), "tokenlens-oc-multi-"));
    try {
      const dataDir = join(dir, ".local/share/opencode");
      const { mkdirSync } = await import("node:fs");
      mkdirSync(dataDir, { recursive: true });
      // reuse V2 fixture builders by copying bytes is complex; instead create minimal V2 dbs via sqlite
      const { DatabaseSync: DB } = await import("node:sqlite");
      const make = (file: string, sid: string) => {
        const db = new DB(file);
        try {
          db.exec(`CREATE TABLE session_v2 (id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, slug TEXT, directory TEXT, title TEXT, version TEXT, cost REAL DEFAULT 0, tokens_input INTEGER DEFAULT 0, tokens_output INTEGER DEFAULT 0, tokens_reasoning INTEGER DEFAULT 0, tokens_cache_read INTEGER DEFAULT 0, tokens_cache_write INTEGER DEFAULT 0, agent TEXT, model TEXT, time_created INTEGER, time_updated INTEGER);
          CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
          CREATE TABLE session_part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
          CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT);`);
          db.prepare("INSERT INTO session_v2 (id,project_id,slug,directory,title,version,cost,tokens_input,tokens_output,agent,model,time_created,time_updated) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
            .run(sid, "p1", "s", "/demo", `Session ${sid}`, "2", 0, 100, 10, "build", JSON.stringify({ id: "gpt-5" }), 1700000000000, 1700000001000);
          db.prepare("INSERT INTO session_message (id,session_id,time_created,time_updated,data) VALUES (?,?,?,?,?)")
            .run(`${sid}-m1`, sid, 1700000000000, 1700000000000, JSON.stringify({ role: "user" }));
          db.prepare("INSERT INTO session_message (id,session_id,time_created,time_updated,data) VALUES (?,?,?,?,?)")
            .run(`${sid}-m2`, sid, 1700000001000, 1700000001000, JSON.stringify({ role: "assistant", model: "gpt-5", tokens: { input: 100, output: 10, reasoning: 0, cache: { read: 0, write: 0 } }, cost: 0 }));
          db.prepare("INSERT INTO session_part (id,message_id,session_id,time_created,time_updated,data) VALUES (?,?,?,?,?,?)")
            .run(`${sid}-p1`, `${sid}-m2`, sid, 1700000001000, 1700000001000, JSON.stringify({ type: "text", text: "done" }));
        } finally { db.close(); }
      };
      make(join(dataDir, "opencode.db"), "ses_main");
      make(join(dataDir, "opencode-beta.db"), "ses_beta");
      const dbs = discoverOpenCodeDbs({ homeDir: dir, env: {} });
      expect(dbs.length).toBeGreaterThanOrEqual(2);
      const sessions = listAllOpenCodeSessions({ homeDir: dir, env: {} });
      const ids = sessions.map((s) => s.id).sort();
      expect(ids).toContain("ses_main");
      expect(ids).toContain("ses_beta");
      expect(new Set(ids).size).toBe(ids.length);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("legacy JSON storage sessions parsed when no SQLite", async () => {
    const { listLegacyOpenCodeJsonSessions } = await import("./opencode.ts");
    const dir = mkdtempSync(join(tmpdir(), "tokenlens-oc-legacy-"));
    try {
      const { mkdirSync } = await import("node:fs");
      const sessDir = join(dir, ".local/share/opencode/storage/session/proj1");
      mkdirSync(sessDir, { recursive: true });
      writeFileSync(join(sessDir, "ses_legacy.json"), JSON.stringify({ id: "ses_legacy", title: "Legacy JSON session", directory: "/demo/legacy", messages: [
        { id: "lm1", role: "user", timestamp: "2026-01-01T10:00:00.000Z", content: "hi" },
        { id: "lm2", role: "assistant", timestamp: "2026-01-01T10:01:00.000Z", model: "gpt-5", content: "hello", tokens: { input: 100, output: 20 } },
      ] }));
      const sessions = listLegacyOpenCodeJsonSessions({ homeDir: dir, env: {} });
      expect(sessions.map((s) => s.id)).toContain("ses_legacy");
      expect(sessions.find((s) => s.id === "ses_legacy")?.totalTokens.total).toBe(120);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
