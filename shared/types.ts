export type AgentName = 'opencode' | 'claude' | 'codex' | 'gemini';

export interface TokenUsage {
  /** Uncached input tokens sent to the model. */
  input: number;
  /** Visible output tokens. */
  output: number;
  /** Reasoning/thinking tokens reported by the provider. */
  reasoning: number;
  /** Prompt tokens served from the provider cache. */
  cacheRead: number;
  /** Prompt tokens written to the provider cache. */
  cacheWrite: number;
  /** Sum of input, output, reasoning, cacheRead, and cacheWrite. */
  total: number;
}

export interface ToolCall {
  id: string;
  name: string;
  status: 'ok' | 'error';
  filePath?: string;
  inputPreview: string;
  outputPreview: string;
}

export interface SessionMessage {
  id: string;
  role: 'user' | 'assistant';
  timestamp: string;
  model?: string;
  text: string;
  reasoning?: string;
  toolCalls: ToolCall[];
  tokens?: TokenUsage;
  contextSize?: number;
  estimatedCostUsd?: number;
}

export interface AgentSession {
  id: string;
  agent: AgentName;
  title: string;
  projectPath: string;
  startedAt: string;
  updatedAt: string;
  primaryModel: string;
  totalTokens: TokenUsage;
  estimatedCostUsd: number;
  filesTouched: {
    path: string;
    reads: number;
    edits: number;
  }[];
  messages: SessionMessage[];
}

export interface OverviewStats {
  totalTokens: number;
  /** Fraction from 0 to 1: cacheRead / (input + cacheRead + cacheWrite). */
  cacheHitRate: number;
  estimatedCostUsd: number;
  totalSessions: number;
  dailyActivity: {
    date: string;
    tokens: number;
    sessions: number;
  }[];
  byModel: {
    model: string;
    agent: AgentName;
    tokens: number;
    costUsd: number;
  }[];
}
