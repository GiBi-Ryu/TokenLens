import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { normalizeLegacyAgentId } from "@tokenlens/shared";
import { canonicalPathKey, createDiscoveryContext } from "../platform/paths.ts";
import { codebuffAdapter, freebuffDesktopDbs } from "./codebuff.ts";

const dirs: string[] = [];
function tmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

describe("Codebuff / Freebuff adapter", () => {
  it("keeps codebuff id and recognizes the freebuff alias", () => {
    expect(normalizeLegacyAgentId("freebuff")).toBe("codebuff");
    expect(codebuffAdapter.id).toBe("codebuff");
    expect(codebuffAdapter.name).toContain("Freebuff");
  });

  it("parses FREEBUFF_CONFIG_DIR chat-messages.json into tokens + replay", async () => {
    const config = tmp("tokenlens-freebuff-config-");
    const home = tmp("tokenlens-freebuff-home-");
    const chatDir = join(config, "projects", "demo", "chats", "chat-123");
    mkdirSync(chatDir, { recursive: true });
    writeFileSync(join(chatDir, "chat-messages.json"), JSON.stringify({
      sessionId: "chat-123",
      title: "Freebuff chat",
      cwd: "/demo/project",
      messages: [
        { role: "user", content: "hello", timestamp: "2026-01-01T00:00:00.000Z" },
        {
          role: "assistant", model: "gpt-5", timestamp: "2026-01-01T00:00:01.000Z",
          content: "hi", usage: { input: 100, output: 20, cacheRead: 10, cacheWrite: 5 },
        },
      ],
    }));
    const ctx = createDiscoveryContext({
      platform: "linux", homedir: home,
      env: { FREEBUFF_CONFIG_DIR: config }, isWsl: false,
    });
    const det = await codebuffAdapter.detect(ctx);
    expect(det).toMatchObject({ status: "active", installed: true });
    const scan = await codebuffAdapter.scan(ctx);
    expect(scan.sessions).toHaveLength(1);
    expect(scan.sessions[0]?.id).toBe("chat-123");
    expect(scan.sessions[0]?.projectPath).toBe("/demo/project");
    expect(scan.usageRecords[0]).toMatchObject({ inputTokens: 100, outputTokens: 20, cacheReadTokens: 10, cacheWriteTokens: 5, totalTokens: 135 });
  });

  it("CASS_CODEBUFF_DATA_ROOT is honored for shared CLI data", async () => {
    const root = tmp("tokenlens-cass-root-");
    const home = tmp("tokenlens-cass-home-");
    const chat = join(root, "projects", "p", "chats", "c1");
    mkdirSync(chat, { recursive: true });
    writeFileSync(join(chat, "chat-messages.json"), JSON.stringify([
      { role: "assistant", id: "m1", content: "ok", timestamp: "2026-01-01T00:00:00Z", usage: { inputTokens: 12, outputTokens: 3 } },
    ]));
    const ctx = createDiscoveryContext({
      platform: "linux", homedir: home,
      env: { CASS_CODEBUFF_DATA_ROOT: root, FREEBUFF_CONFIG_DIR: join(home, "empty-config") }, isWsl: false,
    });
    const scan = await codebuffAdapter.scan(ctx);
    expect(scan.usageRecords).toHaveLength(1);
    expect(scan.usageRecords[0]?.totalTokens).toBe(15);
  });

  it("parses Freebuff Desktop desktop-v2.db threads/messages/metrics_json", async () => {
    const desktop = tmp("tokenlens-freebuff-desktop-");
    const project = join(desktop, "projects", "proj-1");
    mkdirSync(project, { recursive: true });
    const dbPath = join(project, "desktop-v2.db");
    const db = new DatabaseSync(dbPath);
    try {
      db.exec(`
        CREATE TABLE projects (id TEXT PRIMARY KEY, root_path TEXT, default_branch TEXT, created_at INTEGER);
        CREATE TABLE threads (
          id TEXT PRIMARY KEY, project_id TEXT, project_path TEXT, title TEXT,
          status TEXT, model TEXT, created_at INTEGER, updated_at INTEGER
        );
        CREATE TABLE messages (
          seq INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT, request_id TEXT,
          origin TEXT, steering INTEGER, role TEXT, parts_json TEXT,
          attachments_json TEXT, metrics_json TEXT, ts INTEGER
        );
      `);
      db.prepare("INSERT INTO projects VALUES ('proj-1','/demo/freebuff','main',1767225600000)").run();
      db.prepare("INSERT INTO threads VALUES ('th-1','proj-1','/demo/freebuff','Desktop thread','open','gpt-5',1767225600000,1767225660000)").run();
      db.prepare("INSERT INTO messages (thread_id,request_id,origin,steering,role,parts_json,attachments_json,metrics_json,ts) VALUES (?,?,?,?,?,?,?,?,?)")
        .run("th-1", "req-1", "chat", 0, "user", JSON.stringify([{ type: "text", text: "hello" }]), "[]", "{}", 1767225601000);
      db.prepare("INSERT INTO messages (thread_id,request_id,origin,steering,role,parts_json,attachments_json,metrics_json,ts) VALUES (?,?,?,?,?,?,?,?,?)")
        .run("th-1", "req-2", "chat", 0, "assistant", JSON.stringify([{ type: "text", text: "hi" }]), "[]",
          JSON.stringify({ usage: { inputTokens: 200, outputTokens: 30, cacheReadTokens: 20, cacheWriteTokens: 0 } }), 1767225602000);
    } finally { db.close(); }
    const home = tmp("tokenlens-freebuff-home2-");
    const ctx = createDiscoveryContext({
      platform: "linux", homedir: home,
      env: { FREEBUFF_DESKTOP_DIR: desktop }, isWsl: false,
    });
    expect(freebuffDesktopDbs(ctx).some((p) => canonicalPathKey(p) === canonicalPathKey(dbPath))).toBe(true);
    const det = await codebuffAdapter.detect(ctx);
    expect(det).toMatchObject({ status: "active", installed: true });
    const scan = await codebuffAdapter.scan(ctx);
    expect(scan.sessions).toHaveLength(1);
    expect(scan.sessions[0]).toMatchObject({ id: "th-1", title: "Desktop thread", projectPath: "/demo/freebuff" });
    expect(scan.sessions[0]?.messages.map((m) => m.text)).toEqual(["hello", "hi"]);
    expect(scan.usageRecords[0]).toMatchObject({ inputTokens: 200, outputTokens: 30, cacheReadTokens: 20, totalTokens: 250 });
  });

  it("detects freebuff.exe in %USERPROFILE%\\.config\\manicode without a session", async () => {
    const home = tmp("tokenlens-freebuff-exe-");
    const config = join(home, ".config", "manicode");
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, "freebuff.exe"), "MZ");
    const ctx = createDiscoveryContext({
      platform: "win32",
      homedir: home,
      env: { USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local") },
      isWsl: false,
    });
    const det = await codebuffAdapter.detect(ctx);
    expect(det.installed).toBe(true);
    expect(det.status).toBe("detected-no-usage");
  });
});
