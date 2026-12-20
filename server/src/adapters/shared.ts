import { closeSync, openSync, readSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import type { SessionMessage, TokenUsage, ToolCall } from "@tokenlens/shared";
import { canonicalPathKey, joinLoosePath } from "../platform/paths.ts";
import { readIncrementalLines, cursorForFile } from "../scanner/watcher.ts";
import type { ScanCursor } from "./types.ts";

/**
 * Shared helpers for the file-based adapters (Claude Code, Codex CLI,
 * Gemini CLI). Everything here is strictly read-only: directory listing,
 * stat, and file reads only. A missing/unreadable/exploding entry is
 * skipped, never thrown, so one bad log can never break the others.
 */

export type Row = Record<string, unknown>;

export interface FileAdapterDiscoveryOptions {
  /** Explicit scan roots (files or directories; aliases: rootDir, dirs). */
  roots?: string | string[];
  rootDir?: string | string[];
  dirs?: string | string[];
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  usersRootDir?: string;
  platform?: NodeJS.Platform;
  isWsl?: boolean;
}

export const MAX_LOG_FILE_BYTES = 64 * 1024 * 1024;
const MAX_WALK_DEPTH = 10;

export function toForwardSlashes(path: string): string {
  return path.replace(/\\/g, "/");
}

export function asRecord(value: unknown): Row | null {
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

export function str(value: unknown, fallback = ""): string {
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

export function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** Safe non-negative integer token count (NaN/negative -> 0). */
export function safeTokenCount(value: unknown): number { return num(value); }

export function sha256Id(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

function hasNonEmptyWal(dbPath: string): boolean {
  try {
    return statSync(`${dbPath}-wal`).size > 0;
  } catch {
    return false;
  }
}

function sleepSync(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch { /* runtime without SharedArrayBuffer */ }
}

/**
 * Open a SQLite database strictly read-only.
 *
 * Live agent databases frequently have non-empty `-wal` files (Kilo, Crush,
 * OpenCode). Opening with `immutable=1` would silently ignore committed WAL
 * frames and drop recent rows, so it is only used as a last-resort busy
 * fallback when there is no non-empty WAL. A normal read-only connection with
 * a busy timeout reads the WAL safely without writing to the source files.
 */
export function openReadOnlySqlite(dbPath: string): DatabaseSync {
  const tryOpen = (): DatabaseSync =>
    new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 });
  let lastError: unknown;
  for (const delay of [0, 25, 75]) {
    if (delay > 0) sleepSync(delay);
    try {
      return tryOpen();
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      if (!/busy|locked/i.test(message)) throw error;
    }
  }
  if (!hasNonEmptyWal(dbPath)) {
    try {
      return new DatabaseSync(`${pathToFileURL(dbPath).href}?mode=ro&immutable=1`, {
        readOnly: true,
        timeout: 1000,
      });
    } catch { /* preserve original busy error */ }
  }
  throw lastError instanceof Error ? lastError : new Error(`Unable to open SQLite read-only: ${dbPath}`);
}

export function sqliteTables(db: DatabaseSync): string[] {
  try {
    const rows = db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view')").all() as unknown as Row[];
    return rows.map((r) => str(r.name)).filter(Boolean);
  } catch { return []; }
}

export function sqliteColumns(db: DatabaseSync, table: string): string[] {
  try {
    const safe = table.replace(/[^A-Za-z0-9_]/g, "");
    const rows = db.prepare(`PRAGMA table_info(${safe})`).all() as unknown as Row[];
    return rows.map((r) => str(r.name)).filter(Boolean);
  } catch { return []; }
}

/**
 * Incremental JSONL reader honoring ScanCursor byteOffset+remainder.
 * Returns parsed rows; incomplete trailing line is held in cursor.remainder.
 */
export function readJsonLinesIncremental(
  filePath: string,
  previous?: ScanCursor | null,
): { rows: unknown[]; cursor: ScanCursor } {
  const { lines, cursor } = readIncrementalLines(filePath, previous ?? undefined);
  const rows: unknown[] = [];
  for (const line of lines) {
    try { rows.push(JSON.parse(line) as unknown); } catch { /* skip malformed */ }
  }
  return { rows, cursor };
}

export function cursorForJsonl(filePath: string, previous?: ScanCursor | null): ScanCursor {
  const { cursor } = readIncrementalLines(filePath, previous ?? undefined);
  return cursor;
}

export function fileCursor(filePath: string): ScanCursor { return cursorForFile(filePath); }
export { canonicalPathKey };

/** First finite numeric value among the given unknown fields. */
export function firstNum(record: Row, keys: string[]): number {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return 0;
}

export function isoFromTimestamp(value: unknown): string | null {
  if (typeof value === "number" && value > 0) {
    // Agent ledgers mix Unix seconds (Crush, several Python CLIs) and
    // Unix milliseconds (OpenCode/Kilo, JS exporters). Normalize both.
    const ms = value < 1e12 ? value * 1000 : value;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  if (typeof value === "string" && value.length > 0) {
    const trimmed = value.trim();
    if (/^\d{10,16}$/.test(trimmed)) {
      const numeric = Number(trimmed);
      if (Number.isFinite(numeric) && numeric > 0) {
        const ms = numeric < 1e12 ? numeric * 1000 : numeric;
        const date = new Date(ms);
        if (!Number.isNaN(date.getTime())) return date.toISOString();
      }
    }
    const parsed = new Date(trimmed);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  return null;
}

export function truncate(text: string, maxLength: number): string {
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

export function safeStringify(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return String(value);
  }
}

/** Strip leading injected system/background blocks from display text. */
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

export function isExistingFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function isExistingDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export function isWslEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.WSL_DISTRO_NAME?.trim());
}

export function resolveHomeDir(options: FileAdapterDiscoveryOptions): string {
  return options.homeDir || homedir();
}

/** Expand a leading `~` in an env override using the adapter's homeDir. */
export function expandHomeDirPath(raw: string | undefined, home: string): string | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  if (value === "~") return home;
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return joinLoosePath(home, ...value.slice(2).replace(/\\/g, "/").split("/"));
  }
  return value;
}

