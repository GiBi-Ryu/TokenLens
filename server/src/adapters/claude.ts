import { dirname } from "node:path";
import type { AgentSession, SessionMessage, TokenUsage } from "@tokenlens/shared";
import { estimateCostUsd } from "../pricing.ts";
import { probeAgentInstallation } from "../platform/binary.ts";
import { joinFor } from "../platform/paths.ts";
import {
  asRecord,
  cleanDisplayText,
  collectFiles,
  deriveFilesTouched,
  expandHomeDirPath,
  explicitRoots,
  isExistingDir,
  isExistingFile,
  isoFromTimestamp,
  makeToolCall,
  num,
  readJsonLines,
  resolveHomeDir,
  str,
  sumMessageTokens,
  titleFromFirstUser,
  toForwardSlashes,
  toolFilePath,
  truncate,
  applyContextSizes,
  wslExistingDirs,
  isWslEnvironment,
  type FileAdapterDiscoveryOptions,
  type Row,
} from "./shared.ts";

/**
 * Claude Code adapter (read-only).
 *
 * Discovery: explicit roots / `$CLAUDE_DATA_DIR` first (a projects dir, a
 * `.claude` home dir, or a `.jsonl` file), then the native
 * `~/.claude/projects`, then — only under WSL when the native dir is
 * missing — the Windows-side `.claude/projects` under each users dir.
 *
 * Each session is one `*.jsonl` file (one JSON object per line). Only
 * `type: "user"` / `type: "assistant"` entries become conversation turns;
 * system/snapshot/meta noise lines are ignored and corrupted lines are
 * skipped per line. `tool_result` blocks on user entries are matched back
 * to earlier `tool_use` calls by `tool_use_id`.
 */

export type ClaudeListOptions = FileAdapterDiscoveryOptions;

function expandEntry(entry: string, platform: NodeJS.Platform = process.platform): string[] {
  if (entry.endsWith(".jsonl") && isExistingFile(entry)) return [entry];
  return [entry, joinFor(platform)(entry, "projects")];
}

/** Existing Claude projects roots to scan, in priority order. */
export function discoverClaudeDirs(options: ClaudeListOptions = {}): string[] {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const joinPath = joinFor(platform);
  const home = resolveHomeDir(options);
  const explicit = explicitRoots(options);
  if (explicit.length > 0) {
    return explicit.flatMap((entry) => expandEntry(entry, platform)).filter((p) => isExistingDir(p) || isExistingFile(p));
  }
  const envDirs = [
    expandHomeDirPath(env.CLAUDE_CONFIG_DIR, home),
    expandHomeDirPath(env.CLAUDE_DATA_DIR, home),
  ].filter(Boolean) as string[];
  if (envDirs.length > 0) {
    const fromEnv: string[] = [];
    for (const envDir of envDirs) {
      for (const candidate of [envDir, joinPath(envDir, "projects")]) {
        if (!fromEnv.includes(candidate) && (isExistingDir(candidate) || isExistingFile(candidate))) fromEnv.push(candidate);
      }
    }
    if (fromEnv.length > 0) return fromEnv;
  }
  const nativeCandidates = [
    joinPath(home, ".claude", "projects"),
    joinPath(home, ".config", "claude", "projects"),
  ];
  if (env.XDG_CONFIG_HOME?.trim()) nativeCandidates.push(joinPath(env.XDG_CONFIG_HOME.trim(), "claude", "projects"));
  if (env.APPDATA?.trim()) nativeCandidates.push(joinPath(env.APPDATA.trim(), "Claude", "projects"));
  if (env.LOCALAPPDATA?.trim()) nativeCandidates.push(joinPath(env.LOCALAPPDATA.trim(), "Claude", "projects"));
  const nativeExisting = [...new Set(nativeCandidates)].filter((p) => isExistingDir(p) || isExistingFile(p));
  if (isWslEnvironment(env)) {
    return [...new Set([...nativeExisting, ...wslExistingDirs(options, [".claude", "projects"])])];
  }
  return nativeExisting.length > 0 ? nativeExisting : [nativeCandidates[0]!];
}
export const discoverClaudeRoots = discoverClaudeDirs;

/** Decode a Claude project folder name like `C--Users-LENOVO-Desktop-app` (fallback only). */
export function decodeClaudeProjectDirName(name: string): string {
  const drive = /^([A-Za-z])--(.*)$/.exec(name);
  if (drive) return toForwardSlashes(`${drive[1]}:/${(drive[2] ?? "").split("-").join("/")}`);
  return toForwardSlashes(name.split("-").join("/"));
}

function isUuidLike(name: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(name);
}

function contentBlocks(content: unknown): Row[] {
  return Array.isArray(content)
    ? content.flatMap((item) => {
        const record = asRecord(item);
        return record ? [record] : [];
      })
    : [];
}

function blockText(block: Row): string {
  if (typeof block.content === "string") return block.content;
  const nested = contentBlocks(block.content)
    .map((inner) => str(inner.text))
    .filter(Boolean)
    .join("\n");
  if (nested) return nested;
  return str(block.text);
}

