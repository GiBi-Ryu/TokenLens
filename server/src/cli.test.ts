import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main, TOKENLENS_HELP } from "./cli.ts";

function captureConsole(): { lines: string[]; errors: string[] } {
  const lines: string[] = [];
  const errors: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { lines.push(args.join(" ")); });
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { errors.push(args.join(" ")); });
  return { lines, errors };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("tokenlens cli", () => {
  it("prints help and version", async () => {
    const { lines } = captureConsole();
    expect(await main(["--help"])).toBe(0);
    expect(lines.join("\n")).toContain("tokenlens stop");
    expect(TOKENLENS_HELP).toContain("--no-open");
    lines.length = 0;
    expect(await main(["--version"])).toBe(0);
    expect(lines.join("\n")).toContain("tokenlens 0.1.0");
  });

  it("rejects unknown commands with usage exit code 2", async () => {
    const { errors } = captureConsole();
    expect(await main(["bogus-command"])).toBe(2);
    expect(errors.join("\n")).toContain("Unknown command");
  });

  it("reports not-running status as json for an isolated state dir", async () => {
    const { lines } = captureConsole();
    const stateDir = mkdtempSync(path.join(tmpdir(), "tokenlens-cli-test-"));
    expect(await main(["status", "--json", "--state-dir", stateDir])).toBe(0);
    const parsed = JSON.parse(lines.join("\n")) as { running: boolean; stateDir: string };
    expect(parsed.running).toBe(false);
    expect(parsed.stateDir).toBe(stateDir);
  });

  it("stop is a clean no-op when nothing is running", async () => {
    const { lines } = captureConsole();
    const stateDir = mkdtempSync(path.join(tmpdir(), "tokenlens-cli-test-"));
    expect(await main(["stop", "--state-dir", stateDir])).toBe(0);
    expect(lines.join("\n")).toContain("is not running");
  });
});
