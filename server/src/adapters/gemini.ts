import { basename, dirname } from "node:path";
import type { AgentSession, SessionMessage, TokenUsage, ToolCall } from "@tokenlens/shared";
import { estimateCostUsd } from "../pricing.ts";
import { probeAgentInstallation } from "../platform/binary.ts";
import { joinFor } from "../platform/paths.ts";
import {
  applyContextSizes,
  asRecord,
  cleanDisplayText,
  collectFiles,
  deriveFilesTouched,
  expandHomeDirPath,
  explicitRoots,
  firstNum,
  isExistingDir,
  isExistingFile,
  isoFromTimestamp,
  isWslEnvironment,
  makeToolCall,
  readJsonFile,
  readJsonLines,
  resolveHomeDir,
  safeStringify,
  str,
  sumMessageTokens,
  titleFromFirstUser,
  toForwardSlashes,
  toolFilePath,
  truncate,
  wslExistingDirs,
  type FileAdapterDiscoveryOptions,
  type Row,
} from "./shared.ts";

/**
 * Gemini CLI adapter (read-only).
 *
 * Discovery: explicit roots / `$GEMINI_DATA_DIR` (single dir or
 * comma-separated dirs; each may be the `tmp` dir itself or a `.gemini`
 * home containing it), then `~/.gemini/tmp`, then — only under WSL when
 * the native dir is missing — the Windows-side `.gemini/tmp` per user.
 *
 * Session files live at `<project>/chats/session-*.json|jsonl`. `.json`
 * files hold `{ sessionId, startTime, lastUpdated, messages: [...] }`;
 * `.jsonl` files hold one object per line (a meta line and/or message lines).
 *
 * Token math (critical): Gemini `input` can already include cached prompt
 * tokens, so fresh input is `max(0, input - cached)` and `cached` becomes
 * `cacheRead` — summing both raw would double-count. `thought`/`thoughts`
 * map to `reasoning` (priced at the output rate by `estimateCostUsd`).
 * The `tool` token count is already inside Gemini's input accounting
 * (tool results are prompt tokens), so it is not added again.
 */

export type GeminiListOptions = FileAdapterDiscoveryOptions;

function expandEntry(entry: string, platform: NodeJS.Platform = process.platform): string[] {
  if (/\.(json|jsonl)$/i.test(entry) && isExistingFile(entry)) return [entry];
  return [entry, joinFor(platform)(entry, "tmp")];
}

/** Existing Gemini roots to scan. */
export function discoverGeminiDirs(options: GeminiListOptions = {}): string[] {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const joinPath = joinFor(platform);
  const home = resolveHomeDir(options);
  const explicit = explicitRoots(options);
  if (explicit.length > 0) {
    return [...new Set(explicit.flatMap((entry) => expandEntry(entry, platform)))].filter(
      (p) => isExistingDir(p) || isExistingFile(p),
    );
  }
  const envDir = expandHomeDirPath(env.GEMINI_DATA_DIR, home);
  const homeDirEnv = expandHomeDirPath(env.GEMINI_HOME, home);
  if (envDir || homeDirEnv) {
    const values = [
      ...(envDir ? envDir.split(",").map((v) => v.trim()) : []),
      ...(homeDirEnv ? [homeDirEnv] : []),
    ].filter(Boolean);
    const fromEnv = [...new Set(values.flatMap((entry) => expandEntry(entry, platform)))].filter(
      (p) => isExistingDir(p) || isExistingFile(p),
    );
    if (fromEnv.length > 0) return fromEnv;
  }
  const candidates = [
    joinPath(home, ".gemini", "tmp"),
    joinPath(home, ".config", "gemini", "tmp"),
  ];
  if (env.XDG_CONFIG_HOME?.trim()) candidates.push(joinPath(env.XDG_CONFIG_HOME.trim(), "gemini", "tmp"));
  if (env.APPDATA?.trim()) {
    candidates.push(joinPath(env.APPDATA.trim(), "gemini", "tmp"), joinPath(env.APPDATA.trim(), "gemini", "chats"));
  }
  if (env.LOCALAPPDATA?.trim()) {
    candidates.push(joinPath(env.LOCALAPPDATA.trim(), "gemini", "tmp"), joinPath(env.LOCALAPPDATA.trim(), "gemini", "chats"));
  }
  const native = [...new Set(candidates)].filter((p) => isExistingDir(p));
  if (isWslEnvironment(env)) {
    return [...new Set([
      ...native,
      ...wslExistingDirs(options, [".gemini", "tmp"]),
      ...wslExistingDirs(options, ["AppData", "Roaming", "gemini", "tmp"]),
      ...wslExistingDirs(options, ["AppData", "Roaming", "gemini", "chats"]),
    ])];
  }
  return native.length > 0 ? native : [joinPath(home, ".gemini", "tmp")];
}
export const discoverGeminiRoots = discoverGeminiDirs;

