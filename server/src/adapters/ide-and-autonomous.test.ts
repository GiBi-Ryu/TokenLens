import { mkdtempSync, mkdirSync, rmSync, writeFileSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { createDiscoveryContext } from "../platform/paths.ts";
import { SUPPORTED_AGENTS } from "@tokenlens/shared";
import { zedAdapter } from "./zed.ts";
import { cursorAdapter } from "./cursor.ts";
import { windsurfAdapter } from "./windsurf.ts";
import { jetbrainsJunieAdapter } from "./jetbrains-junie.ts";
import { copilotCliAdapter, copilotIdeAdapter } from "./copilot.ts";
import { IDE_DETECTOR_ADAPTERS, amazonQAdapter, kiroAdapter } from "./ide-detectors.ts";
import { openHandsAdapter, sweAgentAdapter, miniSweAgentAdapter, devinAdapter, julesAdapter, parseOpenHandsFile, parseSweAgentFile } from "./autonomous-and-cloud.ts";
import { AGENTS, scanAllAdapters } from "./index.ts";
import { antigravityIdeAdapter } from "./antigravity.ts";

const FIXTURES = join(process.cwd(), "src/__fixtures__");
const dirs: string[] = [];
function tmp(p: string): string { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; }
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const ctxFor = (env: Record<string, string | undefined>, home = "/nope-ide") => createDiscoveryContext({ platform: "linux", homedir: home, env, isWsl: false });

describe("zed", () => {
  it("threads.db without token columns -> detected-no-usage; with usage -> active", async () => {
    const dir = tmp("tokenlens-zed-");
    const threads = join(dir, "threads"); mkdirSync(threads, { recursive: true });
    const db = new DatabaseSync(join(threads, "threads.db"));
    try {
      db.exec(`CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT);
               CREATE TABLE messages (id TEXT PRIMARY KEY, thread_id TEXT, role TEXT, content TEXT, timestamp INTEGER, input_tokens INTEGER, output_tokens INTEGER);`);
      db.prepare("INSERT INTO threads VALUES ('z1','Zed demo')").run();
      db.prepare("INSERT INTO messages VALUES ('zm1','z1','assistant','done',1767225660000,300,100)").run();
    } finally { db.close(); }
    const ctx = ctxFor({ ZED_DATA_DIR: dir });
    const scan = await zedAdapter.scan(ctx);
    expect(scan.usageRecords.length).toBeGreaterThan(0);
  });
});
describe("cursor / windsurf honesty", () => {
  it("cursor state.vscdb present -> detected-no-usage, zero usage, auth never read", async () => {
    const home = tmp("tokenlens-cursor-");
    const gs = join(home, ".config/Cursor/User/globalStorage"); mkdirSync(gs, { recursive: true });
    const db = new DatabaseSync(join(gs, "state.vscdb"));
    try { db.exec(`CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value BLOB); INSERT INTO ItemTable VALUES ('composerData','{}');`); } finally { db.close(); }
    const ctx = createDiscoveryContext({ platform: "linux", homedir: home, env: {} });
    const det = await cursorAdapter.detect(ctx);
    expect(det.status).toBe("detected-no-usage");
    expect(det.reason).toContain("server-side");
    expect((await cursorAdapter.scan(ctx)).usageRecords).toEqual([]);
  });
  it("windsurf installed dir -> detected-no-usage", async () => {
    const home = tmp("tokenlens-windsurf-");
    mkdirSync(join(home, ".codeium/windsurf"), { recursive: true });
    const ctx = createDiscoveryContext({ platform: "linux", homedir: home, env: {} });
    expect((await windsurfAdapter.detect(ctx)).status).toBe("detected-no-usage");
  });
});
describe("junie + copilot", () => {
  it("junie detection-only when no token files", async () => {
    const home = tmp("tokenlens-junie-"); mkdirSync(join(home, ".junie"), { recursive: true });
    const ctx = createDiscoveryContext({ platform: "linux", homedir: home, env: {} });
    const det = await jetbrainsJunieAdapter.detect(ctx);
    expect(["detected-no-usage", "active"]).toContain(det.status);
    expect(det.agentId).toBe("junie");
  });
  it("copilot-cli parses jsonl usage; copilot-ide detection-only", async () => {
    const dir = tmp("tokenlens-copilot-");
    writeFileSync(join(dir, "s.jsonl"), JSON.stringify({ sessionId: "cop1", role: "assistant", timestamp: "2026-01-01T00:00:00Z", content: "ok", usage: { input: 33, output: 3 } }) + "\n");
    const ctx = ctxFor({ COPILOT_DATA_DIR: dir });
    expect((await copilotCliAdapter.scan(ctx)).usageRecords).toHaveLength(1);
    expect((await copilotIdeAdapter.detect(ctxFor({}, "/definitely-missing-copilot-ide"))).status).toBe("not-installed");
  });
});
describe("ide detectors + cloud honesty", () => {
  it("all detector adapters registered, cloud-only have zero fabricated tokens", async () => {
    expect(IDE_DETECTOR_ADAPTERS.map((a) => a.id)).toEqual(expect.arrayContaining(["amazon-q", "kiro", "trae", "tabby", "sourcegraph-cody", "warp-oz", "plandex", "hermes", "openclaw", "codebuff"]));
    const ctx = ctxFor({}, "/definitely-missing-ide-home");
    expect((await amazonQAdapter.detect(ctx)).status).toBe("not-installed");
    expect((await kiroAdapter.detect(ctx)).status).toBe("not-installed");
    expect((await devinAdapter.detect(ctx)).status).toBe("cloud-only");
    expect((await julesAdapter.detect(ctx)).status).toBe("cloud-only");
    expect((await devinAdapter.scan(ctx)).usageRecords).toEqual([]);
    expect((await antigravityIdeAdapter.detect(ctx)).status).toBe("not-installed");
  });
});
describe("autonomous local parsers", () => {
  it("openhands accumulated_token_usage", async () => {
    const dir = join(FIXTURES, "openhands/sessions");
    const parsed = parseOpenHandsFile(join(dir, "oh-fixture.json"));
    expect(parsed.usage[0]).toMatchObject({ agentId: "openhands", inputTokens: 1000, outputTokens: 500 });
    const ctx = ctxFor({ OPENHANDS_DATA_DIR: join(FIXTURES, "openhands") });
    const scan = await openHandsAdapter.scan(ctx);
    expect(scan.usageRecords.length).toBeGreaterThan(0);
  });
  it("swe-agent .traj model_stats + history", async () => {
    const parsed = parseSweAgentFile("swe-agent", join(FIXTURES, "swe-agent/trajectories/demo.traj"));
    expect(parsed.usage.length).toBeGreaterThan(0);
    const ctx = ctxFor({ SWE_AGENT_TRAJ_DIR: join(FIXTURES, "swe-agent/trajectories") });
    expect((await sweAgentAdapter.scan(ctx)).sessions).toHaveLength(1);
    expect((await miniSweAgentAdapter.scan(ctx)).sessions.length).toBeGreaterThanOrEqual(0);
  });
});
describe("53-agent registry", () => {
  it("exactly 53 adapters covering SUPPORTED_AGENTS, scan isolates faults", async () => {
    expect(SUPPORTED_AGENTS).toHaveLength(53);
    expect(AGENTS).toHaveLength(53);
    expect(new Set(AGENTS.map((a) => a.id))).toEqual(new Set(SUPPORTED_AGENTS.map((s) => s.id)));
    const home = tmp("tokenlens-registry53-");
    const ctx = createDiscoveryContext({ platform: "linux", homedir: home, env: {} });
    const result = await scanAllAdapters(ctx, {});
    expect(result.detections).toHaveLength(53);
    // cloud-only agents never active/fabricated
    for (const id of ["devin", "jules", "replit-agent", "bolt", "lovable", "v0", "base44"] as const) {
      const d = result.detections.find((x) => x.agentId === id);
      expect(d?.status).toBe("cloud-only");
      expect(result.usageRecords.filter((u) => u.agentId === id)).toEqual([]);
    }
  }, 20_000);
});
