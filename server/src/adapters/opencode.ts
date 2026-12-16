import { readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  AgentSession,
  SessionMessage,
  TokenUsage,
  ToolCall,
} from "@tokenlens/shared";
import { estimateCostUsd } from "../pricing.ts";

/**
 * OpenCode adapter (read-only).
 *
 * Database discovery order:
 *   0. Env overrides: $TOKENLENS_DIR, then $OPENCODE_DATA (each may be the
 *      db file itself or a directory containing `opencode.db`)
 *   1. Native Linux/WSL home: ~/.local/share/opencode/opencode.db
 *      (then $XDG_DATA_HOME/opencode/opencode.db when XDG_DATA_HOME is set)
 *   2. WSL fallback — only when process.env.WSL_DISTRO_NAME is set and no
 *      Linux-home database was found:
 *        /mnt/c/Users/<user>/AppData/Local/opencode/opencode.db
 *        /mnt/c/Users/<user>/.local/share/opencode/opencode.db
 *
 * Schemas: current `session_v2` (+ `session_message`/`session_part`) is
 * preferred; legacy V1 tables (`session`, `message`, `part`) are read, when
 * present, via `sqlite_master`/pragma inspection of the actual columns.
 *
 * The database is only ever opened read-only (`DatabaseSync` with
 * `readOnly: true, timeout: 3000`, so concurrent reads wait briefly instead
 * of failing with "database is locked" while OpenCode is writing);
 * discovery itself is stat/readdir only and every handle is closed in a
 * `finally`. Nothing here writes to, migrates, or mutates the source db.
 * Child/subagent sessions (`parent_id` set) are skipped from the top-level
 * list so they do not duplicate their parent's replay — pass
 * `includeChildSessions: true` to include them.
 */

export interface OpenCodeDiscoveryOptions {
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  usersRootDir?: string;
}

export type OpenCodeDbSource = "env-override" | "linux" | "wsl-windows";

export interface OpenCodeDbDiscovery {
  dbPath: string | null;
  source: OpenCodeDbSource | null;
  candidatesChecked: string[];
  wslFallbackScanned: boolean;
}

const LINUX_DB_PARTS = [".local", "share", "opencode", "opencode.db"] as const;
const DEFAULT_WSL_USERS_ROOT = "/mnt/c/Users";
export const OPENCODE_DB_TIMEOUT_MS = 3000;

/** Normalize Windows backslashes to forward slashes (display + identity). */
export function toForwardSlashes(path: string): string {
  return path.replace(/\\/g, "/");
}

function isExistingFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Candidates from `$TOKENLENS_DIR` / `$OPENCODE_DATA`, in that order. Each
 * value may point at the db file itself or at a directory containing it
 * (directly, or under an `opencode/` subdir).
 */
export function envOverrideOpenCodeDbCandidates(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const candidates: string[] = [];
  for (const key of ["TOKENLENS_DIR", "OPENCODE_DATA"] as const) {
    const value = env[key]?.trim();
    if (!value) continue;
    const derived = value.endsWith(".db")
      ? [value]
      : [join(value, "opencode.db"), join(value, "opencode", "opencode.db")];
    for (const candidate of derived) {
      if (!candidates.includes(candidate)) candidates.push(candidate);
    }
  }
  return candidates;
}

export function isWslEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.WSL_DISTRO_NAME?.trim());
}

/** Native Linux candidates, in priority order. */
export function linuxOpenCodeDbCandidates(
  options: OpenCodeDiscoveryOptions = {},
): string[] {
  const homeDir = options.homeDir || homedir();
  const env = options.env ?? process.env;
  const candidates = [join(homeDir, ...LINUX_DB_PARTS)];
  const xdgDataHome = env.XDG_DATA_HOME?.trim();
  if (xdgDataHome) {
    candidates.push(join(xdgDataHome, "opencode", "opencode.db"));
  }
  return candidates;
}

/**
 * Windows-side candidates visible from WSL, expanding the user wildcard in
 * `/mnt/c/Users/<user>/...` by listing the users root. The AppData pattern is
 * checked for every user before the `.local/share` pattern, matching the
 * order the patterns are specified in.
 */
