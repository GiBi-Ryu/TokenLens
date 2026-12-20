import { readdirSync, statSync } from "node:fs";
import type { AgentId, AgentSession, NormalizedUsage, SessionMessage, TokenUsage } from "@tokenlens/shared";
import { getAgentName } from "@tokenlens/shared";
import {
  appDataDir,
  canonicalPathKey,
  expandHomePath,
  localAppDataDir,
  macAppSupport,
  platformJoin,
  userProfileDir,
  wslUserDirs,
  xdgConfigHome,
  xdgDataHome,
  type DiscoveryContext,
} from "../platform/paths.ts";
import { probeAgentInstallation } from "../platform/binary.ts";
import { estimateCostUsd } from "../pricing.ts";
import { stableRecordId } from "../scanner/dedup.ts";
import {
  applyContextSizes,
  asRecord,
  cursorsForFiles,
  deriveFilesTouched,
  emptyTokens,
  isExistingDir,
  isExistingFile,
  isSensitiveFileName,
  isSensitivePath,
  isoFromTimestamp,
  openReadOnlySqlite,
  readJsonFile,
  sqliteTables,
  str,
  titleFromFirstUser,
  toForwardSlashes,
  truncate,
  type Row,
} from "./shared.ts";
import { parseGenericFile, parseSqliteDb, pathOrigin, tokensFromUsageRecord, usageRecordToNormalized } from "./generic.ts";
import type { AgentAdapter, AdapterScanResult } from "./types.ts";

function pushUnique(out: string[], value: string | undefined): void {
  if (value && !out.includes(value)) out.push(value);
}

function joinLoose(dir: string, ...parts: string[]): string {
  return [dir.replace(/[\\/]+$/, ""), ...parts].join("/");
}

function dedupe(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const key = canonicalPathKey(value);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

/** Codebuff/Freebuff CLI config roots. Env overrides are additive and win in order. */
export function codebuffCliRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const cass = ctx.env.CASS_CODEBUFF_DATA_ROOT?.trim();
  if (cass) {
    const expanded = expandHomePath(ctx, cass);
    out.push(expanded, joinLoose(expanded, "projects"), joinLoose(expanded, "manicode", "projects"));
  }
  const freebuffConfig = ctx.env.FREEBUFF_CONFIG_DIR?.trim();
  if (freebuffConfig) {
    const expanded = expandHomePath(ctx, freebuffConfig);
    out.push(expanded, joinLoose(expanded, "projects"));
  }
  out.push(platformJoin(ctx, ctx.homedir, ".config", "manicode"));
  out.push(joinLoose(platformJoin(ctx, ctx.homedir, ".config", "manicode"), "projects"));
  out.push(platformJoin(ctx, userProfileDir(ctx), ".config", "manicode"));
  out.push(platformJoin(ctx, userProfileDir(ctx), ".config", "manicode", "projects"));
  out.push(platformJoin(ctx, xdgConfigHome(ctx), "manicode"));
  out.push(joinLoose(platformJoin(ctx, xdgConfigHome(ctx), "manicode"), "projects"));
  out.push(platformJoin(ctx, appDataDir(ctx), "manicode"));
  out.push(platformJoin(ctx, appDataDir(ctx), "manicode", "projects"));
  out.push(platformJoin(ctx, localAppDataDir(ctx), "manicode"));
  out.push(platformJoin(ctx, localAppDataDir(ctx), "manicode", "projects"));
  if (ctx.platform === "darwin") {
    out.push(platformJoin(ctx, macAppSupport(ctx), "manicode"));
    out.push(platformJoin(ctx, macAppSupport(ctx), "manicode", "projects"));
  }
  // Backward-compatible legacy Codebuff roots.
  out.push(platformJoin(ctx, ctx.homedir, ".codebuff"));
  out.push(platformJoin(ctx, ctx.homedir, ".config", "codebuff"));
  if (ctx.isWsl) {
    for (const d of wslUserDirs(ctx, [".config", "manicode"])) pushUnique(out, d);
    for (const d of wslUserDirs(ctx, [".config", "manicode", "projects"])) pushUnique(out, d);
    for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "manicode"])) pushUnique(out, d);
    for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "manicode", "projects"])) pushUnique(out, d);
    for (const d of wslUserDirs(ctx, ["AppData", "Local", "manicode"])) pushUnique(out, d);
    for (const d of wslUserDirs(ctx, ["AppData", "Local", "manicode", "projects"])) pushUnique(out, d);
    for (const d of wslUserDirs(ctx, [".codebuff"])) pushUnique(out, d);
    for (const d of wslUserDirs(ctx, [".config", "codebuff"])) pushUnique(out, d);
  }
  for (const d of ctx.extraDirs ?? []) out.push(d);
  return dedupe(out);
}

