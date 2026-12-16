import type { AgentName, AgentSession, OverviewStats, SessionMessage } from "@tokenlens/shared";
import mockData from "../../../shared/mock-data.json";

/**
 * Demo data layer (Step 3).
 *
 * Step 4 can replace the body of `getSessions` / `getOverviewStats` /
 * `getSessionById` with `fetch('/api/...')` calls — the UI components only
 * depend on these functions and the shared shapes, never on the JSON file.
 * Mock data stays isolated here and never leaks into production parsers.
 */
export const isDemoMode = true as const;

export type AgentFilter = AgentName | "all";
export type DateRangeFilter = "7d" | "30d" | "all";

export interface SessionFilters {
  agent?: AgentFilter;
  dateRange?: DateRangeFilter;
  query?: string;
}

export const AGENT_LABELS: Record<AgentName, string> = {
  opencode: "OpenCode",
  claude: "Claude Code",
  codex: "Codex",
  gemini: "Gemini",
};

export const AGENT_SHORT_LABELS: Record<AgentName, string> = {
  opencode: "OpenCode",
  claude: "Claude",
  codex: "Codex",
  gemini: "Gemini",
};

export const AGENT_COLORS: Record<AgentName, string> = {
  opencode: "#38BDF8",
  claude: "#F97316",
  codex: "#A78BFA",
  gemini: "#34D399",
};

export const AGENT_ORDER: AgentName[] = ["opencode", "claude", "codex", "gemini"];

interface MockDataShape {
  sessions: AgentSession[];
  overview: OverviewStats;
}

const data = mockData as unknown as MockDataShape;
const ALL_SESSIONS: AgentSession[] = [...data.sessions].sort((a, b) =>
  b.updatedAt.localeCompare(a.updatedAt),
);

/** Deterministic "now" for demo relative times / date ranges: latest session update. */
export const DEMO_ANCHOR_ISO: string =
  ALL_SESSIONS.reduce((max, s) => (s.updatedAt > max ? s.updatedAt : max), "") ||
  "2026-12-15T08:21:44.000Z";
export const DEMO_NOW = new Date(DEMO_ANCHOR_ISO);

function dateRangeStart(dateRange: DateRangeFilter): number | null {
  if (dateRange === "all") return null;
  const days = dateRange === "7d" ? 7 : 30;
  return DEMO_NOW.getTime() - days * 24 * 60 * 60 * 1000;
}

function matchesDateRange(session: AgentSession, dateRange: DateRangeFilter): boolean {
  const start = dateRangeStart(dateRange);
  if (start === null) return true;
  return new Date(session.startedAt).getTime() >= start;
}

