import { join } from "node:path";
import type { AgentSession, SessionMessage, TokenUsage, ToolCall } from "@tokenlens/shared";
import { estimateCostUsd } from "../pricing.ts";
import {
  addTokens,
  applyContextSizes,
  asRecord,
  cleanDisplayText,
  collectFiles,
  deriveFilesTouched,
  emptyTokens,
  explicitRoots,
  isExistingDir,
  isExistingFile,
  isoFromTimestamp,
  isWslEnvironment,
  makeToolCall,
  num,
  readJsonLines,
  resolveHomeDir,
  str,
  titleFromFirstUser,
  toForwardSlashes,
  toolFilePath,
  truncate,
  wslExistingDirs,
  type FileAdapterDiscoveryOptions,
  type Row,
} from "./shared.ts";

/**
 * Codex CLI adapter (read-only).
 *
 * Discovery: explicit roots / `$CODEX_DATA_DIR` first, then
 * `${CODEX_HOME:-~/.codex}/sessions` and `…/archived_sessions`, then —
 * only under WSL when no native root exists — the Windows-side equivalents.
 * Scans `rollout-*.jsonl` files recursively.
 *
 * Token math (critical): if any `token_usage_record` events exist they are
 * the ONLY usage source and legacy `event_msg/token_count` events are
 * ignored entirely (they duplicate the same per-response numbers, so
 * summing both would double-count). Codex `input_tokens` already includes
 * cached tokens, so fresh input is `max(0, input_tokens - cached_input_tokens)`.
 * Codex `output_tokens` includes reasoning tokens, so the stored `output`
 * is the visible remainder (`output - reasoning`) — that keeps
 * `total === input_tokens + output_tokens` and stops pricing from
 * charging reasoning twice.
 */

export type CodexListOptions = FileAdapterDiscoveryOptions;

function expandEntry(entry: string): string[] {
  if (entry.endsWith(".jsonl") && isExistingFile(entry)) return [entry];
  return [entry, join(entry, "sessions"), join(entry, "archived_sessions")];
}

/** Existing Codex roots (sessions + archived_sessions) to scan. */
export function discoverCodexDirs(options: CodexListOptions = {}): string[] {
  const env = options.env ?? process.env;
  const explicit = explicitRoots(options);
  if (explicit.length > 0) {
    return [...new Set(explicit.flatMap(expandEntry))].filter(
      (p) => isExistingDir(p) || isExistingFile(p),
    );
  }
  const envDir = env.CODEX_DATA_DIR?.trim();
  if (envDir) {
    const fromEnv = expandEntry(envDir).filter((p) => isExistingDir(p) || isExistingFile(p));
    if (fromEnv.length > 0) return [...new Set(fromEnv)];
  }
  const codexHome = env.CODEX_HOME?.trim() || join(resolveHomeDir(options), ".codex");
  const native = [join(codexHome, "sessions"), join(codexHome, "archived_sessions")].filter(
    (p) => isExistingDir(p),
  );
  if (native.length > 0) return native;
  if (isWslEnvironment(env)) {
    return [
      ...wslExistingDirs(options, [".codex", "sessions"]),
      ...wslExistingDirs(options, [".codex", "archived_sessions"]),
    ];
  }
  return [join(codexHome, "sessions"), join(codexHome, "archived_sessions")];
}
export const discoverCodexRoots = discoverCodexDirs;

/** Map a raw Codex usage object to shared tokens (fresh-input subtraction; see header). */
export function mapCodexUsage(usageValue: unknown): TokenUsage | undefined {
  const usage = asRecord(usageValue);
  if (!usage) return undefined;
  const inputTokens = num(usage.input_tokens);
  const cached = num(usage.cached_input_tokens);
  const reasoning = num(usage.reasoning_output_tokens);
  const outputTokens = num(usage.output_tokens);
  const visibleOutput = Math.max(0, outputTokens - reasoning);
  const freshInput = Math.max(0, inputTokens - cached);
  const cacheWrite = num(usage.cache_write_input_tokens);
  return {
    input: freshInput,
    output: visibleOutput,
    reasoning,
    cacheRead: cached,
    cacheWrite,
    total: freshInput + cached + cacheWrite + visibleOutput + reasoning,
  };
}

function contentTexts(content: unknown): string[] {
  if (typeof content === "string") return content ? [content] : [];
  if (!Array.isArray(content)) return [];
  const texts: string[] = [];
  for (const item of content) {
    const record = asRecord(item);
    const text = record ? str(record.text) : "";
    if (text) texts.push(text);
  }
  return texts;
}

