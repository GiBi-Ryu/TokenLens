import { describe, expect, it } from "vitest";
import type {
  AgentSession,
  SessionMessage,
  TokenUsage,
  UsageAccounting,
} from "@tokenlens/shared";
import {
  deriveAgentsFromSessions,
  getOverviewStats,
  getProjectUsage,
  normalizeProjectName,
  type SessionFilters,
} from "./data";

let sequence = 0;

function makeTokenUsage(total: number, input = total, output = 0): TokenUsage {
  return {
    input,
    output,
    reasoning: 0,
    cacheRead: 0,
    cacheWrite: 0,
    total,
  };
}

function makeMessage(input: {
  id?: string;
  role?: SessionMessage["role"];
  model?: string;
  provider?: string;
  accounting?: UsageAccounting;
  tokens?: TokenUsage;
  estimatedCostUsd?: number;
  timestamp?: string;
} = {}): SessionMessage {
  const message: SessionMessage = {
    id: input.id ?? `m-${++sequence}`,
    role: input.role ?? "assistant",
    timestamp: input.timestamp ?? "2026-01-10T10:00:00.000Z",
    text: "test message",
    toolCalls: [],
  };
  if (input.model !== undefined) message.model = input.model;
  if (input.provider !== undefined) message.provider = input.provider;
  if (input.accounting !== undefined) message.accounting = input.accounting;
  if (input.tokens !== undefined) message.tokens = input.tokens;
  if (input.estimatedCostUsd !== undefined) message.estimatedCostUsd = input.estimatedCostUsd;
  return message;
}

function makeSession(input: {
  id?: string;
  agent?: AgentSession["agent"];
  projectPath?: string;
  startedAt?: string;
  updatedAt?: string;
  primaryModel?: string;
  provider?: string;
  accounting?: UsageAccounting;
  totalTokens?: TokenUsage;
  estimatedCostUsd?: number;
  messages?: SessionMessage[];
} = {}): AgentSession {
  const id = input.id ?? `s-${++sequence}`;
  const startedAt = input.startedAt ?? "2026-01-10T10:00:00.000Z";
  const session: AgentSession = {
    id,
    agent: input.agent ?? "claude-code",
    title: `Session ${id}`,
    projectPath: input.projectPath ?? "/work/project",
    startedAt,
    updatedAt: input.updatedAt ?? startedAt,
    primaryModel: input.primaryModel ?? "claude-sonnet-4",
    totalTokens: input.totalTokens ?? makeTokenUsage(100),
    estimatedCostUsd: input.estimatedCostUsd ?? 1,
    filesTouched: [],
    messages: input.messages ?? [],
  };
  if (input.provider !== undefined) session.provider = input.provider;
  if (input.accounting !== undefined) session.accounting = input.accounting;
  return session;
}

function assertParity(filters: SessionFilters, sessions: AgentSession[]) {
  const overview = getOverviewStats(filters, sessions);
  const projects = getProjectUsage(filters, sessions);
  expect(projects.reduce((sum, project) => sum + project.tokens, 0)).toBe(
    overview.totalTokens,
  );
  expect(projects.reduce((sum, project) => sum + project.sessions, 0)).toBe(
    overview.totalSessions,
  );
  expect(projects.reduce((sum, project) => sum + (project.cost ?? 0), 0)).toBeCloseTo(
    overview.estimatedCostUsd,
    8,
  );
  if (projects.length > 0) {
    expect(projects.reduce((sum, project) => sum + project.percentage, 0)).toBeCloseTo(
      100,
      8,
    );
  }
  expect(overview.projectUsage).toEqual(projects);
  return { overview, projects };
}

