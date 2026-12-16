import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { createDiscoveryContext } from "../platform/paths.ts";
import { kiloCliAdapter } from "./kilo-cli.ts";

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
});