export function wslWindowsOpenCodeDbCandidates(
  options: OpenCodeDiscoveryOptions = {},
): string[] {
  const usersRoot = options.usersRootDir ?? DEFAULT_WSL_USERS_ROOT;
  let users: string[];
  try {
    users = readdirSync(usersRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
  const appDataCandidates = users.map((user) =>
    join(usersRoot, user, "AppData", "Local", "opencode", "opencode.db"),
  );
  const localShareCandidates = users.map((user) =>
    join(usersRoot, user, ...LINUX_DB_PARTS),
  );
  return [...appDataCandidates, ...localShareCandidates];
}

export function discoverOpenCodeDb(
  options: OpenCodeDiscoveryOptions = {},
): OpenCodeDbDiscovery {
  const candidatesChecked: string[] = [];
  const env = options.env ?? process.env;

  for (const candidate of envOverrideOpenCodeDbCandidates(env)) {
    candidatesChecked.push(candidate);
    if (isExistingFile(candidate)) {
      return {
        dbPath: candidate,
        source: "env-override",
        candidatesChecked,
        wslFallbackScanned: false,
      };
    }
  }

  for (const candidate of linuxOpenCodeDbCandidates(options)) {
    candidatesChecked.push(candidate);
    if (isExistingFile(candidate)) {
      return {
        dbPath: candidate,
        source: "linux",
        candidatesChecked,
        wslFallbackScanned: false,
      };
    }
  }

  if (isWslEnvironment(env)) {
    for (const candidate of wslWindowsOpenCodeDbCandidates(options)) {
      candidatesChecked.push(candidate);
      if (isExistingFile(candidate)) {
        return {
          dbPath: candidate,
          source: "wsl-windows",
          candidatesChecked,
          wslFallbackScanned: true,
        };
      }
    }
    return { dbPath: null, source: null, candidatesChecked, wslFallbackScanned: true };
  }

  return { dbPath: null, source: null, candidatesChecked, wslFallbackScanned: false };
}

/** First existing OpenCode DB path (Linux home first, WSL fallback second), or null. */
export function findOpenCodeDbPath(options: OpenCodeDiscoveryOptions = {}): string | null {
  return discoverOpenCodeDb(options).dbPath;
}

export const resolveOpenCodeDbPath = findOpenCodeDbPath;
export const getOpenCodeDbPath = findOpenCodeDbPath;
export const findOpenCodeDatabase = findOpenCodeDbPath;

/** Open the OpenCode database strictly read-only. Throws when no DB is found. */
export function openOpenCodeDbReadOnly(dbPath?: string): DatabaseSync {
  if (dbPath !== undefined) {
    if (!isExistingFile(dbPath)) {
      throw new Error(`OpenCode database not found at ${dbPath}`);
    }
    return new DatabaseSync(dbPath, { readOnly: true, timeout: OPENCODE_DB_TIMEOUT_MS });
  }
  const discovery = discoverOpenCodeDb();
  if (!discovery.dbPath) {
    throw new Error(
      `OpenCode database not found. Checked: ${discovery.candidatesChecked.join(", ") || "(no candidates)"}`,
    );
  }
  return new DatabaseSync(discovery.dbPath, { readOnly: true, timeout: OPENCODE_DB_TIMEOUT_MS });
}

type Row = Record<string, unknown>;

function asRecord(value: unknown): Row | null {
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Row)
        : null;
    } catch {
      return null;
    }
  }
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Row)
    : null;
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function isoFromTimestamp(value: unknown): string {
  if (typeof value === "number" && value > 0) {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  if (typeof value === "string" && value.length > 0) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return new Date(0).toISOString();
}

function parseModelId(value: unknown): string | undefined {
  if (typeof value === "string" && value.length > 0) {
    // session_v2 stores model as a JSON string: {"id":"...","providerID":"..."}
    if (value.trimStart().startsWith("{")) {
      const parsed = asRecord(value);
      const fromJson = parsed ? str(parsed.id) || str(parsed.model) || str(parsed.name) : "";
      if (fromJson) return fromJson;
    }
    return value;
  }
  const record = asRecord(value);
  if (!record) return undefined;
  return str(record.id) || str(record.model) || str(record.name) || undefined;
}

function truncate(text: string, maxLength: number): string {
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

function contentTexts(value: unknown): string[] {
  if (typeof value === "string") return value.length > 0 ? [value] : [];
  if (!Array.isArray(value)) return [];
  const texts: string[] = [];
  for (const item of value as unknown[]) {
    const record = asRecord(item);
    const text = record ? str(record.text) : "";
    if (text) texts.push(text);
  }
  return texts;
}

function tableNames(db: DatabaseSync): Set<string> {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all() as unknown as Row[];
  return new Set(rows.map((row) => str(row.name)));
}

function tableColumns(db: DatabaseSync, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Row[];
  return new Set(rows.map((row) => str(row.name)));
}

function toolFilePath(input: Row | null): string | undefined {
  if (!input) return undefined;
  for (const key of ["path", "filePath", "file_path", "filepath", "file"]) {
    const value = str(input[key]);
    if (value) return toForwardSlashes(value);
  }
  return undefined;
}

/**
 * Synthetic / compaction display noise that must never reach the replay UI:
 * injected system-reminder and background-result blocks, plus parts flagged
 * `synthetic` in their data (legacy V1 parts carry this flag).
 */
const SYNTHETIC_BLOCK_RE =
  /^\s*<(system-reminder|background-result)(\s[^>]*)?>[\s\S]*?<\/\1>\s*/i;

export function cleanDisplayText(text: string): string {
  let cleaned = text;
  for (let i = 0; i < 4; i += 1) {
    const next = cleaned.replace(SYNTHETIC_BLOCK_RE, "");
    if (next === cleaned) break;
    cleaned = next;
  }
  return cleaned.trim();
}

function isSyntheticPart(partRow: Row): boolean {
  const data = asRecord(partRow.data);
  return data?.synthetic === true;
}

function mapToolCall(partRow: Row, data: Row): ToolCall {
  const state = asRecord(data.state) ?? {};
  const input = asRecord(state.input);
  const statusText = str(state.status).toLowerCase();
  const isError = statusText.includes("error") || statusText.includes("fail");
  const outputTexts = contentTexts(state.content);
  const outputPreview = truncate(
    outputTexts.join("\n") || str(state.output) || str(asRecord(state.metadata)?.output),
    2000,
  );
  const filePath = toolFilePath(input);
  const call: ToolCall = {
    id: str(data.id) || str(partRow.call_id) || str(partRow.id) || "tool",
    name: str(data.name) || str(partRow.type) || "tool",
    status: isError ? "error" : "ok",
    inputPreview: truncate(input ? (safeStringify(input)) : "", 1000),
    outputPreview,
  };
  if (filePath) call.filePath = filePath;
  return call;
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return String(value);
  }
}

function mapTokens(value: unknown): TokenUsage | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const cache = asRecord(record.cache) ?? {};
  const input = num(record.input);
  const output = num(record.output);
  const reasoning = num(record.reasoning);
  const cacheRead = num(cache.read);
  const cacheWrite = num(cache.write);
  return {
    input,
    output,
    reasoning,
    cacheRead,
    cacheWrite,
    total: input + output + reasoning + cacheRead + cacheWrite,
  };
}

