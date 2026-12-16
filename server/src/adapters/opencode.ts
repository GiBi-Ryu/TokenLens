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

/**
 * OpenCode adapter (read-only).
 *
 * Database discovery order:
 *   1. Native Linux/WSL home: ~/.local/share/opencode/opencode.db
 *      (then $XDG_DATA_HOME/opencode/opencode.db when XDG_DATA_HOME is set)
 *   2. WSL fallback — only when process.env.WSL_DISTRO_NAME is set and no
 *      Linux-home database was found:
 *        /mnt/c/Users/<user>/AppData/Local/opencode/opencode.db
 *        /mnt/c/Users/<user>/.local/share/opencode/opencode.db
 *
 * The database is only ever opened read-only (`DatabaseSync` with
 * `readOnly: true`); discovery itself is stat/readdir only. Nothing in this
 * adapter writes to, migrates, or mutates the source database.
 */

export interface OpenCodeDiscoveryOptions {
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  usersRootDir?: string;
}

export type OpenCodeDbSource = "linux" | "wsl-windows";

export interface OpenCodeDbDiscovery {
  dbPath: string | null;
  source: OpenCodeDbSource | null;
  candidatesChecked: string[];
  wslFallbackScanned: boolean;
}

const LINUX_DB_PARTS = [".local", "share", "opencode", "opencode.db"] as const;
const DEFAULT_WSL_USERS_ROOT = "/mnt/c/Users";

function isExistingFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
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

  const env = options.env ?? process.env;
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
    return new DatabaseSync(dbPath, { readOnly: true });
  }
  const discovery = discoverOpenCodeDb();
  if (!discovery.dbPath) {
    throw new Error(
      `OpenCode database not found. Checked: ${discovery.candidatesChecked.join(", ") || "(no candidates)"}`,
    );
  }
  return new DatabaseSync(discovery.dbPath, { readOnly: true });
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
    if (value) return value;
  }
  return undefined;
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

function joinPartTexts(parts: Row[], type: string): string {
  const texts: string[] = [];
  for (const part of parts) {
    if (str(part.type) !== type) continue;
    const data = asRecord(part.data) ?? {};
    const text = str(data.text);
    if (text) texts.push(text);
  }
  return texts.join("\n");
}

export interface ListOpenCodeSessionsOptions extends OpenCodeDiscoveryOptions {
  dbPath?: string;
  limit?: number;
}

/**
 * List OpenCode sessions from the discovered database, mapped to the shared
 * AgentSession shape. Best-effort over the current `session_v2` schema:
 * unknown schemas yield [] rather than throwing. Read-only.
 */
export function listOpenCodeSessions(
  options: ListOpenCodeSessionsOptions = {},
): AgentSession[] {
  const dbPath = options.dbPath ?? findOpenCodeDbPath(options);
  if (!dbPath) return [];
  const db = openOpenCodeDbReadOnly(dbPath);
  try {
    const tables = tableNames(db);
    if (!tables.has("session_v2")) return [];
    const sessionColumns = tableColumns(db, "session_v2");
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
      .prepare(`SELECT * FROM session_v2 ORDER BY ${orderColumn} DESC${limitClause}`)
      .all() as unknown as Row[];

    const projectWorktrees = new Map<string, string>();
    if (tables.has("project") && tableColumns(db, "project").has("worktree")) {
      const projectRows = db
        .prepare("SELECT id, worktree FROM project")
        .all() as unknown as Row[];
      for (const row of projectRows) {
        const worktree = str(row.worktree);
        if (worktree) projectWorktrees.set(str(row.id), worktree);
      }
    }

    const hasMessages = tables.has("session_message");
    const hasParts = tables.has("session_part");
    const messageColumns = hasMessages ? tableColumns(db, "session_message") : new Set<string>();
    const partColumns = hasParts ? tableColumns(db, "session_part") : new Set<string>();
    const messageOrder = messageColumns.has("seq")
      ? "seq ASC, time_created ASC"
      : "time_created ASC";
    const partOrder = partColumns.has("ordinal")
      ? "ordinal ASC, time_created ASC"
      : "time_created ASC";

    return sessionRows.map((sessionRow) =>
      mapSession(db, sessionRow, {
        hasMessages,
        hasParts,
        messageOrder,
        partOrder,
        projectWorktrees,
      }),
    );
  } finally {
    db.close();
  }
}

export function getOpenCodeSessionById(
  id: string,
  options: ListOpenCodeSessionsOptions = {},
): AgentSession | undefined {
  return listOpenCodeSessions(options).find((session) => session.id === id);
}

