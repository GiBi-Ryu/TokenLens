import { describe, expect, it, vi } from "vitest";

const seaState = vi.hoisted(() => ({ active: false }));
vi.mock("./sea.ts", () => ({
  isSeaRuntime: () => seaState.active,
}));

import { resolveDaemonSpawnCommand } from "./daemon.ts";

describe("resolveDaemonSpawnCommand", () => {
  it("spawns the executable itself with no script path in SEA mode", () => {
    seaState.active = true;
    expect(resolveDaemonSpawnCommand({ scriptPath: "/tmp/dist/cli.mjs" })).toEqual({
      command: process.execPath,
      prefixArgs: [],
    });
  });

  it("keeps node <script> behavior outside SEA", () => {
    seaState.active = false;
    expect(resolveDaemonSpawnCommand({ scriptPath: "/tmp/dist/cli.mjs" })).toEqual({
      command: process.execPath,
      prefixArgs: ["/tmp/dist/cli.mjs"],
    });
  });

  it("keeps the TypeScript dev loader outside SEA", () => {
    seaState.active = false;
    expect(resolveDaemonSpawnCommand({ scriptPath: "/repo/server/src/cli.ts" })).toEqual({
      command: process.execPath,
      prefixArgs: ["--import", "tsx", "/repo/server/src/cli.ts"],
    });
  });

  it("honors explicit command overrides in both modes", () => {
    seaState.active = true;
    expect(resolveDaemonSpawnCommand({ command: "/opt/tokenlens", args: ["--custom"] })).toEqual({
      command: "/opt/tokenlens",
      prefixArgs: ["--custom"],
    });
    seaState.active = false;
    expect(resolveDaemonSpawnCommand({ command: "/opt/tokenlens" })).toEqual({
      command: "/opt/tokenlens",
      prefixArgs: [],
    });
  });
});