describe("normalizeProjectName", () => {
  it("uses the projectPath basename and normalizes missing or sentinel labels", () => {
    expect(normalizeProjectName(makeSession({ projectPath: "/home/dev/TokenLens/" }))).toBe(
      "TokenLens",
    );
    expect(
      normalizeProjectName(makeSession({ projectPath: "C:\\Users\\dev\\TokenLens\\" })),
    ).toBe("TokenLens");

    for (const projectPath of ["", "   ", ".", "unknown", "none", "UNKNOWN"]) {
      expect(normalizeProjectName(makeSession({ projectPath }))).toBe("Unassigned");
    }

    const missing = makeSession();
    delete (missing as Partial<AgentSession>).projectPath;
    expect(normalizeProjectName(missing)).toBe("Unassigned");
  });
});

describe("getProjectUsage", () => {
  it("aggregates project tokens, sessions, costs, and shares accurately", () => {
    const sessions = [
      makeSession({
        projectPath: "/work/Alpha",
        totalTokens: makeTokenUsage(600),
        estimatedCostUsd: 1.5,
      }),
      makeSession({
        projectPath: "/work/Alpha",
        totalTokens: makeTokenUsage(400),
        estimatedCostUsd: 1,
      }),
      makeSession({
        projectPath: "/work/Beta",
        totalTokens: makeTokenUsage(500),
        estimatedCostUsd: 2.5,
      }),
      makeSession({
        projectPath: "/work/Gamma",
        totalTokens: makeTokenUsage(250),
        estimatedCostUsd: 0.5,
      }),
    ];

    const { overview, projects } = assertParity({}, sessions);
    expect(overview.totalTokens).toBe(1750);
    expect(projects.map((project) => project.project)).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(projects[0]).toMatchObject({
      id: "Alpha",
      tokens: 1000,
      sessions: 2,
      cost: 2.5,
      color: "#10B981",
    });
    expect(projects[0]!.percentage).toBeCloseTo((1000 / 1750) * 100);
    expect(projects[1]).toMatchObject({ tokens: 500, sessions: 1, cost: 2.5 });
    expect(projects[2]).toMatchObject({ tokens: 250, sessions: 1, cost: 0.5 });
  });

  it("preserves exact KPI parity across date, agent, model, provider, and accounting filters", () => {
    const mixedSession = makeSession({
      id: "s4",
      agent: "opencode",
      projectPath: "/work/Delta",
      startedAt: "2026-01-14T10:00:00.000Z",
      primaryModel: "claude-sonnet-4",
      provider: "anthropic",
      accounting: "provider-reported",
      totalTokens: makeTokenUsage(400),
      estimatedCostUsd: 4,
      messages: [
        makeMessage({
          id: "s4-m1",
          model: "claude-sonnet-4",
          provider: "anthropic",
          tokens: makeTokenUsage(100),
          estimatedCostUsd: 1,
        }),
        makeMessage({
          id: "s4-m2",
          model: "gpt-5",
          provider: "openai",
          tokens: makeTokenUsage(300),
          estimatedCostUsd: 3,
        }),
      ],
    });
    const sessions = [
      makeSession({
        id: "s1",
        agent: "claude-code",
        projectPath: "/work/Alpha",
        startedAt: "2026-01-15T10:00:00.000Z",
        primaryModel: "claude-sonnet-4",
        provider: "anthropic",
        accounting: "provider-reported",
        totalTokens: makeTokenUsage(1000),
        estimatedCostUsd: 10,
      }),
      makeSession({
        id: "s2",
        agent: "codex-cli",
        projectPath: "/work/Beta",
        startedAt: "2026-01-12T10:00:00.000Z",
        primaryModel: "gpt-5",
        provider: "openai",
        accounting: "locally-estimated",
        totalTokens: makeTokenUsage(2000),
        estimatedCostUsd: 20,
      }),
      makeSession({
        id: "s3",
        agent: "claude-code",
        projectPath: "/work/Gamma",
        startedAt: "2025-12-01T10:00:00.000Z",
        primaryModel: "claude-opus-4",
        provider: "anthropic",
        accounting: "provider-reported",
        totalTokens: makeTokenUsage(500),
        estimatedCostUsd: 5,
      }),
      mixedSession,
      makeSession({
        id: "s5",
        agent: "gemini-cli",
        projectPath: "/work/Epsilon",
        startedAt: "2026-01-01T10:00:00.000Z",
        primaryModel: "gemini-3-pro",
        provider: "google",
        accounting: "provider-reported",
        totalTokens: makeTokenUsage(700),
        estimatedCostUsd: 7,
      }),
    ];

    const unfiltered = assertParity({}, sessions);
    expect(unfiltered.overview.totalTokens).toBe(4600);

    // Mixed-model session: exact per-message slicing.
    const gptOnly = assertParity({ model: "gpt-5" }, sessions);
    expect(gptOnly.overview.totalTokens).toBe(2300);
    expect(gptOnly.projects.map((project) => [project.project, project.tokens])).toEqual([
      ["Beta", 2000],
      ["Delta", 300],
    ]);

    const sonnetOnly = assertParity({ model: "claude-sonnet-4" }, sessions);
    expect(sonnetOnly.overview.totalTokens).toBe(1100);
    expect(sonnetOnly.projects.map((project) => [project.project, project.tokens])).toEqual([
      ["Alpha", 1000],
      ["Delta", 100],
    ]);

    const codexOnly = assertParity({ agent: "codex-cli" }, sessions);
    expect(codexOnly.overview.totalTokens).toBe(2000);
    expect(codexOnly.projects).toHaveLength(1);

    const googleOnly = assertParity({ provider: "google" }, sessions);
    expect(googleOnly.overview.totalTokens).toBe(700);
    expect(googleOnly.projects.map((project) => project.project)).toEqual(["Epsilon"]);

    const estimatedOnly = assertParity({ accounting: "locally-estimated" }, sessions);
    expect(estimatedOnly.overview.totalTokens).toBe(2000);
    expect(estimatedOnly.projects.map((project) => project.project)).toEqual(["Beta"]);

    const reportedOnly = assertParity({ accounting: "provider-reported" }, sessions);
    expect(reportedOnly.overview.totalTokens).toBe(2600);

    const last7Days = assertParity({ dateRange: "7d" }, sessions);
    expect(last7Days.overview.totalTokens).toBe(3400);

    const last30Days = assertParity({ dateRange: "30d" }, sessions);
    expect(last30Days.overview.totalTokens).toBe(4100);

    const last90Days = assertParity({ dateRange: "90d" }, sessions);
    expect(last90Days.overview.totalTokens).toBe(4600);

    // Provider filtering on a mixed-provider session still preserves exact parity.
    assertParity({ provider: "openai" }, sessions);

    const noMatches = assertParity({ model: "does-not-exist" }, sessions);
    expect(noMatches.overview.totalTokens).toBe(0);
    expect(noMatches.projects).toEqual([]);
  });

  it("normalizes missing project labels into a single Unassigned slice", () => {
    const sessions = [undefined, "", "   ", ".", "unknown", "none"].map((projectPath, index) => {
      const session = makeSession({
        id: `unassigned-${index}`,
        totalTokens: makeTokenUsage(100),
        estimatedCostUsd: 0.5,
      });
      if (projectPath === undefined) {
        delete (session as Partial<AgentSession>).projectPath;
      } else {
        session.projectPath = projectPath;
      }
      return session;
    });

    const { overview, projects } = assertParity({}, sessions);
    expect(overview.totalTokens).toBe(600);
    expect(projects).toHaveLength(1);
    expect(projects[0]).toMatchObject({
      id: "Unassigned",
      project: "Unassigned",
      tokens: 600,
      sessions: 6,
      percentage: 100,
      cost: 3,
      color: "#71717A",
      isUnassigned: true,
    });
  });

  it("returns an empty array for empty and zero-token datasets without NaN or Infinity", () => {
    expect(getProjectUsage({}, [])).toEqual([]);

    const zeroSession = makeSession({
      totalTokens: makeTokenUsage(0),
      estimatedCostUsd: 0,
    });
    expect(getProjectUsage({}, [zeroSession])).toEqual([]);
    const overview = getOverviewStats({}, [zeroSession]);
    expect(overview.totalTokens).toBe(0);
    expect(overview.projectUsage).toEqual([]);
    expect(Number.isFinite(overview.cacheHitRate)).toBe(true);
    expect(Number.isNaN(overview.cacheHitRate)).toBe(false);

    expect(getProjectUsage({ agent: "codex-cli" }, [makeSession()])).toEqual([]);
  });

  it("rolls tail projects into Other while preserving 100% of tokens and cost", () => {
    const sessions = Array.from({ length: 12 }, (_, index) => {
      const projectNumber = index + 1;
      return makeSession({
        id: `project-${projectNumber}`,
        projectPath: `/work/Project ${String(projectNumber).padStart(2, "0")}`,
        totalTokens: makeTokenUsage((13 - projectNumber) * 1000),
        estimatedCostUsd: projectNumber * 0.25,
      });
    });

    const { overview, projects } = assertParity({}, sessions);
    expect(overview.totalTokens).toBe(78_000);
    expect(projects).toHaveLength(6);
    expect(projects.slice(0, 5).map((project) => project.project)).toEqual([
      "Project 01",
      "Project 02",
      "Project 03",
      "Project 04",
      "Project 05",
    ]);

    const other = projects[5]!;
    expect(other).toMatchObject({
      id: "__other__",
      project: "Other (7 projects)",
      tokens: 28_000,
      sessions: 7,
      isOther: true,
      color: "#52525B",
    });
    expect(other.cost).toBeCloseTo(15.75);
    expect(other.groupedProjects).toEqual([
      "Project 06",
      "Project 07",
      "Project 08",
      "Project 09",
      "Project 10",
      "Project 11",
      "Project 12",
    ]);

    const compact = getProjectUsage({}, sessions, 3);
    expect(compact).toHaveLength(4);
    expect(compact[3]).toMatchObject({
      project: "Other (9 projects)",
      tokens: 45_000,
      sessions: 9,
    });
    expect(compact[3]!.groupedProjects).toHaveLength(9);
    expect(compact.reduce((sum, project) => sum + project.tokens, 0)).toBe(78_000);
    expect(compact.reduce((sum, project) => sum + (project.cost ?? 0), 0)).toBeCloseTo(
      19.5,
    );
  });

  it("breaks equal-token ties alphabetically for deterministic ordering", () => {
    const sessions = [
      makeSession({ projectPath: "/work/Zeta", totalTokens: makeTokenUsage(500) }),
      makeSession({ projectPath: "/work/Beta", totalTokens: makeTokenUsage(1000) }),
      makeSession({ projectPath: "/work/Alpha", totalTokens: makeTokenUsage(500) }),
    ];
    expect(getProjectUsage({}, sessions).map((project) => project.project)).toEqual([
      "Beta",
      "Alpha",
      "Zeta",
    ]);
  });
});