const SENSITIVE_DIR_NAMES = new Set([
  "credentials",
  "mcp-oauth",
]);

/**
 * Keep credential stores, OAuth token caches and API-key files out of every
 * directory walk. Matching is by path segment / basename only; no file is
 * opened to decide.
 */
export function isSensitiveFileName(name: string): boolean {
  const lower = name.toLowerCase();
  if (
    lower === "auth.json" ||
    lower === "auth.yaml" ||
    lower === "auth.yml" ||
    lower === ".env" ||
    lower.startsWith(".env.") ||
    lower === "secrets.yaml" ||
    lower === "secrets.yml" ||
    lower === "secrets.json" ||
    lower === "secret.json" ||
    lower === "id_rsa" ||
    lower === "id_ed25519" ||
    lower === "token.json" ||
    lower === "tokens.json" ||
    lower === "cookies" ||
    lower === "cookies.sqlite"
  ) return true;
  if (
    lower.includes("oauth") ||
    lower.includes("credential") ||
    lower.includes("api-key") ||
    lower.includes("api_key") ||
    lower.includes("apikey") ||
    lower.includes("secret") ||
    lower.includes("access-token") ||
    lower.includes("access_token") ||
    lower.includes("refresh-token") ||
    lower.includes("refresh_token") ||
    lower.includes("keychain") ||
    lower.includes("keyring")
  ) {
    return true;
  }
  if (
    lower === "credentials" ||
    lower === "credentials.json" ||
    lower === "credentials.sqlite" ||
    lower === "credentials.db" ||
    lower === "credential.json" ||
    lower === "device-key.json" ||
    lower === "device_key.json" ||
    lower === "oauth.json" ||
    lower === "oauth-tokens.json" ||
    lower === "oauth_tokens.json" ||
    lower === "api-key.json" ||
    lower === "api_keys.json" ||
    lower === "apikeys.json" ||
    lower === "api-keys.json"
  ) {
    return true;
  }
  if (lower.includes("auth-secrets") || lower.startsWith("mcp-oauth")) return true;
  if (
    lower.endsWith(".auth.json") ||
    lower.endsWith(".credentials.json") ||
    lower.endsWith(".secret.json") ||
    lower.endsWith(".secrets.json") ||
    lower.endsWith(".token") ||
    lower.endsWith("-tokens.json") ||
    lower.endsWith("_tokens.json") ||
    lower.endsWith("-token.json") ||
    lower.endsWith("_token.json") ||
    lower.endsWith(".pem") ||
    lower.endsWith(".key") ||
    lower.endsWith(".p12") ||
    lower.endsWith(".pfx") ||
    lower.endsWith(".jks")
  ) {
    return true;
  }
  return false;
}