/** Part kind: V2 has a `type` column; legacy V1 parts carry it only in `data`. */
function partType(partRow: Row): string {
  return str(partRow.type) || str(asRecord(partRow.data)?.type);
}

function joinPartTexts(parts: Row[], type: string): string {
  const texts: string[] = [];
  for (const part of parts) {
    if (partType(part) !== type) continue;
    if (isSyntheticPart(part)) continue;
    const data = asRecord(part.data) ?? {};
    const text = str(data.text);
    if (text) texts.push(text);
  }
  return cleanDisplayText(texts.join("\n"));
}

export interface ListOpenCodeSessionsOptions extends OpenCodeDiscoveryOptions {
  dbPath?: string;
  limit?: number;
  /** Include child/subagent sessions (rows with `parent_id` set). Default: skip them. */
  includeChildSessions?: boolean;
}

function isChildSessionRow(row: Row): boolean {
  return str(row.parent_id).length > 0;
}

function tokensFromColumns(row: Row): TokenUsage | undefined {
  if (
    row.tokens_input === undefined &&
    row.tokens_output === undefined &&
    row.tokens_cache_read === undefined
  ) {
    return undefined;
  }
  const input = num(row.tokens_input);
  const output = num(row.tokens_output);
  const reasoning = num(row.tokens_reasoning);
  const cacheRead = num(row.tokens_cache_read);
  const cacheWrite = num(row.tokens_cache_write);
  return {
    input,
    output,
    reasoning,
    cacheRead,
    cacheWrite,
    total: input + output + reasoning + cacheRead + cacheWrite,
  };
}