describe("deriveAgentsFromSessions", () => {
  it("keeps cloud-only products cloud-only with 0 tokens and does not misclassify Devin CLI", () => {
    const agents = deriveAgentsFromSessions([]);
    const byId = new Map(agents.map((agent) => [agent.id, agent]));
    for (const id of ["devin", "jules", "replit-agent", "bolt", "lovable", "v0", "base44"] as const) {
      const agent = byId.get(id);
      expect(agent?.status).toBe("cloud-only");
      expect(agent?.installed).toBe(false);
      expect(agent?.totalTokens).toBe(0);
      expect(agent?.reason).toBeTruthy();
    }
    expect(byId.get("jules")?.reason).toContain("December 31, 2026");
    expect(byId.get("devin-cli")?.status).toBe("not-installed");
    expect(byId.get("devin-cli")?.reason).toBeUndefined();
  });

  it("reports Devin CLI as active when local sessions with tokens exist", () => {
    const session = makeSession({
      id: "devin-cli-session",
      agent: "devin-cli",
      totalTokens: makeTokenUsage(150),
    });
    const agent = deriveAgentsFromSessions([session]).find((item) => item.id === "devin-cli");
    expect(agent).toMatchObject({
      status: "active",
      installed: true,
      sessionCount: 1,
      totalTokens: 150,
    });
  });
});
