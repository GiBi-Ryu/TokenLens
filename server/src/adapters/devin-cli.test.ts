import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { SUPPORTED_AGENTS } from "@tokenlens/shared";
import { canonicalPathKey, createDiscoveryContext } from "../platform/paths.ts";
import {
  base44Adapter,
  boltAdapter,
  devinAdapter,
  devinCliAdapter,
  devinCliDataDirs,
  devinCliDbPaths,
  julesAdapter,
  lovableAdapter,
  replitAgentAdapter,
  v0Adapter,
} from "./autonomous-and-cloud.ts";
import { scanAllAdapters } from "./index.ts";

const dirs: string[] = [];
function tmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function makeDevinDb(
  dbPath: string,
  opts: { withTokens: boolean; withMessages?: boolean; sessionId?: string } = { withTokens: true },
): void {
  mkdirSync(dirname(dbPath), { recursive: true });
  const sessionId = opts.sessionId ?? "devin-s1";
  const db = new DatabaseSync(dbPath);
  try {
    if (opts.withTokens) {
      db.exec(`
        CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, cwd TEXT, model TEXT, created_at INTEGER, updated_at INTEGER);
        CREATE TABLE message_nodes (id TEXT PRIMARY KEY, session_id TEXT, parent_id TEXT, role TEXT, content TEXT, timestamp INTEGER, input_tokens INTEGER, output_tokens INTEGER);
      `);
      db.prepare("INSERT INTO sessions VALUES (?,?,?,?,?,?)").run(
        sessionId,
        "Devin CLI session",
        "/demo/devin",
        "gpt-5",
        1767225600000,
        1767225660000,
      );
      if (opts.withMessages !== false) {
        db.prepare("INSERT INTO message_nodes VALUES (?,?,?,?,?,?,?,?)").run(
          "node-1",
          sessionId,
          null,
          "assistant",
          "done",
          1767225601000,
          100,
          50,
        );
      }
    } else {
      db.exec(`
        CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, cwd TEXT, model TEXT, created_at INTEGER, updated_at INTEGER);
        CREATE TABLE message_nodes (id TEXT PRIMARY KEY, session_id TEXT, parent_id TEXT, role TEXT, content TEXT, timestamp INTEGER);
      `);
      db.prepare("INSERT INTO sessions VALUES (?,?,?,?,?,?)").run(
        sessionId,
        "Tokenless Devin CLI session",
        "/demo/tokenless",
        "unknown",
        1767225600000,
        1767225660000,
      );
      if (opts.withMessages !== false) {
        db.prepare("INSERT INTO message_nodes VALUES (?,?,?,?,?,?)").run(
          "node-1",
          sessionId,
          null,
          "assistant",
          "hello without token columns",
          1767225601000,
        );
      }
    }
  } finally {
    db.close();
  }
}

