import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { SessionMessage, TokenUsage, ToolCall } from "@tokenlens/shared";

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
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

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
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  if (typeof value === "string" && value.length > 0) {
    const parsed = new Date(value);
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

/** Expand `/mnt/c/Users/<user>/…` for every user dir that actually exists. */
export function wslExistingDirs(
  options: FileAdapterDiscoveryOptions,
  suffixParts: string[],
): string[] {
  const usersRoot = options.usersRootDir ?? "/mnt/c/Users";
  let users: string[];
  try {
    users = readdirSync(usersRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
  return users
    .map((user) => join(usersRoot, user, ...suffixParts))
    .filter((dir) => isExistingDir(dir));
}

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
  const found = new Set<string>();
  const walk = (dir: string, depth: number): void => {
    if (depth > MAX_WALK_DEPTH) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of [...entries].sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isSymbolicLink()) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile() && predicate(full)) {
        try {
          if (statSync(full).size <= MAX_LOG_FILE_BYTES) found.add(full);
        } catch {
          // Skip unreadable files.
        }
      }
    }
  };
  for (const root of roots) {
    if (isExistingFile(root)) {
      if (predicate(root)) found.add(root);
    } else if (isExistingDir(root)) {
      walk(root, 0);
    }
  }
  return [...found].sort();
}

/**
 * Read a JSONL file line-by-line, parsing each non-empty line in its own
 * try/catch: one corrupted line is skipped, the rest still parse.
 * Returns [] for missing/unreadable/oversized files.
 */
export function readJsonLines(path: string): unknown[] {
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