/** Freebuff Desktop root candidates. */
export function freebuffDesktopRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const envDir = ctx.env.FREEBUFF_DESKTOP_DIR?.trim();
  if (envDir) {
    const expanded = expandHomePath(ctx, envDir);
    out.push(expanded, joinLoose(expanded, "projects"));
  }
  out.push(platformJoin(ctx, ctx.homedir, ".config", "freebuff-desktop"));
  out.push(platformJoin(ctx, ctx.homedir, ".config", "freebuff-desktop", "projects"));
  out.push(platformJoin(ctx, userProfileDir(ctx), ".config", "freebuff-desktop"));
  out.push(platformJoin(ctx, userProfileDir(ctx), ".config", "freebuff-desktop", "projects"));
  out.push(platformJoin(ctx, ctx.homedir, ".config", "Freebuff"));
  out.push(platformJoin(ctx, ctx.homedir, ".config", "Codebuff"));
  out.push(platformJoin(ctx, xdgConfigHome(ctx), "freebuff-desktop"));
  out.push(platformJoin(ctx, xdgConfigHome(ctx), "freebuff-desktop", "projects"));
  out.push(platformJoin(ctx, xdgDataHome(ctx), "freebuff-desktop"));
  out.push(platformJoin(ctx, xdgDataHome(ctx), "freebuff-desktop", "projects"));
  out.push(platformJoin(ctx, localAppDataDir(ctx), "freebuff-desktop"));
  out.push(platformJoin(ctx, localAppDataDir(ctx), "freebuff-desktop", "projects"));
  out.push(platformJoin(ctx, appDataDir(ctx), "freebuff-desktop"));
  out.push(platformJoin(ctx, appDataDir(ctx), "freebuff-desktop", "projects"));
  // Electron app-data folders: used for installation detection and any
  // projects/ database directory without walking browser caches.
  out.push(platformJoin(ctx, appDataDir(ctx), "Freebuff"));
  out.push(platformJoin(ctx, localAppDataDir(ctx), "Freebuff"));
  if (ctx.platform === "darwin") {
    out.push(platformJoin(ctx, macAppSupport(ctx), "freebuff-desktop"));
    out.push(platformJoin(ctx, macAppSupport(ctx), "Freebuff"));
  }
  if (ctx.isWsl) {
    for (const d of wslUserDirs(ctx, [".config", "freebuff-desktop"])) pushUnique(out, d);
    for (const d of wslUserDirs(ctx, [".config", "freebuff-desktop", "projects"])) pushUnique(out, d);
    for (const d of wslUserDirs(ctx, ["AppData", "Local", "freebuff-desktop"])) pushUnique(out, d);
    for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "freebuff-desktop"])) pushUnique(out, d);
    for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "Freebuff"])) pushUnique(out, d);
    for (const d of wslUserDirs(ctx, ["AppData", "Local", "Freebuff"])) pushUnique(out, d);
  }
  return dedupe(out);
}

function walkMatching(
  root: string,
  predicate: (file: string, base: string) => boolean,
  maxDepth = 7,
): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > maxDepth) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isSymbolicLink()) continue;
      const full = joinLoose(dir, entry.name);
      if (isSensitivePath(full) || isSensitiveFileName(entry.name)) continue;
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".git") continue;
        walk(full, depth + 1);
      } else if (entry.isFile() && predicate(full, entry.name.toLowerCase())) {
        try { if (statSync(full).size > 64 * 1024 * 1024) continue; } catch { continue; }
        out.push(full);
      }
    }
  };
  if (isExistingFile(root)) {
    const base = root.split(/[\\/]/).pop()?.toLowerCase() ?? "";
    if (predicate(root, base)) out.push(root);
  } else if (isExistingDir(root)) {
    walk(root, 0);
  }
  return out;
}

