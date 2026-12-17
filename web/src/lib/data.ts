import type { AgentId, AgentName, AgentSession, DetectionResult, OverviewStats, SessionMessage, TokenUsage } from "@tokenlens/shared";
import { SUPPORTED_AGENTS, getAgentName, normalizeLegacyAgentId } from "@tokenlens/shared";
import mockData from "../../../shared/mock-data.json";

/**
 * Data layer (Steps 3–4).
 *
 * On startup the app loads live sessions asynchronously from
 * `GET /api/sessions` (via the Vite proxy / same origin). When
 * `VITE_DEMO_MODE === 'true'` the fetch is skipped and mock data is used
 * immediately; when the fetch fails we fall back cleanly to the mock
 * dataset with `isDemoMode === true`. Mock data stays isolated in this
 * module (and `shared/mock-data.json`) and never leaks into server parsers.
 *
 * The pure selectors (`getSessions`, `getOverviewStats`, …) accept an
 * optional explicit session pool so React components pass their current
 * (possibly live) sessions instead of reading module state implicitly.
 */
/** Env-forced demo mode: skip the live fetch entirely. */
export const isDemoEnv = import.meta.env.VITE_DEMO_MODE === "true";

/**
 * Live binding: starts true (safe demo default) and flips to false only
 * after a successful `/api/sessions` load. React state in App mirrors this
 * for rendering; Navbar receives it as a prop.
 */
export let isDemoMode = true;

export type AgentFilter = AgentId | "all" | string;
export type DateRangeFilter = "7d" | "30d" | "90d" | "all";
export type AccountingFilter = "all" | "provider-reported" | "locally-estimated";
export type GranularityFilter = "day" | "week" | "month";

export interface SessionFilters {
  agent?: AgentFilter | undefined;
  dateRange?: DateRangeFilter | undefined;
  query?: string | undefined;
  model?: string | undefined;
  provider?: string | undefined;
  accounting?: AccountingFilter | string | undefined;
  granularity?: GranularityFilter | undefined;
}

/** Normalize any session (live or mock) to canonical agent ids. */
export function normalizeSessions(sessions: AgentSession[]): AgentSession[] {
  return sessions.map((s) => {
    const agent = normalizeLegacyAgentId(s.agent) ?? (s.agent as unknown as AgentId);
    return agent === s.agent ? s : { ...s, agent };
  });
}

export const AGENT_LABELS: Record<string, string> = Object.fromEntries(
  SUPPORTED_AGENTS.map((a) => [a.id, a.name]),
);

export const AGENT_SHORT_LABELS: Record<string, string> = {
  ...Object.fromEntries(SUPPORTED_AGENTS.map((a) => [a.id, a.name])),
  opencode: "OpenCode",
  "claude-code": "Claude",
  "codex-cli": "Codex",
  "gemini-cli": "Gemini",
};

/** Category palette documented in DESIGN.md; the four original agents keep exact DESIGN.md colors. */
export const AGENT_CATEGORY_COLORS: Record<string, string> = {
  terminal: "#38BDF8",
  ide: "#A78BFA",
  desktop: "#34D399",
  autonomous: "#F59E0B",
  cloud: "#71717A",
  framework: "#F43F5E",
};

export const AGENT_COLORS: Record<string, string> = {
  opencode: "#38BDF8",
  "claude-code": "#F97316",
  "codex-cli": "#A78BFA",
  "gemini-cli": "#34D399",
};

export function agentColor(agent: string): string {
  const direct = AGENT_COLORS[agent];
  if (direct) return direct;
  const spec = SUPPORTED_AGENTS.find((a) => a.id === agent);
  return spec ? (AGENT_CATEGORY_COLORS[spec.category] ?? "#71717A") : "#71717A";
}
export function agentLabel(agent: string): string {
  return AGENT_LABELS[agent] ?? getAgentName(agent);
}

export const AGENT_ORDER: AgentId[] = ["opencode", "claude-code", "codex-cli", "gemini-cli"];

interface MockDataShape {
  sessions: AgentSession[];
  overview: OverviewStats;
}

const data = mockData as unknown as MockDataShape;
export const MOCK_SESSIONS: AgentSession[] = normalizeSessions([...data.sessions]).sort((a, b) =>
  b.updatedAt.localeCompare(a.updatedAt),
);
const ALL_SESSIONS = MOCK_SESSIONS;

/** Deterministic "now" for demo relative times / date ranges: latest session update. */
export const DEMO_ANCHOR_ISO: string =
  ALL_SESSIONS.reduce((max, s) => (s.updatedAt > max ? s.updatedAt : max), "") ||
  "2026-12-15T08:21:44.000Z";
export const DEMO_NOW = new Date(DEMO_ANCHOR_ISO);

