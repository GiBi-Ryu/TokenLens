import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AgentId, AgentSession, NormalizedUsage, SessionMessage, SourceLocation, TokenUsage } from "@tokenlens/shared";
import { getAgentName } from "@tokenlens/shared";
import { estimateCostUsd, inferProvider } from "../pricing.ts";
import { platformJoin, canonicalPathKey, listWslUsers, type DiscoveryContext } from "../platform/paths.ts";
import { probeAgentInstallation } from "../platform/binary.ts";
import { cursorForFile } from "../scanner/watcher.ts";
import { stableRecordId } from "../scanner/dedup.ts";
import {
  asRecord, collectFiles, cursorsForFiles, deriveFilesTouched, emptyTokens, addTokens,
  isExistingDir, isExistingFile, isoFromTimestamp, num, readJsonFile, readJsonLines,
  str, sumMessageTokens, titleFromFirstUser, toForwardSlashes, toolFilePath, truncate, isSensitiveSqliteTable,
  applyContextSizes, makeToolCall, type Row, usageFromSessions, openReadOnlySqlite, sqliteTables, sqliteColumns,
} from "./shared.ts";
import type { AgentAdapter, AdapterScanResult, DetectionResult, ScanCursor } from "./types.ts";

export function tokensFromUsageRecord(u: Row): TokenUsage | undefined {
  if (!u) return undefined;
  const get = (...keys: string[]) => {
    for (const k of keys) { const v = u[k]; if (typeof v === "number" && Number.isFinite(v)) return Math.max(0, Math.floor(v)); const nested = asRecord(v); if (nested) { /* handled by caller */ } }
    return 0;
  };
  // common spellings
  let input = get("input", "inputTokens", "input_tokens", "inputOther", "input_other", "prompt_tokens", "promptTokens", "promptTokenCount", "tokensIn", "in");
  let output = get("output", "outputTokens", "output_tokens", "completion_tokens", "completionTokens", "completionTokenCount", "tokensOut", "out");
  let cacheRead = get("cacheRead", "cacheReadTokens", "cache_read_input_tokens", "cache_read_tokens", "cache_read", "inputCacheRead", "input_cache_read", "cached_input_tokens", "cachedContentTokenCount", "cached_tokens", "cached");
  let cacheWrite = get("cacheWrite", "cacheWriteTokens", "cache_creation_input_tokens", "cache_write_tokens", "cache_creation", "cacheWrites", "cacheWriteTokens", "inputCacheCreation", "input_cache_creation");
  let reasoning = get("reasoning", "reasoningTokens", "reasoning_tokens", "reasoning_output_tokens", "thoughts", "thought", "thinkingTokens");
  // nested cache object {read,write}
  const cache = asRecord(u.cache);
  if (cache) { cacheRead = cacheRead || num(cache.read); cacheWrite = cacheWrite || num(cache.write); }
  // cached subtraction: when input includes cached (Codex/Gemini style) caller may set flag; here if cached field present and input>cacheRead and 'cached_input_tokens'/'cached' key was the source, subtract.
  if (u.cached_input_tokens !== undefined || u.cached !== undefined) {
    // only subtract if raw input plausibly includes it: we already have cacheRead=cached; fresh = max(0,input-cacheRead) when provider style indicates inclusion.
    // Anthropic disjoint uses separate keys and won't hit this branch.
    input = Math.max(0, input - cacheRead);
  }
  // Codex-style output includes reasoning
  if (u.reasoning_output_tokens !== undefined && output >= reasoning) output = Math.max(0, output - reasoning);
  const total = get("total", "totalTokens", "total_tokens", "totalTokenCount");
  const computed = input + output + cacheRead + cacheWrite + reasoning;
  if (computed === 0 && total === 0) return undefined;
  return { input, output, reasoning, cacheRead, cacheWrite, total: computed || total };
}

/**
 * Find the first non-zero provider-reported token object in a record or its
 * nested `usage` / `tokens` / `metrics` / `data` / `metadata` fields. Mirrors
 * are intentionally not summed: the first complete token object wins.
 */
export function tokensFromNestedRecord(value: unknown, depth = 0): TokenUsage | undefined {
  if (depth > 5 || value === null || value === undefined) return undefined;
  const rec = asRecord(value);
  if (!rec) return undefined;
  const direct = tokensFromUsageRecord(rec);
  if (direct && direct.total > 0) return direct;
  for (const key of [
    "usage", "tokens", "tokenUsage", "token_usage", "tokenCounts", "token_counts",
    "total", "totalTokens", "total_tokens", "cache",
    "metrics", "tokenMetrics", "usageStatus", "usage_status", "data", "payload", "metadata", "metadata_json",
    "metadataJson", "extra", "state", "result", "response", "stats",
  ]) {
    const nested = rec[key];
    if (nested === undefined || nested === null) continue;
    const found = tokensFromNestedRecord(nested, depth + 1);
    if (found && found.total > 0) return found;
  }
  return undefined;
}