/** Table names that may hold credentials / OAuth state and must never be read. */
export function isSensitiveSqliteTable(name: string): boolean {
  const lower = name.toLowerCase();
  if (/^(credentials?|accounts?|oauth|oauth_tokens?|auth|secrets?|api[_-]?keys?|keyring|keychain|tokens?)$/i.test(lower)) return true;
  if (lower.includes("credential") || lower.includes("oauth")) return true;
  return false;
}

export function isSensitivePath(path: string): boolean {
  const segments = path.replace(/\\/g, "/").split("/").filter(Boolean);
  for (const segment of segments) {
    const lower = segment.toLowerCase();
    if (SENSITIVE_DIR_NAMES.has(lower)) return true;
    if (isSensitiveFileName(segment)) return true;
  }
  return false;
}

/** Expand `/mnt/c/Users/<user>/…` for every user dir that actually exists. */
export function wslExistingDirs(
  options: FileAdapterDiscoveryOptions,
  suffixParts: string[],
): string[] {
  const usersRoot = options.usersRootDir ?? "/mnt/c/Users";
  const roots = [usersRoot];
  if (usersRoot === "/mnt/c/Users") {
    try {
      for (const entry of readdirSync("/mnt", { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^[a-zA-Z]$/.test(entry.name)) continue;
        if (entry.name.toLowerCase() === "c") continue;
        const candidate = `/mnt/${entry.name.toLowerCase()}/Users`;
        try { if (statSync(candidate).isDirectory()) roots.push(candidate); } catch { /* ignore */ }
      }
    } catch { /* no /mnt */ }
  }
  const out: string[] = [];
  for (const root of roots) {
    let users: string[];
    try {
      users = readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory()
          && !SYSTEM_WSL_USER_NAMES.has(entry.name.toLowerCase())
          && entry.name.toLowerCase() !== "desktop.ini")
        .map((entry) => entry.name)
        .sort();
    } catch { continue; }
    for (const user of users) {
      const dir = join(root, user, ...suffixParts);
      if (isExistingDir(dir) && !out.includes(dir)) out.push(dir);
    }
  }
  return out;
}

const SYSTEM_WSL_USER_NAMES = new Set(["all users", "default", "default user", "public"]);

/** Explicit roots from options (`roots` / `rootDir` / `dirs`), normalized to a list. */
export function explicitRoots(options: FileAdapterDiscoveryOptions): string[] {
  const raw: string[] = [];
  for (const value of [options.roots, options.rootDir, options.dirs]) {
    if (typeof value === "string" && value.trim()) raw.push(value.trim());
    if (Array.isArray(value)) {
      for (const entry of value) {
        if (typeof entry === "string" && entry.trim()) raw.push(entry.trim());
      }
    }
  }
  return [...new Set(raw)];
}

/**
 * Recursively collect files under the given roots (files may be roots
 * themselves). Sorted and de-duplicated; unreadable entries, symlinks,
 * and oversized files are skipped. Never throws.
 */
export function collectFiles(
  roots: string[],
  predicate: (path: string) => boolean,
): string[] {
  const found = new Map<string, string>();
  const visited = new Set<string>();
  const walk = (dir: string, depth: number): void => {
    if (depth > MAX_WALK_DEPTH) return;
    let real = dir;
    try { real = realpathSync(dir); } catch { /* ignore */ }
    if (isSensitivePath(real)) return;
    if (visited.has(real)) return;
    visited.add(real);
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of [...entries].sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(dir, entry.name);
      if (isSensitivePath(full) || isSensitiveFileName(entry.name)) continue;
      let entryIsDir = entry.isDirectory();
      let entryIsFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          const target = statSync(full);
          entryIsDir = target.isDirectory();
          entryIsFile = target.isFile();
        } catch {
          continue;
        }
      }
      let realFull = full;
      try { realFull = realpathSync(full); } catch { /* keep lexical */ }
      if (isSensitivePath(realFull)) continue;
      if (entryIsDir) {
        if (entry.name === "node_modules" || entry.name === ".git" || entry.name === ".pnpm-store") continue;
        walk(full, depth + 1);
      } else if (entryIsFile && predicate(full)) {
        try {
          if (statSync(full).size <= MAX_LOG_FILE_BYTES) {
            const key = canonicalPathKey(realFull);
            if (!found.has(key)) found.set(key, full);
          }
        } catch {
          // Skip unreadable files.
        }
      }
    }
  };
  for (const root of roots) {
    if (isSensitivePath(root) || isSensitiveFileName(basename(root))) continue;
    if (isExistingFile(root)) {
      if (predicate(root)) {
        let realRoot = root;
        try { realRoot = realpathSync(root); } catch { /* ignore */ }
        const key = canonicalPathKey(realRoot);
        if (!found.has(key)) found.set(key, root);
      }
    } else if (isExistingDir(root)) {
      walk(root, 0);
    }
  }
  return [...found.values()].sort();
}

