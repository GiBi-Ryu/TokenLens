import type { AgentId } from "./agents.ts";

export type { AgentId } from "./agents.ts";
export {
  SUPPORTED_AGENTS,
  normalizeLegacyAgentId,
  getAgentSpec,
  getAgentName,
  isAgentId,
  agentsByCategory,
  LEGACY_AGENT_ALIASES,
  CLOUD_ONLY_AGENT_IDS,
  isCloudOnlyAgent,
  cloudOnlyAgentDetail,
  CLOUD_ONLY_DEFAULT_DETAIL,
  JULES_SUNSET_NOTICE,
} from "./agents.ts";
export type { AgentSpec, AgentCategory, CloudOnlyAgentId } from "./agents.ts";

/** Canonical agent id. Legacy aliases (`claude`/`codex`/`gemini`) normalize via normalizeLegacyAgentId. */
export type AgentName = AgentId;

export type UsageAccounting = "provider-reported" | "locally-estimated";
export type AccountingType = UsageAccounting;

export type AgentDetectionStatus =
  | "active"
  | "detected-no-usage"
  | "not-installed"
  | "cloud-only";

export type AgentCapabilityTier =
  | "full-replay-and-tokens"
  | "tokens-only"
  | "session-aggregate"
  | "detection-only";
export type CapabilityTier = AgentCapabilityTier;

export interface DetectionResult {
  agentId: AgentId;
  installed: boolean;
  status: AgentDetectionStatus;
  capability: AgentCapabilityTier;
  detectedPaths: string[];
  /** True when the user has disabled tracking for this agent in local settings. */
  disabled?: boolean | undefined;
  versionHint?: string | undefined;
  reason?: string | undefined;
}

export interface SourceLocation {
  path: string;
  canonicalPath: string;
  kind: "sqlite" | "jsonl" | "json" | "markdown" | "directory";
  origin: "env-override" | "linux" | "macos" | "windows" | "wsl-windows" | "ide-storage";
  channel?: string | undefined;
  ideHost?: string | undefined;
}

export interface NormalizedUsage {
  id: string;
  agentId: AgentId;
  agentName: string;
  sessionId: string;
  messageId?: string | undefined;
  requestId?: string | undefined;
  provider?: string | undefined;
  model?: string | undefined;
  timestamp: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  cost?: number | undefined;
  costAccounting?: UsageAccounting | undefined;
  accounting: UsageAccounting;
  granularity?: "request" | "message" | "session" | undefined;
  sourcePath: string;
}

export interface ProviderStats {
  provider: string;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  costUsd: number;
  records: number;
}

export interface TimeSeriesBucket {
  bucket: string;
  date: string;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  costUsd: number;
  sessions: number;
  records: number;
}

export interface TokenUsage {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
}

export interface ToolCall {
  id: string;
  name: string;
  status: "ok" | "error";
  filePath?: string;
  inputPreview: string;
  outputPreview: string;
}

export interface SessionMessage {
  id: string;
  role: "user" | "assistant";
  timestamp: string;
  model?: string | undefined;
  provider?: string | undefined;
  text: string;
  reasoning?: string | undefined;
  toolCalls: ToolCall[];
  tokens?: TokenUsage | undefined;
  contextSize?: number | undefined;
  estimatedCostUsd?: number | undefined;
  accounting?: UsageAccounting | undefined;
}

export interface AgentSession {
  id: string;
  agent: AgentId;
  title: string;
  projectPath: string;
  startedAt: string;
  updatedAt: string;
  primaryModel: string;
  provider?: string | undefined;
  accounting?: UsageAccounting | undefined;
  totalTokens: TokenUsage;
  estimatedCostUsd: number;
  filesTouched: { path: string; reads: number; edits: number }[];
  messages: SessionMessage[];
}

export interface OverviewStats {
  totalTokens: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  cacheHitRate: number;
  estimatedCostUsd: number;
  estCostUsd?: number;
  totalSessions: number;
  dailyActivity: { date: string; tokens: number; sessions: number }[];
  byModel: { model: string; agent: AgentName; tokens: number; costUsd: number }[];
  byAgent?: { agent: AgentId; name: string; tokens: number; costUsd: number; sessions: number; records: number }[];
  byProvider?: ProviderStats[];
  timeSeries?: TimeSeriesBucket[];
  granularity?: "day" | "week" | "month";
}

export interface OverviewFilters {
  agent?: string;
  model?: string;
  provider?: string;
  accounting?: string;
  from?: string;
  to?: string;
  fromDate?: string;
  toDate?: string;
  granularity?: "day" | "week" | "month";
  q?: string;
}
