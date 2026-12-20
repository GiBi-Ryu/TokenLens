import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { createDiscoveryContext, canonicalPathKey } from "../platform/paths.ts";
import { findDesktopAppInstall, findExecutable, probeAgentInstallation } from "../platform/binary.ts";
import { kiloCliAdapter, kiloCliDbPaths } from "./kilo-cli.ts";
import { kiloCodeAdapter } from "./kilo-code.ts";
import { codebuffAdapter, codebuffChatFiles, freebuffDesktopDbs } from "./codebuff.ts";
import { kimiCliAdapter, kimiCodeAdapter } from "./kimi.ts";
import { crushAdapter, parseCrushProjectsJson } from "./crush.ts";
import { gooseAdapter, gooseDbPaths } from "./goose.ts";
import { zedAdapter, zedDbPaths } from "./zed.ts";
import { kiroAdapter, kiroDbPaths } from "./ide-detectors.ts";
import { openclawAdapter } from "./hermes-openclaw.ts";
import { hermesAdapter, hermesDbPaths } from "./hermes-openclaw.ts";
import { devinAdapter, devinCliAdapter, devinCliDbPaths } from "./autonomous-and-cloud.ts";
import { clineAdapter } from "./cline.ts";
import { continueAdapter } from "./continue.ts";
import { copilotIdeAdapter } from "./copilot.ts";
import { scanAllAdapters } from "./index.ts";

const dirs: string[] = [];
function tmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function makeDb(dbPath: string, sql: string, inserts: Array<{ sql: string; args: unknown[] }> = []): void {
  mkdirSync(join(dbPath, ".."), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(sql);
    for (const ins of inserts) db.prepare(ins.sql).run(...(ins.args as never[]));
  } finally { db.close(); }
}