/**
 * List OpenCode sessions from the discovered database, mapped to the shared
 * AgentSession shape. Prefers the current `session_v2` schema and falls back
 * to legacy V1 (`session`/`message`/`part`) when only those tables exist
 * (inspected via `sqlite_master`). Unknown schemas yield [] rather than
 * throwing. The handle is always closed in `finally`. Read-only.
 */
export function listOpenCodeSessions(
  options: ListOpenCodeSessionsOptions = {},
): AgentSession[] {
  const dbPath = options.dbPath ?? findOpenCodeDbPath(options);
  if (!dbPath) return [];
  const db = openOpenCodeDbReadOnly(dbPath);
  try {
    const tables = tableNames(db);
    const useV2 = tables.has("session_v2");
    const useV1 = !useV2 && tables.has("session") && tables.has("message");
    if (!useV2 && !useV1) return [];
    const sessionTable = useV2 ? "session_v2" : "session";
    const messageTable = useV2 ? "session_message" : "message";
    const partTable = useV2 ? "session_part" : "part";
    const sessionColumns = tableColumns(db, sessionTable);
    const orderColumn = sessionColumns.has("time_updated")
      ? "time_updated"
      : sessionColumns.has("time_created")
        ? "time_created"
        : "rowid";
    const limitClause =
      typeof options.limit === "number" && options.limit > 0
        ? ` LIMIT ${Math.floor(options.limit)}`
        : "";
    const sessionRows = db
      .prepare(`SELECT * FROM ${sessionTable} ORDER BY ${orderColumn} DESC${limitClause}`)
      .all() as unknown as Row[];

    const projectWorktrees = new Map<string, string>();
    if (tables.has("project") && tableColumns(db, "project").has("worktree")) {
      const projectRows = db
        .prepare("SELECT id, worktree FROM project")
        .all() as unknown as Row[];
      for (const row of projectRows) {
        const worktree = str(row.worktree);
        if (worktree) projectWorktrees.set(str(row.id), toForwardSlashes(worktree));
      }
    }

    const hasMessages = tables.has(messageTable);
    const hasParts = tables.has(partTable);
    const messageColumns = hasMessages ? tableColumns(db, messageTable) : new Set<string>();
    const partColumns = hasParts ? tableColumns(db, partTable) : new Set<string>();
    const messageOrder = messageColumns.has("seq")
      ? "seq ASC, time_created ASC"
      : messageColumns.has("time_created")
        ? "time_created ASC"
        : "rowid ASC";
    const partOrder = partColumns.has("ordinal")
      ? "ordinal ASC, time_created ASC"
      : partColumns.has("time_created")
        ? "time_created ASC"
        : "rowid ASC";

    const visibleRows = options.includeChildSessions
      ? sessionRows
      : sessionRows.filter((row) => !isChildSessionRow(row));
    return visibleRows.map((sessionRow) =>
      mapSession(db, sessionRow, {
        schemaVersion: useV2 ? 2 : 1,
        messageTable,
        partTable,
        hasMessages,
        hasParts,
        partColumns,
        messageOrder,
        partOrder,
        projectWorktrees,
      }),
    );
  } finally {
    try {
      db.close();
    } catch {
      // Closing must never mask the read result / original error.
    }
  }
}

export function getOpenCodeSessionById(
  id: string,
  options: ListOpenCodeSessionsOptions = {},
): AgentSession | undefined {
  // Direct lookup also finds child rows even though the list view skips them.
  return listOpenCodeSessions({ ...options, includeChildSessions: true }).find(
    (session) => session.id === id,
  );
}

interface MapSessionContext {
  schemaVersion: 1 | 2;
  messageTable: string;
  partTable: string;
  hasMessages: boolean;
  hasParts: boolean;
  partColumns: Set<string>;
  messageOrder: string;
  partOrder: string;
  projectWorktrees: Map<string, string>;
}