describe("Devin CLI local SQLite discovery", () => {
  it("is classified as a local terminal agent, not cloud-only", () => {
    const spec = SUPPORTED_AGENTS.find((agent) => agent.id === "devin-cli");
    expect(spec?.category).toBe("terminal");
    expect(spec?.adapter).toBe("devin");
  });

  it("Windows: discovers %APPDATA%\\devin\\cli\\sessions.db and parses sessions/message_nodes", async () => {
    const home = tmp("tl-devin-win-");
    const appData = join(home, "AppData", "Roaming");
    const dbPath = join(appData, "devin", "cli", "sessions.db");
    makeDevinDb(dbPath, { withTokens: true, sessionId: "win-session" });
    const ctx = createDiscoveryContext({
      platform: "win32",
      homedir: home,
      env: {
        APPDATA: appData,
        USERPROFILE: home,
        LOCALAPPDATA: join(home, "AppData", "Local"),
        PATH: "",
      },
      isWsl: false,
    });

    expect(canonicalPathKey(devinCliDbPaths(ctx)[0] ?? "")).toBe(canonicalPathKey(dbPath));
    expect(
      devinCliDataDirs(ctx).some((p) => canonicalPathKey(p) === canonicalPathKey(join(appData, "devin", "cli"))),
    ).toBe(true);
    const detection = await devinCliAdapter.detect(ctx);
    expect(detection).toMatchObject({ installed: true, status: "active" });
    const scan = await devinCliAdapter.scan(ctx);
    expect(scan.sessions.find((session) => session.id === "win-session")?.totalTokens.total).toBe(150);
    expect(scan.usageRecords.find((usage) => usage.sessionId === "win-session")?.totalTokens).toBe(150);
  });

  it("Windows: falls back to %USERPROFILE%\\.local\\share\\devin\\cli\\sessions.db", async () => {
    const home = tmp("tl-devin-win-fallback-");
    const dbPath = join(home, ".local", "share", "devin", "cli", "sessions.db");
    makeDevinDb(dbPath, { withTokens: true, sessionId: "fallback-session" });
    const ctx = createDiscoveryContext({
      platform: "win32",
      homedir: home,
      env: {
        APPDATA: join(home, "AppData", "Roaming"),
        USERPROFILE: home,
        LOCALAPPDATA: join(home, "AppData", "Local"),
        PATH: "",
      },
      isWsl: false,
    });

    const paths = devinCliDbPaths(ctx);
    const canonicalPaths = paths.map((p) => canonicalPathKey(p));
    const appDataDb = join(home, "AppData", "Roaming", "devin", "cli", "sessions.db");
    expect(canonicalPaths.indexOf(canonicalPathKey(dbPath))).toBeGreaterThanOrEqual(0);
    expect(canonicalPaths.indexOf(canonicalPathKey(appDataDb))).toBeLessThan(
      canonicalPaths.indexOf(canonicalPathKey(dbPath)),
    );
    expect((await devinCliAdapter.scan(ctx)).usageRecords.find((usage) => usage.sessionId === "fallback-session")?.totalTokens).toBe(150);
  });

  it("Unix: discovers ~/.local/share/devin/cli/sessions.db", async () => {
    const home = tmp("tl-devin-unix-");
    const dbPath = join(home, ".local", "share", "devin", "cli", "sessions.db");
    makeDevinDb(dbPath, { withTokens: true, sessionId: "unix-session" });
    const ctx = createDiscoveryContext({
      platform: "linux",
      homedir: home,
      env: { PATH: "" },
      isWsl: false,
    });

    expect(canonicalPathKey(devinCliDbPaths(ctx)[0] ?? "")).toBe(canonicalPathKey(dbPath));
    expect((await devinCliAdapter.detect(ctx)).status).toBe("active");
    const scan = await devinCliAdapter.scan(ctx);
    expect(scan.sessions.find((session) => session.id === "unix-session")?.totalTokens.total).toBe(150);
  });

  it("Unix: honors $XDG_DATA_HOME/devin/cli/sessions.db", async () => {
    const home = tmp("tl-devin-xdg-home-");
    const xdg = join(tmp("tl-devin-xdg-"), "data");
    const dbPath = join(xdg, "devin", "cli", "sessions.db");
    makeDevinDb(dbPath, { withTokens: true, sessionId: "xdg-session" });
    const ctx = createDiscoveryContext({
      platform: "linux",
      homedir: home,
      env: { XDG_DATA_HOME: xdg, PATH: "" },
      isWsl: false,
    });

    expect(canonicalPathKey(devinCliDbPaths(ctx)[0] ?? "")).toBe(canonicalPathKey(dbPath));
    expect((await devinCliAdapter.scan(ctx)).usageRecords.find((usage) => usage.sessionId === "xdg-session")?.totalTokens).toBe(150);
  });

  it("env overrides take priority: CASS_DEVIN_DATA_ROOT > CHISEL_SESSION_DB > DEVIN_SESSIONS_DIR > defaults", async () => {
    const home = tmp("tl-devin-env-home-");
    const cassRoot = tmp("tl-devin-cass-");
    const chiselDir = tmp("tl-devin-chisel-");
    const devinDir = tmp("tl-devin-sessions-");
    const cassDb = join(cassRoot, "cli", "sessions.db");
    const chiselDb = join(chiselDir, "chisel.db");
    const devinDb = join(devinDir, "sessions.db");
    const homeDb = join(home, ".local", "share", "devin", "cli", "sessions.db");
    makeDevinDb(cassDb, { withTokens: true, sessionId: "cass-session" });
    makeDevinDb(chiselDb, { withTokens: true, sessionId: "chisel-session" });
    makeDevinDb(devinDb, { withTokens: true, sessionId: "devin-dir-session" });
    makeDevinDb(homeDb, { withTokens: true, sessionId: "home-session" });

    const ctx = createDiscoveryContext({
      platform: "linux",
      homedir: home,
      env: {
        CASS_DEVIN_DATA_ROOT: cassRoot,
        CHISEL_SESSION_DB: chiselDb,
        DEVIN_SESSIONS_DIR: devinDir,
        PATH: "",
      },
      isWsl: false,
    });

    const paths = devinCliDbPaths(ctx);
    const canonicalPaths = paths.map((p) => canonicalPathKey(p));
    const indexOfPath = (p: string) => canonicalPaths.indexOf(canonicalPathKey(p));
    expect(indexOfPath(cassDb)).toBeGreaterThanOrEqual(0);
    expect(indexOfPath(cassDb)).toBeLessThan(indexOfPath(chiselDb));
    expect(indexOfPath(chiselDb)).toBeLessThan(indexOfPath(devinDb));
    expect(indexOfPath(devinDb)).toBeLessThan(indexOfPath(homeDb));
    const scan = await devinCliAdapter.scan(ctx);
    for (const sid of ["cass-session", "chisel-session", "devin-dir-session", "home-session"]) {
      expect(scan.usageRecords.some((usage) => usage.sessionId === sid && usage.totalTokens === 150)).toBe(true);
    }
  });

  it("detects installation via devin executable on PATH (PATH/PATHEXT: .exe/.cmd/.ps1)", async () => {
    for (const ext of [".exe", ".cmd", ".ps1"]) {
      const home = tmp("tl-devin-exe-win-");
      const bin = join(home, "bin");
      mkdirSync(bin, { recursive: true });
      const exe = join(bin, `devin${ext}`);
      writeFileSync(exe, "stub");
      const ctx = createDiscoveryContext({
        platform: "win32",
        homedir: home,
        env: {
          PATH: bin,
          PATHEXT: ".EXE;.CMD;.PS1",
          APPDATA: join(home, "AppData", "Roaming"),
          USERPROFILE: home,
        },
        isWsl: false,
      });
      const detection = await devinCliAdapter.detect(ctx);
      expect(detection).toMatchObject({ installed: true, status: "detected-no-usage" });
      expect(detection.detectedPaths.some((path) => path.toLowerCase().endsWith(`devin${ext}`))).toBe(true);
    }

    const unixHome = tmp("tl-devin-exe-unix-");
    const unixBin = join(unixHome, "bin");
    mkdirSync(unixBin, { recursive: true });
    const unixExe = join(unixBin, "devin");
    writeFileSync(unixExe, "#!/bin/sh\nexit 0\n");
    const unixCtx = createDiscoveryContext({
      platform: "linux",
      homedir: unixHome,
      env: { PATH: unixBin },
      isWsl: false,
    });
    expect(await devinCliAdapter.detect(unixCtx)).toMatchObject({
      installed: true,
      status: "detected-no-usage",
    });
  });

  it("detects an empty devin/cli directory and an empty sessions.db as installed", async () => {
    const home = tmp("tl-devin-empty-");
    const cliDir = join(home, ".local", "share", "devin", "cli");
    mkdirSync(cliDir, { recursive: true });
    const dirCtx = createDiscoveryContext({
      platform: "linux",
      homedir: home,
      env: { PATH: "" },
      isWsl: false,
    });
    const byDir = await devinCliAdapter.detect(dirCtx);
    expect(byDir).toMatchObject({ installed: true, status: "detected-no-usage" });
    expect(byDir.detectedPaths.some((p) => canonicalPathKey(p) === canonicalPathKey(cliDir))).toBe(true);

    const dbCtxHome = tmp("tl-devin-empty-db-");
    const dbPath = join(dbCtxHome, ".local", "share", "devin", "cli", "sessions.db");
    mkdirSync(dirname(dbPath), { recursive: true });
    writeFileSync(dbPath, "");
    const dbCtx = createDiscoveryContext({
      platform: "linux",
      homedir: dbCtxHome,
      env: { PATH: "" },
      isWsl: false,
    });
    const byDb = await devinCliAdapter.detect(dbCtx);
    expect(byDb).toMatchObject({ installed: true, status: "detected-no-usage" });
    expect(byDb.detectedPaths.some((p) => canonicalPathKey(p) === canonicalPathKey(dbPath))).toBe(true);
  });

  it("reports tokenless sessions honestly with 0 tokens and no fabricated usage", async () => {
    const home = tmp("tl-devin-tokenless-");
    const dbPath = join(home, ".local", "share", "devin", "cli", "sessions.db");
    makeDevinDb(dbPath, { withTokens: false, sessionId: "tokenless-session" });
    const ctx = createDiscoveryContext({
      platform: "linux",
      homedir: home,
      env: { PATH: "" },
      isWsl: false,
    });

    const detection = await devinCliAdapter.detect(ctx);
    expect(detection.status).toBe("detected-no-usage");
    expect(detection.reason).toContain("token columns absent");
    const scan = await devinCliAdapter.scan(ctx);
    expect(scan.usageRecords).toEqual([]);
    const session = scan.sessions.find((item) => item.id === "tokenless-session");
    expect(session?.totalTokens.total).toBe(0);
    expect(session?.messages[0]?.tokens).toBeUndefined();
  });

  it("keeps session rows with 0 tokens even when no message_nodes rows exist", async () => {
    const home = tmp("tl-devin-session-only-");
    const dbPath = join(home, ".local", "share", "devin", "cli", "sessions.db");
    makeDevinDb(dbPath, { withTokens: false, withMessages: false, sessionId: "session-only" });
    const ctx = createDiscoveryContext({
      platform: "linux",
      homedir: home,
      env: { PATH: "" },
      isWsl: false,
    });

    const scan = await devinCliAdapter.scan(ctx);
    expect(scan.usageRecords).toEqual([]);
    expect(scan.sessions.find((item) => item.id === "session-only")?.totalTokens.total).toBe(0);
  });

  it("reads live WAL databases strictly read-only without mutating the main DB file", async () => {
    const home = tmp("tl-devin-wal-");
    const dir = join(home, ".local", "share", "devin", "cli");
    mkdirSync(dir, { recursive: true });
    const dbPath = join(dir, "sessions.db");
    const writer = new DatabaseSync(dbPath);
    try {
      writer.exec("PRAGMA journal_mode=WAL;");
      writer.exec(`
        CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, cwd TEXT, model TEXT, created_at INTEGER, updated_at INTEGER);
        CREATE TABLE message_nodes (id TEXT PRIMARY KEY, session_id TEXT, parent_id TEXT, role TEXT, content TEXT, timestamp INTEGER, input_tokens INTEGER, output_tokens INTEGER);
      `);
      writer.prepare("INSERT INTO sessions VALUES (?,?,?,?,?,?)").run(
        "wal-session",
        "Live WAL session",
        "/demo/wal",
        "gpt-5",
        1767225600000,
        1767225660000,
      );
      writer.prepare("INSERT INTO message_nodes VALUES (?,?,?,?,?,?,?,?)").run(
        "wal-node",
        "wal-session",
        null,
        "assistant",
        "wal write",
        1767225601000,
        12,
        3,
      );
      const before = readFileSync(dbPath);
      const ctx = createDiscoveryContext({
        platform: "linux",
        homedir: home,
        env: { PATH: "" },
        isWsl: false,
      });
      const scan = await devinCliAdapter.scan(ctx);
      expect(scan.usageRecords.find((usage) => usage.sessionId === "wal-session")?.totalTokens).toBe(15);
      expect(readFileSync(dbPath).equals(before)).toBe(true);
    } finally {
      writer.close();
    }
  });
});