function isChatFile(path: string): boolean {
  const base = basename(path);
  if (/^session-.*\.(json|jsonl)$/i.test(base)) return true;
  return basename(dirname(path)) === "chats" && /\.(json|jsonl)$/i.test(base);
}

/** Map a Gemini token-usage object to shared tokens (fresh-input subtraction; see header). */
export function mapGeminiTokens(raw: Row | null | undefined): TokenUsage | undefined {
  if (!raw) return undefined;
  const inputTotal =
    firstNum(raw, ["input", "input_tokens", "promptTokenCount", "prompt_token_count"]) ||
    firstNum(raw, ["inputTokens"]);
  const cached = firstNum(raw, [
    "cached",
    "cacheRead",
    "cached_input_tokens",
    "cachedContentTokenCount",
    "cachedTokens",
  ]);
  const output = firstNum(raw, ["output", "output_tokens", "candidatesTokenCount", "outputTokens"]);
  const reasoning = firstNum(raw, [
    "thoughts",
    "thought",
    "thoughtsTokenCount",
    "thoughtTokenCount",
    "reasoning",
    "reasoning_tokens",
  ]);
  const cacheWrite = firstNum(raw, ["cacheWrite", "cache_write_input_tokens", "cacheCreationInputTokens"]);
  if (inputTotal === 0 && output === 0 && cached === 0 && reasoning === 0 && cacheWrite === 0) {
    return undefined;
  }
  const freshInput = Math.max(0, inputTotal - cached);
  return {
    input: freshInput,
    output,
    reasoning,
    cacheRead: cached,
    cacheWrite,
    total: freshInput + output + reasoning + cached + cacheWrite,
  };
}

interface GeminiBuilder {
  id: string;
  projectPath: string;
  startTime: string | null;
  lastUpdated: string | null;
  messages: SessionMessage[];
  toolCallById: Map<string, ToolCall>;
  primaryModel: string;
  generated: number;
}

function functionResponseText(block: Row): string {
  const response = block.functionResponse ?? block.function_response;
  const record = asRecord(response);
  const inner = record ? asRecord(record.response) : null;
  if (inner) {
    const output = str(inner.output) || str(inner.content) || str(inner.result) || str(inner.error);
    if (output) return output;
  }
  return truncate(safeStringify(response ?? block), 2000);
}

function resultToText(result: unknown): string {
  if (typeof result === "string") return result;
  if (Array.isArray(result)) {
    const parts: string[] = [];
    for (const item of result) {
      const record = asRecord(item);
      if (record && (record.functionResponse || record.function_response)) {
        parts.push(functionResponseText(record));
      } else if (record) {
        parts.push(safeStringify(record));
      } else if (typeof item === "string") {
        parts.push(item);
      }
    }
    return parts.join("\n");
  }
  return safeStringify(result ?? "");
}

function resultIsError(raw: Row, result: unknown): boolean {
  const status = str(raw.status).toLowerCase();
  if (status.includes("error") || status.includes("fail")) return true;
  const record = asRecord(result);
  return Boolean(record && str(record.error));
}