export function getSessions(filters: SessionFilters = {}): AgentSession[] {
  const agent = filters.agent ?? "all";
  const dateRange = filters.dateRange ?? "all";
  const query = (filters.query ?? "").trim().toLowerCase();
  return ALL_SESSIONS.filter((session) => {
    if (agent !== "all" && session.agent !== agent) return false;
    if (!matchesDateRange(session, dateRange)) return false;
    if (query) {
      const haystack = `${session.title} ${session.projectPath} ${session.primaryModel}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
}

export function getSessionById(id: string): AgentSession | undefined {
  return ALL_SESSIONS.find((session) => session.id === id);
}

export function getAllSessions(): AgentSession[] {
  return [...ALL_SESSIONS];
}

export interface ModelBreakdown {
  model: string;
  agent: AgentName;
  label: string;
  tokens: number;
  costUsd: number;
  input: number;
  cacheRead: number;
  output: number;
  reasoning: number;
  inputCost: number;
  cacheCost: number;
  outputCost: number;
  reasoningCost: number;
  sessions: number;
}

export interface ComputedOverviewStats extends OverviewStats {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  inputSideTokens: number;
  outputSideTokens: number;
  messageCount: number;
  agentCount: number;
  byModelBreakdown: ModelBreakdown[];
}

function isoDateDaysBefore(anchorIso: string, daysAgo: number): string {
  const d = new Date(new Date(anchorIso).getTime() - daysAgo * 24 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function getOverviewStats(filters: SessionFilters = {}): ComputedOverviewStats {
  const sessions = getSessions({ agent: filters.agent ?? "all", dateRange: filters.dateRange ?? "all" });
  const dateRange = filters.dateRange ?? "all";

  let input = 0;
  let output = 0;
  let reasoning = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let totalTokens = 0;
  let estimatedCostUsd = 0;
  let messageCount = 0;
  const agentsPresent = new Set<AgentName>();
  const byDay = new Map<string, { tokens: number; sessions: number }>();
  const breakdown = new Map<string, ModelBreakdown>();

  for (const session of sessions) {
    const t = session.totalTokens;
    input += t.input;
    output += t.output;
    reasoning += t.reasoning;
    cacheRead += t.cacheRead;
    cacheWrite += t.cacheWrite;
    totalTokens += t.total;
    estimatedCostUsd += session.estimatedCostUsd;
    messageCount += session.messages.length;
    agentsPresent.add(session.agent);

    const day = session.startedAt.slice(0, 10);
    const existingDay = byDay.get(day) ?? { tokens: 0, sessions: 0 };
    existingDay.tokens += t.total;
    existingDay.sessions += 1;
    byDay.set(day, existingDay);

    const key = `${session.agent}:${session.primaryModel}`;
    const row =
      breakdown.get(key) ??
      ({
        model: session.primaryModel,
        agent: session.agent,
        label: `${session.primaryModel} · ${AGENT_SHORT_LABELS[session.agent]}`,
        tokens: 0,
        costUsd: 0,
        input: 0,
        cacheRead: 0,
        output: 0,
        reasoning: 0,
        inputCost: 0,
        cacheCost: 0,
        outputCost: 0,
        reasoningCost: 0,
        sessions: 0,
      } satisfies ModelBreakdown);
    const cacheForModel = t.cacheRead + t.cacheWrite;
    row.input += t.input;
    row.cacheRead += cacheForModel;
    row.output += t.output;
    row.reasoning += t.reasoning;
    row.tokens += t.total;
    row.costUsd += session.estimatedCostUsd;
    row.sessions += 1;
    if (t.total > 0) {
      row.inputCost += session.estimatedCostUsd * (t.input / t.total);
      row.cacheCost += session.estimatedCostUsd * (cacheForModel / t.total);
      row.outputCost += session.estimatedCostUsd * (t.output / t.total);
      row.reasoningCost += session.estimatedCostUsd * (t.reasoning / t.total);
    }
    breakdown.set(key, row);
  }

  const windowDays = dateRange === "7d" ? 7 : 30;
  const dailyActivity: OverviewStats["dailyActivity"] = [];
  for (let offset = windowDays - 1; offset >= 0; offset -= 1) {
    const date = isoDateDaysBefore(DEMO_ANCHOR_ISO, offset);
    const entry = byDay.get(date);
    dailyActivity.push({ date, tokens: entry?.tokens ?? 0, sessions: entry?.sessions ?? 0 });
  }

  const byModelBreakdown = [...breakdown.values()].sort((a, b) => b.tokens - a.tokens);
  const denom = input + cacheRead + cacheWrite;

  return {
    totalTokens,
    cacheHitRate: denom > 0 ? cacheRead / denom : 0,
    estimatedCostUsd,
    totalSessions: sessions.length,
    dailyActivity,
    byModel: byModelBreakdown.map((row) => ({
      model: row.model,
      agent: row.agent,
      tokens: row.tokens,
      costUsd: row.costUsd,
    })),
    inputTokens: input,
    outputTokens: output,
    reasoningTokens: reasoning,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    inputSideTokens: input + cacheRead + cacheWrite,
    outputSideTokens: output + reasoning,
    messageCount,
    agentCount: agentsPresent.size,
    byModelBreakdown,
  };
}

export function turnCount(session: AgentSession): number {
  return session.messages.filter((m) => m.role === "assistant").length;
}

/** Turn number (1-based, counting assistant turns) for a message; user turns map to the upcoming assistant turn. */
export function turnNumberForMessage(session: AgentSession, messageId: string): number | null {
  let assistantTurn = 0;
  for (const message of session.messages) {
    if (message.role === "assistant") assistantTurn += 1;
    const turn = message.role === "assistant" ? assistantTurn : assistantTurn + 1;
    if (message.id === messageId) return turn;
  }
  return null;
}

export interface ContextPoint {
  turn: number;
  label: string;
  messageId: string;
  contextSize: number;
  delta: number | null;
  isPeak: boolean;
  isSpike: boolean;
  timestamp: string;
  model: string;
}

export interface SpikeInfo {
  turn: number;
  label: string;
  messageId: string;
  contextSize: number;
  prevContextSize: number;
  delta: number;
  ratio: number;
}

export interface PeakInfo {
  turn: number;
  label: string;
  messageId: string;
  contextSize: number;
}

/** A sharp context jump: at least +50k tokens and at least 1.8x the previous turn. */
export const SPIKE_MIN_DELTA = 50_000;
export const SPIKE_MIN_RATIO = 1.8;

export function getContextPoints(session: AgentSession): ContextPoint[] {
  const spike = getSpikeInfo(session);
  const peak = getPeakInfo(session);
  const points: ContextPoint[] = [];
  let turn = 0;
  let prev: number | null = null;
  for (const message of session.messages) {
    if (message.role !== "assistant" || message.contextSize === undefined) continue;
    turn += 1;
    points.push({
      turn,
      label: `T${turn}`,
      messageId: message.id,
      contextSize: message.contextSize,
      delta: prev === null ? null : message.contextSize - prev,
      isPeak: peak !== null && peak.messageId === message.id,
      isSpike: spike !== null && spike.messageId === message.id,
      timestamp: message.timestamp,
      model: message.model ?? session.primaryModel,
    });
    prev = message.contextSize;
  }
  return points;
}

export function getSpikeInfo(session: AgentSession): SpikeInfo | null {
  let turn = 0;
  let prev: number | null = null;
  let best: SpikeInfo | null = null;
  for (const message of session.messages) {
    if (message.role !== "assistant" || message.contextSize === undefined) continue;
    turn += 1;
    if (prev !== null && prev > 0) {
      const delta = message.contextSize - prev;
      const ratio = message.contextSize / prev;
      if (delta >= SPIKE_MIN_DELTA && ratio >= SPIKE_MIN_RATIO) {
        const candidate: SpikeInfo = {
          turn,
          label: `T${turn}`,
          messageId: message.id,
          contextSize: message.contextSize,
          prevContextSize: prev,
          delta,
          ratio,
        };
        if (best === null || candidate.delta > best.delta) best = candidate;
      }
    }
    prev = message.contextSize;
  }
  return best;
}

export function getPeakInfo(session: AgentSession): PeakInfo | null {
  let turn = 0;
  let best: PeakInfo | null = null;
  for (const message of session.messages) {
    if (message.role !== "assistant" || message.contextSize === undefined) continue;
    turn += 1;
    if (best === null || message.contextSize > best.contextSize) {
      best = { turn, label: `T${turn}`, messageId: message.id, contextSize: message.contextSize };
    }
  }
  return best;
}

export function hasContextSpike(session: AgentSession): boolean {
  return getSpikeInfo(session) !== null;
}

export function isSpikeMessage(session: AgentSession, messageId: string): boolean {
  const spike = getSpikeInfo(session);
  return spike !== null && spike.messageId === messageId;
}

/**
 * Hot file: edited 3+ times, or a heavily touched file (2+ edits and 4+ total
 * reads+edits) — the latter keeps the badge visible on demo-scale sessions
 * whose per-file edit counts top out at 2.
 */
export function isHotFile(file: { reads: number; edits: number }): boolean {
  return file.edits >= 3 || (file.edits >= 2 && file.reads + file.edits >= 4);
}

export type { SessionMessage };
