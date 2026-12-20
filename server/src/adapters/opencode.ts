import { readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  AgentId,
  AgentSession,
  SessionMessage,
  TokenUsage,
  ToolCall,
} from "@tokenlens/shared";
import { estimateCostUsd } from "../pricing.ts";
import { probeAgentInstallation } from "../platform/binary.ts";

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
  isWsl?: boolean;
  platform?: NodeJS.Platform;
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

function isExistingDirOrFile(path: string): boolean {
  try {
    const st = statSync(path);
    return st.isFile() || st.isDirectory();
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
  const sqliteDb = env.OPENCODE_SQLITE_DB?.trim();
  if (sqliteDb) {
    const derived = sqliteDb.endsWith(".db")
      ? [sqliteDb]
      : [join(sqliteDb, "opencode.db"), join(sqliteDb, "opencode", "opencode.db")];
    for (const candidate of derived) if (!candidates.includes(candidate)) candidates.push(candidate);
  }
  const storageRoot = env.OPENCODE_STORAGE_ROOT?.trim();
  if (storageRoot) {
    const derived = [
      join(storageRoot, "opencode.db"),
      join(storageRoot, "opencode", "opencode.db"),
    ];
    for (const candidate of derived) if (!candidates.includes(candidate)) candidates.push(candidate);
  }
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
  const wsl = options.isWsl ?? (options.homeDir === undefined && options.usersRootDir === undefined
    ? detectWsl(env as Record<string, string | undefined>)
    : isWslEnvironment(env));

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

  if (wsl) {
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

// --- Expanded 9-source + multi-channel + legacy JSON discovery ---
import { existsSync, readFileSync as _rfs, readdirSync as _rds } from "node:fs";
import { opencodeDataDirs as _ocDirs, createDiscoveryContext, canonicalPathKey as _ckOC, platformJoin as _pj, detectWsl } from "../platform/paths.ts";
import { collectFiles as _collectOC, readJsonFile as _readJson, usageFromSessions as _usageOC, cursorsForFiles as _cursorsOC, asRecord as _asRecOC, str as _strOC, num as _numOC, openReadOnlySqlite } from "./shared.ts";
import type { DiscoveryContext as _DCtxOC } from "../platform/paths.ts";

function optsToCtx(options: OpenCodeDiscoveryOptions = {}): _DCtxOC {
  const env = options.env ?? process.env;
  const wsl = options.isWsl ?? (options.homeDir === undefined && options.usersRootDir === undefined
    ? detectWsl(env as Record<string, string | undefined>)
    : isWslEnvironment(env));
  return createDiscoveryContext({
    platform: options.platform ?? process.platform,
    ...(options.homeDir ? { homedir: options.homeDir } : {}),
    ...(options.env ? { env: env as Record<string, string | undefined> } : {}),
    ...(options.usersRootDir ? { wslUsersRoot: options.usersRootDir } : {}),
    isWsl: wsl,
  });
}

/** All 9 OpenCode data dir candidates (dirs, not db files). */
export function opencodeAllDataDirs(options: OpenCodeDiscoveryOptions = {}): string[] {
  return _ocDirs(optsToCtx(options));
}
export const opencodeCandidateDirs = opencodeAllDataDirs;

/** Discover every existing opencode.db + opencode-*.db across all data dirs. */
export function discoverOpenCodeDbs(options: OpenCodeDiscoveryOptions = {}): string[] {
  const out: string[] = [];
  const env = options.env ?? process.env;
  const envDb = env.OPENCODE_DB?.trim();
  if (envDb && isExistingFile(envDb) && !out.includes(envDb)) out.push(envDb);
  for (const dir of opencodeAllDataDirs(options)) {
    // dir may itself be a db file (OPENCODE_DB / TOKENLENS_DIR file form)
    if (isExistingFile(dir) && dir.endsWith(".db")) { if (!out.includes(dir)) out.push(dir); continue; }
    if (!existsSync(dir)) continue;
    // opencode.db first, then release channels deterministically
    const primary = _pj(optsToCtx(options), dir, "opencode.db");
    if (isExistingFile(primary) && !out.includes(primary)) out.push(primary);
    try {
      const entries = _rds(dir).filter((n) => /^opencode(-[A-Za-z0-9_-]+)?\.db$/i.test(n) && n !== "opencode.db").sort();
      for (const e of entries) { const p = _pj(optsToCtx(options), dir, e); if (isExistingFile(p) && !out.includes(p)) out.push(p); }
    } catch { /* ignore */ }
    // nested opencode/ subdir form from env overrides
    const nested = _pj(optsToCtx(options), dir, "opencode", "opencode.db");
    if (isExistingFile(nested) && !out.includes(nested)) out.push(nested);
  }
  // legacy single-db fallback (tests with homeDir fixtures)
  const legacy = findOpenCodeDbPath(options);
  if (legacy && !out.includes(legacy)) out.push(legacy);
  return out;
}

/** Parse legacy JSON storage: storage/session/<proj>/<ses>.json + message/part trees. */
export function listLegacyOpenCodeJsonSessions(options: OpenCodeDiscoveryOptions = {}): AgentSession[] {
  const sessions: AgentSession[] = [];
  for (const dir of opencodeAllDataDirs(options)) {
    const ctx = optsToCtx(options);
    const storageCandidates = /[/\\]storage[/\\]?$/i.test(dir)
      ? [dir]
      : [_pj(ctx, dir, "storage"), dir];
    const storage = storageCandidates.find((candidate) => existsSync(candidate));
    if (!storage) continue;
    // session files anywhere under storage/session
    const sessionFiles = _collectOC([_pj(ctx, storage, "session")], (p) => p.endsWith(".json"));
    const messageFiles = _collectOC([_pj(ctx, storage, "message")], (p) => p.endsWith(".json"));
    // group messages by sessionID field if present
    const bySession = new Map<string, unknown[]>();
    for (const mf of messageFiles) {
      const rec = _asRecOC(_readJson(mf));
      if (!rec) continue;
      const sid = _strOC(rec.sessionID) || _strOC(rec.sessionId) || _strOC(rec.session_id);
      if (!sid) continue;
      const arr = bySession.get(sid) ?? []; arr.push(rec); bySession.set(sid, arr);
    }
    for (const sf of sessionFiles) {
      const rec = _asRecOC(_readJson(sf));
      if (!rec) continue;
      const sid = _strOC(rec.id) || sf.split(/[\\/]/).pop()?.replace(/\.json$/i, "") || "";
      if (!sid) continue;
      const msgsRaw = Array.isArray(rec.messages) ? rec.messages : (bySession.get(sid) ?? []);
      const messages: SessionMessage[] = [];
      for (const raw of msgsRaw) {
        const m = _asRecOC(raw);
        if (!m) continue;
        const role = _strOC(m.role) === "user" ? "user" : "assistant";
        const tokensRec = _asRecOC(m.tokens) ?? _asRecOC(m.usage);
        let tokens: TokenUsage | undefined;
        if (tokensRec) {
          const cache = _asRecOC(tokensRec.cache) ?? {};
          const inp = _numOC(tokensRec.input ?? tokensRec.input_tokens ?? tokensRec.prompt_tokens);
          const outp = _numOC(tokensRec.output ?? tokensRec.output_tokens ?? tokensRec.completion_tokens);
          const reasoning = _numOC(tokensRec.reasoning ?? tokensRec.reasoning_tokens);
          const cr = _numOC(cache.read ?? tokensRec.cacheRead ?? tokensRec.cache_read_input_tokens);
          const cw = _numOC(cache.write ?? tokensRec.cacheWrite ?? tokensRec.cache_creation_input_tokens);
          tokens = { input: inp, output: outp, reasoning, cacheRead: cr, cacheWrite: cw, total: inp + outp + reasoning + cr + cw };
        }
        const text = typeof m.content === "string" ? m.content : _strOC(m.text) || _strOC(Array.isArray(m.content) ? _asRecOC(m.content[0])?.text : undefined);
        const msg: SessionMessage = {
          id: _strOC(m.id) || `legacy-${messages.length}`,
          role, timestamp: isoFromTimestamp(m.time_created ?? m.timestamp ?? m.createdAt),
          text, toolCalls: [],
          ...(tokens && tokens.total > 0 ? { tokens } : {}),
        };
        if (tokens) msg.estimatedCostUsd = estimateCostUsd(_strOC(m.model) || "unknown", tokens);
        messages.push(msg);
      }
      if (messages.length === 0) continue;
      const total = messages.reduce((acc, m) => { if (m.tokens) { acc.input += m.tokens.input; acc.output += m.tokens.output; acc.reasoning += m.tokens.reasoning; acc.cacheRead += m.tokens.cacheRead; acc.cacheWrite += m.tokens.cacheWrite; acc.total += m.tokens.total; } return acc; }, { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 } as TokenUsage);
      sessions.push({
        id: sid, agent: "opencode",
        title: _strOC(rec.title) || _strOC(rec.name) || "OpenCode (legacy JSON)",
        projectPath: toForwardSlashes(_strOC(rec.directory) || _strOC(rec.projectPath) || _strOC(rec.cwd) || ""),
        startedAt: messages[0]!.timestamp, updatedAt: messages[messages.length - 1]!.timestamp,
        primaryModel: _strOC(_asRecOC(rec.model)?.id) || _strOC(rec.model) || messages.find((m) => m.tokens)?.model || "unknown",
        totalTokens: total,
        estimatedCostUsd: messages.reduce((s2, m) => s2 + (m.estimatedCostUsd ?? 0), 0),
        filesTouched: [], messages,
      });
    }
  }
  return sessions;
}

/** All OpenCode sessions across every DB channel + legacy JSON, deduped by session id (more messages wins). */
export function listAllOpenCodeSessions(options: ListOpenCodeSessionsOptions = {}): AgentSession[] {
  const byId = new Map<string, AgentSession>();
  const add = (s: AgentSession) => {
    const ex = byId.get(s.id);
    if (!ex || s.messages.length > ex.messages.length || s.totalTokens.total > ex.totalTokens.total) byId.set(s.id, s);
  };
  const dbs = options.dbPath ? [options.dbPath] : discoverOpenCodeDbs(options);
  for (const db of dbs) {
    try { for (const s of listOpenCodeSessions({ ...options, dbPath: db })) add(s); } catch { /* one bad channel must not block others */ }
  }
  try { for (const s of listLegacyOpenCodeJsonSessions(options)) add(s); } catch { /* ignore */ }
  return [...byId.values()];
}

/** Open the OpenCode database strictly read-only. Throws when no DB is found. */
export function openOpenCodeDbReadOnly(dbPath?: string): DatabaseSync {
  if (dbPath !== undefined) {
    if (!isExistingFile(dbPath)) {
      throw new Error(`OpenCode database not found at ${dbPath}`);
    }
    return openReadOnlySqlite(dbPath);
  }
  const discovery = discoverOpenCodeDb();
  if (!discovery.dbPath) {
    throw new Error(
      `OpenCode database not found. Checked: ${discovery.candidatesChecked.join(", ") || "(no candidates)"}`,
    );
  }
  return openReadOnlySqlite(discovery.dbPath);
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
    const date = new Date(value < 1e12 ? value * 1000 : value);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  if (typeof value === "string" && value.length > 0) {
    const trimmed = value.trim();
    const numeric = /^\d{10,16}$/.test(trimmed) ? Number(trimmed) : NaN;
    const parsed = Number.isFinite(numeric)
      ? new Date(numeric < 1e12 ? numeric * 1000 : numeric)
      : new Date(value);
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
  /** Product id to attribute parsed rows to (default: opencode). */
  agentId?: AgentId;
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
  const agentId: AgentId = options.agentId ?? "opencode";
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
        agentId,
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
  agentId: AgentId;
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
    agent: ctx.agentId,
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

// --- AgentAdapter conformance ---
import type { AgentAdapter, AdapterScanResult, DiscoveryContext } from "./types.ts";
export const opencodeAdapter: AgentAdapter = {
  id: "opencode", name: "OpenCode", adapterKey: "opencode-sqlite", capability: "full-replay-and-tokens",
  async detect(ctx) {
    const opts: OpenCodeDiscoveryOptions = { homeDir: ctx.homedir, env: ctx.env as NodeJS.ProcessEnv, usersRootDir: ctx.wslUsersRoot, isWsl: ctx.isWsl, platform: ctx.platform };
    const dbs = discoverOpenCodeDbs(opts);
    const legacy = listLegacyOpenCodeJsonSessions(opts);
    const hasAny = dbs.length > 0 || legacy.length > 0;
    const sessions = hasAny ? listAllOpenCodeSessions(opts) : [];
    const usage = _usageOC(sessions);
    const install = probeAgentInstallation(ctx, "opencode");
    if (!hasAny && install.installed) {
      return { agentId: "opencode", installed: true, status: "detected-no-usage", capability: "full-replay-and-tokens", detectedPaths: [], reason: "OpenCode CLI/desktop installed; 0 local sessions found yet" };
    }
    const legacyDirs = legacy.length ? opencodeAllDataDirs(opts).filter((d) => isExistingDirOrFile(d)) : [];
    return { agentId: "opencode", installed: hasAny || install.installed, status: !hasAny ? "not-installed" : usage.length ? "active" : "detected-no-usage", capability: "full-replay-and-tokens", detectedPaths: [...new Set([...dbs, ...legacyDirs])], ...(hasAny && !usage.length ? { reason: "OpenCode storage found; 0 sessions with provider-reported tokens" } : {}) };
  },
  async discoverSources(ctx) {
    const opts: OpenCodeDiscoveryOptions = { homeDir: ctx.homedir, env: ctx.env as NodeJS.ProcessEnv, usersRootDir: ctx.wslUsersRoot, isWsl: ctx.isWsl, platform: ctx.platform };
    return discoverOpenCodeDbs(opts).map((p) => {
      const ch = /opencode-([^/]+)\.db$/i.exec(p.replace(/\\/g, "/"))?.[1];
      return { path: p, canonicalPath: _ckOC(p), kind: "sqlite" as const, origin: (ctx.env.OPENCODE_DB?.trim() === p || ctx.env.TOKENLENS_DIR ? "env-override" : ctx.isWsl && p.startsWith("/mnt/") ? "wsl-windows" : ctx.platform === "darwin" ? "macos" : ctx.platform === "win32" ? "windows" : "linux") as never, ...(ch ? { channel: ch } : {}) };
    });
  },
  async scan(ctx, previousCursors) {
    void previousCursors;
    const opts: OpenCodeDiscoveryOptions = { homeDir: ctx.homedir, env: ctx.env as NodeJS.ProcessEnv, usersRootDir: ctx.wslUsersRoot, isWsl: ctx.isWsl, platform: ctx.platform };
    const dbs = discoverOpenCodeDbs(opts);
    const sessions = listAllOpenCodeSessions(opts);
    return { usageRecords: _usageOC(sessions, () => dbs[0] ?? ""), sessions, cursors: _cursorsOC(dbs), warnings: [] } satisfies AdapterScanResult;
  },
};
export function createOpenCodeAdapter(): AgentAdapter { return opencodeAdapter; }