function mapUsage(message: Row): TokenUsage | undefined {
  const usage = asRecord(message.usage);
  if (!usage) return undefined;
  const input = num(usage.input_tokens);
  const output = num(usage.output_tokens);
  const cacheRead = num(usage.cache_read_input_tokens);
  const cacheWrite = num(usage.cache_creation_input_tokens);
  // Anthropic `output_tokens` already includes thinking tokens, so
  // reasoning stays 0 here (the thinking text is kept on the message).
  return {
    input,
    output,
    reasoning: 0,
    cacheRead,
    cacheWrite,
    total: input + output + cacheRead + cacheWrite,
  };
}

interface ClaudeFileBuilder {
  id: string;
  cwd: string;
  customTitle: string;
  messages: SessionMessage[];
  toolCallById: Map<string, ReturnType<typeof makeToolCall>>;
  firstTimestamp: string | null;
  lastTimestamp: string | null;
  primaryModel: string;
}

function parseClaudeFile(filePath: string): AgentSession | null {
  const entries = readJsonLines(filePath);
  if (entries.length === 0) return null;
  const builder: ClaudeFileBuilder = {
    id: "",
    cwd: "",
    customTitle: "",
    messages: [],
    toolCallById: new Map(),
    firstTimestamp: null,
    lastTimestamp: null,
    primaryModel: "",
  };
  let generated = 0;

  for (const raw of entries) {
    const entry = asRecord(raw);
    if (!entry) continue;
    const timestamp = isoFromTimestamp(entry.timestamp);
    if (timestamp) {
      builder.firstTimestamp ??= timestamp;
      builder.lastTimestamp = timestamp;
    }
    if (!builder.id) builder.id = str(entry.sessionId);
    if (!builder.cwd) builder.cwd = toForwardSlashes(str(entry.cwd));
    const type = str(entry.type);

    if (type === "custom-title") {
      if (!builder.customTitle) builder.customTitle = str(entry.customTitle);
      continue;
    }
    if (type !== "user" && type !== "assistant") continue;

    const message = asRecord(entry.message) ?? {};
    const messageId = str(entry.uuid) || `claude-msg-${(generated += 1)}`;

    if (type === "user") {
      const content = message.content;
      if (typeof content === "string") {
        const text = cleanDisplayText(content);
        if (text) builder.messages.push({ id: messageId, role: "user", timestamp: timestamp ?? builder.firstTimestamp ?? new Date(0).toISOString(), text, toolCalls: [] });
        continue;
      }
      const texts: string[] = [];
      for (const block of contentBlocks(content)) {
        const blockType = str(block.type);
        if (blockType === "tool_result") {
          const toolUseId = str(block.tool_use_id);
          const call = toolUseId ? builder.toolCallById.get(toolUseId) : undefined;
          if (call) {
            call.outputPreview = truncate(blockText(block), 2000);
            if (block.is_error === true) call.status = "error";
          }
        } else if (blockType === "text" || !blockType) {
          const text = str(block.text);
          if (text) texts.push(text);
        }
      }
      const text = cleanDisplayText(texts.join("\n"));
      if (text) {
        builder.messages.push({ id: messageId, role: "user", timestamp: timestamp ?? builder.firstTimestamp ?? new Date(0).toISOString(), text, toolCalls: [] });
      }
      continue;
    }

    // assistant
    const texts: string[] = [];
    const thoughts: string[] = [];
    const toolCalls: SessionMessage["toolCalls"] = [];
    for (const block of contentBlocks(message.content)) {
      const blockType = str(block.type);
      if (blockType === "text") {
        const text = str(block.text);
        if (text) texts.push(text);
      } else if (blockType === "thinking") {
        const text = str(block.thinking);
        if (text) thoughts.push(text);
      } else if (blockType === "tool_use") {
        const input = asRecord(block.input);
        const call = makeToolCall({
          id: str(block.id),
          name: str(block.name),
          input,
          filePath: toolFilePath(input),
        });
        toolCalls.push(call);
        if (call.id) builder.toolCallById.set(call.id, call);
      }
    }
    const text = cleanDisplayText(texts.join("\n"));
    const reasoning = thoughts.join("\n").trim() || undefined;
    if (!text && !reasoning && toolCalls.length === 0) continue;

    const model = str(message.model);
    if (model && !builder.primaryModel) builder.primaryModel = model;
    const sessionMessage: SessionMessage = {
      id: messageId,
      role: "assistant",
      timestamp: timestamp ?? builder.firstTimestamp ?? new Date(0).toISOString(),
      text,
      toolCalls,
    };
    if (model) sessionMessage.model = model;
    if (reasoning) sessionMessage.reasoning = reasoning;
    const tokens = mapUsage(message);
    if (tokens) {
      sessionMessage.tokens = tokens;
      sessionMessage.estimatedCostUsd = estimateCostUsd(model || builder.primaryModel || "unknown", tokens);
    }
    builder.messages.push(sessionMessage);
  }

  if (builder.messages.length === 0) return null;
  applyContextSizes(builder.messages);

  const parentDirName = (() => {
    const parent = dirname(filePath);
    const name = parent.split(/[\\/]/).filter(Boolean).pop() ?? "";
    if (isUuidLike(name)) {
      return dirname(parent).split(/[\\/]/).filter(Boolean).pop() ?? name;
    }
    return name;
  })();
  const projectPath =
    builder.cwd || decodeClaudeProjectDirName(parentDirName) || toForwardSlashes(dirname(filePath));
  const sessionId =
    builder.id ||
    filePath.split(/[\\/]/).pop()?.replace(/\.jsonl$/i, "") ||
    "claude-session";
  const totalTokens = sumMessageTokens(builder.messages);
  const estimatedCostUsd = builder.messages.reduce(
    (sum, m) => sum + (m.estimatedCostUsd ?? 0),
    0,
  );

  return {
    id: sessionId,
    agent: "claude-code",
    title: builder.customTitle || titleFromFirstUser(builder.messages),
    projectPath: toForwardSlashes(projectPath),
    startedAt: builder.firstTimestamp ?? builder.messages[0]?.timestamp ?? new Date(0).toISOString(),
    updatedAt: builder.lastTimestamp ?? builder.messages[builder.messages.length - 1]?.timestamp ?? new Date(0).toISOString(),
    primaryModel: builder.primaryModel || "unknown",
    totalTokens,
    estimatedCostUsd,
    filesTouched: deriveFilesTouched(builder.messages),
    messages: builder.messages,
  };
}

