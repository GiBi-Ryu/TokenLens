import type { AgentName, AgentSession } from "@tokenlens/shared";
import { isExistingDir, isExistingFile } from "./shared.ts";
import {
  discoverClaudeDirs,
  listClaudeSessions,
  type ClaudeListOptions,
} from "./claude.ts";
import {
  discoverCodexDirs,
  listCodexSessions,
  type CodexListOptions,
} from "./codex.ts";
import {
  discoverGeminiDirs,
  listGeminiSessions,
  type GeminiListOptions,
} from "./gemini.ts";
import {
  discoverOpenCodeDb,
  listOpenCodeSessions,
  type ListOpenCodeSessionsOptions,
} from "./opencode.ts";

/**
 * Unified multi-agent adapter registry (read-only).
 *
 * Every adapter call is wrapped defensively: a missing directory, a
 * permission error, an empty/corrupt file, or a throwing adapter yields
 * zero sessions for that agent — never a crashed server and never broken
 * results for the other agents. Sessions are de-duplicated by
 * `(agent, id)` (overlapping scan roots are common thanks to the env
 * override candidate expansion) and merged newest-first by `updatedAt`.
 */

export interface SourceStatus {
  agent: AgentName;
  found: boolean;
  path: string | null;
  sessionCount: number;
}

export interface LoadAllSessionsOptions {
  opencode?: ListOpenCodeSessionsOptions;
  claude?: ClaudeListOptions;
  codex?: CodexListOptions;
  gemini?: GeminiListOptions;
  /** Shared discovery env/home fallbacks for adapters without their own. */
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}

export interface LoadAllSessionsResult {
  sessions: AgentSession[];
  sources: SourceStatus[];
}

export const AGENT_NAMES: AgentName[] = ["opencode", "claude", "codex", "gemini"];

function withShared<T extends { env?: NodeJS.ProcessEnv; homeDir?: string }>(
  specific: T | undefined,
  shared: LoadAllSessionsOptions,
): T {
  return {
    ...(specific as T | undefined),
    env: specific?.env ?? shared.env,
    homeDir: specific?.homeDir ?? shared.homeDir,
  } as T;
}

function emptySource(agent: AgentName, path: string | null): SourceStatus {
  return { agent, found: path !== null, path, sessionCount: 0 };
}

/** Source status for file-based agents: only roots that exist on disk count as found. */
function fileSource(
  agent: AgentName,
  dirs: string[],
  sessionCount: number,
): SourceStatus {
  const existing = dirs.filter((dir) => isExistingDir(dir) || isExistingFile(dir));
  return {
    agent,
    found: existing.length > 0 || sessionCount > 0,
    path: existing[0] ?? null,
    sessionCount,
  };
}

/** Load sessions from all four agents. Never throws. */
export function loadAllSessions(options: LoadAllSessionsOptions = {}): LoadAllSessionsResult {
  const sources: SourceStatus[] = [];
  const byKey = new Map<string, AgentSession>();
  const addAll = (sessions: AgentSession[]): void => {
    for (const session of sessions) {
      const key = `${session.agent}:${session.id}`;
      if (!byKey.has(key)) byKey.set(key, session);
    }
  };

  // OpenCode (SQLite). Discovery is computed first so a corrupt DB still
  // reports its real path in `sources` even though it yields no sessions.
  const opencodeOptions = withShared(options.opencode, options);
  let opencodePath: string | null = null;
  try {
    opencodePath = discoverOpenCodeDb(opencodeOptions).dbPath;
    const sessions = opencodePath ? listOpenCodeSessions(opencodeOptions) : [];
    addAll(sessions);
    sources.push({ agent: "opencode", found: opencodePath !== null, path: opencodePath, sessionCount: sessions.length });
  } catch {
    sources.push(emptySource("opencode", opencodePath));
  }

  // Claude Code (JSONL files).
  const claudeOptions = withShared(options.claude, options);
  try {
    const dirs = discoverClaudeDirs(claudeOptions);
    const sessions = listClaudeSessions(claudeOptions);
    addAll(sessions);
    sources.push(fileSource("claude", dirs, sessions.length));
  } catch {
    sources.push(emptySource("claude", null));
  }

  // Codex CLI (rollout JSONL files).
  const codexOptions = withShared(options.codex, options);
  try {
    const dirs = discoverCodexDirs(codexOptions);
    const sessions = listCodexSessions(codexOptions);
    addAll(sessions);
    sources.push(fileSource("codex", dirs, sessions.length));
  } catch {
    sources.push(emptySource("codex", null));
  }

  // Gemini CLI (chat JSON/JSONL files).
  const geminiOptions = withShared(options.gemini, options);
  try {
    const dirs = discoverGeminiDirs(geminiOptions);
    const sessions = listGeminiSessions(geminiOptions);
    addAll(sessions);
    sources.push(fileSource("gemini", dirs, sessions.length));
  } catch {
    sources.push(emptySource("gemini", null));
  }

  const sessions = [...byKey.values()].sort((a, b) => {
    const byUpdated = b.updatedAt.localeCompare(a.updatedAt);
    if (byUpdated !== 0) return byUpdated;
    const byStarted = b.startedAt.localeCompare(a.startedAt);
    if (byStarted !== 0) return byStarted;
    return a.id.localeCompare(b.id);
  });
  // Report post-dedupe counts so `sources` matches the merged list exactly.
  for (const source of sources) {
    source.sessionCount = sessions.filter((s) => s.agent === source.agent).length;
    if (source.sessionCount > 0) source.found = true;
  }
  return { sessions, sources };
}
export const listAllSessions = loadAllSessions;
export const getAllSessions = loadAllSessions;