/**
 * Read a JSONL file line-by-line, parsing each non-empty line in its own
 * try/catch: one corrupted line is skipped, the rest still parse.
 * Returns [] for missing/unreadable/oversized files.
 */
export function readJsonLines(path: string): unknown[] {
  if (isSensitivePath(path)) return [];
  let text: string;
  try {
    if (statSync(path).size > MAX_LOG_FILE_BYTES) return [];
    text = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  const values: unknown[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      values.push(JSON.parse(trimmed) as unknown);
    } catch {
      // Corrupted line: skip it, keep the rest of the session.
    }
  }
  return values;
}

/** Read a whole JSON file; null when missing/unreadable/malformed. */
export function readJsonFile(path: string): unknown {
  if (isSensitivePath(path)) return null;
  try {
    if (statSync(path).size > MAX_LOG_FILE_BYTES) return null;
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch {
    return null;
  }
}

/** Extract a file path from a tool-call input record (agent-specific key spellings). */
export function toolFilePath(input: Row | null | undefined): string | undefined {
  if (!input) return undefined;
  for (const key of ["file_path", "filePath", "path", "filepath", "file", "target_file", "filename"]) {
    const value = str(input[key]);
    if (value) return toForwardSlashes(value);
  }
  return undefined;
}

export function makeToolCall(fields: {
  id: string;
  name: string;
  input: unknown;
  outputPreview?: string;
  status?: ToolCall["status"];
  filePath?: string | undefined;
}): ToolCall {
  const call: ToolCall = {
    id: fields.id || "tool",
    name: fields.name || "tool",
    status: fields.status ?? "ok",
    inputPreview: truncate(safeStringify(fields.input ?? ""), 1000),
    outputPreview: truncate(fields.outputPreview ?? "", 2000),
  };
  if (fields.filePath) call.filePath = toForwardSlashes(fields.filePath);
  return call;
}

/**
 * Classify a tool name as a file read or edit. Token-based so it covers
 * every agent's spellings: Read/Edit/Write/MultiEdit (Claude),
 * read_file/replace/write_file (Gemini), apply_patch (Codex), read/edit/write (OpenCode).
 */
export function toolKindForFiles(name: string): "read" | "edit" | null {
  const tokens = name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const joined = tokens.join("_");
  if (
    /(^|_)(edit|write|patch|apply|replace|insert|create|append|multiedit)/.test(joined) ||
    joined.includes("edit") ||
    joined.includes("write") ||
    joined.includes("patch")
  ) {
    return "edit";
  }
  if (tokens.some((t) => t === "read" || t === "view" || t === "open" || t === "cat")) {
    return "read";
  }
  return null;
}

export function deriveFilesTouched(messages: SessionMessage[]): AgentSessionFiles {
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

export type AgentSessionFiles = Array<{ path: string; reads: number; edits: number }>;

export function emptyTokens(): TokenUsage {
  return { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
}

export function addTokens(target: TokenUsage, source: TokenUsage | undefined): TokenUsage {
  if (!source) return target;
  target.input += source.input;
  target.output += source.output;
  target.reasoning += source.reasoning;
  target.cacheRead += source.cacheRead;
  target.cacheWrite += source.cacheWrite;
  target.total += source.total;
  return target;
}

export function sumMessageTokens(messages: SessionMessage[]): TokenUsage {
  const total = emptyTokens();
  for (const message of messages) addTokens(total, message.tokens);
  return total;
}

/**
 * Per-turn context sizes for the Context Window Fill chart: a turn's own
 * token total is its context footprint (full history is resent per call);
 * turns without token records inherit the running total so the chart has
 * no gaps.
 */
export function applyContextSizes(messages: SessionMessage[]): void {
  let running = 0;
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    if (message.tokens && message.tokens.total > 0) {
      running += message.tokens.total;
      message.contextSize = message.tokens.total;
    } else if (running > 0) {
      message.contextSize = running;
    }
  }
}

/** One-line title from the first user prompt (fallback for agents without titles). */
export function titleFromFirstUser(messages: SessionMessage[], fallback = "Untitled session"): string {
  const first = messages.find((m) => m.role === "user" && m.text.trim());
  if (!first) return fallback;
  const oneLine = first.text.replace(/\s+/g, " ").trim();
  return truncate(oneLine, 80) || fallback;
}

export function baseName(path: string): string {
  return basename(path.replace(/\\/g, "/"));
}

import type { AgentSession, NormalizedUsage } from "@tokenlens/shared";
import { estimateCostUsd, inferProvider } from "../pricing.ts";
import { stableRecordId } from "../scanner/dedup.ts";
import { getAgentName, normalizeLegacyAgentId } from "@tokenlens/shared";

/** Derive NormalizedUsage[] from parsed sessions (per assistant message with tokens). */
export function usageFromSessions(sessions: AgentSession[], sourcePathFor?: (s: AgentSession) => string): NormalizedUsage[] {
  const out: NormalizedUsage[] = [];
  for (const s of sessions) {
    const agentId = normalizeLegacyAgentId(s.agent) ?? s.agent;
    let emitted = false;
    s.messages.forEach((m, idx) => {
      if (!m.tokens || m.tokens.total <= 0) return;
      emitted = true;
      const model = m.model ?? s.primaryModel;
      const provider = m.provider ?? s.provider ?? inferProvider(model);
      const cost = m.estimatedCostUsd ?? estimateCostUsd(model, m.tokens);
      out.push({
        id: stableRecordId({ agentId, sessionId: s.id, messageId: m.id, sequenceKey: `${idx}:${m.id}` }),
        agentId: agentId as never, agentName: getAgentName(agentId), sessionId: s.id,
        messageId: m.id, ...(model ? { model } : {}), ...(provider ? { provider } : {}),
        timestamp: m.timestamp,
        inputTokens: m.tokens.input, outputTokens: m.tokens.output,
        cacheReadTokens: m.tokens.cacheRead, cacheWriteTokens: m.tokens.cacheWrite,
        reasoningTokens: m.tokens.reasoning, totalTokens: m.tokens.total,
        cost, costAccounting: "locally-estimated" as const,
        accounting: m.accounting ?? s.accounting ?? "provider-reported",
        granularity: "message", sourcePath: sourcePathFor?.(s) ?? "",
      });
    });
    if (!emitted && s.totalTokens.total > 0) {
      const model = s.primaryModel && s.primaryModel !== "unknown" ? s.primaryModel : undefined;
      out.push({
        id: stableRecordId({ agentId, sessionId: s.id, sequenceKey: "session-total" }),
        agentId: agentId as never, agentName: getAgentName(agentId), sessionId: s.id,
        ...(model ? { model } : {}), ...(s.provider ? { provider: s.provider } : (model && inferProvider(model) ? { provider: inferProvider(model) } : {})),
        timestamp: s.updatedAt || s.startedAt,
        inputTokens: s.totalTokens.input, outputTokens: s.totalTokens.output,
        cacheReadTokens: s.totalTokens.cacheRead, cacheWriteTokens: s.totalTokens.cacheWrite,
        reasoningTokens: s.totalTokens.reasoning, totalTokens: s.totalTokens.total,
        cost: s.estimatedCostUsd, costAccounting: "locally-estimated" as const,
        accounting: s.accounting ?? "provider-reported", granularity: "session",
        sourcePath: sourcePathFor?.(s) ?? "",
      });
    }
  }
  return out;
}

export function cursorsForFiles(files: string[], previous?: Record<string, ScanCursor>): Record<string, ScanCursor> {
  const out: Record<string, ScanCursor> = {};
  void previous;
  for (const f of files) {
    const c = cursorForFile(f);
    out[c.canonicalPath] = c;
  }
  return out;
}
