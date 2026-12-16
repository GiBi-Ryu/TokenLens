import { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createDiscoveryContext } from "../platform/paths.ts";
import { parseVscodeTaskDir } from "./vscode-tasks.ts";
import { clineAdapter } from "./cline.ts";
import { rooCodeAdapter } from "./roo-code.ts";
import { kiloCodeAdapter } from "./kilo-code.ts";

const FIXTURES = join(process.cwd(), "src/__fixtures__");
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

describe("vscode task adapters (cline / roo / kilo share engine, distinct ids)", () => {
  it("cline fixture: api_req_started tokens counted once (no summary double-count)", () => {
    const { session, usage } = parseVscodeTaskDir("cline", join(FIXTURES, "cline/tasks/task-cline-1"));
    expect(session?.agent).toBe("cline");
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ inputTokens: 1000, outputTokens: 200, cacheReadTokens: 300, cacheWriteTokens: 50, provider: "anthropic", model: "claude-sonnet-4" });
    expect(session?.totalTokens.total).toBe(1550);
  });
  it("roo + kilo use same engine with their own agentIds", () => {
    const roo = parseVscodeTaskDir("roo-code", join(FIXTURES, "cline/tasks/task-cline-1"));
    const kilo = parseVscodeTaskDir("kilo-code", join(FIXTURES, "cline/tasks/task-cline-1"));
    expect(roo.session?.agent).toBe("roo-code");
    expect(kilo.session?.agent).toBe("kilo-code");
    expect(roo.usage[0]?.agentId).toBe("roo-code");
    expect(kilo.usage[0]?.agentId).toBe("kilo-code");
  });
  it("cline adapter detects via IDE storage temp home", async () => {
    const home = mkdtempSync(join(tmpdir(), "tokenlens-cline-")); dirs.push(home);
    const tasksRoot = join(home, ".config/Code/User/globalStorage/saoudrizwan.claude-dev/tasks");
    mkdirSync(tasksRoot, { recursive: true });
    cpSync(join(FIXTURES, "cline/tasks/task-cline-1"), join(tasksRoot, "task-cline-1"), { recursive: true });
    const ctx = createDiscoveryContext({ platform: "linux", homedir: home, env: {}, isWsl: false });
    const det = await clineAdapter.detect(ctx);
    expect(det.status).toBe("active");
    const scan = await clineAdapter.scan(ctx);
    expect(scan.sessions).toHaveLength(1);
    // roo/kilo not installed in this home
    expect((await rooCodeAdapter.detect(ctx)).status).toBe("not-installed");
    expect((await kiloCodeAdapter.detect(ctx)).status).toBe("not-installed");
  });
  it("malformed task dir yields empty, no throw", () => {
    const dir = mkdtempSync(join(tmpdir(), "tokenlens-cline-bad-")); dirs.push(dir);
    writeFileSync(join(dir, "ui_messages.json"), "{not json");
    const r = parseVscodeTaskDir("cline", dir);
    expect(r.session).toBeNull();
  });
});