function mapSession(
  db: DatabaseSync,
  row: Row,
  ctx: MapSessionContext,
): AgentSession {
  const sessionId = str(row.id);
  const projectId = str(row.project_id);
  const projectPath = toForwardSlashes(
    str(row.directory) ||
      str(row.path) ||
      (projectId ? (ctx.projectWorktrees.get(projectId) ?? "") : ""),
  );

  const messages: SessionMessage[] = [];
  let messageRows: Row[] = [];
  if (ctx.hasMessages && sessionId) {
    messageRows = db
      .prepare(`SELECT * FROM ${ctx.messageTable} WHERE session_id = ? ORDER BY ${ctx.messageOrder}`)
      .all(sessionId) as unknown as Row[];
  }

  const partsByMessage = loadPartsByMessage(
    db,
    ctx,
    sessionId,
    messageRows.map((m) => str(m.id)),
  );
  for (const messageRow of messageRows) {
    const mapped = mapMessage(messageRow, partsByMessage.get(str(messageRow.id)) ?? []);
    if (mapped) messages.push(mapped);
  }

  const filesTouched = deriveFilesTouched(messages);
  const firstModel =
    parseModelId(row.model) ??
    messages.find((m) => m.model)?.model ??
    str(row.agent) ??
    "unknown";

  // Session token columns win; legacy rows that only recorded per-message
  // tokens fall back to summing those messages.
  let totalTokens = tokensFromColumns(row) ?? {
    input: 0,
    output: 0,
    reasoning: 0,
    cacheRead: 0,
    cacheWrite: 0,
    total: 0,
  };
  if (totalTokens.total === 0) {
    const summed: TokenUsage = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
    for (const message of messages) {
      const t = message.tokens;
      if (!t) continue;
      summed.input += t.input;
      summed.output += t.output;
      summed.reasoning += t.reasoning;
      summed.cacheRead += t.cacheRead;
      summed.cacheWrite += t.cacheWrite;
      summed.total += t.total;
    }
    if (summed.total > 0) totalTokens = summed;
  }

  // Per-turn context size: a turn's own token total is its context footprint
  // (full history is resent each call); turns missing tokens inherit the
  // running total so the Context Window Fill chart has no gaps.
  let runningContext = 0;
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    if (message.tokens && message.tokens.total > 0) {
      runningContext += message.tokens.total;
      message.contextSize = message.tokens.total;
    } else if (runningContext > 0) {
      message.contextSize = runningContext;
    }
  }

  // Stored cost wins; when it is 0/missing (common for subscription
  // sessions) estimate locally — per-message estimates summed when present
  // (handles mixed-model sessions), else from session totals + primary model.
  const storedCost = num(row.cost);
  const messageCostSum = messages.reduce((sum, m) => sum + (m.estimatedCostUsd ?? 0), 0);
  const estimatedCostUsd =
    storedCost > 0
      ? storedCost
      : messageCostSum > 0
        ? messageCostSum
        : estimateCostUsd(firstModel || "unknown", totalTokens);

  return {
    id: sessionId,
    agent: "opencode",
    title: str(row.title) || str(row.slug) || "Untitled session",
    projectPath,
    startedAt: isoFromTimestamp(row.time_created ?? row.time_updated),
    updatedAt: isoFromTimestamp(row.time_updated ?? row.time_created),
    primaryModel: firstModel || "unknown",
    totalTokens,
    estimatedCostUsd,
    filesTouched,
    messages,
  };
}

/**
 * Load parts grouped by message. V2 `session_part` and V1 `part` (when it
 * has `session_id`) are fetched by session; V1 parts without that column are
 * fetched by message id. Column/table names come only from the fixed
 * introspected set above; all values are bound parameters.
 */
function loadPartsByMessage(
  db: DatabaseSync,
  ctx: MapSessionContext,
  sessionId: string,
  messageIds: string[],
): Map<string, Row[]> {
  const partsByMessage = new Map<string, Row[]>();
  if (!ctx.hasParts || !sessionId) return partsByMessage;
  let partRows: Row[] = [];
  if (ctx.partColumns.has("session_id")) {
    partRows = db
      .prepare(`SELECT * FROM ${ctx.partTable} WHERE session_id = ? ORDER BY ${ctx.partOrder}`)
      .all(sessionId) as unknown as Row[];
  } else if (ctx.partColumns.has("message_id") && messageIds.length > 0) {
    const placeholders = messageIds.map(() => "?").join(", ");
    partRows = db
      .prepare(
        `SELECT * FROM ${ctx.partTable} WHERE message_id IN (${placeholders}) ORDER BY ${ctx.partOrder}`,
      )
      .all(...messageIds) as unknown as Row[];
  } else {
    return partsByMessage;
  }
  for (const partRow of partRows) {
    const messageId = str(partRow.message_id);
    const existing = partsByMessage.get(messageId) ?? [];
    existing.push(partRow);
    partsByMessage.set(messageId, existing);
  }
  return partsByMessage;
}

