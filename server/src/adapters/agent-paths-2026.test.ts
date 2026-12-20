import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { createDiscoveryContext } from "../platform/paths.ts";
import { claudeAdapter } from "./claude.ts";
import { codexCliAdapter } from "./codex.ts";
import { geminiAdapter } from "./gemini.ts";
import { qwenCodeAdapter } from "./qwen-code.ts";
import { opencodeAdapter } from "./opencode.ts";
import { clineAdapter } from "./cline.ts";
import { traeAdapter, kiroAdapter } from "./ide-detectors.ts";
import { jetbrainsJunieAdapter } from "./jetbrains-junie.ts";
import { openclawAdapter } from "./hermes-openclaw.ts";
import { copilotCliAdapter } from "./copilot.ts";
import { devinCliAdapter } from "./autonomous-and-cloud.ts";

const FIXTURES = join(process.cwd(), "src/__fixtures__");
const dirs: string[] = [];
function tmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

describe("remaining 2026 env overrides and extension paths", () => {
  it("Claude CLAUDE_CONFIG_DIR", async () => {
    const config = tmp("tokenlens-claude-cfg-");
    cpSync(join(FIXTURES, "claude/projects"), join(config, "projects"), { recursive: true });
    const ctx = createDiscoveryContext({ platform: "linux", homedir: "/nope", env: { CLAUDE_CONFIG_DIR: config }, isWsl: false });
    expect((await claudeAdapter.detect(ctx)).status).toBe("active");
    expect((await claudeAdapter.scan(ctx)).sessions).toHaveLength(1);
  });

  it("Codex CODEX_HOME", async () => {
    const home = tmp("tokenlens-codex-home-");
    cpSync(join(FIXTURES, "codex/sessions"), join(home, "sessions"), { recursive: true });
    const ctx = createDiscoveryContext({ platform: "linux", homedir: "/nope", env: { CODEX_HOME: home }, isWsl: false });
    expect((await codexCliAdapter.detect(ctx)).status).toBe("active");
    expect((await codexCliAdapter.scan(ctx)).sessions).toHaveLength(2);
  });

  it("Gemini GEMINI_HOME", async () => {
    const home = tmp("tokenlens-gemini-home-");
    cpSync(join(FIXTURES, "gemini/tmp"), join(home, "tmp"), { recursive: true });
    const ctx = createDiscoveryContext({ platform: "linux", homedir: "/nope", env: { GEMINI_HOME: home }, isWsl: false });
    expect((await geminiAdapter.detect(ctx)).status).toBe("active");
    expect((await geminiAdapter.scan(ctx)).sessions).toHaveLength(2);
  });

  it("Qwen QWEN_RUNTIME_DIR/QWEN_HOME and legacy ~/.qwen/tmp", async () => {
    const runtime = tmp("tokenlens-qwen-runtime-");
    mkdirSync(join(runtime, "projects"), { recursive: true });
    writeFileSync(join(runtime, "projects", "q.jsonl"), JSON.stringify({
      sessionId: "q-runtime", role: "assistant", timestamp: "2026-01-01T00:00:00Z", content: "ok",
      usage: { input_tokens: 10, output_tokens: 5 },
    }) + "\n");
    const ctx = createDiscoveryContext({ platform: "linux", homedir: "/nope", env: { QWEN_RUNTIME_DIR: runtime }, isWsl: false });
    expect((await qwenCodeAdapter.scan(ctx)).usageRecords[0]?.sessionId).toBe("q-runtime");

    const home = tmp("tokenlens-qwen-home-");
    mkdirSync(join(home, ".qwen", "tmp"), { recursive: true });
    writeFileSync(join(home, ".qwen", "tmp", "legacy.jsonl"), JSON.stringify({
      sessionId: "q-legacy", role: "assistant", timestamp: "2026-01-01T00:00:00Z", content: "ok",
      usage: { input: 3, output: 2 },
    }) + "\n");
    const legacyCtx = createDiscoveryContext({ platform: "linux", homedir: home, env: {}, isWsl: false });
    expect((await qwenCodeAdapter.scan(legacyCtx)).usageRecords[0]?.sessionId).toBe("q-legacy");
  });

  it("OpenCode OPENCODE_SQLITE_DB and OPENCODE_STORAGE_ROOT legacy JSON", async () => {
    const dir = tmp("tokenlens-open-oc-");
    const dbPath = join(dir, "custom-opencode.db");
    const db = new DatabaseSync(dbPath);
    try {
      db.exec(`CREATE TABLE session_v2 (
        id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, slug TEXT, directory TEXT, title TEXT,
        version TEXT, cost REAL DEFAULT 0, tokens_input INTEGER DEFAULT 0, tokens_output INTEGER DEFAULT 0,
        tokens_reasoning INTEGER DEFAULT 0, tokens_cache_read INTEGER DEFAULT 0, tokens_cache_write INTEGER DEFAULT 0,
        agent TEXT, model TEXT, time_created INTEGER, time_updated INTEGER
      );`);
      db.prepare("INSERT INTO session_v2 (id,slug,directory,title,version,tokens_input,tokens_output,model,time_created,time_updated) VALUES ('oc-env','s','/demo','Env DB','2',50,5,?,1767225600000,1767225660000)")
        .run(JSON.stringify({ id: "gpt-5" }));
    } finally { db.close(); }
    const ctx = createDiscoveryContext({ platform: "linux", homedir: "/nope", env: { OPENCODE_SQLITE_DB: dbPath }, isWsl: false });
    expect((await opencodeAdapter.detect(ctx)).status).toBe("active");
    expect((await opencodeAdapter.scan(ctx)).sessions.some((s) => s.id === "oc-env")).toBe(true);

    const storageRoot = tmp("tokenlens-open-oc-storage-");
    const sessionDir = join(storageRoot, "session", "proj");
    const messageDir = join(storageRoot, "message", "ses-legacy");
    mkdirSync(sessionDir, { recursive: true });
    mkdirSync(messageDir, { recursive: true });
    writeFileSync(join(sessionDir, "ses-legacy.json"), JSON.stringify({ id: "ses-legacy", title: "Legacy JSON", directory: "/demo/legacy" }));
    writeFileSync(join(messageDir, "m1.json"), JSON.stringify({
      id: "m1", sessionID: "ses-legacy", role: "assistant", time_created: 1767225600000,
      tokens: { input: 20, output: 4, cache: { read: 6 } },
    }));
    const storageCtx = createDiscoveryContext({ platform: "linux", homedir: "/nope", env: { OPENCODE_STORAGE_ROOT: storageRoot }, isWsl: false });
    const legacyScan = await opencodeAdapter.scan(storageCtx);
    expect(legacyScan.sessions.some((s) => s.id === "ses-legacy")).toBe(true);
    expect(legacyScan.usageRecords.some((u) => u.sessionId === "ses-legacy" && u.totalTokens === 30)).toBe(true);
  });

  it("Cline CLINE_SESSION_DATA_DIR + Trae/Kiro/Junie legacy paths", async () => {
    const data = tmp("tokenlens-cline-data-");
    mkdirSync(join(data, "tasks"), { recursive: true });
    cpSync(join(FIXTURES, "cline/tasks/task-cline-1"), join(data, "tasks", "task-env"), { recursive: true });
    const ctx = createDiscoveryContext({ platform: "linux", homedir: "/nope", env: { CLINE_SESSION_DATA_DIR: data }, isWsl: false });
    expect((await clineAdapter.detect(ctx)).status).toBe("active");
    expect((await clineAdapter.scan(ctx)).sessions.some((s) => s.id === "task-env")).toBe(true);

    const home = tmp("tokenlens-ide-legacy-");
    mkdirSync(join(home, ".trae", "cli", "sessions"), { recursive: true });
    mkdirSync(join(home, ".trae", "cli", "archived_sessions"), { recursive: true });
    mkdirSync(join(home, "AppData", "Roaming", "Kiro", "User", "globalStorage", "kiro.kiroagent", "workspace-sessions"), { recursive: true });
    mkdirSync(join(home, "AppData", "Roaming", "JetBrains", "IntelliJIdea2026.1", "plugins", "junie"), { recursive: true });
    const winCtx = createDiscoveryContext({
      platform: "win32", homedir: home,
      env: { USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local") },
      isWsl: false,
    });
    expect((await traeAdapter.detect(winCtx)).installed).toBe(true);
    expect((await kiroAdapter.detect(winCtx)).installed).toBe(true);
    expect((await jetbrainsJunieAdapter.detect(winCtx)).installed).toBe(true);
  });

  it("OpenClaw named profile + Copilot OTEL + Devin DEVIN_SESSIONS_DIR", async () => {
    const home = tmp("tokenlens-misc-home-");
    const profileAgents = join(home, ".openclaw-work", "agents", "main");
    mkdirSync(profileAgents, { recursive: true });
    writeFileSync(join(profileAgents, "s.jsonl"), JSON.stringify({
      sessionId: "oc-profile", role: "assistant", timestamp: "2026-01-01T00:00:00Z", content: "ok", usage: { input: 8, output: 2 },
    }) + "\n");
    const ocCtx = createDiscoveryContext({ platform: "linux", homedir: home, env: { OPENCLAW_PROFILE: "work" }, isWsl: false });
    expect((await openclawAdapter.scan(ocCtx)).usageRecords.some((u) => u.sessionId === "oc-profile" && u.totalTokens === 10)).toBe(true);

    const otel = join(home, "otel-events.jsonl");
    writeFileSync(otel, JSON.stringify({ sessionId: "copilot-otel", role: "assistant", timestamp: "2026-01-01T00:00:00Z", content: "ok", usage: { input: 7, output: 3 } }) + "\n");
    const cpCtx = createDiscoveryContext({ platform: "linux", homedir: home, env: { COPILOT_OTEL_FILE_EXPORTER_PATH: otel }, isWsl: false });
    expect((await copilotCliAdapter.scan(cpCtx)).usageRecords.some((u) => u.sessionId === "copilot-otel" && u.totalTokens === 10)).toBe(true);

    const sessionsDir = tmp("tokenlens-devin-dir-");
    const dbPath = join(sessionsDir, "sessions.db");
    const db = new DatabaseSync(dbPath);
    try {
      db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, created_at INTEGER, updated_at INTEGER);
               CREATE TABLE message_nodes (id TEXT PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp INTEGER, input_tokens INTEGER, output_tokens INTEGER);`);
      db.prepare("INSERT INTO sessions VALUES ('dev-dir','Dir session',1767225600000,1767225601000)").run();
      db.prepare("INSERT INTO message_nodes VALUES ('n1','dev-dir','assistant','hi',1767225600000,4,1)").run();
    } finally { db.close(); }
    const dvCtx = createDiscoveryContext({ platform: "linux", homedir: home, env: { DEVIN_SESSIONS_DIR: sessionsDir }, isWsl: false });
    expect((await devinCliAdapter.scan(dvCtx)).usageRecords.some((u) => u.sessionId === "dev-dir" && u.totalTokens === 5)).toBe(true);
  });
});