function mapGeminiMessage(
  builder: GeminiBuilder,
  rawMessage: unknown,
): SessionMessage | null {
  let message = asRecord(rawMessage);
  if (!message) return null;
  // Unwrap {type:"message", message:{...}} envelopes.
  if (!str(message.role) && message.message) {
    const inner = asRecord(message.message);
    if (inner) message = inner;
  }
  const roleRaw = str(message.role).toLowerCase();
  if (roleRaw !== "user" && roleRaw !== "model" && roleRaw !== "assistant") return null;
  const role: SessionMessage["role"] = roleRaw === "user" ? "user" : "assistant";
  const timestamp =
    isoFromTimestamp(message.timestamp) ?? isoFromTimestamp(message.time) ?? builder.lastUpdated;
  const id = str(message.id) || `gemini-msg-${(builder.generated += 1)}`;

  const texts: string[] = [];
  const thoughts: string[] = [];
  const toolCalls: ToolCall[] = [];
  const register = (call: ToolCall): void => {
    toolCalls.push(call);
    builder.toolCallById.set(call.id, call);
  };

  const content = message.content;
  if (typeof content === "string") {
    if (content) texts.push(content);
  } else if (Array.isArray(content)) {
    for (const item of content) {
      const block = asRecord(item);
      if (!block) continue;
      const blockType = str(block.type);
      const fnCall = asRecord(block.functionCall) ?? asRecord(block.function_call);
      if (fnCall) {
        const args = asRecord(fnCall.args) ?? asRecord(fnCall.arguments);
        register(
          makeToolCall({
            id: str(fnCall.id) || str(block.id),
            name: str(fnCall.name) || "tool",
            input: args ?? fnCall.args ?? fnCall.arguments,
            filePath: toolFilePath(args),
          }),
        );
        continue;
      }
      if (str(block.name) && (blockType === "functionCall" || blockType === "function_call" || block.args || block.arguments)) {
        const args = asRecord(block.args) ?? asRecord(block.arguments);
        register(
          makeToolCall({
            id: str(block.id),
            name: str(block.name),
            input: args ?? block.args ?? block.arguments,
            filePath: toolFilePath(args),
          }),
        );
        continue;
      }
      if (block.functionResponse || block.function_response) {
        const responseRecord = asRecord(block.functionResponse) ?? asRecord(block.function_response) ?? {};
        const callId = str(responseRecord.id) || str(block.id);
        const call = callId ? builder.toolCallById.get(callId) : undefined;
        if (call) {
          const outputText = functionResponseText(block);
          call.outputPreview = truncate(outputText, 2000);
          const inner = asRecord(asRecord(responseRecord.response)?.response) ?? asRecord(responseRecord.response);
          if (inner && str(inner.error)) call.status = "error";
        }
        continue;
      }
      const text = str(block.text) || str(block.content);
      if (!text) continue;
      if (block.thought === true || blockType === "thought" || blockType === "thinking") {
        thoughts.push(text);
      } else {
        texts.push(text);
      }
    }
  }

  // Message-level toolCalls (newer Gemini CLI chat records).
  if (Array.isArray(message.toolCalls)) {
    for (const item of message.toolCalls) {
      const record = asRecord(item);
      if (!record) continue;
      const args = asRecord(record.args) ?? asRecord(record.arguments) ?? asRecord(record.input);
      const call = makeToolCall({
        id: str(record.id) || str(record.call_id),
        name: str(record.name) || "tool",
        input: args ?? record.args ?? record.arguments ?? record.input,
        outputPreview: resultToText(record.result ?? record.output),
        status: resultIsError(record, record.result) ? "error" : "ok",
        filePath: toolFilePath(args),
      });
      if (!builder.toolCallById.has(call.id)) register(call);
    }
  }

  // Message-level thoughts summary (string or string[]), when no thought blocks.
  if (thoughts.length === 0) {
    const rawThoughts = message.thoughts ?? message.thought;
    if (typeof rawThoughts === "string" && rawThoughts) thoughts.push(rawThoughts);
    else if (Array.isArray(rawThoughts)) {
      for (const item of rawThoughts) {
        if (typeof item === "string" && item) thoughts.push(item);
        else {
          const record = asRecord(item);
          const text = record ? str(record.text) : "";
          if (text) thoughts.push(text);
        }
      }
    }
  }

  const text = cleanDisplayText(texts.join("\n"));
  const reasoning = thoughts.join("\n").trim() || undefined;
  if (!text && !reasoning && toolCalls.length === 0 && role === "assistant") return null;
  if (role === "user" && !text && toolCalls.length === 0) return null;

  const sessionMessage: SessionMessage = {
    id,
    role,
    timestamp: timestamp ?? builder.lastUpdated ?? new Date(0).toISOString(),
    text,
    toolCalls,
  };
  if (reasoning) sessionMessage.reasoning = reasoning;
  if (role === "assistant") {
    const model = str(message.model) || str(message.modelVersion);
    if (model) {
      sessionMessage.model = model;
      if (!builder.primaryModel) builder.primaryModel = model;
    }
    const tokens = mapGeminiTokens(asRecord(message.tokens) ?? asRecord(message.usage));
    if (tokens) {
      sessionMessage.tokens = tokens;
      sessionMessage.estimatedCostUsd = estimateCostUsd(
        model || builder.primaryModel || "unknown",
        tokens,
      );
    }
  }
  return sessionMessage;
}

