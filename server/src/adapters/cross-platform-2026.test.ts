import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { createDiscoveryContext } from "../platform/paths.ts";
import { crushAdapter, crushDbPaths } from "./crush.ts";
import { gooseAdapter, gooseDbPaths } from "./goose.ts";
import { zedAdapter } from "./zed.ts";
import { kiroAdapter } from "./ide-detectors.ts";
import { openclawAdapter } from "./hermes-openclaw.ts";
import { hermesAdapter, hermesDbPaths } from "./hermes-openclaw.ts";
import { devinAdapter, devinCliAdapter, devinCliDbPaths } from "./autonomous-and-cloud.ts";

const dirs: string[] = [];
function tmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function makeSimpleDb(dbPath: string, opts: { seconds?: boolean } = {}): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, cwd TEXT, model TEXT, created_at INTEGER, updated_at INTEGER);
      CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp INTEGER, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, total_tokens INTEGER);
    `);
    const t = opts.seconds ? 1767225600 : 1767225600000;
    db.prepare("INSERT INTO sessions VALUES (?,?,?,?,?,?)").run("s1", "DB session", "/demo/db", "gpt-5", t, t + 1000);
    db.prepare("INSERT INTO messages VALUES (?,?,?,?,?,?,?,?,?)").run("m1", "s1", "assistant", "hello", t + 10, 100, 50, 10, 160);
  } finally { db.close(); }
}

describe("Crush cross-OS + timestamps", () => {
  it("multiplies Unix-seconds created_at/updated_at by 1000 and skips child sessions", async () => {
    const dir = tmp("tokenlens-crush-sec-");
    const dbPath = join(dir, "crush.db");
    const db = new DatabaseSync(dbPath);
    try {
      db.exec(`
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY, parent_session_id TEXT, title TEXT, model TEXT,
          prompt_tokens INTEGER, completion_tokens INTEGER, cost REAL,
          created_at INTEGER, updated_at INTEGER, project_path TEXT
        );
        CREATE TABLE messages (
          id TEXT PRIMARY KEY, session_id TEXT, role TEXT, parts TEXT, model TEXT,
          created_at INTEGER, updated_at INTEGER
        );
      `);
      db.prepare("INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?,?)")
        .run("p1", null, "Parent", "gpt-5", 100, 50, 0.01, 1767225600, 1767225660, "/demo/crush");
      db.prepare("INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?,?)")
        .run("c1", "p1", "Child", "gpt-5", 999, 999, 0, 1767225601, 1767225661, "/demo/crush");
    } finally { db.close(); }
    const ctx = createDiscoveryContext({ platform: "linux", homedir: "/nope", env: { CRUSH_SQLITE_DB: dbPath }, isWsl: false });
    const det = await crushAdapter.detect(ctx);
    expect(det.status).toBe("active");
    const scan = await crushAdapter.scan(ctx);
    expect(scan.sessions).toHaveLength(1);
    expect(scan.sessions[0]).toMatchObject({ id: "p1", startedAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:01:00.000Z" });
    expect(scan.usageRecords).toHaveLength(1);
    expect(scan.usageRecords[0]?.totalTokens).toBe(150);
  });

  it("resolves %LOCALAPPDATA%\\crush\\projects.json per-project .crush/crush.db", async () => {
    const home = tmp("tokenlens-crush-proj-home-");
    const project = tmp("tokenlens-crush-project-");
    mkdirSync(join(project, ".crush"), { recursive: true });
    makeSimpleDb(join(project, ".crush", "crush.db"), { seconds: true });
    const local = join(home, "AppData", "Local");
    mkdirSync(join(local, "crush"), { recursive: true });
    writeFileSync(join(local, "crush", "projects.json"), JSON.stringify({
      projects: [{ path: project, data_dir: join(project, ".crush") }],
    }));
    const ctx = createDiscoveryContext({
      platform: "win32", homedir: home,
      env: { LOCALAPPDATA: local, APPDATA: join(home, "AppData", "Roaming"), USERPROFILE: home },
      isWsl: false,
    });
    expect(crushDbPaths(ctx).some((p) => p.replace(/\\/g, "/").endsWith(".crush/crush.db"))).toBe(true);
    const scan = await crushAdapter.scan(ctx);
    expect(scan.sessions.some((s) => s.id === "s1")).toBe(true);
  });
});

describe("Windows path coverage for Goose / Zed / Kiro / Hermes", () => {
  it("Goose finds %APPDATA%\\Block\\goose\\data\\sessions\\sessions.db", async () => {
    const home = tmp("tokenlens-goose-win-");
    const sessions = join(home, "AppData", "Roaming", "Block", "goose", "data", "sessions");
    mkdirSync(sessions, { recursive: true });
    makeSimpleDb(join(sessions, "sessions.db"));
    const ctx = createDiscoveryContext({
      platform: "win32", homedir: home,
      env: { APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local"), USERPROFILE: home },
      isWsl: false,
    });
    expect(gooseDbPaths(ctx).some((p) => p.replace(/\\/g, "/").endsWith("AppData/Roaming/Block/goose/data/sessions/sessions.db"))).toBe(true);
    expect((await gooseAdapter.detect(ctx)).status).toBe("active");
    expect((await gooseAdapter.scan(ctx)).usageRecords[0]?.totalTokens).toBe(160);
  });

  it("Zed uses %LOCALAPPDATA%\\Zed\\threads\\threads.db (not APPDATA)", async () => {
    const home = tmp("tokenlens-zed-win-");
    const threads = join(home, "AppData", "Local", "Zed", "threads");
    mkdirSync(threads, { recursive: true });
    makeSimpleDb(join(threads, "threads.db"));
    const ctx = createDiscoveryContext({
      platform: "win32", homedir: home,
      env: { LOCALAPPDATA: join(home, "AppData", "Local"), APPDATA: join(home, "AppData", "Roaming"), USERPROFILE: home },
      isWsl: false,
    });
    const det = await zedAdapter.detect(ctx);
    expect(det.status).toBe("active");
    expect((await zedAdapter.scan(ctx)).usageRecords[0]?.totalTokens).toBe(160);
  });

  it("Kiro finds .kiro\\sessions + .kiro\\sessions\\cli", async () => {
    const home = tmp("tokenlens-kiro-win-");
    mkdirSync(join(home, ".kiro", "sessions", "cli"), { recursive: true });
    const ctx = createDiscoveryContext({
      platform: "win32", homedir: home,
      env: { USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local") },
      isWsl: false,
    });
    const det = await kiroAdapter.detect(ctx);
    expect(det.installed).toBe(true);
    expect(det.status).toBe("detected-no-usage");
    expect(det.detectedPaths.some((p) => p.replace(/\\/g, "/").endsWith(".kiro/sessions/cli"))).toBe(true);
  });

  it("Hermes checks %LOCALAPPDATA%\\hermes and %APPDATA%\\hermes; parses state.db", async () => {
    const home = tmp("tokenlens-hermes-win-");
    const local = join(home, "AppData", "Local");
    const roaming = join(home, "AppData", "Roaming");
    mkdirSync(join(local, "hermes"), { recursive: true });
    mkdirSync(join(roaming, "hermes"), { recursive: true });
    makeSimpleDb(join(local, "hermes", "state.db"));
    const ctx = createDiscoveryContext({
      platform: "win32", homedir: home,
      env: { LOCALAPPDATA: local, APPDATA: roaming, USERPROFILE: home },
      isWsl: false,
    });
    const paths = hermesDbPaths(ctx).map((p) => p.replace(/\\/g, "/").toLowerCase());
    expect(paths.some((p) => p.endsWith("appdata/local/hermes/state.db"))).toBe(true);
    expect(paths.some((p) => p.endsWith("appdata/roaming/hermes/state.db"))).toBe(true);
    expect((await hermesAdapter.detect(ctx)).status).toBe("active");
    expect((await hermesAdapter.scan(ctx)).usageRecords[0]?.totalTokens).toBe(160);
  });
});

describe("OpenClaw + Devin CLI local ledgers", () => {
  it("OpenClaw parses .openclaw\\agents JSONL and state SQLite", async () => {
    const home = tmp("tokenlens-openclaw-");
    const sessionsDir = join(home, ".openclaw", "agents", "main", "sessions");
    mkdirSync(sessionsDir, { recursive: true });
    writeFileSync(join(sessionsDir, "s1.jsonl"), JSON.stringify({
      sessionId: "oc-jsonl", role: "assistant", timestamp: "2026-01-01T00:00:00Z",
      content: "hi", usage: { input: 20, output: 5 },
    }) + "\n");
    const ctx = createDiscoveryContext({ platform: "win32", homedir: home, env: { USERPROFILE: home }, isWsl: false });
    const det = await openclawAdapter.detect(ctx);
    expect(det).toMatchObject({ status: "active", installed: true });
    expect((await openclawAdapter.scan(ctx)).usageRecords.some((u) => u.sessionId === "oc-jsonl" && u.totalTokens === 25)).toBe(true);

    mkdirSync(join(home, ".openclaw", "state"), { recursive: true });
    makeSimpleDb(join(home, ".openclaw", "state", "openclaw.sqlite"));
    expect((await openclawAdapter.scan(ctx)).usageRecords.some((u) => u.sessionId === "s1" && u.totalTokens === 160)).toBe(true);
  });

  it("Devin CLI scans CHISEL_SESSION_DB sessions/message_nodes while devin stays cloud-only", async () => {
    const dir = tmp("tokenlens-devin-cli-");
    const dbPath = join(dir, "chisel-sessions.db");
    const db = new DatabaseSync(dbPath);
    try {
      db.exec(`
        CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, cwd TEXT, model TEXT, created_at INTEGER, updated_at INTEGER);
        CREATE TABLE message_nodes (id TEXT PRIMARY KEY, session_id TEXT, parent_id TEXT, role TEXT, content TEXT, timestamp INTEGER, input_tokens INTEGER, output_tokens INTEGER);
      `);
      db.prepare("INSERT INTO sessions VALUES ('dev-1','Devin CLI session','/demo/devin','gpt-5',1767225600000,1767225660000)").run();
      db.prepare("INSERT INTO message_nodes VALUES ('n1','dev-1',NULL,'assistant','done',1767225601000,100,50)").run();
    } finally { db.close(); }
    const ctx = createDiscoveryContext({ platform: "linux", homedir: "/nope", env: { CHISEL_SESSION_DB: dbPath }, isWsl: false });
    expect(devinCliDbPaths(ctx)).toContain(dbPath);
    const det = await devinCliAdapter.detect(ctx);
    expect(det.status).toBe("active");
    const scan = await devinCliAdapter.scan(ctx);
    expect(scan.sessions[0]?.id).toBe("dev-1");
    expect(scan.usageRecords[0]).toMatchObject({ totalTokens: 150 });
    expect((await devinAdapter.detect(ctx)).status).toBe("cloud-only");
    expect((await devinAdapter.scan(ctx)).usageRecords).toEqual([]);
  });
});