export function usageRecordToNormalized(args: {
  agentId: AgentId; agentName?: string | undefined; sessionId: string; messageId?: string | undefined; requestId?: string | undefined;
  model?: string | undefined; provider?: string | undefined; timestamp: string; tokens: TokenUsage; sourcePath: string;
  cost?: number | undefined; granularity?: NormalizedUsage["granularity"]; sequenceKey?: string | undefined;
}): NormalizedUsage {
  const model = args.model;
  const provider = args.provider ?? inferProvider(model);
  const cost = args.cost ?? estimateCostUsd(model ?? "unknown", args.tokens);
  const freeModel = model ? /(-free|:free)$/i.test(model.trim()) : false;
  return {
    id: stableRecordId({ agentId: args.agentId, sessionId: args.sessionId, requestId: args.requestId, messageId: args.messageId, sequenceKey: args.sequenceKey }),
    agentId: args.agentId, agentName: args.agentName ?? getAgentName(args.agentId), sessionId: args.sessionId,
    ...(args.messageId ? { messageId: args.messageId } : {}),
    ...(args.requestId ? { requestId: args.requestId } : {}),
    ...(provider ? { provider } : {}), ...(model ? { model } : {}),
    timestamp: args.timestamp,
    inputTokens: args.tokens.input, outputTokens: args.tokens.output,
    cacheReadTokens: args.tokens.cacheRead, cacheWriteTokens: args.tokens.cacheWrite,
    reasoningTokens: args.tokens.reasoning, totalTokens: args.tokens.total,
    cost: freeModel ? 0 : cost, costAccounting: "locally-estimated",
    accounting: "provider-reported", granularity: args.granularity ?? "message",
    sourcePath: args.sourcePath,
  };
}

export function textFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) {
    const rec = asRecord(content);
    return rec ? (str(rec.text) || str(rec.content)) : "";
  }
  const texts: string[] = [];
  for (const item of content) {
    const rec = asRecord(item);
    if (!rec) continue;
    const t = str(rec.text) || (typeof rec.content === "string" ? rec.content : "");
    if (t && str(rec.type) !== "thinking") texts.push(t);
  }
  return texts.join("\n");
}

export function extractToolCalls(content: unknown): SessionMessage["toolCalls"] {
  if (!Array.isArray(content)) return [];
  const calls: SessionMessage["toolCalls"] = [];
  for (const item of content) {
    const rec = asRecord(item);
    if (!rec) continue;
    const type = str(rec.type);
    if (type === "tool_use" || type === "tool-call" || type === "toolCall" || rec.tool_use_id) {
      const input = asRecord(rec.input) ?? asRecord(rec.args) ?? asRecord(rec.arguments);
      calls.push(makeToolCall({ id: str(rec.id) || str(rec.call_id) || str(rec.tool_use_id), name: str(rec.name) || str(asRecord(rec.function)?.name) || "tool", input, filePath: toolFilePath(input) }));
    } else if (type === "function_call") {
      const input = asRecord(rec.arguments) ?? asRecord(rec.input);
      calls.push(makeToolCall({ id: str(rec.call_id) || str(rec.id), name: str(rec.name) || "tool", input: input ?? rec.arguments, filePath: toolFilePath(input) }));
    }
  }
  return calls;
}

export interface GenericJsonlConfig {
  agentId: AgentId;
  adapterKey: string;
  capability?: DetectionResult["capability"];
  roots: (ctx: DiscoveryContext) => string[];
  /** Extra existing paths that prove the agent/extension is installed even with 0 sessions. */
  extraInstallPaths?: (ctx: DiscoveryContext) => string[];
  sessionIdFromFile?: (file: string, rows: unknown[]) => string;
  /** Optional filter: only files whose rows match (for kimi-code vs cli split). */
  fileFilter?: (file: string, rows: unknown[]) => boolean;
}

function meaningfulDataRecord(value: Row | null): Row | null {
  if (!value) return null;
  const keys = [
    "role", "type", "content", "text", "body", "message", "messages", "parts",
    "usage", "tokens", "tokenUsage", "token_usage", "input", "input_tokens",
    "inputTokens", "inputOther", "output", "output_tokens", "outputTokens",
    "model", "modelID", "modelId", "provider", "providerID", "timestamp", "time",
    "createdAt", "created_at", "title", "cwd", "sessionId", "session_id",
  ];
  return keys.some((k) => value[k] !== undefined) ? value : null;
}

function mergeWrappedRow(row: Row, src: Row): Row {
  const inner = asRecord(row.data) ?? asRecord(row.payload) ?? asRecord(row.event);
  if (!inner) return src;
  const meaningful = meaningfulDataRecord(inner);
  if (!meaningful) return src;
  return { ...meaningful, ...src };
}