/** List Claude Code sessions from the discovered roots. Never throws. */
export function listClaudeSessions(options: ClaudeListOptions = {}): AgentSession[] {
  try {
    const roots = discoverClaudeDirs(options);
    const files = collectFiles(roots, (path) => path.endsWith(".jsonl"));
    const byId = new Map<string, AgentSession>();
    for (const file of files) {
      try {
        const session = parseClaudeFile(file);
        if (session) {
          const existing = byId.get(session.id);
          if (!existing || session.messages.length > existing.messages.length || session.totalTokens.total > existing.totalTokens.total) {
            byId.set(session.id, session);
          }
        }
      } catch {
        // One unreadable/corrupt file must not break the rest.
      }
    }
    return [...byId.values()];
  } catch {
    return [];
  }
}
export const getClaudeSessions = listClaudeSessions;
export const loadClaudeSessions = listClaudeSessions;

// --- AgentAdapter conformance ---
import type { AgentAdapter, AdapterScanResult, DiscoveryContext } from "./types.ts";
import { usageFromSessions, cursorsForFiles, collectFiles as _collect } from "./shared.ts";
import { canonicalPathKey } from "../platform/paths.ts";
function ctxOpts(ctx: DiscoveryContext): ClaudeListOptions {
  const env = ctx.isWsl && !ctx.env.WSL_DISTRO_NAME?.trim()
    ? { ...ctx.env, WSL_DISTRO_NAME: "1" }
    : ctx.env;
  return { homeDir: ctx.homedir, env, usersRootDir: ctx.wslUsersRoot, platform: ctx.platform } as ClaudeListOptions;
}
export const claudeAdapter: AgentAdapter = {
  id: "claude-code", name: "Claude Code", adapterKey: "claude-jsonl", capability: "full-replay-and-tokens",
  async detect(ctx) {
    const dirs = discoverClaudeDirs(ctxOpts(ctx));
    const existing = dirs.filter((d) => isExistingDir(d) || isExistingFile(d));
    const install = probeAgentInstallation(ctx, "claude-code");
    if (existing.length === 0 && install.installed) {
      return { agentId: "claude-code", installed: true, status: "detected-no-usage", capability: "full-replay-and-tokens", detectedPaths: [], reason: "Claude Code installed; 0 local sessions found yet" };
    }
    const sessions = existing.length ? listClaudeSessions(ctxOpts(ctx)) : [];
    const usage = usageFromSessions(sessions);
    return { agentId: "claude-code", installed: existing.length > 0, status: existing.length === 0 ? "not-installed" : usage.length ? "active" : "detected-no-usage", capability: "full-replay-and-tokens", detectedPaths: existing, ...(existing.length && !usage.length ? { reason: "Installed locally; 0 sessions with provider-reported tokens found" } : {}) };
  },
  async discoverSources(ctx) {
    return discoverClaudeDirs(ctxOpts(ctx)).filter((d) => isExistingDir(d) || isExistingFile(d)).map((p) => ({ path: p, canonicalPath: canonicalPathKey(p), kind: "directory" as const, origin: (ctx.env.CLAUDE_DATA_DIR || ctx.env.CLAUDE_CONFIG_DIR ? "env-override" : ctx.isWsl ? "wsl-windows" : "linux") as never }));
  },
  async scan(ctx, previousCursors) {
    void previousCursors;
    const sessions = listClaudeSessions(ctxOpts(ctx));
    const files = _collect(discoverClaudeDirs(ctxOpts(ctx)), (p) => p.endsWith(".jsonl"));
    return { usageRecords: usageFromSessions(sessions, (s) => files.find((f) => f.includes(s.id)) ?? ""), sessions, cursors: cursorsForFiles(files), warnings: [] } satisfies AdapterScanResult;
  },
};
export function createClaudeAdapter(): AgentAdapter { return claudeAdapter; }