function applyMeta(builder: GeminiBuilder, record: Row): void {
  if (!builder.id) builder.id = str(record.sessionId) || str(record.session_id) || str(record.id);
  if (!builder.projectPath) {
    builder.projectPath = toForwardSlashes(
      str(record.projectPath) || str(record.cwd) || str(record.project_path),
    );
  }
  builder.startTime ??= isoFromTimestamp(record.startTime) ?? isoFromTimestamp(record.createdAt);
  const updated = isoFromTimestamp(record.lastUpdated) ?? isoFromTimestamp(record.updatedAt);
  if (updated) builder.lastUpdated = updated;
}

function finishBuilder(builder: GeminiBuilder, filePath: string): AgentSession | null {
  if (builder.messages.length === 0) return null;
  applyContextSizes(builder.messages);
  const chatsDir = dirname(filePath);
  const fallbackProject =
    basename(chatsDir) === "chats" ? toForwardSlashes(dirname(chatsDir)) : toForwardSlashes(chatsDir);
  const fileBase = basename(filePath).replace(/\.(json|jsonl)$/i, "");
  return {
    id: builder.id || fileBase || "gemini-session",
    agent: "gemini-cli",
    title: titleFromFirstUser(builder.messages),
    projectPath: builder.projectPath || fallbackProject,
    startedAt: builder.startTime ?? builder.messages[0]?.timestamp ?? new Date(0).toISOString(),
    updatedAt:
      builder.lastUpdated ??
      builder.messages[builder.messages.length - 1]?.timestamp ??
      new Date(0).toISOString(),
    primaryModel: builder.primaryModel || "unknown",
    totalTokens: sumMessageTokens(builder.messages),
    estimatedCostUsd: builder.messages.reduce((sum, m) => sum + (m.estimatedCostUsd ?? 0), 0),
    filesTouched: deriveFilesTouched(builder.messages),
    messages: builder.messages,
  };
}

function parseGeminiFile(filePath: string): AgentSession | null {
  const builder: GeminiBuilder = {
    id: "",
    projectPath: "",
    startTime: null,
    lastUpdated: null,
    messages: [],
    toolCallById: new Map(),
    primaryModel: "",
    generated: 0,
  };
  const pushMessage = (raw: unknown): void => {
    try {
      const mapped = mapGeminiMessage(builder, raw);
      if (mapped) builder.messages.push(mapped);
    } catch {
      // Skip a single malformed message record.
    }
  };

  if (/\.jsonl$/i.test(filePath)) {
    for (const raw of readJsonLines(filePath)) {
      const record = asRecord(raw);
      if (!record) continue;
      const list = record.messages ?? record.history ?? record.chats;
      if (Array.isArray(list)) {
        applyMeta(builder, record);
        for (const item of list) pushMessage(item);
        continue;
      }
      if (str(record.role) || record.content !== undefined || record.message) {
        if (str(record.role)) pushMessage(record);
        else if (record.message) pushMessage(record.message);
        continue;
      }
      // Meta-only line (session header).
      applyMeta(builder, record);
    }
  } else {
    const root = readJsonFile(filePath);
    const rootRecord = asRecord(root);
    if (Array.isArray(root)) {
      for (const item of root) pushMessage(item);
    } else if (rootRecord) {
      applyMeta(builder, rootRecord);
      const list = rootRecord.messages ?? rootRecord.history ?? rootRecord.chats;
      if (Array.isArray(list)) {
        for (const item of list) pushMessage(item);
      } else if (str(rootRecord.role)) {
        pushMessage(rootRecord);
      }
    }
  }
  return finishBuilder(builder, filePath);
}