interface MapSessionContext {
  hasMessages: boolean;
  hasParts: boolean;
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
  const projectPath =
    str(row.directory) || str(row.path) || (projectId ? (ctx.projectWorktrees.get(projectId) ?? "") : "");

  const partsByMessage = new Map<string, Row[]>();
  if (ctx.hasParts && sessionId) {
    const partRows = db
      .prepare(`SELECT * FROM session_part WHERE session_id = ? ORDER BY ${ctx.partOrder}`)
      .all(sessionId) as unknown as Row[];
    for (const partRow of partRows) {
      const messageId = str(partRow.message_id);
      const existing = partsByMessage.get(messageId) ?? [];
      existing.push(partRow);
      partsByMessage.set(messageId, existing);
    }
  }

  const messages: SessionMessage[] = [];
  if (ctx.hasMessages && sessionId) {
    const messageRows = db
      .prepare(`SELECT * FROM session_message WHERE session_id = ? ORDER BY ${ctx.messageOrder}`)
      .all(sessionId) as unknown as Row[];
    for (const messageRow of messageRows) {
      const mapped = mapMessage(messageRow, partsByMessage.get(str(messageRow.id)) ?? []);
      if (mapped) messages.push(mapped);
    }
  }

  const filesTouched = deriveFilesTouched(messages);
  const firstModel =
    parseModelId(row.model) ??
    messages.find((m) => m.model)?.model ??
    str(row.agent) ??
    "unknown";
  const cacheRead = num(row.tokens_cache_read);
  const cacheWrite = num(row.tokens_cache_write);
  const input = num(row.tokens_input);
  const output = num(row.tokens_output);
  const reasoning = num(row.tokens_reasoning);

  return {
    id: sessionId,
    agent: "opencode",
    title: str(row.title) || str(row.slug) || "Untitled session",
    projectPath,
    startedAt: isoFromTimestamp(row.time_created ?? row.time_updated),
    updatedAt: isoFromTimestamp(row.time_updated ?? row.time_created),
    primaryModel: firstModel || "unknown",
    totalTokens: {
      input,
      output,
      reasoning,
      cacheRead,
      cacheWrite,
      total: input + output + reasoning + cacheRead + cacheWrite,
    },
    estimatedCostUsd: num(row.cost),
    filesTouched,
    messages,
  };
}

function mapMessage(messageRow: Row, parts: Row[]): SessionMessage | null {
  const data = asRecord(messageRow.data) ?? {};
  const timeRecord = asRecord(data.time) ?? {};
  const timestamp = isoFromTimestamp(timeRecord.created ?? messageRow.time_created);
  const id = str(messageRow.id) || "message";
  const type = str(messageRow.type) || str(data.type);

  if (type === "user") {
    const text = str(data.text) || joinPartTexts(parts, "text");
    if (!text) return null;
    return { id, role: "user", timestamp, text, toolCalls: [] };
  }
  if (type !== "assistant") return null;

  const text = joinPartTexts(parts, "text") || str(data.text);
  const reasoningText =
    joinPartTexts(parts, "reasoning") || str(data.reasoning) || undefined;
  const toolCalls: ToolCall[] = [];
  for (const part of parts) {
    if (str(part.type) !== "tool") continue;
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
  const model = parseModelId(data.model);
  if (model) message.model = model;
  if (reasoningText) message.reasoning = reasoningText;
  const tokens = mapTokens(data.tokens);
  if (tokens) {
    message.tokens = tokens;
    if (tokens.total > 0) message.contextSize = tokens.total;
  }
  if (typeof data.cost === "number") message.estimatedCostUsd = data.cost;
  return message;
}

function deriveFilesTouched(messages: SessionMessage[]): AgentSession["filesTouched"] {
  const byPath = new Map<string, { path: string; reads: number; edits: number }>();
  for (const message of messages) {
    for (const call of message.toolCalls) {
      if (!call.filePath) continue;
      const name = call.name.toLowerCase();
      const isEdit = /edit|write|patch|apply/.test(name);
      const isRead = name === "read" || name === "view" || name === "open";
      if (!isEdit && !isRead) continue;
      const entry = byPath.get(call.filePath) ?? { path: call.filePath, reads: 0, edits: 0 };
      if (isEdit) entry.edits += 1;
      else entry.reads += 1;
      byPath.set(call.filePath, entry);
    }
  }
  return [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
}
