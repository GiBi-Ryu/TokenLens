import { describe, expect, it } from "vitest";
import type { AgentSession } from "@tokenlens/shared";
import {
  SESSION_CSV_COLUMNS,
  buildUsageExport,
  escapeCsvField,
  exportFilename,
  parseContentDispositionFilename,
  sessionsToCsv,
  sessionsToJson,
} from "./export";

function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: "session-1",
    agent: "opencode",
    title: 'Fix "quotes", commas, and\nnewlines',
    projectPath: "/home/dev/project, with comma",
    startedAt: "2026-12-17T10:00:00.000Z",
    updatedAt: "2026-12-17T10:05:00.000Z",
    primaryModel: "gpt-5",
    provider: "openai",
    totalTokens: {
      input: 1000,
      output: 200,
      reasoning: 50,
      cacheRead: 300,
      cacheWrite: 10,
      total: 1560,
    },
    estimatedCostUsd: 0.0123,
    filesTouched: [],
    messages: [],
    ...overrides,
  };
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

describe("CSV export helpers", () => {
  it("escapes commas, quotes, carriage returns and newlines per RFC-4180", () => {
    expect(escapeCsvField("plain")).toBe("plain");
    expect(escapeCsvField('a,b')).toBe('"a,b"');
    expect(escapeCsvField('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvField("line1\nline2")).toBe('"line1\nline2"');
    expect(escapeCsvField("line1\r\nline2")).toBe('"line1\r\nline2"');
    expect(escapeCsvField(null)).toBe("");
    expect(escapeCsvField(undefined)).toBe("");
  });

  it("writes a parseable header and roundtrips special characters", () => {
    const session = makeSession();
    const csv = sessionsToCsv([session]);
    expect(csv.endsWith("\r\n")).toBe(true);
    const rows = parseCsv(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual([...SESSION_CSV_COLUMNS]);
    const index = new Map(rows[0]!.map((name, i) => [name, i]));
    expect(rows[1]).toHaveLength(SESSION_CSV_COLUMNS.length);
    expect(rows[1]![index.get("session_id")!]).toBe("session-1");
    expect(rows[1]![index.get("title")!]).toBe(session.title);
    expect(rows[1]![index.get("project_path")!]).toBe(session.projectPath);
    expect(rows[1]![index.get("total_tokens")!]).toBe("1560");
    expect(rows[1]![index.get("estimated_cost_usd")!]).toBe("0.0123");
  });

  it("serializes an empty session list with only the header row", () => {
    expect(sessionsToCsv([])).toBe(`${SESSION_CSV_COLUMNS.join(",")}\r\n`);
  });
});

describe("JSON export helpers", () => {
  it("builds a clean valid JSON schema", () => {
    const sessions = [
      makeSession(),
      makeSession({
        id: "session-2",
        agent: "claude-code",
        title: "Second",
        totalTokens: { input: 500, output: 100, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 600 },
        estimatedCostUsd: 0.02,
      }),
    ];
    const payload = buildUsageExport(sessions, {
      version: "0.1.0",
      exportedAt: "2026-12-17T12:00:00.000Z",
    });
    expect(payload.application).toBe("TokenLens");
    expect(payload.formatVersion).toBe(1);
    expect(payload.version).toBe("0.1.0");
    expect(payload.exportedAt).toBe("2026-12-17T12:00:00.000Z");
    expect(payload.sessionCount).toBe(2);
    expect(payload.totalTokens).toBe(2160);
    expect(payload.estimatedCostUsd).toBeCloseTo(0.0323, 10);
    expect(payload.sessions).toHaveLength(2);

    const parsed = JSON.parse(sessionsToJson(sessions, { version: "0.1.0" })) as typeof payload;
    expect(parsed.application).toBe("TokenLens");
    expect(parsed.sessionCount).toBe(2);
    expect(parsed.sessions[0]!.title).toBe(sessions[0]!.title);
  });

  it("derives dated filenames and parses content-disposition headers", () => {
    expect(exportFilename("csv", new Date("2026-12-17T09:30:00.000Z"))).toBe(
      "tokenlens-usage-2026-12-17.csv",
    );
    expect(exportFilename("json", new Date("2026-12-17T23:59:59.000Z"))).toBe(
      "tokenlens-usage-2026-12-17.json",
    );
    expect(parseContentDispositionFilename('attachment; filename="tokenlens-usage-2026-12-17.csv"')).toBe(
      "tokenlens-usage-2026-12-17.csv",
    );
    expect(parseContentDispositionFilename("attachment; filename=tokenlens-usage-2026-12-17.json")).toBe(
      "tokenlens-usage-2026-12-17.json",
    );
    expect(parseContentDispositionFilename(null)).toBeNull();
  });
});