export function codebuffChatFiles(ctx: DiscoveryContext): string[] {
  const files: string[] = [];
  for (const root of codebuffCliRoots(ctx)) {
    if (!isExistingDir(root) && !isExistingFile(root)) continue;
    const legacy = /(\.codebuff|config\/codebuff)$/i.test(root.replace(/\\/g, "/"));
    for (const f of walkMatching(root, (full, base) => {
      if (
        base === "chat-messages.json" ||
        base === "message-history.json" ||
        base === "freebuff-metadata.json" ||
        base === "codebuff-metadata.json"
      ) return true;
      if (legacy && (base.endsWith(".jsonl") || base.endsWith(".json"))) {
        if (base === "session_index.jsonl") return false;
        return true;
      }
      return false;
    })) {
      if (!files.some((existing) => canonicalPathKey(existing) === canonicalPathKey(f))) files.push(f);
    }
  }
  return files.sort();
}

export function freebuffDesktopDbs(ctx: DiscoveryContext): string[] {
  const files: string[] = [];
  for (const root of freebuffDesktopRoots(ctx)) {
    if (!isExistingDir(root) && !isExistingFile(root)) continue;
    if (isExistingFile(root)) {
      if (/\.(db|sqlite3?)$/i.test(root) && !isSensitivePath(root) && !isSensitiveFileName(root.split(/[\\/]/).pop() ?? "")) {
        if (!files.some((existing) => canonicalPathKey(existing) === canonicalPathKey(root))) files.push(root);
      }
      continue;
    }
    const normalized = root.replace(/\\/g, "/").toLowerCase();
    const dedicated = normalized.includes("freebuff-desktop") || Boolean(ctx.env.FREEBUFF_DESKTOP_DIR?.trim());
    // Electron app-data roots (AppData/Roaming/Freebuff) contain huge caches;
    // only look in their project/data subdirectories.
    const searchRoots = dedicated
      ? [root]
      : ["projects", "data", "databases", "freebuff-desktop"].map((sub) => joinLoose(root, sub));
    for (const searchRoot of searchRoots) {
      if (!isExistingDir(searchRoot)) continue;
      for (const f of walkMatching(searchRoot, (full, base) => {
        if (base === "desktop-v2.db" || /^freebuff.*\.(db|sqlite3?)$/i.test(base)) return true;
        if (/\.(db|sqlite3?)$/i.test(base) && full.replace(/\\/g, "/").toLowerCase().includes("/projects/")) return true;
        return false;
      }, 5)) {
        if (isSensitivePath(f) || isSensitiveFileName(f.split(/[\\/]/).pop() ?? "")) continue;
        if (/(lock|state|credential|auth|oauth|token|cache)/i.test(f.split(/[\\/]/).pop() ?? "")) continue;
        if (!files.some((existing) => canonicalPathKey(existing) === canonicalPathKey(f))) files.push(f);
      }
    }
  }
  return dedupe(files).sort();
}

function toMillis(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? value * 1000 : value;
  }
  return 0;
}

function timestampIso(value: unknown): string | null {
  const ms = toMillis(value);
  if (ms > 0) return isoFromTimestamp(ms);
  return isoFromTimestamp(value);
}

function parseJsonMaybe(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value) as unknown; } catch { return value; }
}

function freebuffPartsText(partsRaw: unknown): string {
  const parts = parseJsonMaybe(partsRaw);
  if (typeof parts === "string") return parts;
  if (!Array.isArray(parts)) {
    const rec = asRecord(parts);
    return rec ? (str(rec.text) || str(rec.content)) : "";
  }
  const texts: string[] = [];
  for (const item of parts) {
    if (typeof item === "string") { texts.push(item); continue; }
    const rec = asRecord(item);
    if (!rec) continue;
    const type = str(rec.type).toLowerCase();
    if (type === "reasoning" || type === "thinking" || type === "tool_call" || type === "tool_result") continue;
    const text = str(rec.text) || str(rec.content) || str(asRecord(rec.data)?.text) || str(asRecord(rec.data)?.content);
    if (text) texts.push(text);
  }
  return texts.join("\n");
}

function freebuffMetricsTokens(metricsRaw: unknown): {
  tokens: TokenUsage | null;
  model?: string;
  provider?: string;
  cost?: number;
} {
  const parsed = parseJsonMaybe(metricsRaw);
  const rec = asRecord(parsed);
  if (!rec) return { tokens: null };
  const candidates = [
    asRecord(rec.usage),
    asRecord(rec.tokens),
    asRecord(rec.tokenUsage),
    asRecord(rec.token_usage),
    rec,
  ].filter((x): x is Row => Boolean(x));
  let tokens: TokenUsage | undefined;
  for (const candidate of candidates) {
    const t = tokensFromUsageRecord(candidate);
    if (t && t.total > 0) { tokens = t; break; }
  }
  const model = str(rec.model) || str(rec.modelId) || str(rec.modelID) || str(asRecord(rec.usage)?.model) || undefined;
  const provider = str(rec.provider) || str(rec.providerId) || str(rec.providerID) || undefined;
  const costRaw = rec.cost ?? rec.costUsd ?? rec.cost_usd ?? asRecord(rec.usage)?.cost;
  const cost = typeof costRaw === "number" && Number.isFinite(costRaw) && costRaw >= 0 ? costRaw : undefined;
  return { tokens: tokens ?? null, ...(model ? { model } : {}), ...(provider ? { provider } : {}), ...(cost !== undefined ? { cost } : {}) };
}

