import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AgentId, AgentSession, NormalizedUsage, SessionMessage, TokenUsage } from "@tokenlens/shared";
import { getAgentName } from "@tokenlens/shared";
import { estimateCostUsd, inferProvider } from "../pricing.ts";
import { platformJoin, canonicalPathKey, listWslUsers, type DiscoveryContext } from "../platform/paths.ts";
import { shouldRescanSqlite, cursorForFile } from "../scanner/watcher.ts";
import { stableRecordId } from "../scanner/dedup.ts";
import {
  asRecord, collectFiles, cursorsForFiles, deriveFilesTouched, emptyTokens, addTokens,
  isExistingDir, isExistingFile, isoFromTimestamp, num, readJsonFile, readJsonLines,
  str, sumMessageTokens, titleFromFirstUser, toForwardSlashes, toolFilePath, truncate,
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
  let input = get("input", "inputTokens", "input_tokens", "prompt_tokens", "promptTokens", "promptTokenCount", "tokensIn", "in");
  let output = get("output", "outputTokens", "output_tokens", "completion_tokens", "completionTokens", "completionTokenCount", "tokensOut", "out");
  let cacheRead = get("cacheRead", "cacheReadTokens", "cache_read_input_tokens", "cache_read_tokens", "cache_read", "cached_input_tokens", "cachedContentTokenCount", "cached_tokens", "cached");
  let cacheWrite = get("cacheWrite", "cacheWriteTokens", "cache_creation_input_tokens", "cache_write_tokens", "cache_creation", "cacheWrites", "cacheWriteTokens");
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
  sessionIdFromFile?: (file: string, rows: unknown[]) => string;
  /** Optional filter: only files whose rows match (for kimi-code vs cli split). */
  fileFilter?: (file: string, rows: unknown[]) => boolean;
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
      rows = Array.isArray(rec.messages) ? rec.messages : Array.isArray(rec.history) ? rec.history : [rec];
      // session-level meta carried on root
      rows = rows.map((r) => {
        const row = asRecord(r) ?? {};
        return { ...row, __sessionId: str(rec.session_id ?? rec.sessionId ?? (rec as Row).id), __sessionTitle: str(rec.title), __cwd: str(rec.cwd ?? rec.projectPath ?? rec.project) };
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
    const src: Row = asRecord(row.message) ?? row;
    if (!title) title = str(row.__sessionTitle);
    if (!projectPath) projectPath = str(row.__cwd) || str(row.cwd) || str(src.cwd);
    const ts: string = isoFromTimestamp(src.timestamp ?? row.timestamp ?? row.time ?? row.createdAt ?? row.created_at) ?? firstTs ?? new Date(0).toISOString();
    if (ts) { firstTs ??= ts; lastTs = ts; }
    const usageRec = asRecord(src.usage) ?? asRecord(src.tokenUsage) ?? asRecord(src.token_usage) ?? asRecord(row.usage) ?? asRecord(row.tokenUsage) ?? src;
    const hasUsageKeys = usageRec && ["input", "inputTokens", "input_tokens", "prompt_tokens", "tokensIn"].some((k) => typeof (usageRec as Row)[k] === "number");
    const tokens = hasUsageKeys ? tokensFromUsageRecord(usageRec as Row) : undefined;
    const model = str(src.model) || str(asRecord(src.model)?.id) || str(src.modelId) || str(row.model) || str(asRecord(row.model)?.id) || str(row.modelId) || str(usageRec?.model as string);
    if (model && !primaryModel) primaryModel = model;
    const provider = str(src.provider) || str(src.providerID) || str(row.provider) || str(row.providerID) || str(usageRec?.provider as string) || inferProvider(model);
    const roleRaw = str(src.role) || str(row.role) || (str(src.role) === "" && str(row.type) === "message" ? "" : str(row.type));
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
      pushUsage(tokens, { messageId, requestId: str(row.request_id) || str(row.requestId) || undefined, model, provider, timestamp: ts, cost: typeof row.cost === "number" ? row.cost : typeof row.cost_usd === "number" ? row.cost_usd : typeof (usageRec as Row).cost === "number" ? (usageRec as Row).cost as number : undefined, seqKey: `seq-${seq}` });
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
      if (!roots.length) return { agentId: cfg.agentId, installed: false, status: "not-installed", capability, detectedPaths: [] };
      const files = collectFiles(roots, (p) => /\.(jsonl|json)$/i.test(p));
      let usageCount = 0; let sessionCount = 0;
      for (const f of files.slice(0, 200)) {
        try {
          const rows = /\.jsonl$/i.test(f) ? readJsonLines(f) : [];
          if (cfg.fileFilter && !cfg.fileFilter(f, rows)) continue;
          const parsed = parseGenericFile(cfg.agentId, f);
          usageCount += parsed.usage.length; if (parsed.session) sessionCount += 1;
          if (usageCount > 0) break;
        } catch { /* ignore */ }
      }
      return {
        agentId: cfg.agentId, installed: true,
        status: usageCount > 0 ? "active" : "detected-no-usage",
        capability, detectedPaths: roots,
        ...(usageCount === 0 ? { reason: files.length === 0 ? "Installed locally; 0 sessions found" : "Installed locally; no provider-reported token records in local session files" } : {}),
      };
    },
    async discoverSources(ctx) {
      return cfg.roots(ctx).filter((r) => isExistingDir(r) || isExistingFile(r)).map((p) => ({ path: p, canonicalPath: canonicalPathKey(p), kind: "directory" as const, origin: "linux" as never }));
    },
    async scan(ctx, _previous) {
      const roots = cfg.roots(ctx).filter((r) => isExistingDir(r) || isExistingFile(r));
      const files = collectFiles(roots, (p) => /\.(jsonl|json)$/i.test(p));
      const sessions: AgentSession[] = []; const usageRecords: NormalizedUsage[] = []; const warnings: string[] = [];
      for (const f of files) {
        try {
          if (cfg.fileFilter) {
            const rows = /\.jsonl$/i.test(f) ? readJsonLines(f) : [];
            if (!cfg.fileFilter(f, rows)) continue;
          }
          const parsed = parseGenericFile(cfg.agentId, f);
          // sourcePath already set per-file in parse; ensure usage rows point at file
          for (const u of parsed.usage) u.sourcePath = f;
          usageRecords.push(...parsed.usage);
          if (parsed.session) sessions.push(parsed.session);
        } catch (e) { warnings.push(`${f}: ${e instanceof Error ? e.message : String(e)}`); }
      }
      return { usageRecords, sessions, cursors: cursorsForFiles(files), warnings };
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

/** Defensive SQLite session parser: introspects tables/columns dynamically. */
export function parseSqliteDb(agentId: AgentId, dbPath: string): { session: AgentSession | null; sessions: AgentSession[]; usage: NormalizedUsage[] } {
  const out: { session: AgentSession | null; sessions: AgentSession[]; usage: NormalizedUsage[] } = { session: null, sessions: [], usage: [] };
  let db: DatabaseSync;
  try { db = openReadOnlySqlite(dbPath); } catch { return out; }
  try {
    const tables = sqliteTables(db);
    const has = (n: string) => tables.includes(n);
    // Find session table
    const sessionTable = ["sessions", "session", "threads", "conversations"].find(has) ?? tables.find((t) => /session/i.test(t));
    const messageTable = ["messages", "message", "conversation_messages", "events"].find(has) ?? tables.find((t) => /message|event/i.test(t) && t !== sessionTable);
    if (!sessionTable && !messageTable) return out;
    const selectAll = (t: string): Row[] => {
      try { return db.prepare(`SELECT * FROM "${t.replace(/"/g, "")}"`).all() as unknown as Row[]; } catch { return []; }
    };
    const sessionRows: Row[] = sessionTable ? selectAll(sessionTable) : [];
    const messageRows: Row[] = messageTable ? selectAll(messageTable) : [];
    const bySession = new Map<string, Row[]>();
    for (const m of messageRows) {
      const sid = str(m.session_id) || str(m.sessionId) || str(m.sessionID) || str(m.thread_id) || "";
      const arr = bySession.get(sid) ?? []; arr.push(m); bySession.set(sid, arr);
    }
    const buildSession = (srow: Row | null, rows: Row[], fallbackId: string): { session: AgentSession | null; usage: NormalizedUsage[] } => {
      const sid = srow ? (str(srow.id) || str(srow.session_id) || str(srow.sessionId) || fallbackId) : fallbackId;
      const messages: SessionMessage[] = []; const usage: NormalizedUsage[] = [];
      let model = srow ? (str(srow.model) || str(asRecord(srow.model)?.id)) : "";
      let seq = 0;
      for (const m of rows) {
        seq += 1;
        const tsRaw = m.timestamp ?? m.created_at ?? m.createdAt ?? m.time_created ?? m.time;
        const ts = isoFromTimestamp(typeof tsRaw === "number" && tsRaw > 1e12 ? Math.floor(tsRaw / 1000) * 1000 : tsRaw) ?? new Date(0).toISOString();
        const mModel = str(m.model) || model;
        if (mModel && !model) model = mModel;
        const usageRec = asRecord(m.usage) ?? asRecord(m.token_usage) ?? m;
        const tokens = tokensFromUsageRecord(usageRec as Row) ?? tokensFromUsageRecord(m);
        // session aggregate columns on session row only handled below
        const text = textFromContent(m.content ?? m.text ?? m.body ?? m.message);
        const role = str(m.role) === "user" ? "user" : "assistant";
        const mid = str(m.id) || str(m.message_id) || `msg-${seq}`;
        if (text || tokens) {
          const msg: SessionMessage = { id: mid, role, timestamp: ts, text, toolCalls: extractToolCalls(m.content), ...(mModel ? { model: mModel } : {}), ...(tokens ? { tokens, estimatedCostUsd: estimateCostUsd(mModel || "unknown", tokens), accounting: "provider-reported" } : {}) };
          messages.push(msg);
        }
        if (tokens && tokens.total > 0) {
          usage.push(usageRecordToNormalized({ agentId, sessionId: sid, messageId: mid, model: mModel || undefined, provider: str(m.provider) || undefined, timestamp: ts, tokens, sourcePath: dbPath, sequenceKey: `seq-${seq}` }));
        }
      }
      // Session-level aggregate fallback (no per-message tokens)
      if (usage.length === 0 && srow) {
        const aggRecord: Row = {
          input: srow.accumulated_total_tokens ?? srow.total_tokens ?? srow.input_tokens,
          output: srow.output_tokens, cacheRead: srow.cache_read_tokens ?? srow.cached_tokens, reasoning: srow.reasoning_tokens,
        };
        // accumulated_total_tokens is a TOTAL, not input: map to total only when no split available
        const totalOnly = num(srow.accumulated_total_tokens ?? srow.total_tokens);
        const split = tokensFromUsageRecord({ input_tokens: srow.input_tokens, output_tokens: srow.output_tokens, cache_read_tokens: srow.cache_read_tokens, reasoning_tokens: srow.reasoning_tokens });
        const aggTokens: TokenUsage | undefined = split && split.total > 0 ? split : totalOnly > 0 ? { input: totalOnly, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: totalOnly } : undefined;
        void aggRecord;
        if (aggTokens) {
          const ts = isoFromTimestamp(srow.updated_at ?? srow.updatedAt ?? srow.last_updated) ?? messages[messages.length - 1]?.timestamp ?? new Date(0).toISOString();
          usage.push(usageRecordToNormalized({ agentId, sessionId: sid, model: model || undefined, timestamp: ts, tokens: aggTokens, sourcePath: dbPath, granularity: "session", sequenceKey: "session-total" }));
          if (messages.length === 0) {
            messages.push({ id: `session-${sid}`, role: "assistant", timestamp: ts, text: "", toolCalls: [], tokens: aggTokens, estimatedCostUsd: estimateCostUsd(model || "unknown", aggTokens), accounting: "provider-reported" });
          } else {
            // attach aggregate to totals via session totalTokens below (messages keep their own)
            const last = messages[messages.length - 1]!;
            if (!last.tokens) { last.tokens = aggTokens; last.estimatedCostUsd = estimateCostUsd(model || "unknown", aggTokens); }
          }
        }
      }
      if (messages.length === 0 && usage.length === 0) return { session: null, usage: [] };
      applyContextSizes(messages);
      const projectPath = srow ? (str(srow.cwd) || str(srow.project_path) || str(srow.projectPath) || str(srow.working_directory) || str(srow.directory)) : "";
      const totalTokens = usage.length && messages.every((m) => !m.tokens) ? usage.reduce((a, u) => ({ input: a.input + u.inputTokens, output: a.output + u.outputTokens, reasoning: a.reasoning + u.reasoningTokens, cacheRead: a.cacheRead + u.cacheReadTokens, cacheWrite: a.cacheWrite + u.cacheWriteTokens, total: a.total + u.totalTokens }), emptyTokens()) : sumMessageTokens(messages);
      const session: AgentSession = {
        id: sid, agent: agentId,
        title: (srow ? (str(srow.title) || str(srow.name)) : "") || titleFromFirstUser(messages),
        projectPath: toForwardSlashes(projectPath),
        startedAt: messages[0]?.timestamp ?? new Date(0).toISOString(),
        updatedAt: messages[messages.length - 1]?.timestamp ?? messages[0]?.timestamp ?? new Date(0).toISOString(),
        primaryModel: model || messages.find((m) => m.model)?.model || "unknown",
        ...(inferProvider(model) ? { provider: inferProvider(model) } : {}),
        accounting: "provider-reported", totalTokens,
        estimatedCostUsd: messages.reduce((s2, m) => s2 + (m.estimatedCostUsd ?? 0), 0) || usage.reduce((s2, u) => s2 + (u.cost ?? 0), 0),
        filesTouched: deriveFilesTouched(messages), messages,
      };
      return { session, usage };
    };
    if (sessionRows.length) {
      for (const srow of sessionRows) {
        const sid = str(srow.id) || str(srow.session_id) || "";
        const rows = bySession.get(sid) ?? [];
        const { session, usage } = buildSession(srow, rows, sid || "session");
        if (session) out.sessions.push(session);
        out.usage.push(...usage);
      }
      // orphan messages not tied to a session row
      const known = new Set(sessionRows.map((r) => str(r.id) || str(r.session_id)));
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

export function makeGenericSqliteAdapter(cfg: GenericSqliteConfig): AgentAdapter {
  const capability = cfg.capability ?? "session-aggregate";
  return {
    id: cfg.agentId, name: getAgentName(cfg.agentId), adapterKey: cfg.adapterKey, capability,
    async detect(ctx) {
      const paths = cfg.dbPaths(ctx).filter((p) => isExistingFile(p));
      if (!paths.length) return { agentId: cfg.agentId, installed: false, status: "not-installed", capability, detectedPaths: [] };
      let usageCount = 0;
      for (const p of paths) { try { usageCount += parseSqliteDb(cfg.agentId, p).usage.length; } catch { /* ignore */ } if (usageCount) break; }
      return { agentId: cfg.agentId, installed: true, status: usageCount ? "active" : "detected-no-usage", capability, detectedPaths: paths, ...(usageCount === 0 ? { reason: "Installed locally; no trustworthy local token records in session database" } : {}) };
    },
    async discoverSources(ctx) {
      return cfg.dbPaths(ctx).filter((p) => isExistingFile(p)).map((p) => ({ path: p, canonicalPath: canonicalPathKey(p), kind: "sqlite" as const, origin: "linux" as never }));
    },
    async scan(ctx, previousCursors) {
      const paths = cfg.dbPaths(ctx).filter((p) => isExistingFile(p));
      const sessions: AgentSession[] = []; const usageRecords: NormalizedUsage[] = []; const warnings: string[] = [];
      const cursors: Record<string, ScanCursor> = {};
      for (const p of paths) {
        const prev = previousCursors?.[canonicalPathKey(p)];
        if (prev && !shouldRescanSqlite(p, prev)) {
          // unchanged: still return cached cursor; records are already in IndexDb (registry dedups)
          cursors[canonicalPathKey(p)] = prev;
          continue;
        }
        try {
          const parsed = parseSqliteDb(cfg.agentId, p);
          sessions.push(...parsed.sessions); usageRecords.push(...parsed.usage);
          cursors[canonicalPathKey(p)] = cursorForFile(p);
        } catch (e) { warnings.push(`${p}: ${e instanceof Error ? e.message : String(e)}`); }
      }
      return { usageRecords, sessions, cursors, warnings };
    },
  };
}

export function detectionOnlyAdapter(agentId: AgentId, opts: {
  adapterKey: string;
  capability?: DetectionResult["capability"];
  paths: (ctx: DiscoveryContext) => string[];
  cloudOnly?: boolean;
  reasonInstalled?: string;
}): AgentAdapter {
  const capability = opts.capability ?? "detection-only";
  return {
    id: agentId, name: getAgentName(agentId), adapterKey: opts.adapterKey, capability,
    async detect(ctx) {
      if (opts.cloudOnly) {
        const found = opts.paths(ctx).filter((p) => isExistingDir(p) || isExistingFile(p));
        if (found.length) return { agentId, installed: true, status: "detected-no-usage", capability, detectedPaths: found, reason: opts.reasonInstalled ?? "Installed locally; cloud-side billing only (no local token ledger)" };
        return { agentId, installed: false, status: "cloud-only", capability, detectedPaths: [], reason: "Cloud/web-only product; no local token ledger (never scraped)" };
      }
      const found = opts.paths(ctx).filter((p) => isExistingDir(p) || isExistingFile(p));
      return { agentId, installed: found.length > 0, status: found.length ? "detected-no-usage" : "not-installed", capability, detectedPaths: found, ...(found.length ? { reason: opts.reasonInstalled ?? "Installed locally; usage unavailable from local storage (no trustworthy token ledger)" } : {}) };
    },
    async discoverSources(ctx) {
      return opts.paths(ctx).filter((p) => isExistingDir(p) || isExistingFile(p)).map((p) => ({ path: p, canonicalPath: canonicalPathKey(p), kind: "directory" as const, origin: "linux" as never }));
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
