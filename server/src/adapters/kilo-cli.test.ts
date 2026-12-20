import { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { createDiscoveryContext } from "../platform/paths.ts";
import { kiloCliAdapter, kiloCliDbPaths } from "./kilo-cli.ts";
import { kiloCodeAdapter } from "./kilo-code.ts";
import { scanAllAdapters } from "./index.ts";

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

describe("kilo-cli adapter", () => {
  it("sqlite sessions.db with token columns", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tokenlens-kilo-")); dirs.push(dir);
    const db = new DatabaseSync(join(dir, "kilo.db"));
    try {
      db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, model TEXT, total_tokens INTEGER, created_at INTEGER);
               CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp INTEGER, input_tokens INTEGER, output_tokens INTEGER);`);
      db.prepare("INSERT INTO sessions VALUES ('k1','Kilo demo','gpt-5',300,1767225600000)").run();
      db.prepare("INSERT INTO messages VALUES ('km1','k1','assistant','done',1767225660000,200,100)").run();
    } finally { db.close(); }
    const ctx = createDiscoveryContext({ platform: "linux", homedir: "/nope", env: { KILO_DATA_DIR: dir } });
    const det = await kiloCliAdapter.detect(ctx);
    expect(det.status).toBe("active");
    const scan = await kiloCliAdapter.scan(ctx);
    expect(scan.usageRecords.length).toBeGreaterThan(0);
    expect(scan.sessions[0]?.agent).toBe("kilo-cli");
  });
  it("empty dir -> detected-no-usage or not-installed without throwing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tokenlens-kilo-empty-")); dirs.push(dir);
    mkdirSync(join(dir, "sessions"), { recursive: true });
    const ctx = createDiscoveryContext({ platform: "linux", homedir: "/nope", env: { KILO_DATA_DIR: dir } });
    const scan = await kiloCliAdapter.scan(ctx);
    expect(scan.usageRecords).toEqual([]);
  });

  it("parses OpenCode-derived Kilo v7 schema (message data tokens + child skip) with live WAL", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tokenlens-kilo-v7-")); dirs.push(dir);
    const dbPath = join(dir, "kilo.db");
    const db = new DatabaseSync(dbPath);
    try {
      db.exec("PRAGMA journal_mode = WAL;");
      db.exec(`
        CREATE TABLE session (
          id TEXT PRIMARY KEY, parent_id TEXT, title TEXT, directory TEXT,
          model TEXT, agent TEXT, cost REAL, tokens_input INTEGER, tokens_output INTEGER,
          tokens_reasoning INTEGER, tokens_cache_read INTEGER, tokens_cache_write INTEGER,
          time_created INTEGER, time_updated INTEGER
        );
        CREATE TABLE message (
          id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT
        );
        CREATE TABLE part (
          id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT
        );
      `);
      db.prepare("INSERT INTO session VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run("ses_parent", null, "Kilo v7 parent", "C:/demo", JSON.stringify({ id: "kilo-auto/free", providerID: "kilo" }), "code", 0, 19028, 21, 29, 0, 0, 1797675295881, 1797675299195);
      db.prepare("INSERT INTO session VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run("ses_child", "ses_parent", "Child session", "C:/demo", "{}", "code", 0, 5, 1, 0, 0, 0, 1797675295882, 1797675299196);
      db.prepare("INSERT INTO message VALUES (?,?,?,?,?)")
        .run("msg_1", "ses_parent", 1797675295996, 1797675299180, JSON.stringify({
          role: "assistant", modelID: "kilo-auto/free", providerID: "kilo",
          tokens: { total: 19078, input: 19028, output: 21, reasoning: 29, cache: { write: 0, read: 0 } },
          time: { created: 1797675295996, completed: 1797675299180 },
        }));
      db.prepare("INSERT INTO message VALUES (?,?,?,?,?)")
        .run("msg_child", "ses_child", 1797675295997, 1797675295997, JSON.stringify({
          role: "assistant", tokens: { input: 5, output: 1, total: 6 }, time: { created: 1797675295997 },
        }));
      db.prepare("INSERT INTO part VALUES (?,?,?,?,?,?)")
        .run("part_1", "msg_1", "ses_parent", 1797675295996, 1797675295996, JSON.stringify({ type: "text", text: "hello from kilo" }));
    } finally {
      // Keep the WAL readable: close only after read-only scan completes below.
    }
    try {
      const ctx = createDiscoveryContext({ platform: "linux", homedir: "/nope", env: { KILO_DATA_DIR: dir }, isWsl: false });
      expect(await kiloCliAdapter.detect(ctx)).toMatchObject({ status: "active", installed: true });
      const scan = await kiloCliAdapter.scan(ctx);
      expect(scan.sessions).toHaveLength(1);
      expect(scan.sessions[0]?.id).toBe("ses_parent");
      expect(scan.usageRecords[0]).toMatchObject({ totalTokens: 19078, inputTokens: 19028, outputTokens: 21, reasoningTokens: 29 });
      expect(scan.sessions[0]?.messages.some((m) => m.text.includes("hello from kilo"))).toBe(true);
    } finally {
      try { db.close(); } catch { /* ignore */ }
    }
  });

  it("v7 shared kilo.db + legacy v5 tasks dedupe across kilo-cli and kilo-code", async () => {
    const home = mkdtempSync(join(tmpdir(), "tokenlens-kilo-both-")); dirs.push(home);
    const dbDir = join(home, ".local", "share", "kilo"); mkdirSync(dbDir, { recursive: true });
    const db = new DatabaseSync(join(dbDir, "kilo.db"));
    try {
      db.exec(`
        CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, model TEXT, total_tokens INTEGER, created_at INTEGER);
        CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp INTEGER, input_tokens INTEGER, output_tokens INTEGER);
      `);
      db.prepare("INSERT INTO sessions VALUES ('k-v7','Kilo v7','gpt-5',300,1767225600000)").run();
      db.prepare("INSERT INTO messages VALUES ('km1','k-v7','assistant','done',1767225660000,200,100)").run();
    } finally { db.close(); }
    const legacyRoot = join(home, ".config", "Code", "User", "globalStorage", "kilocode.kilo-code", "tasks");
    mkdirSync(legacyRoot, { recursive: true });
    cpSync(join(process.cwd(), "src/__fixtures__/cline/tasks/task-cline-1"), join(legacyRoot, "task-v5"), { recursive: true });
    const ctx = createDiscoveryContext({ platform: "linux", homedir: home, env: {}, isWsl: false });
    const all = await scanAllAdapters(ctx, {});
    const cliUsage = all.usageRecords.filter((u) => u.agentId === "kilo-cli");
    const codeUsage = all.usageRecords.filter((u) => u.agentId === "kilo-code");
    expect(cliUsage.length).toBeGreaterThan(0);
    expect(codeUsage.length).toBeGreaterThan(0);
    // Kilo Code keeps its legacy v5 task but does not re-count the shared v7 db.
    expect(codeUsage.some((u) => /kilo\.db$/i.test(u.sourcePath))).toBe(false);
    expect(all.detections.find((d) => d.agentId === "kilo-cli")?.status).toBe("active");
    expect(all.detections.find((d) => d.agentId === "kilo-code")?.status).toBe("active");
    // Standalone Kilo Code scan can still parse the v7 db when invoked directly.
    const direct = await kiloCodeAdapter.scan(ctx);
    expect(direct.sessions.some((s) => s.id === "k-v7")).toBe(true);
  });

  it("enumerates DB candidates across Windows/macOS/Linux including XDG overrides", () => {
    const win = createDiscoveryContext({
      platform: "win32",
      homedir: "C:\\Users\\T",
      env: { APPDATA: "C:\\Users\\T\\AppData\\Roaming", LOCALAPPDATA: "C:\\Users\\T\\AppData\\Local", USERPROFILE: "C:\\Users\\T", XDG_DATA_HOME: "D:\\xdg" },
      isWsl: false,
    });
    const winPaths = kiloCliDbPaths(win).map((p) => p.replace(/\\/g, "/").toLowerCase());
    expect(winPaths.some((p) => p.endsWith("/.local/share/kilo/kilo.db"))).toBe(true);
    expect(winPaths.some((p) => p.endsWith("/appdata/local/kilo/kilo.db"))).toBe(true);
    expect(winPaths.some((p) => p.endsWith("/appdata/roaming/kilo/kilo.db"))).toBe(true);
    expect(winPaths.some((p) => p.includes("d:/xdg/kilo/kilo.db"))).toBe(true);
    const linux = createDiscoveryContext({ platform: "linux", homedir: "/home/t", env: { XDG_DATA_HOME: "/xdg" }, isWsl: false });
    const linuxPaths = kiloCliDbPaths(linux);
    expect(linuxPaths).toContain("/xdg/kilo/kilo.db");
    expect(linuxPaths).toContain("/home/t/.local/share/kilo/kilo.db");
    const mac = createDiscoveryContext({ platform: "darwin", homedir: "/Users/t", env: {}, isWsl: false });
    expect(kiloCliDbPaths(mac).some((p) => p.includes("Library/Application Support/kilo/kilo.db"))).toBe(true);
  });

  it("Windows .ps1/.cmd shim marks Kilo CLI installed even before any database exists", async () => {
    const home = mkdtempSync(join(tmpdir(), "tokenlens-kilo-shim-")); dirs.push(home);
    const npmDir = join(home, "AppData", "Roaming", "npm"); mkdirSync(npmDir, { recursive: true });
    writeFileSync(join(npmDir, "kilo.ps1"), "Write-Output 'kilo'\n");
    const ctx = createDiscoveryContext({
      platform: "win32",
      homedir: home,
      env: { APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local"), USERPROFILE: home, PATH: "C:\\Windows\\System32" },
      isWsl: false,
    });
    const det = await kiloCliAdapter.detect(ctx);
    expect(det.installed).toBe(true);
    expect(det.status).toBe("detected-no-usage");
  });
});
