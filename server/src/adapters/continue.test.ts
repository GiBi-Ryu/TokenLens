import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { createDiscoveryContext } from "../platform/paths.ts";
import { continueAdapter } from "./continue.ts";

const FIXTURES = join(process.cwd(), "src/__fixtures__");

describe("continue adapter", () => {
  it("parses real usage when present in session JSON", async () => {
    const ctx = createDiscoveryContext({ platform: "linux", homedir: "/nope-continue", env: { CONTINUE_DATA_DIR: join(FIXTURES, "continue") } });
    const det = await continueAdapter.detect(ctx);
    expect(det.status).toBe("active");
    const scan = await continueAdapter.scan(ctx);
    expect(scan.usageRecords.length).toBeGreaterThan(0);
    expect(scan.sessions[0]?.agent).toBe("continue");
  });
  it("no usage fields -> detected-no-usage (no fabricated tokens)", async () => {
    const ctx = createDiscoveryContext({ platform: "linux", homedir: "/nope-continue-2", env: {} });
    const det = await continueAdapter.detect(ctx);
    expect(det.status).toBe("not-installed");
    expect((await continueAdapter.scan(ctx)).usageRecords).toEqual([]);
  });
});