/** Parse a JSONL/JSON file generically: any row carrying usage becomes a message+usage record. */
export function parseGenericFile(agentId: AgentId, filePath: string): { session: AgentSession | null; usage: NormalizedUsage[] } {
  const isJsonl = /\.jsonl$/i.test(filePath);
  let rows: unknown[] = [];
  if (isJsonl) rows = readJsonLines(filePath);
  else {
    const root = readJsonFile(filePath);
    if (Array.isArray(root)) rows = root;
    else {
      const rec = asRecord(root);
      if (!rec) return { session: null, usage: [] };
      const nested = asRecord(rec.state) ?? asRecord(rec.data) ?? asRecord(rec.session);
      const messageList = Array.isArray(rec.messages)
        ? rec.messages
        : Array.isArray(rec.history)
          ? rec.history
          : nested && Array.isArray(nested.messages)
            ? nested.messages
            : nested && Array.isArray(nested.history)
              ? nested.history
              : null;
      rows = messageList ?? [rec];
      const metaSource = nested ?? rec;
      // session-level meta carried on root
      rows = rows.map((r) => {
        const row = asRecord(r) ?? {};
        return {
          ...row,
          __sessionId: str(metaSource.session_id ?? metaSource.sessionId ?? (metaSource as Row).id ?? rec.session_id ?? rec.sessionId ?? (rec as Row).id),
          __sessionTitle: str(metaSource.title ?? rec.title),
          __cwd: str(metaSource.cwd ?? metaSource.projectPath ?? metaSource.project ?? rec.cwd ?? rec.projectPath ?? rec.project),
        };
      });
    }
  }
  const messages: SessionMessage[] = [];
  const usage: NormalizedUsage[] = [];
  let sessionId = "";
  let title = "";
  let projectPath = "";
  let primaryModel = "";
  let firstTs: string | null = null;
  let lastTs: string | null = null;
  let seq = 0;
  const pushUsage = (tokens: TokenUsage, opts: { messageId?: string | undefined; requestId?: string | undefined; model?: string | undefined; provider?: string | undefined; timestamp: string; cost?: number | undefined; seqKey?: string | undefined }) => {
    const u = usageRecordToNormalized({ agentId, sessionId: sessionId || filePath, messageId: opts.messageId, requestId: opts.requestId, model: opts.model, provider: opts.provider, timestamp: opts.timestamp, tokens, sourcePath: filePath, cost: opts.cost, sequenceKey: opts.seqKey ?? `seq-${seq}` });
    usage.push(u);
  };
  for (const raw of rows) {
    const row = asRecord(raw);
    if (!row) continue;
    seq += 1;
    const metaSession = str(row.__sessionId) || str(row.sessionId) || str(row.session_id) || str(row.sessionID);
    if (!sessionId && metaSession) sessionId = metaSession;
    // Pi-style session header line: {type:"session", id, cwd, timestamp}
    if (!sessionId && str(row.type) === "session" && str(row.id)) sessionId = str(row.id);
    // Nested message envelope (Pi: {type:"message", message:{role,content,usage}}): unwrap for usage/content fields.
    const src: Row = mergeWrappedRow(row, asRecord(row.message) ?? row);
    if (!title) title = str(row.__sessionTitle);
    if (!projectPath) projectPath = str(row.__cwd) || str(row.cwd) || str(src.cwd) || str(src.projectPath) || str(src.project_path);
    const ts: string = isoFromTimestamp(src.timestamp ?? src.time ?? src.createdAt ?? src.created_at ?? row.timestamp ?? row.time ?? row.createdAt ?? row.created_at) ?? firstTs ?? new Date(0).toISOString();
    if (ts) { firstTs ??= ts; lastTs = ts; }
    const usageRec = asRecord(src.usage) ?? asRecord(src.tokenUsage) ?? asRecord(src.token_usage) ?? asRecord(src.tokens)
      ?? asRecord(row.usage) ?? asRecord(row.tokenUsage) ?? asRecord(row.token_usage) ?? asRecord(row.tokens) ?? src;
    const tokens = tokensFromNestedRecord(usageRec) ?? tokensFromNestedRecord(src) ?? tokensFromNestedRecord(row);
    const model = str(src.model) || str(asRecord(src.model)?.id) || str(src.modelID) || str(src.modelId) || str(row.model) || str(asRecord(row.model)?.id) || str(row.modelID) || str(row.modelId) || str(usageRec?.model as string);
    if (model && !primaryModel) primaryModel = model;
    const provider = str(src.provider) || str(src.providerID) || str(row.provider) || str(row.providerID) || str(usageRec?.provider as string) || inferProvider(model);
    const explicitRole = str(src.role) || (typeof src.role === "string" ? src.role : "") || str(row.role);
    const rowType = str(row.type);
    const roleRaw = explicitRole || (rowType === "user" || rowType === "assistant" || rowType === "model" ? rowType : "");
    const isAssistant = roleRaw === "assistant" || roleRaw === "model" || (!roleRaw && (tokens !== undefined || str(src.content) || Array.isArray(src.content) || Array.isArray(row.content)));
    const text = textFromContent(src.content ?? src.text ?? src.body ?? row.content ?? row.text ?? row.body ?? (typeof row.message === "string" ? row.message : undefined));
    const toolCalls = extractToolCalls(src.content);
    const thinking = typeof src.thinking === "string" ? src.thinking : typeof row.thinking === "string" ? row.thinking : "";
    const messageId = str(src.id) || str(row.id) || str(src.message_id) || str(row.message_id) || str(src.messageId) || `msg-${seq}`;
    // Only emit message when there's visible content/tool/tokens
    if (text || toolCalls.length || tokens || thinking) {
      const msg: SessionMessage = {
        id: messageId,
        role: isAssistant ? "assistant" : "user",
        timestamp: ts, text, toolCalls,
        ...(model ? { model } : {}), ...(provider ? { provider } : {}),
        ...(thinking ? { reasoning: thinking } : {}),
        ...(tokens ? { tokens, estimatedCostUsd: estimateCostUsd(model || "unknown", tokens), accounting: "provider-reported" } : {}),
      };
      messages.push(msg);
    }
    if (tokens && tokens.total > 0) {
      pushUsage(tokens, { messageId, requestId: str(row.request_id) || str(row.requestId) || str(src.request_id) || str(src.requestId) || undefined, model, provider, timestamp: ts, cost: typeof row.cost === "number" ? row.cost : typeof row.cost_usd === "number" ? row.cost_usd : typeof (usageRec as Row).cost === "number" ? (usageRec as Row).cost as number : undefined, seqKey: `seq-${seq}` });
    }
  }
  if (!sessionId) sessionId = filePath.split(/[\\/]/).pop()?.replace(/\.(jsonl?|json)$/i, "") || `${agentId}-session`;
  // Fix usage sessionId if discovered late: re-id
  for (const u of usage) {
    if (u.sessionId !== sessionId) {
      u.sessionId = sessionId;
      u.id = stableRecordId({ agentId, sessionId, requestId: u.requestId, messageId: u.messageId, sequenceKey: `seq-${usage.indexOf(u) + 1}` });
    }
  }
  if (messages.length === 0 && usage.length === 0) return { session: null, usage: [] };
  applyContextSizes(messages);
  const session: AgentSession = {
    id: sessionId, agent: agentId,
    title: title || titleFromFirstUser(messages),
    projectPath: toForwardSlashes(projectPath || filePath.replace(/[/\\][^/\\]+$/, "")),
    startedAt: firstTs ?? messages[0]?.timestamp ?? new Date(0).toISOString(),
    updatedAt: lastTs ?? messages[messages.length - 1]?.timestamp ?? new Date(0).toISOString(),
    primaryModel: primaryModel || "unknown",
    ...(inferProvider(primaryModel) ? { provider: inferProvider(primaryModel) } : {}),
    accounting: "provider-reported",
    totalTokens: sumMessageTokens(messages),
    estimatedCostUsd: messages.reduce((s, m) => s + (m.estimatedCostUsd ?? 0), 0),
    filesTouched: deriveFilesTouched(messages),
    messages,
  };
  // If messages carry no tokens but root-level usage exists at session granularity, usage[] already covers it.
  if (session.totalTokens.total === 0 && usage.length) {
    const agg = usage.reduce((a, u) => ({ input: a.input + u.inputTokens, output: a.output + u.outputTokens, reasoning: a.reasoning + u.reasoningTokens, cacheRead: a.cacheRead + u.cacheReadTokens, cacheWrite: a.cacheWrite + u.cacheWriteTokens, total: a.total + u.totalTokens }), emptyTokens());
    session.totalTokens = agg;
  }
  return { session, usage };
}