function mapMessage(messageRow: Row, parts: Row[]): SessionMessage | null {
  const data = asRecord(messageRow.data) ?? {};
  const timeRecord = asRecord(data.time) ?? {};
  const timestamp = isoFromTimestamp(timeRecord.created ?? messageRow.time_created);
  const id = str(messageRow.id) || "message";
  // V2 carries the kind in the row `type`; V1 carries `role` in the JSON data.
  const type = str(messageRow.type) || str(data.role) || str(data.type);

  // Synthetic/compaction/system bookkeeping rows are not conversation turns.
  if (
    type === "synthetic" ||
    type === "compaction" ||
    type === "system" ||
    type === "idle" ||
    type === "agent-switched"
  ) {
    return null;
  }

  if (type === "user") {
    const text = cleanDisplayText(str(data.text)) || joinPartTexts(parts, "text");
    if (!text) return null;
    return { id, role: "user", timestamp, text, toolCalls: [] };
  }
  if (type !== "assistant") return null;

  const text = joinPartTexts(parts, "text") || cleanDisplayText(str(data.text));
  const reasoningText =
    joinPartTexts(parts, "reasoning") || str(data.reasoning) || undefined;
  const toolCalls: ToolCall[] = [];
  for (const part of parts) {
    if (partType(part) !== "tool") continue;
    toolCalls.push(mapToolCall(part, asRecord(part.data) ?? {}));
  }
  if (!text && !reasoningText && toolCalls.length === 0) return null;

  const message: SessionMessage = {
    id,
    role: "assistant",
    timestamp,
    text: text || "",
    toolCalls,
  };
  const model =
    parseModelId(data.model) ??
    parseModelId(data.modelID) ??
    parseModelId(data.modelId) ??
    parseModelId(messageRow.model);
  if (model) message.model = model;
  if (reasoningText) message.reasoning = reasoningText;
  const tokens = mapTokens(data.tokens) ?? tokensFromColumns(messageRow);
  if (tokens) {
    message.tokens = tokens;
    if (tokens.total > 0) message.contextSize = tokens.total;
  }
  // Stored per-message cost wins; estimate locally when it is 0/missing.
  const storedCost = typeof data.cost === "number" && data.cost > 0 ? data.cost : num(messageRow.cost);
  if (storedCost > 0) {
    message.estimatedCostUsd = storedCost;
  } else if (tokens) {
    message.estimatedCostUsd = estimateCostUsd(model ?? "unknown", tokens);
  } else if (typeof data.cost === "number") {
    message.estimatedCostUsd = data.cost;
  }
  return message;
}

function toolKindForFiles(name: string): "read" | "edit" | null {
  // Tolerate namespaced ids ("opencode.read", "fs:edit"): classify on the last segment.
  const segments = name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const last = segments[segments.length - 1] ?? "";
  if (last === "read" || last === "view" || last === "open" || last === "cat") return "read";
  if (
    last === "edit" ||
    last === "write" ||
    last === "patch" ||
    last === "apply" ||
    last === "append" ||
    last === "create" ||
    last === "multiedit" ||
    /(edit|write|patch|apply)/.test(last)
  ) {
    return "edit";
  }
  return null;
}

function deriveFilesTouched(messages: SessionMessage[]): AgentSession["filesTouched"] {
  const byPath = new Map<string, { path: string; reads: number; edits: number }>();
  for (const message of messages) {
    for (const call of message.toolCalls) {
      if (!call.filePath) continue;
      const kind = toolKindForFiles(call.name);
      if (!kind) continue;
      const path = toForwardSlashes(call.filePath);
      const entry = byPath.get(path) ?? { path, reads: 0, edits: 0 };
      if (kind === "edit") entry.edits += 1;
      else entry.reads += 1;
      byPath.set(path, entry);
    }
  }
  return [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
}