describe("2026 audit: Kilo / Codebuff / Kimi", () => {
  it("Kilo resolves Windows shared + desktop paths and dedupes shared kilo.db", async () => {
    const home = tmp("tl-kilo-win-");
    const shared = join(home, ".local", "share", "kilo");
    mkdirSync(shared, { recursive: true });
    const dbPath = join(shared, "kilo.db");
    makeDb(dbPath, `
      CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, model TEXT, total_tokens INTEGER, created_at INTEGER);
      CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp INTEGER, input_tokens INTEGER, output_tokens INTEGER);
    `, [
      { sql: "INSERT INTO sessions VALUES (?,?,?,?,?)", args: ["k-win", "Kilo Windows", "gpt-5", 30, 1767225600000] },
      { sql: "INSERT INTO messages VALUES (?,?,?,?,?,?,?)", args: ["km", "k-win", "assistant", "hi", 1767225601000, 20, 10] },
    ]);
    const ctx = createDiscoveryContext({
      platform: "win32", homedir: home,
      env: { USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local"), PATH: "" },
      isWsl: false,
    });
    const paths = kiloCliDbPaths(ctx).map((p) => p.replace(/\\/g, "/").toLowerCase());
    expect(paths.some((p) => p.endsWith("/.local/share/kilo/kilo.db"))).toBe(true);
    expect(paths.some((p) => p.endsWith("/appdata/local/kilo/kilo.db"))).toBe(true);
    expect(paths.some((p) => p.endsWith("/appdata/roaming/kilo/kilo.db"))).toBe(true);
    const all = await scanAllAdapters(ctx, {});
    expect(all.usageRecords.filter((u) => u.agentId === "kilo-cli")).toHaveLength(1);
    expect(all.usageRecords.filter((u) => u.agentId === "kilo-code" && /kilo\.db$/i.test(u.sourcePath))).toEqual([]);
    expect((await kiloCliAdapter.scan(ctx)).sessions).toHaveLength(1);
    expect((await kiloCodeAdapter.scan(ctx)).sessions).toHaveLength(1);
  });

  it("Kilo checks a separate Kilo Desktop store and macOS Application Support", async () => {
    const home = tmp("tl-kilo-desktop-");
    const desktopDir = join(home, "AppData", "Roaming", "Kilo");
    mkdirSync(desktopDir, { recursive: true });
    const desktopDb = join(desktopDir, "kilo-desktop.db");
    makeDb(desktopDb, `
      CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, model TEXT, total_tokens INTEGER, created_at INTEGER);
      CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp INTEGER, input_tokens INTEGER, output_tokens INTEGER);
    `, [
      { sql: "INSERT INTO sessions VALUES (?,?,?,?,?)", args: ["kdesk", "Kilo Desktop", "gpt-5", 12, 1767225600000] },
      { sql: "INSERT INTO messages VALUES (?,?,?,?,?,?,?)", args: ["kd", "kdesk", "assistant", "hi", 1767225601000, 8, 4] },
    ]);
    const ctx = createDiscoveryContext({ platform: "win32", homedir: home, env: { USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local") }, isWsl: false });
    expect(kiloCliDbPaths(ctx).some((p) => canonicalPathKey(p) === canonicalPathKey(desktopDb))).toBe(true);
    expect((await kiloCliAdapter.scan(ctx)).usageRecords.some((u) => u.sessionId === "kdesk")).toBe(true);
  });

  it("Codebuff/Freebuff inspects metadata/history/chat files and freebuff.exe without fabricating tokens", async () => {
    const home = tmp("tl-codebuff-");
    const manicode = join(home, ".config", "manicode");
    mkdirSync(join(manicode, "projects", "demo", "chats", "c1"), { recursive: true });
    writeFileSync(join(manicode, "message-history.json"), JSON.stringify(["c1", "c2"]));
    writeFileSync(join(manicode, "freebuff-metadata.json"), JSON.stringify({ version: "1", target: "freebuff" }));
    writeFileSync(join(manicode, "freebuff.exe"), "MZ");
    writeFileSync(join(manicode, "projects", "demo", "chats", "c1", "chat-messages.json"), JSON.stringify({
      sessionId: "c1", title: "Freebuff chat", cwd: "/demo",
      messages: [
        { role: "user", content: "hi", timestamp: "2026-01-01T00:00:00Z" },
        { role: "assistant", content: "ok", timestamp: "2026-01-01T00:00:01Z", usage: { input: 10, output: 5 } },
      ],
    }));
    const ctx = createDiscoveryContext({ platform: "win32", homedir: home, env: { USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local"), PATH: "" }, isWsl: false });
    expect(codebuffChatFiles(ctx).some((p) => p.endsWith("freebuff-metadata.json"))).toBe(true);
    expect(codebuffChatFiles(ctx).some((p) => p.endsWith("message-history.json"))).toBe(true);
    expect(probeAgentInstallation(ctx, "codebuff").installed).toBe(true);
    const scan = await codebuffAdapter.scan(ctx);
    expect(scan.usageRecords.find((u) => u.sessionId === "c1")?.totalTokens).toBe(15);
    // metadata/history files must not invent sessions or token counts
    expect(scan.usageRecords.filter((u) => u.sessionId !== "c1")).toEqual([]);
  });

  it("Freebuff Desktop finds desktop-v2.db under projects and reads WAL read-only", async () => {
    const home = tmp("tl-freebuff-desktop-");
    const desktop = join(home, ".config", "freebuff-desktop");
    const project = join(desktop, "projects", "p1");
    mkdirSync(project, { recursive: true });
    const dbPath = join(project, "desktop-v2.db");
    const db = new DatabaseSync(dbPath);
    try {
      db.exec("PRAGMA journal_mode=WAL; CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT, created_at INTEGER, updated_at INTEGER); CREATE TABLE messages (seq INTEGER PRIMARY KEY, thread_id TEXT, role TEXT, parts_json TEXT, metrics_json TEXT, ts INTEGER);");
      db.prepare("INSERT INTO threads VALUES (?,?,?,?)").run("t1", "WAL thread", 1767225600000, 1767225660000);
      db.prepare("INSERT INTO messages VALUES (?,?,?,?,?,?)").run(1, "t1", "assistant", "[]", JSON.stringify({ usage: { inputTokens: 7, outputTokens: 3 } }), 1767225601000);
    } catch { /* WAL setup can fail on exotic filesystems */ }
    const ctx = createDiscoveryContext({ platform: "linux", homedir: home, env: {}, isWsl: false });
    expect(freebuffDesktopDbs(ctx).some((p) => canonicalPathKey(p) === canonicalPathKey(dbPath))).toBe(true);
    const before = statSync(dbPath).mtimeMs;
    const scan = await codebuffAdapter.scan(ctx);
    expect(scan.usageRecords.find((u) => u.sessionId === "t1")?.totalTokens).toBe(10);
    expect(statSync(dbPath).mtimeMs).toBe(before);
    db.close();
  });

  it("Kimi reads session-index-v5.sqlite, uses KIMI_CODE_HOME precedence, and excludes child/credential dirs", async () => {
    const home = tmp("tl-kimi-");
    const primary = join(home, ".kimi-code");
    const legacy = join(home, ".kimi");
    mkdirSync(join(primary, "database"), { recursive: true });
    mkdirSync(join(legacy, "sessions", "migrated"), { recursive: true });
    const indexDb = join(primary, "database", "session-index-v5.sqlite");
    makeDb(indexDb, `CREATE TABLE session_summary (
      id TEXT PRIMARY KEY, created_at INTEGER, updated_at INTEGER, parent_id TEXT, cwd TEXT, title TEXT,
      client_kind TEXT, extra TEXT
    );`, [
      { sql: "INSERT INTO session_summary VALUES (?,?,?,?,?,?,?,?)", args: ["idx-1", 1767225600, 1767225660, null, "/demo", "Index session", "kimi-code", JSON.stringify({ usageStatus: { total: { inputOther: 40, output: 4, inputCacheRead: 6 } } })] },
      { sql: "INSERT INTO session_summary VALUES (?,?,?,?,?,?,?,?)", args: ["idx-child", 1767225600, 1767225660, "idx-1", "/demo", "Child", "kimi-code", JSON.stringify({ usageStatus: { total: { inputOther: 999, output: 999 } } })] },
    ]);
    writeFileSync(join(legacy, "sessions", "migrated", "state.json"), JSON.stringify({
      sessionId: "migrated", title: "Legacy copy", usage: { inputOther: 999, output: 999 },
    }));
    mkdirSync(join(primary, "sessions", "migrated"), { recursive: true });
    writeFileSync(join(primary, "sessions", "migrated", "state.json"), JSON.stringify({
      sessionId: "migrated", title: "Primary copy", usage: { inputOther: 5, output: 1 },
    }));
    const ctx = createDiscoveryContext({ platform: "linux", homedir: home, env: {}, isWsl: false });
    const scan = await kimiCodeAdapter.scan(ctx);
    expect(scan.usageRecords.find((u) => u.sessionId === "idx-1")?.totalTokens).toBe(50);
    expect(scan.usageRecords.some((u) => u.sessionId === "idx-child")).toBe(false);
    expect(scan.usageRecords.find((u) => u.sessionId === "migrated")?.totalTokens).toBe(6);
    expect((await kimiCliAdapter.scan(ctx)).usageRecords.some((u) => u.sessionId === "migrated")).toBe(false);
  });
});

describe("2026 audit: Crush / Goose / Zed / Kiro / OpenClaw / Hermes / Devin CLI", () => {
  it("Crush parses parts-embedded usage, seconds timestamps, skips children and empty sessions", async () => {
    const dir = tmp("tl-crush-");
    const dbPath = join(dir, "crush.db");
    makeDb(dbPath, `
      CREATE TABLE sessions (id TEXT PRIMARY KEY, parent_session_id TEXT, title TEXT, model TEXT, created_at INTEGER, updated_at INTEGER, project_path TEXT);
      CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT, role TEXT, parts TEXT, created_at INTEGER, updated_at INTEGER);
    `, [
      { sql: "INSERT INTO sessions VALUES (?,?,?,?,?,?,?)", args: ["p", null, "Parent", "gpt-5", 1767225600, 1767225660, "/demo"] },
      { sql: "INSERT INTO sessions VALUES (?,?,?,?,?,?,?)", args: ["child", "p", "Child", "gpt-5", 1767225600, 1767225660, "/demo"] },
      { sql: "INSERT INTO sessions VALUES (?,?,?,?,?,?,?)", args: ["empty", null, "Empty", "gpt-5", 1767225600, 1767225660, "/demo"] },
      { sql: "INSERT INTO messages VALUES (?,?,?,?,?,?)", args: ["m1", "p", "assistant", JSON.stringify([{ type: "text", data: { text: "hi" } }, { type: "finish", data: { usage: { input: 12, output: 3, cacheRead: 5 } } }]), 1767225601, 1767225601] },
    ]);
    const ctx = createDiscoveryContext({ platform: "linux", homedir: "/nope", env: { CRUSH_SQLITE_DB: dbPath }, isWsl: false });
    const scan = await crushAdapter.scan(ctx);
    expect(scan.sessions.map((s) => s.id)).toEqual(["p"]);
    expect(scan.sessions[0]?.startedAt).toBe("2026-01-01T00:00:00.000Z");
    expect(scan.usageRecords[0]?.totalTokens).toBe(20);
    expect(parseCrushProjectsJson({ projects: { a: { path: "/x", data_dir: "/y" } } })).toHaveLength(1);
  });

  it("Goose parses content_json/metadata_json and legacy nested JSONL; GOOSE_PATH_ROOT works", async () => {
    const root = tmp("tl-goose-");
    const sessionsDir = join(root, "data", "sessions");
    mkdirSync(sessionsDir, { recursive: true });
    const dbPath = join(sessionsDir, "sessions.db");
    makeDb(dbPath, `
      CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, working_dir TEXT, model TEXT, created_at INTEGER, updated_at INTEGER);
      CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT, role TEXT, content_json TEXT, metadata_json TEXT, created_timestamp INTEGER);
    `, [
      { sql: "INSERT INTO sessions VALUES (?,?,?,?,?,?)", args: ["g1", "Goose", "/demo", "gpt-5", 1767225600, 1767225660] },
      { sql: "INSERT INTO messages VALUES (?,?,?,?,?,?)", args: ["m1", "g1", "assistant", JSON.stringify([{ type: "text", text: "hi" }]), JSON.stringify({ usage: { input: 20, output: 5 } }), 1767225601] },
    ]);
    writeFileSync(join(sessionsDir, "legacy.jsonl"), JSON.stringify({ sessionId: "legacy", role: "assistant", timestamp: 1767225600, content: "ok", usage: { input: 3, output: 2 } }) + "\n");
    const ctx = createDiscoveryContext({ platform: "linux", homedir: "/nope", env: { GOOSE_PATH_ROOT: root }, isWsl: false });
    expect(gooseDbPaths(ctx).some((p) => canonicalPathKey(p) === canonicalPathKey(dbPath))).toBe(true);
    const scan = await gooseAdapter.scan(ctx);
    expect(scan.usageRecords.find((u) => u.sessionId === "g1")?.totalTokens).toBe(25);
    expect(scan.usageRecords.find((u) => u.sessionId === "legacy")?.totalTokens).toBe(5);
  });

  it("Zed finds db/threads.db on macOS and uses LOCALAPPDATA on Windows", () => {
    const win = createDiscoveryContext({ platform: "win32", homedir: "C:\\Users\\T", env: { LOCALAPPDATA: "C:\\Users\\T\\AppData\\Local", APPDATA: "C:\\Users\\T\\AppData\\Roaming", USERPROFILE: "C:\\Users\\T" }, isWsl: false });
    const winPaths = zedDbPaths(win).map((p) => p.replace(/\\/g, "/").toLowerCase());
    expect(winPaths.some((p) => p.endsWith("/appdata/local/zed/threads/threads.db"))).toBe(true);
    expect(winPaths.some((p) => p.endsWith("/appdata/local/zed/db/threads.db"))).toBe(true);
    expect(winPaths.some((p) => p.includes("appdata/roaming/zed"))).toBe(false);
    const mac = createDiscoveryContext({ platform: "darwin", homedir: "/Users/t", env: {}, isWsl: false });
    expect(zedDbPaths(mac).some((p) => p.includes("Library/Application Support/Zed/db/threads.db"))).toBe(true);
  });

  it("Kiro parses KIRO_HOME sessions.db and legacy workspace-sessions JSON", async () => {
    const root = tmp("tl-kiro-");
    makeDb(join(root, "sessions.db"), `
      CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, model TEXT, created_at INTEGER, updated_at INTEGER);
      CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp INTEGER, input_tokens INTEGER, output_tokens INTEGER);
    `, [
      { sql: "INSERT INTO sessions VALUES (?,?,?,?,?)", args: ["k1", "Kiro", "gpt-5", 1767225600000, 1767225660000] },
      { sql: "INSERT INTO messages VALUES (?,?,?,?,?,?,?)", args: ["km", "k1", "assistant", "hi", 1767225601000, 8, 2] },
    ]);
    const ctx = createDiscoveryContext({ platform: "linux", homedir: "/nope", env: { KIRO_HOME: root }, isWsl: false });
    expect(kiroDbPaths(ctx).some((p) => canonicalPathKey(p) === canonicalPathKey(join(root, "sessions.db")))).toBe(true);
    const scan = await kiroAdapter.scan(ctx);
    expect(scan.usageRecords.find((u) => u.sessionId === "k1")?.totalTokens).toBe(10);
    const home = tmp("tl-kiro-legacy-");
    const ws = join(home, ".config", "Code", "User", "globalStorage", "kiro.kiroagent", "workspace-sessions");
    mkdirSync(ws, { recursive: true });
    writeFileSync(join(ws, "s.json"), JSON.stringify({ sessionId: "legacy-kiro", messages: [{ role: "assistant", content: "hi", usage: { input: 4, output: 1 } }] }));
    const legacyCtx = createDiscoveryContext({ platform: "linux", homedir: home, env: {}, isWsl: false });
    expect((await kiroAdapter.scan(legacyCtx)).usageRecords.some((u) => u.sessionId === "legacy-kiro" && u.totalTokens === 5)).toBe(true);
  });

  it("OpenClaw honors OPENCLAW_STATE_DIR/OPENCLAW_HOME and Hermes honors HERMES_SQLITE_DB/HERMES_HOME", async () => {
    const root = tmp("tl-oc-hermes-");
    const state = join(root, "openclaw-state");
    mkdirSync(join(state, "agents", "main"), { recursive: true });
    writeFileSync(join(state, "agents", "main", "s.jsonl"), JSON.stringify({ sessionId: "oc1", role: "assistant", timestamp: 1767225600, content: "ok", usage: { input: 6, output: 4 } }) + "\n");
    const ocCtx = createDiscoveryContext({ platform: "linux", homedir: "/nope", env: { OPENCLAW_STATE_DIR: state }, isWsl: false });
    expect((await openclawAdapter.scan(ocCtx)).usageRecords.find((u) => u.sessionId === "oc1")?.totalTokens).toBe(10);
    const hermesHome = join(root, "hermes-home");
    makeDb(join(hermesHome, "state.db"), `
      CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, model TEXT, created_at INTEGER, updated_at INTEGER);
      CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp INTEGER, input_tokens INTEGER, output_tokens INTEGER);
    `, [
      { sql: "INSERT INTO sessions VALUES (?,?,?,?,?)", args: ["h1", "Hermes", "gpt-5", 1767225600, 1767225660] },
      { sql: "INSERT INTO messages VALUES (?,?,?,?,?,?,?)", args: ["hm", "h1", "assistant", "hi", 1767225601, 9, 1] },
    ]);
    const hCtx = createDiscoveryContext({ platform: "linux", homedir: "/nope", env: { HERMES_HOME: hermesHome }, isWsl: false });
    expect(hermesDbPaths(hCtx).some((p) => canonicalPathKey(p) === canonicalPathKey(join(hermesHome, "state.db")))).toBe(true);
    expect((await hermesAdapter.scan(hCtx)).usageRecords.find((u) => u.sessionId === "h1")?.totalTokens).toBe(10);
  });

  it("Devin CLI reads %APPDATA% ledger on Windows while web Devin stays cloud-only", async () => {
    const home = tmp("tl-devin-");
    const dbPath = join(home, "AppData", "Roaming", "devin", "cli", "sessions.db");
    makeDb(dbPath, `
      CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, cwd TEXT, model TEXT, created_at INTEGER, updated_at INTEGER);
      CREATE TABLE message_nodes (id TEXT PRIMARY KEY, session_id TEXT, parent_id TEXT, role TEXT, content TEXT, timestamp INTEGER, input_tokens INTEGER, output_tokens INTEGER);
    `, [
      { sql: "INSERT INTO sessions VALUES (?,?,?,?,?,?)", args: ["d1", "Devin CLI", "/demo", "gpt-5", 1767225600000, 1767225660000] },
      { sql: "INSERT INTO message_nodes VALUES (?,?,?,?,?,?,?,?)", args: ["dn", "d1", null, "assistant", "hi", 1767225601000, 11, 4] },
    ]);
    const ctx = createDiscoveryContext({ platform: "win32", homedir: home, env: { USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local") }, isWsl: false });
    expect(devinCliDbPaths(ctx).some((p) => canonicalPathKey(p) === canonicalPathKey(dbPath))).toBe(true);
    expect((await devinCliAdapter.scan(ctx)).usageRecords.find((u) => u.sessionId === "d1")?.totalTokens).toBe(15);
    expect((await devinAdapter.detect(ctx)).status).toBe("cloud-only");
  });
});

describe("2026 audit: cross-OS binaries, extensions and incremental SQLite", () => {
  it("Windows finds .cmd/.ps1 shims in Programs/pnpm/WinGet/scoop/kimi-code/manicode/Python", () => {
    const home = tmp("tl-win-bins-");
    const dirsToCheck = [
      ["AppData", "Roaming", "npm", "kilo.cmd"],
      ["AppData", "Local", "Programs", "codex.exe"],
      ["AppData", "Local", "pnpm", "crush.ps1"],
      ["AppData", "Local", "Microsoft", "WinGet", "Links", "kimi.exe"],
      ["scoop", "shims", "goose.cmd"],
      [".kimi-code", "bin", "kimi.exe"],
      [".config", "manicode", "freebuff.ps1"],
      [".cargo", "bin", "aider.exe"],
      ["AppData", "Local", "Programs", "Python", "Python312", "Scripts", "hermes.exe"],
    ];
    for (const parts of dirsToCheck) {
      const file = join(home, ...parts);
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, "stub");
    }
    const ctx = createDiscoveryContext({
      platform: "win32", homedir: home,
      env: { USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local"), PATH: "", PATHEXT: ".COM;.EXE;.BAT;.CMD;.PS1" },
      isWsl: false,
    });
    expect(findExecutable(ctx, ["kilo"])?.endsWith("kilo.cmd")).toBe(true);
    expect(findExecutable(ctx, ["codex"])?.endsWith("codex.exe")).toBe(true);
    expect(findExecutable(ctx, ["crush"])?.endsWith("crush.ps1")).toBe(true);
    expect(findExecutable(ctx, ["kimi"])?.endsWith("kimi.exe")).toBe(true);
    expect(findExecutable(ctx, ["goose"])?.endsWith("goose.cmd")).toBe(true);
    expect(findExecutable(ctx, ["freebuff"])?.endsWith("freebuff.ps1")).toBe(true);
    expect(findExecutable(ctx, ["aider"])?.endsWith("aider.exe")).toBe(true);
    expect(findExecutable(ctx, ["hermes"])?.endsWith("hermes.exe")).toBe(true);
  });

  it("Linux searches Flatpak/Snap/XDG bin fallbacks", () => {
    const home = tmp("tl-linux-bins-");
    const flatpakBin = join(home, ".local", "share", "flatpak", "exports", "bin");
    const snapBin = join(home, "snap", "bin");
    mkdirSync(flatpakBin, { recursive: true });
    mkdirSync(snapBin, { recursive: true });
    writeFileSync(join(flatpakBin, "opencode"), "#!/bin/sh\n");
    writeFileSync(join(snapBin, "zed"), "#!/bin/sh\n");
    const ctx = createDiscoveryContext({ platform: "linux", homedir: home, env: { PATH: "/usr/bin" }, isWsl: false });
    expect(canonicalPathKey(findExecutable(ctx, ["opencode"]) ?? "")).toBe(canonicalPathKey(join(flatpakBin, "opencode")));
    expect(canonicalPathKey(findExecutable(ctx, ["zed"]) ?? "")).toBe(canonicalPathKey(join(snapBin, "zed")));
  });

  it("macOS finds ~/Applications .app bundles when PATH is stripped", () => {
    const home = tmp("tl-mac-app-");
    const app = join(home, "Applications", "Zed.app");
    mkdirSync(app, { recursive: true });
    const ctx = createDiscoveryContext({ platform: "darwin", homedir: home, env: { PATH: "/usr/bin" }, isWsl: false });
    expect(canonicalPathKey(findDesktopAppInstall(ctx, ["Zed"]) ?? "")).toBe(canonicalPathKey(app));
  });

  it("extension-only installs report installed (0 sessions), not not-installed", async () => {
    const home = tmp("tl-ext-");
    const ext = join(home, ".vscode", "extensions", "saoudrizwan.claude-dev-3.0.0");
    mkdirSync(ext, { recursive: true });
    const ctx = createDiscoveryContext({ platform: "linux", homedir: home, env: {}, isWsl: false });
    expect(await clineAdapter.detect(ctx)).toMatchObject({ installed: true, status: "detected-no-usage" });
    mkdirSync(join(home, ".vscode", "extensions", "Continue.continue-1.0.0"), { recursive: true });
    expect(await continueAdapter.detect(ctx)).toMatchObject({ installed: true, status: "detected-no-usage" });
    mkdirSync(join(home, ".vscode", "extensions", "GitHub.copilot-chat-0.20.0"), { recursive: true });
    expect(await copilotIdeAdapter.detect(ctx)).toMatchObject({ installed: true, status: "detected-no-usage" });
  });

  it("generic SQLite adapter remains active when previousCursors are supplied", async () => {
    const home = tmp("tl-incremental-");
    const dbDir = join(home, ".local", "share", "zed");
    mkdirSync(join(dbDir, "threads"), { recursive: true });
    makeDb(join(dbDir, "threads", "threads.db"), `
      CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT);
      CREATE TABLE messages (id TEXT PRIMARY KEY, thread_id TEXT, role TEXT, content TEXT, timestamp INTEGER, input_tokens INTEGER, output_tokens INTEGER);
    `, [
      { sql: "INSERT INTO threads VALUES (?,?)", args: ["z1", "Zed"] },
      { sql: "INSERT INTO messages VALUES (?,?,?,?,?,?,?)", args: ["m1", "z1", "assistant", "hi", 1767225600, 10, 5] },
    ]);
    const ctx = createDiscoveryContext({ platform: "linux", homedir: home, env: {}, isWsl: false });
    const first = await scanAllAdapters(ctx, {});
    expect(first.detections.find((d) => d.agentId === "zed")?.status).toBe("active");
    const second = await scanAllAdapters(ctx, first.cursors);
    expect(second.detections.find((d) => d.agentId === "zed")?.status).toBe("active");
    expect(second.usageRecords.filter((u) => u.agentId === "zed")).toHaveLength(1);
  });
});