export function makeGenericJsonlAdapter(cfg: GenericJsonlConfig): AgentAdapter {
  const capability = cfg.capability ?? "full-replay-and-tokens";
  return {
    id: cfg.agentId, name: getAgentName(cfg.agentId), adapterKey: cfg.adapterKey, capability,
    async detect(ctx) {
      const roots = cfg.roots(ctx).filter((r) => isExistingDir(r) || isExistingFile(r));
      const installPaths = [...new Set((cfg.extraInstallPaths?.(ctx) ?? []).filter((r) => isExistingDir(r) || isExistingFile(r)))];
      const install = probeAgentInstallation(ctx, cfg.agentId);
      if (!roots.length && !installPaths.length) {
        if (install.installed) {
          return {
            agentId: cfg.agentId, installed: true, status: "detected-no-usage", capability, detectedPaths: [],
            reason: "Installed locally; 0 sessions found yet",
          };
        }
        return { agentId: cfg.agentId, installed: false, status: "not-installed", capability, detectedPaths: [] };
      }
      if (!roots.length) {
        return {
          agentId: cfg.agentId, installed: true, status: "detected-no-usage", capability,
          detectedPaths: installPaths,
          reason: "Installed locally; 0 sessions found yet",
        };
      }
      const files = collectFiles(roots, (p) => /\.(jsonl|json)$/i.test(p));
      let usageCount = 0;
      for (const f of files.slice(0, 200)) {
        try {
          const rows = /\.jsonl$/i.test(f) ? readJsonLines(f) : (() => { const root = readJsonFile(f); return Array.isArray(root) ? root : [root]; })();
          if (cfg.fileFilter && !cfg.fileFilter(f, rows)) continue;
          const parsed = parseGenericFile(cfg.agentId, f);
          usageCount += parsed.usage.length;
          if (usageCount > 0) break;
        } catch { /* ignore */ }
      }
      return {
        agentId: cfg.agentId, installed: true,
        status: usageCount > 0 ? "active" : "detected-no-usage",
        capability, detectedPaths: [...new Set([...roots, ...installPaths])],
        ...(usageCount === 0 ? {
          reason: files.length > 0
            ? "Installed locally; no provider-reported token records in local session files"
            : "Installed locally; 0 session files found yet",
        } : {}),
      };
    },
    async discoverSources(ctx) {
      return cfg.roots(ctx).filter((r) => isExistingDir(r) || isExistingFile(r)).map((p) => ({
        path: p, canonicalPath: canonicalPathKey(p),
        kind: isExistingFile(p) ? (/\.jsonl$/i.test(p) ? "jsonl" as const : "json" as const) : "directory" as const,
        origin: pathOrigin(ctx, p),
      }));
    },
    async scan(ctx, _previous) {
      const roots = cfg.roots(ctx).filter((r) => isExistingDir(r) || isExistingFile(r));
      const files = collectFiles(roots, (p) => /\.(jsonl|json)$/i.test(p));
      const sessionsById = new Map<string, AgentSession>();
      const usageById = new Map<string, NormalizedUsage>();
      const warnings: string[] = [];
      for (const f of files) {
        try {
          if (cfg.fileFilter) {
            const rows = /\.jsonl$/i.test(f) ? readJsonLines(f) : (() => { const root = readJsonFile(f); return Array.isArray(root) ? root : [root]; })();
            if (!cfg.fileFilter(f, rows)) continue;
          }
          const parsed = parseGenericFile(cfg.agentId, f);
          // sourcePath already set per-file in parse; ensure usage rows point at file
          for (const u of parsed.usage) u.sourcePath = f;
          for (const u of parsed.usage) if (!usageById.has(u.id)) usageById.set(u.id, u);
          if (parsed.session) {
            const existing = sessionsById.get(parsed.session.id);
            if (!existing || parsed.session.messages.length > existing.messages.length || parsed.session.totalTokens.total > existing.totalTokens.total) {
              sessionsById.set(parsed.session.id, parsed.session);
            }
          }
        } catch (e) { warnings.push(`${f}: ${e instanceof Error ? e.message : String(e)}`); }
      }
      return { usageRecords: [...usageById.values()], sessions: [...sessionsById.values()], cursors: cursorsForFiles(files), warnings };
    },
  };
}