/** Anchor for relative times/date windows: latest update in the pool (demo anchor when empty). */
export function getAnchorIso(sessions?: AgentSession[]): string {
  const pool = sessions ?? ALL_SESSIONS;
  return (
    pool.reduce((max, s) => (s.updatedAt > max ? s.updatedAt : max), "") || DEMO_ANCHOR_ISO
  );
}

/** Mutable module store mirroring the last loaded pool (used by no-arg selectors). */
let activeSessions: AgentSession[] = [...ALL_SESSIONS];

export interface LoadSessionsResult {
  sessions: AgentSession[];
  isDemoMode: boolean;
  source: "live" | "demo";
}

function sortByUpdatedDesc(sessions: AgentSession[]): AgentSession[] {
  return [...sessions].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

async function fetchLiveSessions(): Promise<AgentSession[]> {
  const response = await fetch("/api/sessions");
  if (!response.ok) throw new Error(`/api/sessions failed: ${response.status}`);
  const payload: unknown = await response.json();
  const sessions =
    Array.isArray(payload)
      ? payload
      : Array.isArray((payload as { sessions?: unknown })?.sessions)
        ? ((payload as { sessions: unknown[] }).sessions as AgentSession[])
        : null;
  if (!sessions) throw new Error("/api/sessions returned an unexpected shape");
  return sortByUpdatedDesc(normalizeSessions(sessions as AgentSession[]));
}

/**
 * Server capabilities from `GET /api/health` (production CLI mode).
 * `demoMode` mirrors a `--demo` daemon, which deliberately does not scan
 * real agent logs on the server; the bundled mock dataset is substituted
 * here, in the web layer only. `canShutdown` gates the dashboard's
 * subtle Stop Server button (daemon mode only; never in `npm run dev`).
 */
export interface ServerCapabilities {
  /** True when the local TokenLens server answered `/api/health`. */
  connected: boolean;
  canShutdown: boolean;
  demoMode: boolean;
  mode?: string | undefined;
  version?: string | undefined;
  pollIntervalMs?: number | undefined;
  lastScanAt?: string | null | undefined;
}

let cachedCapabilities: ServerCapabilities | null = null;
let capabilitiesPromise: Promise<ServerCapabilities> | null = null;

export async function loadServerCapabilities(
  options: { refresh?: boolean } = {},
): Promise<ServerCapabilities> {
  if (isDemoEnv) return { connected: false, canShutdown: false, demoMode: true, mode: "demo" };
  if (!options.refresh) {
    if (cachedCapabilities) return cachedCapabilities;
    if (capabilitiesPromise) return capabilitiesPromise;
  }
  const request = (async (): Promise<ServerCapabilities> => {
    try {
      const response = await fetch("/api/health");
      if (!response.ok) throw new Error(`/api/health failed: ${response.status}`);
      const payload = await response.json() as {
        canShutdown?: unknown;
        allowShutdown?: unknown;
        demoMode?: unknown;
        mode?: unknown;
        version?: unknown;
        pollIntervalMs?: unknown;
        lastScanAt?: unknown;
      };
      const caps: ServerCapabilities = {
        connected: true,
        canShutdown: payload.canShutdown === true || payload.allowShutdown === true,
        demoMode: payload.demoMode === true || payload.mode === "demo",
        ...(typeof payload.mode === "string" ? { mode: payload.mode } : {}),
        ...(typeof payload.version === "string" ? { version: payload.version } : {}),
        ...(typeof payload.pollIntervalMs === "number" && Number.isFinite(payload.pollIntervalMs)
          ? { pollIntervalMs: payload.pollIntervalMs }
          : {}),
        ...(typeof payload.lastScanAt === "string" || payload.lastScanAt === null
          ? { lastScanAt: payload.lastScanAt as string | null }
          : {}),
      };
      cachedCapabilities = caps;
      return caps;
    } catch {
      cachedCapabilities = null;
      return { connected: false, canShutdown: false, demoMode: false };
    }
  })();
  capabilitiesPromise = request;
  void request.finally(() => {
    if (capabilitiesPromise === request) capabilitiesPromise = null;
  });
  return request;
}

/**
 * Ask the local daemon to shut down (`POST /api/shutdown`). In CLI daemon
 * mode the server accepts the same-origin custom header sent here (a
 * cross-origin page cannot set it without a CORS preflight, which the
 * server never grants); a shutdown-token meta tag is honoured if present.
 * Throws on refusal so callers can keep the dashboard on screen.
 */
export async function stopServer(): Promise<void> {
  if (isDemoEnv) throw new Error("Cannot stop the server in demo mode");
  const headers: Record<string, string> = { "x-tokenlens-request": "1" };
  if (typeof document !== "undefined") {
    const token = document.querySelector('meta[name="tokenlens-shutdown-token"]')?.getAttribute("content");
    if (token) headers["X-TokenLens-Shutdown"] = token;
  }
  const response = await fetch("/api/shutdown", {
    method: "POST",
    headers,
    credentials: "same-origin",
  });
  if (!response.ok) throw new Error(`/api/shutdown failed: ${response.status}`);
}

/**
 * Load sessions on app startup. Demo env (or a `--demo` daemon) skips the
 * live fetch; a failed fetch falls back to mock data with
 * `isDemoMode === true`.
 */
export async function loadSessions(): Promise<LoadSessionsResult> {
  if (isDemoEnv) {
    isDemoMode = true;
    activeSessions = [...ALL_SESSIONS];
    return { sessions: activeSessions, isDemoMode: true, source: "demo" };
  }
  const caps = await loadServerCapabilities();
  if (caps.demoMode) {
    isDemoMode = true;
    activeSessions = [...ALL_SESSIONS];
    return { sessions: activeSessions, isDemoMode: true, source: "demo" };
  }
  try {
    const sessions = await fetchLiveSessions();
    isDemoMode = false;
    activeSessions = sessions;
    return { sessions, isDemoMode: false, source: "live" };
  } catch {
    isDemoMode = true;
    activeSessions = [...ALL_SESSIONS];
    return { sessions: activeSessions, isDemoMode: true, source: "demo" };
  }
}

/**
 * Rescan local logs via `POST /api/refresh`, then reload sessions — updates
 * the dashboard without a page reload. Throws on failure so callers can
 * keep the previous sessions on screen.
 */
export async function refreshSessions(): Promise<LoadSessionsResult> {
  if (isDemoEnv) {
    isDemoMode = true;
    activeSessions = [...ALL_SESSIONS];
    return { sessions: activeSessions, isDemoMode: true, source: "demo" };
  }
  const caps = await loadServerCapabilities();
  if (caps.demoMode) {
    isDemoMode = true;
    activeSessions = [...ALL_SESSIONS];
    return { sessions: activeSessions, isDemoMode: true, source: "demo" };
  }
  const response = await fetch("/api/refresh", { method: "POST" });
  if (!response.ok) throw new Error(`/api/refresh failed: ${response.status}`);
  const sessions = await fetchLiveSessions();
  isDemoMode = false;
  activeSessions = sessions;
  return { sessions, isDemoMode: false, source: "live" };
}

export interface AgentRegistryEntry {
  id: AgentId;
  name: string;
  category: string;
  adapter: string;
  status: DetectionResult["status"];
  installed: boolean;
  capability: string;
  detectedPaths: string[];
  reason?: string;
  sessionCount: number;
  usageCount: number;
  totalTokens: number;
  costUsd: number;
  disabled?: boolean | undefined;
}

/** Derive registry view from sessions when /api/agents is unavailable (demo/offline). */
export function deriveAgentsFromSessions(sessions: AgentSession[]): AgentRegistryEntry[] {
  const byAgent = new Map<string, AgentSession[]>();
  for (const s of sessions) { const arr = byAgent.get(s.agent) ?? []; arr.push(s); byAgent.set(s.agent, arr); }
  return SUPPORTED_AGENTS.map((spec) => {
    const pool = byAgent.get(spec.id) ?? [];
    const tokens = pool.reduce((sum, s) => sum + s.totalTokens.total, 0);
    const cost = pool.reduce((sum, s) => sum + s.estimatedCostUsd, 0);
    const active = pool.length > 0 && tokens > 0;
    const cloud = spec.category === "cloud" || spec.id === "devin" || spec.id === "jules";
    return {
      id: spec.id, name: spec.name, category: spec.category, adapter: spec.adapter,
      status: active ? "active" : cloud ? "cloud-only" : "not-installed",
      installed: active, capability: active ? "full-replay-and-tokens" : "detection-only",
      detectedPaths: [], sessionCount: pool.length, usageCount: pool.length, totalTokens: tokens, costUsd: cost,
      ...(cloud ? { reason: "Cloud/web-only product; no local token ledger" } : {}),
    } as AgentRegistryEntry;
  });
}

export async function loadAgents(sessions?: AgentSession[]): Promise<AgentRegistryEntry[]> {
  if (isDemoEnv) return deriveAgentsFromSessions(sessions ?? activeSessions);
  const caps = await loadServerCapabilities().catch(() => null);
  if (caps?.demoMode) return deriveAgentsFromSessions(sessions ?? activeSessions);
  try {
    const res = await fetch("/api/agents");
    if (!res.ok) throw new Error(`/api/agents failed: ${res.status}`);
    const payload = await res.json() as { agents?: AgentRegistryEntry[] };
    if (Array.isArray(payload.agents)) return payload.agents;
    throw new Error("unexpected /api/agents shape");
  } catch {
    return deriveAgentsFromSessions(sessions ?? activeSessions);
  }
}

/**
 * Subscribe to SSE live updates; returns unsubscribe. No-op in demo mode.
 * The server broadcasts a final `shutdown` event before closing streams so
 * dashboards show the stopped state immediately instead of reconnecting.
 */
export function subscribeLiveUpdates(
  onUpdate: () => void,
  onShutdown?: () => void,
): () => void {
  if (isDemoEnv || typeof EventSource === "undefined") return () => undefined;
  let es: EventSource | null = null;
  let closed = false;
  try {
    es = new EventSource("/api/events");
    es.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data) as { type?: string };
        if (data.type === "scan-complete") onUpdate();
        else if (data.type === "shutdown") {
          closed = true;
          try { es?.close(); } catch { /* ignore */ }
          onShutdown?.();
        }
      } catch { /* ignore ping frames */ }
    };
    es.onerror = () => {
      if (closed) return;
      /* browser retries automatically while the server is reachable */
    };
  } catch { return () => undefined; }
  return () => {
    closed = true;
    try { es?.close(); } catch { /* ignore */ }
  };
}