export function parseFreebuffDesktopDb(agentId: AgentId, dbPath: string): {
  sessions: AgentSession[];
  usage: NormalizedUsage[];
} {
  const sessions: AgentSession[] = [];
  const usage: NormalizedUsage[] = [];
  let db;
  try { db = openReadOnlySqlite(dbPath); } catch { return { sessions, usage }; }
  try {
    const tables = sqliteTables(db);
    if (!tables.includes("threads")) {
      try { db.close(); } catch { /* ignore */ }
      return parseSqliteDb(agentId, dbPath);
    }
    const select = (table: string): Row[] => {
      try { return db.prepare(`SELECT * FROM "${table}"`).all() as unknown as Row[]; } catch { return []; }
    };
    const threads = select("threads");
    const messages = tables.includes("messages") ? select("messages") : [];
    const projects = tables.includes("projects") ? select("projects") : [];
    const projectRoots = new Map<string, string>();
    for (const p of projects) {
      const id = str(p.id);
      if (id) projectRoots.set(id, str(p.root_path) || str(p.rootPath));
    }
    const byThread = new Map<string, Row[]>();
    for (const m of messages) {
      const tid = str(m.thread_id) || str(m.threadId);
      if (!tid) continue;
      const arr = byThread.get(tid) ?? [];
      arr.push(m);
      byThread.set(tid, arr);
    }
    for (const m of messages) {
      const tid = str(m.thread_id) || str(m.threadId);
      if (tid && !byThread.has(tid)) byThread.set(tid, []);
    }
    for (const thread of threads) {
      const tid = str(thread.id);
      if (!tid) continue;
      const rows = (byThread.get(tid) ?? []).sort((a, b) => toMillis(a.ts) - toMillis(b.ts) || Number(a.seq ?? 0) - Number(b.seq ?? 0));
      const projectPath =
        str(thread.project_path) || str(thread.projectPath) ||
        projectRoots.get(str(thread.project_id)) || "";
      const sessionMessages: SessionMessage[] = [];
      const sessionUsage: NormalizedUsage[] = [];
      let model = str(thread.model);
      for (const row of rows) {
        const seq = row.seq;
        const mid = `${tid}:${seq ?? sessionMessages.length + 1}`;
        const role = str(row.role).toLowerCase() === "user" ? "user" : "assistant";
        const ts = timestampIso(row.ts) ?? timestampIso(thread.created_at) ?? new Date(0).toISOString();
        let metrics = freebuffMetricsTokens(row.metrics_json);
        if (!metrics.tokens) {
          const directTokens = tokensFromUsageRecord(row);
          if (directTokens && directTokens.total > 0) {
            metrics = {
              ...metrics,
              tokens: directTokens,
              ...(metrics.model ? {} : str(row.model) ? { model: str(row.model) } : {}),
              ...(metrics.provider ? {} : str(row.provider) ? { provider: str(row.provider) } : {}),
            };
          }
        }
        const rowModel = metrics.model || model;
        if (rowModel && !model) model = rowModel;
        const text = freebuffPartsText(row.parts_json);
        if (text || metrics.tokens) {
          sessionMessages.push({
            id: mid, role, timestamp: ts, text: truncate(text, 8000), toolCalls: [],
            ...(rowModel ? { model: rowModel } : {}),
            ...(metrics.provider ? { provider: metrics.provider } : {}),
            ...(metrics.tokens ? {
              tokens: metrics.tokens,
              estimatedCostUsd: metrics.cost ?? estimateCostUsd(rowModel || "unknown", metrics.tokens),
              accounting: "provider-reported",
            } : {}),
          });
        }
        if (metrics.tokens && metrics.tokens.total > 0) {
          sessionUsage.push(usageRecordToNormalized({
            agentId,
            sessionId: tid,
            messageId: mid,
            requestId: str(row.request_id) || str(row.requestId) || undefined,
            model: rowModel || undefined,
            provider: metrics.provider,
            timestamp: ts,
            tokens: metrics.tokens,
            sourcePath: dbPath,
            cost: metrics.cost,
            sequenceKey: `seq-${seq ?? sessionMessages.length}`,
          }));
        }
      }
      if (rows.length === 0 && !str(thread.title) && !str(thread.model)) continue;
      applyContextSizes(sessionMessages);
      const total = sessionUsage.reduce((acc, u) => {
        acc.input += u.inputTokens; acc.output += u.outputTokens; acc.reasoning += u.reasoningTokens;
        acc.cacheRead += u.cacheReadTokens; acc.cacheWrite += u.cacheWriteTokens; acc.total += u.totalTokens;
        return acc;
      }, emptyTokens());
      const startedAt = timestampIso(thread.created_at) ?? sessionMessages[0]?.timestamp ?? new Date(0).toISOString();
      const updatedAt = timestampIso(thread.updated_at) ?? sessionMessages[sessionMessages.length - 1]?.timestamp ?? startedAt;
      sessions.push({
        id: tid, agent: agentId,
        title: str(thread.title) || titleFromFirstUser(sessionMessages),
        projectPath: toForwardSlashes(projectPath),
        startedAt, updatedAt, primaryModel: model || sessionMessages.find((m) => m.model)?.model || "unknown",
        accounting: "provider-reported", totalTokens: total,
        estimatedCostUsd: sessionUsage.reduce((s, u) => s + (u.cost ?? 0), 0),
        filesTouched: deriveFilesTouched(sessionMessages),
        messages: sessionMessages,
      });
      usage.push(...sessionUsage);
    }
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
  return { sessions, usage };
}

export function parseCodebuffChatFile(agentId: AgentId, filePath: string): {
  session: AgentSession | null;
  usage: NormalizedUsage[];
} {
  const generic = parseGenericFile(agentId, filePath);
  if (!generic.session) return { session: null, usage: [] };
  const slashPath = filePath.replace(/\\/g, "/");
  const parts = slashPath.split("/").filter(Boolean);
  const parent = parts[parts.length - 2] ?? "";
  const root = asRecord(readJsonFile(filePath));
  const explicitId = root
    ? str(root.session_id) || str(root.sessionId) || str(root.chatId) || str(root.chat_id)
    : "";
  const fileBase = parts[parts.length - 1]?.replace(/\.jsonl?$/i, "") || "";
  const genericId = generic.session.id;
  const chatId = explicitId
    || (genericId && genericId !== fileBase && !/^codebuff-session/.test(genericId) ? genericId : "")
    || (parent && parent !== "chats" && parent !== "manicode" ? parent : fileBase || "codebuff-chat");
  const chatsIdx = parts.lastIndexOf("chats");
  const projectName = chatsIdx > 0 ? parts[chatsIdx - 1] ?? "" : "";
  const projectPath = root
    ? toForwardSlashes(str(root.cwd) || str(root.projectPath) || str(root.project_path) || projectName)
    : projectName;
  const session: AgentSession = {
    ...generic.session,
    id: chatId,
    agent: agentId,
    title: (root ? str(root.title) : "") || generic.session.title,
    projectPath: projectPath || generic.session.projectPath,
  };
  const usage = generic.usage.map((u, idx) => ({
    ...u,
    id: stableRecordId({ agentId, sessionId: chatId, requestId: u.requestId, messageId: u.messageId, sequenceKey: u.requestId || u.messageId ? undefined : `${idx}:${u.timestamp}:${u.totalTokens}` }),
    agentId,
    agentName: getAgentName(agentId),
    sessionId: chatId,
    sourcePath: filePath,
  }));
  return { session, usage };
}

function platformExistingConfigDirs(ctx: DiscoveryContext): string[] {
  const roots = codebuffCliRoots(ctx).filter((p) => isExistingDir(p));
  const desktop = freebuffDesktopRoots(ctx).filter((p) => isExistingDir(p));
  return dedupe([...roots, ...desktop]);
}

export const codebuffAdapter: AgentAdapter = {
  id: "codebuff",
  name: getAgentName("codebuff"),
  adapterKey: "codebuff",
  capability: "full-replay-and-tokens",
  async detect(ctx) {
    const files = codebuffChatFiles(ctx);
    const dbs = freebuffDesktopDbs(ctx);
    const configDirs = platformExistingConfigDirs(ctx);
    const install = probeAgentInstallation(ctx, "codebuff");
    const detectedPaths = [...new Set([
      ...configDirs, ...files, ...dbs,
      ...(install.executable ? [install.executable] : []),
      ...(install.desktopApp ? [install.desktopApp] : []),
    ])];
    if (!detectedPaths.length) {
      if (install.installed) {
        return { agentId: "codebuff", installed: true, status: "detected-no-usage", capability: "full-replay-and-tokens", detectedPaths: [], reason: "Codebuff/Freebuff installed; 0 local chat records found yet" };
      }
      return { agentId: "codebuff", installed: false, status: "not-installed", capability: "full-replay-and-tokens", detectedPaths: [] };
    }
    let usageCount = 0;
    for (const f of files.slice(0, 200)) {
      try { usageCount += parseCodebuffChatFile("codebuff", f).usage.length; } catch { /* ignore */ }
      if (usageCount > 0) break;
    }
    if (usageCount === 0) {
      for (const p of dbs.slice(0, 50)) {
        try { usageCount += parseFreebuffDesktopDb("codebuff", p).usage.length; } catch { /* ignore */ }
        if (usageCount > 0) break;
      }
    }
    return {
      agentId: "codebuff", installed: true,
      status: usageCount > 0 ? "active" : "detected-no-usage",
      capability: "full-replay-and-tokens", detectedPaths,
      ...(usageCount === 0 ? { reason: "Codebuff/Freebuff local logs found; 0 provider-reported token records yet" } : {}),
    };
  },
  async discoverSources(ctx) {
    const install = probeAgentInstallation(ctx, "codebuff");
    const paths = [...new Set([
      ...codebuffChatFiles(ctx), ...freebuffDesktopDbs(ctx), ...platformExistingConfigDirs(ctx),
      ...(install.executable ? [install.executable] : []),
      ...(install.desktopApp ? [install.desktopApp] : []),
    ])];
    const envOverride = Boolean(ctx.env.FREEBUFF_CONFIG_DIR || ctx.env.CASS_CODEBUFF_DATA_ROOT || ctx.env.FREEBUFF_DESKTOP_DIR);
    return paths.map((p) => ({
      path: p, canonicalPath: canonicalPathKey(p),
      kind: /\.(db|sqlite3?)$/i.test(p) ? "sqlite" as const : /\.jsonl$/i.test(p) ? "jsonl" as const : /\.json$/i.test(p) ? "json" as const : "directory" as const,
      origin: pathOrigin(ctx, p, envOverride),
    }));
  },
  async scan(ctx) {
    const files = codebuffChatFiles(ctx);
    const dbs = freebuffDesktopDbs(ctx);
    const sessionsById = new Map<string, AgentSession>();
    const usageByKey = new Map<string, NormalizedUsage>();
    const warnings: string[] = [];
    for (const f of files) {
      try {
        const parsed = parseCodebuffChatFile("codebuff", f);
        if (parsed.session) {
          const existing = sessionsById.get(parsed.session.id);
          if (!existing || parsed.session.messages.length > existing.messages.length || parsed.session.totalTokens.total > existing.totalTokens.total) {
            sessionsById.set(parsed.session.id, parsed.session);
          }
        }
        for (const u of parsed.usage) {
          const key = `${u.sessionId}|${u.messageId ?? ""}|${u.timestamp}|${u.totalTokens}`;
          if (!usageByKey.has(key)) usageByKey.set(key, u);
        }
      } catch (e) { warnings.push(`${f}: ${e instanceof Error ? e.message : String(e)}`); }
    }
    for (const p of dbs) {
      try {
        const parsed = parseFreebuffDesktopDb("codebuff", p);
        for (const s of parsed.sessions) {
          const existing = sessionsById.get(s.id);
          if (!existing || s.messages.length > existing.messages.length || s.totalTokens.total > existing.totalTokens.total) {
            sessionsById.set(s.id, s);
          }
        }
        for (const u of parsed.usage) {
          const key = `${u.sessionId}|${u.messageId ?? ""}|${u.timestamp}|${u.totalTokens}`;
          if (!usageByKey.has(key)) usageByKey.set(key, u);
        }
      } catch (e) { warnings.push(`${p}: ${e instanceof Error ? e.message : String(e)}`); }
    }
    return {
      usageRecords: [...usageByKey.values()],
      sessions: [...sessionsById.values()],
      cursors: cursorsForFiles([...files, ...dbs]),
      warnings,
    } satisfies AdapterScanResult;
  },
};

export function createCodebuffAdapter(): AgentAdapter { return codebuffAdapter; }