export interface GenericSqliteConfig {
  agentId: AgentId;
  adapterKey: string;
  capability?: DetectionResult["capability"];
  dbPaths: (ctx: DiscoveryContext) => string[];
  /** Tables hint: preferred session/message table names; auto-detected otherwise. */
  sessionTables?: string[];
  messageTables?: string[];
}

export interface ParseSqliteDbOptions {
  /**
   * Keep rows from the session table even when no message rows and no token
   * columns exist. Used by adapters (Devin CLI) that must report sessions
   * honestly with 0 tokens instead of silently dropping them.
   */
  includeEmptySessions?: boolean;
}

/** Defensive SQLite session parser: introspects tables/columns dynamically. */
export function parseSqliteDb(agentId: AgentId, dbPath: string, options: ParseSqliteDbOptions = {}): { session: AgentSession | null; sessions: AgentSession[]; usage: NormalizedUsage[] } {
  const out: { session: AgentSession | null; sessions: AgentSession[]; usage: NormalizedUsage[] } = { session: null, sessions: [], usage: [] };
  let db: DatabaseSync;
  try { db = openReadOnlySqlite(dbPath); } catch { return out; }
  try {
    const tables = sqliteTables(db);
    const has = (n: string) => tables.includes(n);
    // Find session/message tables without ever selecting credential/OAuth tables.
    const safeTables = tables.filter((t) => !isSensitiveSqliteTable(t));
    const sessionTable = ["sessions", "session", "threads", "conversations", "conversation", "chats"]
      .find((name) => has(name) && !isSensitiveSqliteTable(name))
      ?? safeTables.find((t) => /session|thread|conversation|chat/i.test(t) && !/message|part|event/i.test(t));
    const preferredMessageTables = agentId === "devin-cli"
      ? ["message_nodes", "messages", "message", "conversation_messages", "thread_messages", "events"]
      : ["messages", "message", "conversation_messages", "message_nodes", "thread_messages", "events"];
    const messageTable = preferredMessageTables
      .find((name) => has(name) && name !== sessionTable && !isSensitiveSqliteTable(name))
      ?? safeTables.find((t) => /message|event/i.test(t) && t !== sessionTable);
    if (!sessionTable && !messageTable) return out;
    const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;
    const selectAll = (t: string): Row[] => {
      try { return db.prepare(`SELECT * FROM ${quote(t)}`).all() as unknown as Row[]; } catch { return []; }
    };
    const sessionRows: Row[] = sessionTable ? selectAll(sessionTable) : [];
    const messageRows: Row[] = messageTable ? selectAll(messageTable) : [];
    const bySession = new Map<string, Row[]>();
    for (const m of messageRows) {
      const sid = str(m.session_id) || str(m.sessionId) || str(m.sessionID)
        || str(m.thread_id) || str(m.threadId) || str(m.conversation_id) || str(m.chat_id) || "";
      const arr = bySession.get(sid) ?? []; arr.push(m); bySession.set(sid, arr);
    }
    const parseMaybeJson = (value: unknown): unknown => {
      if (typeof value !== "string") return value;
      const trimmed = value.trim();
      if (!trimmed || (trimmed[0] !== "{" && trimmed[0] !== "[")) return value;
      try { return JSON.parse(trimmed) as unknown; } catch { return value; }
    };
    const modelFrom = (...values: unknown[]): string => {
      for (const value of values) {
        if (value === undefined || value === null) continue;
        const parsed = parseMaybeJson(value);
        if (typeof parsed === "string" && parsed.trim()) return parsed.trim();
        const rec = asRecord(parsed);
        if (rec) {
          const nested = str(rec.id) || str(rec.model) || str(rec.name) || str(rec.modelID) || str(rec.modelId);
          if (nested) return nested;
        }
      }
      return "";
    };
    const firstDefined = (rec: Row, keys: string[]): unknown => {
      for (const key of keys) if (rec[key] !== undefined && rec[key] !== null && rec[key] !== "") return rec[key];
      return undefined;
    };
    const timestampFrom = (rec: Row, extraKeys: string[] = []): string | null =>
      isoFromTimestamp(firstDefined(rec, [
        "timestamp", "time", "ts", "created_at", "createdAt", "created_timestamp", "createdTimestamp",
        "time_created", "timeCreated", "created", "updated_at", "updatedAt", "time_updated", "last_updated",
        ...extraKeys,
      ]));
    const contentFrom = (m: Row, dataRec: Row | null): string => {
      const candidates: unknown[] = [
        m.content, m.content_json, m.contentJson, m.content_text, m.text, m.body, m.message,
        m.parts, m.parts_json, m.partsJson, m.message_json, m.messageJson,
        dataRec?.content, dataRec?.text, dataRec?.body, dataRec?.parts, dataRec?.message,
        m.metadata_json, m.metadataJson, m.metadata, m.extra, dataRec,
      ];
      for (const candidate of candidates) {
        if (candidate === undefined || candidate === null) continue;
        const text = textFromContent(parseMaybeJson(candidate));
        if (text.trim()) return text;
      }
      return "";
    };
    const buildSession = (srow: Row | null, rows: Row[], fallbackId: string): { session: AgentSession | null; usage: NormalizedUsage[] } => {
      const sid = srow ? (str(srow.id) || str(srow.session_id) || str(srow.sessionId) || str(srow.thread_id) || fallbackId) : fallbackId;
      const messages: SessionMessage[] = []; const usage: NormalizedUsage[] = [];
      let model = srow ? modelFrom(srow.model, srow.modelID, srow.modelId, srow.model_name, srow.modelName) : "";
      let seq = 0;
      for (const m of rows) {
        seq += 1;
        const dataRec = asRecord(parseMaybeJson(m.data))
          ?? asRecord(parseMaybeJson(m.payload))
          ?? asRecord(parseMaybeJson(m.metadata_json))
          ?? asRecord(parseMaybeJson(m.metadataJson))
          ?? asRecord(parseMaybeJson(m.metadata))
          ?? asRecord(parseMaybeJson(m.extra))
          ?? asRecord(parseMaybeJson(m.state));
        const tsRaw = firstDefined(m, [
          "timestamp", "created_at", "createdAt", "time_created", "timeCreated", "time", "ts",
          "created_timestamp", "createdTimestamp", "updated_at", "updatedAt",
        ]) ?? firstDefined(dataRec ?? {}, [
          "timestamp", "created_at", "createdAt", "time_created", "time", "ts", "updated_at", "updatedAt",
        ]);
        const ts = isoFromTimestamp(tsRaw) ?? new Date(0).toISOString();
        const mModel = modelFrom(
          m.model, m.modelID, m.modelId, m.model_name, m.modelName,
          dataRec?.model, dataRec?.modelID, dataRec?.modelId, dataRec?.model_name,
        ) || model;
        if (mModel && !model) model = mModel;
        const tokens = tokensFromNestedRecord(dataRec)
          ?? tokensFromNestedRecord(m)
          ?? tokensFromUsageRecord(m);
        const text = contentFrom(m, dataRec);
        const roleRaw = (str(m.role) || str(dataRec?.role) || str(m.type) || str(dataRec?.type)).toLowerCase();
        if (roleRaw === "system" || roleRaw === "developer" || roleRaw === "synthetic" || roleRaw === "compaction") continue;
        const role: SessionMessage["role"] = roleRaw === "user" ? "user" : "assistant";
        const mid = str(m.id) || str(m.message_id) || str(m.messageId) || str(m.uuid) || str(dataRec?.id) || `msg-${seq}`;
        if (text || tokens) {
          const msg: SessionMessage = {
            id: mid, role, timestamp: ts, text: truncate(text, 8000),
            toolCalls: extractToolCalls(parseMaybeJson(m.content ?? m.content_json ?? dataRec?.content)),
            ...(mModel ? { model: mModel } : {}),
            ...(tokens ? { tokens, estimatedCostUsd: estimateCostUsd(mModel || "unknown", tokens), accounting: "provider-reported" } : {}),
          };
          messages.push(msg);
        }
        if (tokens && tokens.total > 0) {
          usage.push(usageRecordToNormalized({
            agentId, sessionId: sid, messageId: mid, model: mModel || undefined,
            provider: str(m.provider) || str(m.providerID) || str(m.providerId) || str(dataRec?.provider) || str(dataRec?.providerID) || str(dataRec?.providerId) || undefined,
            timestamp: ts, tokens, sourcePath: dbPath, sequenceKey: `seq-${seq}`,
          }));
        }
      }
      // Session-level aggregate fallback (no per-message tokens)
      if (usage.length === 0 && srow) {
        const nested = tokensFromNestedRecord(srow);
        const split = tokensFromUsageRecord({
          input_tokens: srow.input_tokens ?? srow.tokens_input ?? srow.prompt_tokens,
          output_tokens: srow.output_tokens ?? srow.tokens_output ?? srow.completion_tokens,
          cache_read_tokens: srow.cache_read_tokens ?? srow.tokens_cache_read ?? srow.cached_tokens ?? srow.cached_input_tokens,
          cache_write_tokens: srow.cache_write_tokens ?? srow.tokens_cache_write,
          reasoning_tokens: srow.reasoning_tokens ?? srow.tokens_reasoning,
        });
        const totalOnly = num(srow.accumulated_total_tokens ?? srow.total_tokens ?? srow.total ?? srow.tokens_total);
        const aggTokens: TokenUsage | undefined =
          nested && nested.total > 0 ? nested
            : split && split.total > 0 ? split
              : totalOnly > 0 ? { input: totalOnly, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: totalOnly }
                : undefined;
        if (aggTokens) {
          const ts = timestampFrom(srow) ?? messages[messages.length - 1]?.timestamp ?? new Date(0).toISOString();
          usage.push(usageRecordToNormalized({
            agentId, sessionId: sid, model: model || undefined, timestamp: ts, tokens: aggTokens,
            sourcePath: dbPath, granularity: "session", sequenceKey: "session-total",
          }));
          if (messages.length === 0) {
            messages.push({
              id: `session-${sid}`, role: "assistant", timestamp: ts, text: "", toolCalls: [],
              tokens: aggTokens, estimatedCostUsd: estimateCostUsd(model || "unknown", aggTokens), accounting: "provider-reported",
            });
          } else {
            const last = messages[messages.length - 1]!;
            if (!last.tokens) { last.tokens = aggTokens; last.estimatedCostUsd = estimateCostUsd(model || "unknown", aggTokens); }
          }
        }
      }
      if (messages.length === 0 && usage.length === 0 && !(options.includeEmptySessions && srow)) {
        return { session: null, usage: [] };
      }
      applyContextSizes(messages);
      const projectPath = srow ? (
        str(srow.cwd) || str(srow.project_path) || str(srow.projectPath)
        || str(srow.working_directory) || str(srow.workingDirectory) || str(srow.working_dir)
        || str(srow.directory) || str(srow.worktree) || str(srow.root_path) || str(srow.rootPath)
      ) : "";
      const totalTokens = usage.length
        ? usage.reduce((a, u) => ({
            input: a.input + u.inputTokens, output: a.output + u.outputTokens, reasoning: a.reasoning + u.reasoningTokens,
            cacheRead: a.cacheRead + u.cacheReadTokens, cacheWrite: a.cacheWrite + u.cacheWriteTokens, total: a.total + u.totalTokens,
          }), emptyTokens())
        : sumMessageTokens(messages);
      const created = srow ? timestampFrom(srow) : null;
      const updated = srow ? timestampFrom(srow, ["updated_at", "updatedAt", "time_updated", "last_updated", "finished_at", "finishedAt"]) : null;
      const session: AgentSession = {
        id: sid, agent: agentId,
        title: (srow ? (str(srow.title) || str(srow.name) || str(srow.summary) || str(srow.subject) || str(srow.thread_title)) : "")
          || titleFromFirstUser(messages),
        projectPath: toForwardSlashes(projectPath),
        startedAt: created ?? messages[0]?.timestamp ?? new Date(0).toISOString(),
        updatedAt: updated ?? messages[messages.length - 1]?.timestamp ?? created ?? messages[0]?.timestamp ?? new Date(0).toISOString(),
        primaryModel: model || messages.find((m) => m.model)?.model || "unknown",
        ...(inferProvider(model) ? { provider: inferProvider(model) } : {}),
        accounting: "provider-reported", totalTokens,
        estimatedCostUsd: typeof srow?.cost === "number" && srow.cost > 0
          ? srow.cost
          : messages.reduce((s2, m) => s2 + (m.estimatedCostUsd ?? 0), 0) || usage.reduce((s2, u) => s2 + (u.cost ?? 0), 0),
        filesTouched: deriveFilesTouched(messages), messages,
      };
      return { session, usage };
    };
    if (sessionRows.length) {
      for (const srow of sessionRows) {
        const sid = str(srow.id) || str(srow.session_id) || str(srow.sessionId) || str(srow.thread_id) || "";
        const rows = bySession.get(sid) ?? (sessionRows.length === 1 ? bySession.get("") ?? [] : []);
        const { session, usage } = buildSession(srow, rows, sid || "session");
        if (session) out.sessions.push(session);
        out.usage.push(...usage);
      }
      // orphan messages not tied to a session row
      const known = new Set(sessionRows.map((r) => str(r.id) || str(r.session_id) || str(r.sessionId) || str(r.thread_id)));
      for (const [sid, rows] of bySession) {
        if (!sid || known.has(sid)) continue;
        const { session, usage } = buildSession(null, rows, sid);
        if (session) out.sessions.push(session);
        out.usage.push(...usage);
      }
    } else if (messageRows.length) {
      const { session, usage } = buildSession(null, messageRows, "session");
      if (session) out.sessions.push(session);
      out.usage.push(...usage);
    }
    out.session = out.sessions[0] ?? null;
    return out;
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

export function pathOrigin(ctx: DiscoveryContext, p: string, envOverride = false): SourceLocation["origin"] {
  if (envOverride) return "env-override";
  if (ctx.isWsl && /^\/mnt\/[a-zA-Z]\//.test(p)) return "wsl-windows";
  if (ctx.platform === "win32") return "windows";
  if (ctx.platform === "darwin") return "macos";
  return "linux";
}

export function makeGenericSqliteAdapter(cfg: GenericSqliteConfig): AgentAdapter {
  const capability = cfg.capability ?? "session-aggregate";
  return {
    id: cfg.agentId, name: getAgentName(cfg.agentId), adapterKey: cfg.adapterKey, capability,
    async detect(ctx) {
      const paths = cfg.dbPaths(ctx).filter((p) => isExistingFile(p));
      const install = probeAgentInstallation(ctx, cfg.agentId);
      if (!paths.length) {
        if (install.installed) {
          return {
            agentId: cfg.agentId, installed: true, status: "detected-no-usage", capability, detectedPaths: [],
            reason: "Installed locally; no session database found yet",
          };
        }
        return { agentId: cfg.agentId, installed: false, status: "not-installed", capability, detectedPaths: [] };
      }
      let usageCount = 0;
      for (const p of paths) { try { usageCount += parseSqliteDb(cfg.agentId, p).usage.length; } catch { /* ignore */ } if (usageCount) break; }
      return { agentId: cfg.agentId, installed: true, status: usageCount ? "active" : "detected-no-usage", capability, detectedPaths: paths, ...(usageCount === 0 ? { reason: "Installed locally; no trustworthy local token records in session database" } : {}) };
    },
    async discoverSources(ctx) {
      return cfg.dbPaths(ctx).filter((p) => isExistingFile(p)).map((p) => ({
        path: p, canonicalPath: canonicalPathKey(p), kind: "sqlite" as const,
        origin: pathOrigin(ctx, p, Boolean(ctx.env.ZED_DATA_DIR || ctx.env.GOOSE_SQLITE_DB || ctx.env.GOOSE_PATH_ROOT)),
      }));
    },
    async scan(ctx, _previous) {
      const paths = cfg.dbPaths(ctx).filter((p) => isExistingFile(p));
      const sessionsById = new Map<string, AgentSession>();
      const usageById = new Map<string, NormalizedUsage>();
      const cursors: Record<string, ScanCursor> = {};
      const warnings: string[] = [];
      for (const p of paths) {
        try {
          const parsed = parseSqliteDb(cfg.agentId, p);
          for (const s of parsed.sessions) {
            const existing = sessionsById.get(s.id);
            if (!existing || s.messages.length > existing.messages.length || s.totalTokens.total > existing.totalTokens.total) {
              sessionsById.set(s.id, s);
            }
          }
          for (const u of parsed.usage) if (!usageById.has(u.id)) usageById.set(u.id, u);
          cursors[canonicalPathKey(p)] = cursorForFile(p);
        } catch (e) { warnings.push(`${p}: ${e instanceof Error ? e.message : String(e)}`); }
      }
      return { usageRecords: [...usageById.values()], sessions: [...sessionsById.values()], cursors, warnings };
    },
  };
}

export function detectionOnlyAdapter(agentId: AgentId, opts: {
  adapterKey: string;
  capability?: DetectionResult["capability"];
  paths: (ctx: DiscoveryContext) => string[];
  cloudOnly?: boolean;
  reasonInstalled?: string;
  reasonUnavailable?: string;
}): AgentAdapter {
  const capability = opts.capability ?? "detection-only";
  return {
    id: agentId, name: getAgentName(agentId), adapterKey: opts.adapterKey, capability,
    async detect(ctx) {
      if (opts.cloudOnly) {
        const foundByPath = opts.paths(ctx).filter((p) => isExistingDir(p) || isExistingFile(p));
        const install = probeAgentInstallation(ctx, agentId);
        const found = [...new Set([
          ...foundByPath,
          ...(install.executable ? [install.executable] : []),
          ...(install.desktopApp ? [install.desktopApp] : []),
        ])];
        const installed = found.length > 0;
        // Cloud-only products never leave this status even when a local CLI
        // shim exists (for example @google/jules): they still expose no local
        // token ledger, so they cannot become active/have fabricated tokens.
        return {
          agentId,
          installed,
          status: "cloud-only",
          capability,
          detectedPaths: found,
          reason: installed
            ? (opts.reasonInstalled ?? "Installed (cloud-backed) — runs in browser/cloud; no local token file on disk")
            : (opts.reasonUnavailable ?? "Runs in browser/cloud — no local token file on disk"),
        };
      }
      const found = opts.paths(ctx).filter((p) => isExistingDir(p) || isExistingFile(p));
      const install = probeAgentInstallation(ctx, agentId);
      const installed = found.length > 0 || install.installed;
      return {
        agentId, installed, status: installed ? "detected-no-usage" : "not-installed", capability, detectedPaths: found,
        ...(installed ? { reason: opts.reasonInstalled ?? "Installed locally; usage unavailable from local storage (no trustworthy token ledger)" } : {}),
      };
    },
    async discoverSources(ctx) {
      return opts.paths(ctx).filter((p) => isExistingDir(p) || isExistingFile(p)).map((p) => ({
        path: p, canonicalPath: canonicalPathKey(p),
        kind: isExistingFile(p) ? "json" as const : "directory" as const,
        origin: pathOrigin(ctx, p),
      }));
    },
    async scan() { return { usageRecords: [], sessions: [], cursors: {}, warnings: [] }; },
  };
}

export function homeJoin(ctx: DiscoveryContext, ...parts: string[]): string {
  return platformJoin(ctx, ctx.homedir, ...parts);
}
export function envDir(ctx: DiscoveryContext, key: string): string | undefined {
  const v = ctx.env[key]?.trim(); return v || undefined;
}
export function wslSuffixDirs(ctx: DiscoveryContext, suffix: string[]): string[] {
  if (!ctx.isWsl) return [];
  return listWslUsers(ctx).map((u) => join(ctx.wslUsersRoot, u, ...suffix));
}
export { join as pathJoin };