/** Client-side provider inference mirroring server pricing (for filtering demo/local sessions without provider fields). */
export function inferProviderLabel(model: string | undefined, explicit?: string | undefined): string {
  if (explicit) return explicit.toLowerCase();
  const m = (model ?? "").toLowerCase();
  if (m.includes("claude")) return "anthropic";
  if (m.includes("gpt") || m.includes("codex") || m.startsWith("o3") || m.startsWith("o4")) return "openai";
  if (m.includes("gemini")) return "google";
  if (m.includes("deepseek")) return "deepseek";
  if (m.includes("qwen")) return "alibaba";
  if (m.includes("glm") || m.includes("zhipu")) return "zhipu";
  if (m.includes("kimi") || m.includes("moonshot")) return "moonshot";
  if (m.includes("minimax")) return "minimax";
  if (m.includes("llama") || m.includes("muse")) return "meta";
  if (m.includes("mistral") || m.includes("codestral")) return "mistral";
  if (m.includes("grok")) return "xai";
  if (m.includes("nova")) return "amazon";
  if (m.includes("hy4")) return "hy";
  if (m.includes("subq") || m.includes("savant")) return "subq";
  if (m.includes("ollama") || /:\d+(?:\.\d+)?[bm]$/.test(m) || m.endsWith(":latest")) return "local";
  return "";
}