/** List Gemini CLI sessions from the discovered roots. Never throws. */
export function listGeminiSessions(options: GeminiListOptions = {}): AgentSession[] {
  try {
    const roots = discoverGeminiDirs(options);
    const files = collectFiles(roots, isChatFile);
    const byId = new Map<string, AgentSession>();
    for (const file of files) {
      try {
        const session = parseGeminiFile(file);
        if (session) {
          const existing = byId.get(session.id);
          if (!existing || session.messages.length > existing.messages.length || session.totalTokens.total > existing.totalTokens.total) {
            byId.set(session.id, session);
          }
        }
      } catch {
        // Skip a single unreadable/corrupt chat file.
      }
    }
    return [...byId.values()];
  } catch {
    return [];
  }
}
export const getGeminiSessions = listGeminiSessions;
export const loadGeminiSessions = listGeminiSessions;

// --- AgentAdapter conformance ---
import type { AgentAdapter, AdapterScanResult, DiscoveryContext } from "./types.ts";
import { usageFromSessions, cursorsForFiles, collectFiles as _collectG } from "./shared.ts";
import { canonicalPathKey as _ckG } from "../platform/paths.ts";
function ctxOptsG(ctx: DiscoveryContext): GeminiListOptions {
  const env = ctx.isWsl && !ctx.env.WSL_DISTRO_NAME?.trim()
    ? { ...ctx.env, WSL_DISTRO_NAME: "1" }
    : ctx.env;
  return { homeDir: ctx.homedir, env, usersRootDir: ctx.wslUsersRoot, platform: ctx.platform } as GeminiListOptions;
}
export const geminiAdapter: AgentAdapter = {
  id: "gemini-cli", name: "Gemini CLI", adapterKey: "gemini-sessions", capability: "full-replay-and-tokens",
  async detect(ctx) {
    const dirs = discoverGeminiDirs(ctxOptsG(ctx));
    const existing = dirs.filter((d) => isExistingDir(d) || isExistingFile(d));
    const install = probeAgentInstallation(ctx, "gemini-cli");
    if (existing.length === 0 && install.installed) {
      return { agentId: "gemini-cli", installed: true, status: "detected-no-usage", capability: "full-replay-and-tokens", detectedPaths: [], reason: "Gemini CLI installed; 0 local sessions found yet" };
    }
    const sessions = existing.length ? listGeminiSessions(ctxOptsG(ctx)) : [];
    const usage = usageFromSessions(sessions);
    return { agentId: "gemini-cli", installed: existing.length > 0, status: existing.length === 0 ? "not-installed" : usage.length ? "active" : "detected-no-usage", capability: "full-replay-and-tokens", detectedPaths: existing, ...(existing.length && !usage.length ? { reason: "Installed locally; 0 sessions with provider-reported tokens found" } : {}) };
  },
  async discoverSources(ctx) {
    return discoverGeminiDirs(ctxOptsG(ctx)).filter((d) => isExistingDir(d) || isExistingFile(d)).map((p) => ({ path: p, canonicalPath: _ckG(p), kind: "directory" as const, origin: (ctx.env.GEMINI_DATA_DIR || ctx.env.GEMINI_HOME ? "env-override" : ctx.isWsl ? "wsl-windows" : "linux") as never }));
  },
  async scan(ctx, previousCursors) {
    void previousCursors;
    const sessions = listGeminiSessions(ctxOptsG(ctx));
    const files = _collectG(discoverGeminiDirs(ctxOptsG(ctx)), () => true);
    return { usageRecords: usageFromSessions(sessions), sessions, cursors: cursorsForFiles(files), warnings: [] } satisfies AdapterScanResult;
  },
};
export function createGeminiAdapter(): AgentAdapter { return geminiAdapter; }