describe("cloud-only agents stay honest and clearly labeled", () => {
  it("Devin web stays cloud-only with zero usage", async () => {
    const home = tmp("tl-devin-web-");
    const ctx = createDiscoveryContext({ platform: "linux", homedir: home, env: { PATH: "" }, isWsl: false });
    const detection = await devinAdapter.detect(ctx);
    expect(detection.status).toBe("cloud-only");
    expect(detection.installed).toBe(false);
    expect(detection.reason).toContain("browser/cloud");
    expect((await devinAdapter.scan(ctx)).usageRecords).toEqual([]);
  });

  it("Jules stays cloud-only (0 tokens) and recognizes jules.cmd as installed (cloud-backed)", async () => {
    const home = tmp("tl-jules-");
    const emptyCtx = createDiscoveryContext({ platform: "linux", homedir: home, env: { PATH: "" }, isWsl: false });
    const absent = await julesAdapter.detect(emptyCtx);
    expect(absent.status).toBe("cloud-only");
    expect(absent.installed).toBe(false);
    expect(absent.reason).toContain("December 31, 2026");
    expect((await julesAdapter.scan(emptyCtx)).usageRecords).toEqual([]);

    const bin = join(home, "bin");
    mkdirSync(bin, { recursive: true });
    const julesCmd = join(bin, "jules.cmd");
    writeFileSync(julesCmd, "@echo off\r\n");
    const installedCtx = createDiscoveryContext({
      platform: "win32",
      homedir: home,
      env: {
        PATH: bin,
        PATHEXT: ".EXE;.CMD;.PS1",
        APPDATA: join(home, "AppData", "Roaming"),
        USERPROFILE: home,
      },
      isWsl: false,
    });
    const installed = await julesAdapter.detect(installedCtx);
    expect(installed.status).toBe("cloud-only");
    expect(installed.installed).toBe(true);
    expect(installed.detectedPaths.some((path) => path.toLowerCase().endsWith("jules.cmd"))).toBe(true);
    expect(installed.reason).toContain("installed (cloud-backed)");
    expect(installed.reason).toContain("December 31, 2026");
    expect((await julesAdapter.scan(installedCtx)).usageRecords).toEqual([]);
  });

  it("remaining cloud/web-only agents always report cloud-only with zero fabricated tokens", async () => {
    const home = tmp("tl-cloud-only-");
    const ctx = createDiscoveryContext({ platform: "linux", homedir: home, env: { PATH: "" }, isWsl: false });
    const adapters = [replitAgentAdapter, boltAdapter, lovableAdapter, v0Adapter, base44Adapter];
    for (const adapter of adapters) {
      const detection = await adapter.detect(ctx);
      expect(detection.status).toBe("cloud-only");
      expect(detection.installed).toBe(false);
      expect(detection.capability).toBe("detection-only");
      expect(detection.reason).toContain("browser/cloud");
      expect((await adapter.scan(ctx)).usageRecords).toEqual([]);
    }
  });

  it("registry scan keeps Devin CLI active and the seven cloud-only agents cloud-only", async () => {
    const home = tmp("tl-registry-cloud-");
    const dbPath = join(home, ".local", "share", "devin", "cli", "sessions.db");
    makeDevinDb(dbPath, { withTokens: true, sessionId: "registry-devin-cli" });
    const bin = join(home, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "jules"), "#!/bin/sh\nexit 0\n");
    const ctx = createDiscoveryContext({
      platform: "linux",
      homedir: home,
      env: { PATH: bin },
      isWsl: false,
    });
    const result = await scanAllAdapters(ctx, {});
    expect(result.detections.find((detection) => detection.agentId === "devin-cli")).toMatchObject({
      installed: true,
      status: "active",
    });
    for (const id of ["devin", "jules", "replit-agent", "bolt", "lovable", "v0", "base44"] as const) {
      const detection = result.detections.find((item) => item.agentId === id);
      expect(detection?.status).toBe("cloud-only");
      expect(result.usageRecords.filter((usage) => usage.agentId === id)).toEqual([]);
      expect(result.sessions.filter((session) => session.agent === id)).toEqual([]);
    }
    expect(result.detections.find((detection) => detection.agentId === "jules")?.installed).toBe(true);
  }, 20_000);
});