/** Canonical key for exact model comparisons (trim + case-insensitive; never strips provider prefixes). */
export function normalizeModelKey(model: string | null | undefined): string {
  return (model ?? "").trim().toLowerCase();
}

/** Normalize a model filter value; empty and "all" mean no single-model filter. */
export function normalizeModelFilter(model: string | null | undefined): string {
  const key = normalizeModelKey(model);
  return key && key !== "all" ? key : "";
}

function sessionMatchesModel(session: AgentSession, modelKey: string): boolean {
  if (!modelKey) return true;
  if (normalizeModelKey(session.primaryModel) === modelKey) return true;
  return session.messages.some((message) => normalizeModelKey(message.model) === modelKey);
}

/**
 * Distinct real model keys across the full session pool (primary + message models),
 * deduped case-insensitively and sorted for the MODEL dropdown.
 */
export function getModelOptions(sessions: AgentSession[]): string[] {
  const byKey = new Map<string, string>();
  const add = (value: string | undefined): void => {
    const display = (value ?? "").trim();
    const key = normalizeModelKey(display);
    if (!key || key === "all" || byKey.has(key)) return;
    byKey.set(key, display);
  };
  for (const session of sessions) {
    add(session.primaryModel);
    for (const message of session.messages) add(message.model);
  }
  return [...byKey.values()].sort((a, b) => a.localeCompare(b));
}

/** Distinct providers (explicit or inferred) across the full session pool. */
export function getProviderOptions(sessions: AgentSession[]): string[] {
  const providers = new Set<string>();
  const add = (provider: string | undefined): void => {
    const value = (provider ?? "").trim();
    if (value) providers.add(value);
  };
  for (const session of sessions) {
    add(session.provider ?? inferProviderLabel(session.primaryModel));
    for (const message of session.messages) {
      add(message.provider ?? inferProviderLabel(message.model ?? session.primaryModel));
    }
  }
  return [...providers].sort((a, b) => a.localeCompare(b));
}

/** Default selected session: one with a context spike, else the largest, else newest. */
export function pickInitialSessionId(sessions: AgentSession[]): string {
  const spikeSession = sessions.find((s) => {
    let prev: number | null = null;
    for (const m of s.messages) {
      if (m.role !== "assistant" || m.contextSize === undefined) continue;
      if (prev !== null && prev > 0 && m.contextSize - prev >= 50_000 && m.contextSize / prev >= 1.8) {
        return true;
      }
      prev = m.contextSize;
    }
    return false;
  });
  if (spikeSession) return spikeSession.id;
  const largest = [...sessions].sort((a, b) => b.totalTokens.total - a.totalTokens.total)[0];
  return largest?.id ?? sessions[0]?.id ?? "";
}

function dateRangeStart(dateRange: DateRangeFilter, anchorIso: string): number | null {
  if (dateRange === "all") return null;
  const days = dateRange === "7d" ? 7 : dateRange === "90d" ? 90 : 30;
  return new Date(anchorIso).getTime() - days * 24 * 60 * 60 * 1000;
}

