import { mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { canonicalPathKey, createDiscoveryContext } from "../platform/paths.ts";
import { gooseAdapter, gooseDbPaths } from "./goose.ts";

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function buildGooseDb(): string {
  const dir = mkdtempSync(join(tmpdir(), "tokenlens-goose-")); dirs.push(dir);
  const p = join(dir, "sessions.db");
  const db = new DatabaseSync(p);
  try {
    db.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, working_directory TEXT, model TEXT, provider TEXT, created_at INTEGER, updated_at INTEGER);
      CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp INTEGER, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, total_tokens INTEGER);
    `);
    db.prepare("INSERT INTO sessions VALUES ('g1','Goose demo','/demo/goose','gpt-5','openai',1767225600000,176722 financing)".replace("176722 financing", "1767225660000")).run();
    db.prepare("INSERT INTO messages VALUES ('gm1','g1','user','hello',1767225600000,0,0,0,0)").run();
    db.prepare("INSERT INTO messages VALUES ('gm2','g1','assistant','hi there',1767225660000,100,50,10,160)").run();
  } finally { db.close(); }
  return p;
}

describe("goose adapter", () => {
  it("parses sessions.db read-only with defensive introspection", async () => {
    const dbPath = buildGooseDb();
    const past = new Date("2020-01-02T03:04:05.000Z"); utimesSync(dbPath, past, past);
    const before = statSync(dbPath).mtimeMs;
    const ctx = createDiscoveryContext({ platform: "linux", homedir: "/nonexistent-home-goose", env: { GOOSE_DATA_DIR: join(dbPath, "..") } });
    expect(gooseDbPaths(ctx).some((p) => canonicalPathKey(p) === canonicalPathKey(dbPath))).toBe(true);
    const det = await gooseAdapter.detect(ctx);
    expect(det.status).toBe("active");
    const result = await gooseAdapter.scan(ctx);
    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]?.agent).toBe("goose");
    expect(result.usageRecords.length).toBeGreaterThan(0);
    expect(result.usageRecords[0]?.totalTokens).toBe(160);
    expect(statSync(dbPath).mtimeMs).toBe(before);
  });
  it("corrupt db yields detected-no-usage / empty scan, never throws", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tokenlens-goose-bad-")); dirs.push(dir);
    writeFileSync(join(dir, "sessions.db"), "not sqlite at all");
    const ctx = createDiscoveryContext({ platform: "linux", homedir: "/nope", env: { GOOSE_DATA_DIR: dir } });
    const result = await gooseAdapter.scan(ctx);
    expect(result.sessions).toEqual([]);
    expect(result.usageRecords).toEqual([]);
  });
  it("missing dir -> not-installed", async () => {
    const ctx = createDiscoveryContext({ platform: "linux", homedir: "/definitely/missing/goose-home", env: {} });
    const det = await gooseAdapter.detect(ctx);
    expect(det.status).toBe("not-installed");
  });
});