function functionCallFilePath(name: string, rawArguments: unknown): string | undefined {
  const parsed = asRecord(rawArguments);
  const fromObject = toolFilePath(parsed);
  if (fromObject) return fromObject;
  const text = typeof rawArguments === "string" ? rawArguments : "";
  const patchMatch = /\*\*\*\s+(?:Add|Update|Delete)\s+File:\s*(.+)/.exec(text);
  if (patchMatch?.[1]) return toForwardSlashes(patchMatch[1].trim());
  if (/apply_patch|patch/.test(name)) {
    const headerMatch = /^\+\+\+\s+(?:[ab]\/)?(.+)$/m.exec(text);
    if (headerMatch?.[1]) return toForwardSlashes(headerMatch[1].trim());
  }
  return undefined;
}

function outputStatus(output: string): ToolCall["status"] {
  return /exit code:\s*[1-9]/i.test(output) || /^\s*error\b/i.test(output) ? "error" : "ok";
}

interface CodexDraft {
  message: SessionMessage;
  tokens: TokenUsage;
}

function parseCodexFile(filePath: string): AgentSession | null {
  const entries = readJsonLines(filePath);
  if (entries.length === 0) return null;

  const hasRecords = entries.some((raw) => {
    const entry = asRecord(raw);
    return entry !== null && str(entry.type) === "token_usage_record";
  });

  let sessionId = "";
  let cwd = "";
  let currentModel = "";
  let primaryModel = "";
  let firstTimestamp: string | null = null;
  let lastTimestamp: string | null = null;
  const messages: SessionMessage[] = [];
  const toolCallById = new Map<string, ToolCall>();
  let draft: CodexDraft | null = null;
  let generated = 0;

  const noteModel = (model: string): void => {
    if (!model) return;
    if (!primaryModel) primaryModel = model;
    currentModel = model;
  };

  const ensureDraft = (timestamp: string | null, idHint = ""): CodexDraft => {
    if (!draft) {
      const message: SessionMessage = {
        id: idHint || `codex-msg-${(generated += 1)}`,
        role: "assistant",
        timestamp: timestamp ?? lastTimestamp ?? firstTimestamp ?? new Date(0).toISOString(),
        text: "",
        toolCalls: [],
      };
      if (currentModel) message.model = currentModel;
      draft = { message, tokens: emptyTokens() };
    }
    return draft;
  };

  const flushDraft = (): void => {
    if (!draft) return;
    const { message, tokens } = draft;
    draft = null;
    const hasContent =
      message.text.trim().length > 0 ||
      (message.reasoning?.trim().length ?? 0) > 0 ||
      message.toolCalls.length > 0 ||
      tokens.total > 0;
    if (!hasContent) return;
    if (!message.model && currentModel) message.model = currentModel;
    if (tokens.total > 0) {
      message.tokens = { ...tokens };
      message.estimatedCostUsd = estimateCostUsd(
        message.model || primaryModel || "unknown",
        tokens,
      );
    }
    messages.push(message);
  };

  const addUsage = (usageValue: unknown, model: string, timestamp: string | null): void => {
    const mapped = mapCodexUsage(usageValue);
    if (!mapped) return;
    noteModel(model);
    const target = ensureDraft(timestamp);
    addTokens(target.tokens, mapped);
    if (!target.message.model && model) target.message.model = model;
  };

  for (const raw of entries) {
    const entry = asRecord(raw);
    if (!entry) continue;
    const timestamp = isoFromTimestamp(entry.timestamp);
    if (timestamp) {
      firstTimestamp ??= timestamp;
      lastTimestamp = timestamp;
    }
    const type = str(entry.type);
    const payload = asRecord(entry.payload) ?? {};

    if (type === "session_meta") {
      if (!sessionId) sessionId = str(payload.session_id) || str(payload.id);
      if (!cwd) cwd = toForwardSlashes(str(payload.cwd));
      continue;
    }
    if (type === "turn_context") {
      if (!cwd) cwd = toForwardSlashes(str(payload.cwd));
      noteModel(str(payload.model));
      continue;
    }
    if (type === "token_usage_record") {
      if (hasRecords) addUsage(payload.usage, str(payload.model), timestamp);
      continue;
    }

    if (type === "event_msg") {
      const eventType = str(payload.type);
      if (eventType === "token_count") {
        if (!hasRecords) {
          const info = asRecord(payload.info) ?? {};
          addUsage(info.last_token_usage, currentModel, timestamp);
        }
        continue;
      }
      if (eventType === "user_message") {
        const text = cleanDisplayText(str(payload.message));
        flushDraft();
        if (text) {
          messages.push({
            id: str(payload.id) || `codex-msg-${(generated += 1)}`,
            role: "user",
            timestamp: timestamp ?? firstTimestamp ?? new Date(0).toISOString(),
            text,
            toolCalls: [],
          });
        }
        continue;
      }
      if (eventType === "agent_message" || eventType === "assistant_message") {
        const text = str(payload.message);
        if (text) {
          const target = ensureDraft(timestamp);
          target.message.text = [target.message.text, text].filter(Boolean).join("\n");
        }
        continue;
      }
      continue;
    }

    if (type !== "response_item") continue;
    const payloadType = str(payload.type);

    if (payloadType === "message") {
      const role = str(payload.role);
      if (role === "user") {
        const text = cleanDisplayText(contentTexts(payload.content).join("\n"));
        flushDraft();
        if (text && !text.startsWith("<environment_context>")) {
          messages.push({
            id: str(payload.id) || `codex-msg-${(generated += 1)}`,
            role: "user",
            timestamp: timestamp ?? firstTimestamp ?? new Date(0).toISOString(),
            text,
            toolCalls: [],
          });
        }
      } else if (role === "assistant") {
        const text = contentTexts(payload.content).join("\n").trim();
        if (text) {
          const target = ensureDraft(timestamp, str(payload.id));
          target.message.text = [target.message.text, text].filter(Boolean).join("\n");
        }
      }
      continue;
    }

    if (payloadType === "reasoning") {
      const summaryTexts = Array.isArray(payload.summary)
        ? payload.summary.flatMap((item) => {
            const record = asRecord(item);
            const text = record ? str(record.text) : "";
            return text ? [text] : [];
          })
        : [];
      const reasoningText = summaryTexts.join("\n").trim();
      if (reasoningText) {
        const target = ensureDraft(timestamp);
        target.message.reasoning = [target.message.reasoning ?? "", reasoningText]
          .filter(Boolean)
          .join("\n");
      }
      continue;
    }

    if (payloadType === "function_call" || payloadType === "custom_tool_call") {
      const target = ensureDraft(timestamp);
      const name = str(payload.name) || "tool";
      const rawArguments = payload.arguments ?? payload.input ?? "";
      const parsedArgs = asRecord(rawArguments);
      const call = makeToolCall({
        id: str(payload.call_id) || str(payload.id),
        name,
        input: parsedArgs ?? rawArguments,
        filePath: functionCallFilePath(name, parsedArgs ?? rawArguments),
      });
      target.message.toolCalls.push(call);
      if (call.id) toolCallById.set(call.id, call);
      continue;
    }

    if (
      payloadType === "function_call_output" ||
      payloadType === "custom_tool_call_output"
    ) {
      const callId = str(payload.call_id) || str(payload.id);
      const call = callId ? toolCallById.get(callId) : undefined;
      if (call) {
        const output = typeof payload.output === "string" ? payload.output : truncate(JSON.stringify(payload.output ?? ""), 2000);
        call.outputPreview = truncate(output, 2000);
        call.status = outputStatus(output);
      }
      continue;
    }
  }

  flushDraft();
  if (messages.length === 0) return null;
  applyContextSizes(messages);

  const fileBase = filePath.split(/[\\/]/).pop() ?? "";
  const uuidInName = /([0-9a-f]{8}-[0-9a-f-]{27,})/i.exec(fileBase)?.[1];
  const totalTokens = messages.reduce((acc, m) => addTokens(acc, m.tokens), emptyTokens());

  return {
    id: sessionId || uuidInName || fileBase.replace(/\.jsonl$/i, "") || "codex-session",
    agent: "codex",
    title: titleFromFirstUser(messages),
    projectPath: cwd || toForwardSlashes(join(filePath, "..")),
    startedAt: firstTimestamp ?? messages[0]?.timestamp ?? new Date(0).toISOString(),
    updatedAt: lastTimestamp ?? messages[messages.length - 1]?.timestamp ?? new Date(0).toISOString(),
    primaryModel: primaryModel || messages.find((m) => m.model)?.model || "unknown",
    totalTokens,
    estimatedCostUsd: messages.reduce((sum, m) => sum + (m.estimatedCostUsd ?? 0), 0),
    filesTouched: deriveFilesTouched(messages),
    messages,
  };
}

/** List Codex CLI sessions from the discovered roots. Never throws. */
export function listCodexSessions(options: CodexListOptions = {}): AgentSession[] {
  try {
    const roots = discoverCodexDirs(options);
    const files = collectFiles(roots, (path) => path.endsWith(".jsonl"));
    const sessions: AgentSession[] = [];
    for (const file of files) {
      try {
        const session = parseCodexFile(file);
        if (session) sessions.push(session);
      } catch {
        // Skip a single unreadable/corrupt rollout.
      }
    }
    return sessions;
  } catch {
    return [];
  }
}
export const getCodexSessions = listCodexSessions;
export const loadCodexSessions = listCodexSessions;