function matchesDateRange(session: AgentSession, dateRange: DateRangeFilter, anchorIso: string): boolean {
  const start = dateRangeStart(dateRange, anchorIso);
  if (start === null) return true;
  return new Date(session.startedAt).getTime() >= start;
}

export function getSessions(filters: SessionFilters = {}, source?: AgentSession[]): AgentSession[] {
  const pool = source ?? activeSessions;
  const anchorIso = getAnchorIso(pool);
  const agentRaw = filters.agent ?? "all";
  const agent = agentRaw === "all" ? "all" : (normalizeLegacyAgentId(String(agentRaw)) ?? String(agentRaw));
  const dateRange = filters.dateRange ?? "all";
  const query = (filters.query ?? "").trim().toLowerCase();
  const modelKey = normalizeModelFilter(filters.model);
  const providerQ = (filters.provider ?? "").trim().toLowerCase();
  const accountingQ = (filters.accounting ?? "all").toString();
  return pool.filter((session) => {
    if (agent !== "all" && normalizeLegacyAgentId(session.agent) !== agent && session.agent !== agent) return false;
    if (!matchesDateRange(session, dateRange, anchorIso)) return false;
    if (modelKey && !sessionMatchesModel(session, modelKey)) return false;
    if (providerQ && providerQ !== "all") {
      const prov = (session.provider ?? inferProviderLabel(session.primaryModel)).toLowerCase();
      const msgProv = session.messages.some((m) => ((m.provider ?? inferProviderLabel(m.model ?? session.primaryModel)).toLowerCase() === providerQ));
      if (prov !== providerQ && !msgProv) return false;
    }
    if (accountingQ && accountingQ !== "all") {
      const acc = session.accounting ?? session.messages.find((m) => m.accounting)?.accounting ?? "provider-reported";
      if (acc !== accountingQ && !session.messages.some((m) => m.accounting === accountingQ)) return false;
    }
    if (query) {
      const haystack = `${session.title} ${session.projectPath} ${session.primaryModel}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
}

export function getSessionById(id: string, source?: AgentSession[]): AgentSession | undefined {
  return (source ?? activeSessions).find((session) => session.id === id);
}

export function getAllSessions(source?: AgentSession[]): AgentSession[] {
  return [...(source ?? activeSessions)];
}

export interface ModelBreakdown {
  model: string;
  agent: AgentId;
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

export interface ProjectUsageSlice {
  id: string;
  project: string;
  tokens: number;
  percentage: number;
  cost: number | null;
  sessions: number;
  color: string;
  isUnassigned?: boolean;
  isOther?: boolean;
  groupedProjects?: string[];
}

export const DEFAULT_MAX_VISIBLE_PROJECTS = 5;

const UNASSIGNED_PROJECT = "Unassigned";
const UNASSIGNED_PROJECT_COLOR = "#71717A";
const OTHER_PROJECT_COLOR = "#52525B";
const PROJECT_SLICE_COLORS = [
  "#10B981",
  "#38BDF8",
  "#A78BFA",
  "#F59E0B",
  "#F43F5E",
] as const;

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
  byAgentBreakdown: { agent: AgentId; name: string; tokens: number; costUsd: number; sessions: number }[];
  byProviderBreakdown: { provider: string; tokens: number; costUsd: number; sessions: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; reasoningTokens: number }[];
  projectUsage: ProjectUsageSlice[];
}

interface SessionUsageSlice {
  tokens: TokenUsage;
  costUsd: number;
  provider: string;
}

interface FilteredUsageEntry {
  session: AgentSession;
  usage: SessionUsageSlice;
}

interface ProjectAccumulator {
  project: string;
  tokens: number;
  cost: number;
  hasCost: boolean;
  sessions: number;
}

function emptyTokenUsage(): TokenUsage {
  return { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
}

function addTokenUsage(target: TokenUsage, source: TokenUsage): void {
  target.input += source.input;
  target.output += source.output;
  target.reasoning += source.reasoning;
  target.cacheRead += source.cacheRead;
  target.cacheWrite += source.cacheWrite;
  target.total += source.total;
}

/**
 * Return the usage attributable to `selectedModelKey` for one session.
 * Single-model sessions use their session aggregate; mixed-model sessions
 * with per-message token records are sliced to messages matching the exact key.
 */
function sessionUsageSlice(session: AgentSession, selectedModelKey: string): SessionUsageSlice | null {
  const primaryKey = normalizeModelKey(session.primaryModel);
  const sessionProvider = session.provider ?? inferProviderLabel(session.primaryModel) ?? "";
  if (!selectedModelKey) {
    return { tokens: session.totalTokens, costUsd: session.estimatedCostUsd, provider: sessionProvider };
  }

  const explicitMessageModelKeys = new Set(
    session.messages
      .map((message) => normalizeModelKey(message.model))
      .filter((key) => key.length > 0),
  );
  const hasMixedMessageModels = [...explicitMessageModelKeys].some((key) => key !== primaryKey);

  if (!hasMixedMessageModels) {
    return primaryKey === selectedModelKey
      ? { tokens: session.totalTokens, costUsd: session.estimatedCostUsd, provider: sessionProvider }
      : null;
  }

  const tokenMessages = session.messages.filter((message) => message.tokens && message.tokens.total > 0);
  if (tokenMessages.length === 0) {
    return primaryKey === selectedModelKey
      ? { tokens: session.totalTokens, costUsd: session.estimatedCostUsd, provider: sessionProvider }
      : null;
  }

  const matchingMessages = tokenMessages.filter(
    (message) => normalizeModelKey(message.model ?? session.primaryModel) === selectedModelKey,
  );
  if (matchingMessages.length === 0) {
    return null;
  }

  const tokens = emptyTokenUsage();
  let explicitCost = 0;
  let hasExplicitCost = false;
  let provider = "";
  for (const message of matchingMessages) {
    if (!message.tokens) continue;
    addTokenUsage(tokens, message.tokens);
    if (typeof message.estimatedCostUsd === "number" && Number.isFinite(message.estimatedCostUsd)) {
      explicitCost += message.estimatedCostUsd;
      hasExplicitCost = true;
    }
    if (!provider) provider = message.provider ?? inferProviderLabel(message.model ?? session.primaryModel) ?? "";
  }
  let costUsd = explicitCost;
  if (!hasExplicitCost) {
    const allMessageTokens = tokenMessages.reduce((sum, message) => sum + (message.tokens?.total ?? 0), 0);
    costUsd = allMessageTokens > 0 ? session.estimatedCostUsd * (tokens.total / allMessageTokens) : 0;
  }
  return { tokens, costUsd, provider: provider || sessionProvider || "unknown" };
}

type ProjectFieldCarrier = AgentSession & {
  project?: string | null | undefined;
  projectName?: string | null | undefined;
};

/** Normalize the real session project identifier (projectPath basename) for display and grouping. */
export function normalizeProjectName(session: AgentSession): string {
  const carrier = session as ProjectFieldCarrier;
  let raw = "";
  for (const candidate of [carrier.projectPath, carrier.projectName, carrier.project]) {
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      raw = candidate.trim();
      break;
    }
  }
  if (!raw) return UNASSIGNED_PROJECT;

  const normalizedRaw = raw.toLowerCase();
  if (
    normalizedRaw === "." ||
    normalizedRaw === "unknown" ||
    normalizedRaw === "none" ||
    normalizedRaw === "unassigned"
  ) {
    return UNASSIGNED_PROJECT;
  }

  const segments = raw.replace(/[/\\]+$/g, "").split(/[/\\]+/).filter(Boolean);
  const leaf = (segments[segments.length - 1] ?? "").trim();
  const normalizedLeaf = leaf.toLowerCase();
  if (
    !leaf ||
    normalizedLeaf === "." ||
    normalizedLeaf === "unknown" ||
    normalizedLeaf === "none" ||
    normalizedLeaf === "unassigned"
  ) {
    return UNASSIGNED_PROJECT;
  }
  return leaf;
}

function collectFilteredUsage(filters: SessionFilters, pool: AgentSession[]): FilteredUsageEntry[] {
  const sessions = getSessions(
    {
      agent: filters.agent ?? "all",
      dateRange: filters.dateRange ?? "all",
      model: filters.model,
      provider: filters.provider,
      accounting: filters.accounting,
      query: filters.query,
    },
    pool,
  );
  const selectedModelKey = normalizeModelFilter(filters.model);
  const entries: FilteredUsageEntry[] = [];
  for (const session of sessions) {
    const usage = sessionUsageSlice(session, selectedModelKey);
    if (usage) entries.push({ session, usage });
  }
  return entries;
}

function aggregateProjectUsage(
  entries: FilteredUsageEntry[],
  maxVisibleProjects: number,
): ProjectUsageSlice[] {
  if (entries.length === 0) return [];

  let totalTokens = 0;
  const byProject = new Map<string, ProjectAccumulator>();
  for (const { session, usage } of entries) {
    const tokens = Number.isFinite(usage.tokens.total) ? Math.max(0, usage.tokens.total) : 0;
    const cost =
      typeof usage.costUsd === "number" && Number.isFinite(usage.costUsd)
        ? usage.costUsd
        : null;
    totalTokens += tokens;

    const project = normalizeProjectName(session);
    const row =
      byProject.get(project) ??
      ({ project, tokens: 0, cost: 0, hasCost: false, sessions: 0 } satisfies ProjectAccumulator);
    row.tokens += tokens;
    if (cost !== null) {
      row.cost += cost;
      row.hasCost = true;
    }
    row.sessions += 1;
    byProject.set(project, row);
  }

  if (totalTokens <= 0) return [];

  const sorted = [...byProject.values()].sort(
    (a, b) => b.tokens - a.tokens || a.project.localeCompare(b.project),
  );
  const cap = Number.isFinite(maxVisibleProjects)
    ? Math.max(0, Math.floor(maxVisibleProjects))
    : DEFAULT_MAX_VISIBLE_PROJECTS;
  const visible = sorted.slice(0, cap);
  const rolled = sorted.slice(cap);

  const slices: ProjectUsageSlice[] = [];
  let paletteIndex = 0;
  for (const row of visible) {
    const isUnassigned = row.project === UNASSIGNED_PROJECT;
    const color = isUnassigned
      ? UNASSIGNED_PROJECT_COLOR
      : PROJECT_SLICE_COLORS[paletteIndex++ % PROJECT_SLICE_COLORS.length]!;
    slices.push({
      id: row.project,
      project: row.project,
      tokens: row.tokens,
      percentage: totalTokens > 0 ? (row.tokens / totalTokens) * 100 : 0,
      cost: row.hasCost ? row.cost : null,
      sessions: row.sessions,
      color,
      ...(isUnassigned ? { isUnassigned: true } : {}),
    });
  }

  if (rolled.length > 0) {
    const tokens = rolled.reduce((sum, row) => sum + row.tokens, 0);
    const hasCost = rolled.some((row) => row.hasCost);
    const cost = hasCost ? rolled.reduce((sum, row) => sum + row.cost, 0) : null;
    const sessions = rolled.reduce((sum, row) => sum + row.sessions, 0);
    slices.push({
      id: "__other__",
      project: `Other (${rolled.length} projects)`,
      tokens,
      percentage: totalTokens > 0 ? (tokens / totalTokens) * 100 : 0,
      cost,
      sessions,
      color: OTHER_PROJECT_COLOR,
      isOther: true,
      groupedProjects: rolled.map((row) => row.project),
    });
  }

  return slices;
}

/**
 * Pure project usage aggregation for the Overview donut. Uses the exact same
 * filter and mixed-model slicing pipeline as getOverviewStats, so the sum of
 * returned slice tokens always equals the Overview Total Tokens KPI.
 */
export function getProjectUsage(
  filters: SessionFilters = {},
  source?: AgentSession[],
  maxVisibleProjects = DEFAULT_MAX_VISIBLE_PROJECTS,
): ProjectUsageSlice[] {
  const pool = source ?? activeSessions;
  return aggregateProjectUsage(collectFilteredUsage(filters, pool), maxVisibleProjects);
}

function isoDateDaysBefore(anchorIso: string, daysAgo: number): string {
  const d = new Date(new Date(anchorIso).getTime() - daysAgo * 24 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function getOverviewStats(filters: SessionFilters = {}, source?: AgentSession[]): ComputedOverviewStats {
  const pool = source ?? activeSessions;
  const anchorIso = getAnchorIso(pool);
  const filteredUsage = collectFilteredUsage(filters, pool);
  const dateRange = filters.dateRange ?? "all";
  const selectedModelKey = normalizeModelFilter(filters.model);
  const selectedModelDisplay = selectedModelKey ? ((filters.model ?? "").trim() || selectedModelKey) : "";

  let input = 0;
  let output = 0;
  let reasoning = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let totalTokens = 0;
  let estimatedCostUsd = 0;
  let messageCount = 0;
  let sessionCount = 0;
  const agentsPresent = new Set<AgentId>();
  const byDay = new Map<string, { tokens: number; sessions: number }>();
  const breakdown = new Map<string, ModelBreakdown>();
  const byAgentMap = new Map<string, { agent: AgentId; name: string; tokens: number; costUsd: number; sessions: number }>();
  const byProviderMap = new Map<string, { provider: string; tokens: number; costUsd: number; sessions: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; reasoningTokens: number }>();

  for (const { session, usage } of filteredUsage) {
    const t = usage.tokens;
    const costUsd = usage.costUsd;
    input += t.input;
    output += t.output;
    reasoning += t.reasoning;
    cacheRead += t.cacheRead;
    cacheWrite += t.cacheWrite;
    totalTokens += t.total;
    estimatedCostUsd += costUsd;
    messageCount += session.messages.length;
    sessionCount += 1;
    agentsPresent.add(session.agent);

    const day = session.startedAt.slice(0, 10);
    const existingDay = byDay.get(day) ?? { tokens: 0, sessions: 0 };
    existingDay.tokens += t.total;
    existingDay.sessions += 1;
    byDay.set(day, existingDay);

    const rowModel = selectedModelKey ? selectedModelDisplay : session.primaryModel;
    const key = `${session.agent}:${normalizeModelKey(rowModel) || rowModel}`;
    const row =
      breakdown.get(key) ??
      ({
        model: rowModel,
        agent: session.agent,
        label: `${rowModel} · ${AGENT_SHORT_LABELS[session.agent]}`,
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
    row.costUsd += costUsd;
    row.sessions += 1;
    if (t.total > 0) {
      row.inputCost += costUsd * (t.input / t.total);
      row.cacheCost += costUsd * (cacheForModel / t.total);
      row.outputCost += costUsd * (t.output / t.total);
      row.reasoningCost += costUsd * (t.reasoning / t.total);
    }
    breakdown.set(key, row);
    const aRow = byAgentMap.get(session.agent) ?? { agent: session.agent, name: agentLabel(session.agent), tokens: 0, costUsd: 0, sessions: 0 };
    aRow.tokens += t.total; aRow.costUsd += costUsd; aRow.sessions += 1; byAgentMap.set(session.agent, aRow);
    const prov = usage.provider || "unknown";
    const pRow = byProviderMap.get(prov) ?? { provider: prov || "unknown", tokens: 0, costUsd: 0, sessions: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 };
    pRow.tokens += t.total; pRow.costUsd += costUsd; pRow.sessions += 1;
    pRow.inputTokens += t.input; pRow.outputTokens += t.output; pRow.cacheReadTokens += t.cacheRead; pRow.cacheWriteTokens += t.cacheWrite; pRow.reasoningTokens += t.reasoning;
    byProviderMap.set(prov, pRow);
  }

  const windowDays = dateRange === "7d" ? 7 : dateRange === "90d" ? 90 : dateRange === "all" ? 30 : 30;
  const dailyActivity: OverviewStats["dailyActivity"] = [];
  for (let offset = windowDays - 1; offset >= 0; offset -= 1) {
    const date = isoDateDaysBefore(anchorIso, offset);
    const entry = byDay.get(date);
    dailyActivity.push({ date, tokens: entry?.tokens ?? 0, sessions: entry?.sessions ?? 0 });
  }

  const byModelBreakdown = [...breakdown.values()].sort((a, b) => b.tokens - a.tokens);
  const byAgentBreakdown = [...byAgentMap.values()].sort((a, b) => b.tokens - a.tokens);
  const byProviderBreakdown = [...byProviderMap.values()].sort((a, b) => b.tokens - a.tokens);
  const denom = input + cacheRead + cacheWrite;

  return {
    totalTokens,
    cacheHitRate: denom > 0 ? cacheRead / denom : 0,
    estimatedCostUsd,
    estCostUsd: estimatedCostUsd,
    totalSessions: sessionCount,
    dailyActivity,
    byModel: byModelBreakdown.map((row) => ({
      model: row.model,
      agent: row.agent,
      tokens: row.tokens,
      costUsd: row.costUsd,
    })),
    byAgent: byAgentBreakdown.map((r) => ({ agent: r.agent, name: r.name, tokens: r.tokens, costUsd: r.costUsd, sessions: r.sessions, records: r.sessions })),
    byProvider: byProviderBreakdown.map((r) => ({ ...r, records: r.sessions })),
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
    byAgentBreakdown,
    byProviderBreakdown,
    projectUsage: aggregateProjectUsage(filteredUsage, DEFAULT_MAX_VISIBLE_PROJECTS),
  };
}

export function turnCount(session: AgentSession): number {
  return session.messages.filter((m) => m.role === "assistant").length;
}

/** Bucket sessions into day/week/month series for the Overview granularity toggle. */
export function getTimeSeriesBuckets(sessions: AgentSession[], granularity: GranularityFilter): { date: string; bucket: string; tokens: number; sessions: number; input: number; output: number; cacheRead: number; reasoning: number; costUsd: number }[] {
  const map = new Map<string, { date: string; bucket: string; tokens: number; sessions: number; input: number; output: number; cacheRead: number; reasoning: number; costUsd: number }>();
  for (const s of sessions) {
    const d = new Date(s.startedAt);
    let date: string; let bucket: string;
    if (granularity === "month") { date = s.startedAt.slice(0, 7) + "-01"; bucket = s.startedAt.slice(0, 7); }
    else if (granularity === "week") {
      const day = (d.getUTCDay() + 6) % 7;
      const monday = new Date(d); monday.setUTCDate(d.getUTCDate() - day);
      date = monday.toISOString().slice(0, 10); bucket = date;
    } else { date = s.startedAt.slice(0, 10); bucket = date; }
    const e = map.get(bucket) ?? { date, bucket, tokens: 0, sessions: 0, input: 0, output: 0, cacheRead: 0, reasoning: 0, costUsd: 0 };
    e.tokens += s.totalTokens.total; e.sessions += 1; e.input += s.totalTokens.input; e.output += s.totalTokens.output; e.cacheRead += s.totalTokens.cacheRead; e.reasoning += s.totalTokens.reasoning; e.costUsd += s.estimatedCostUsd;
    map.set(bucket, e);
  }
  return [...map.values()].sort((a, b) => a.bucket.localeCompare(b.bucket));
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
