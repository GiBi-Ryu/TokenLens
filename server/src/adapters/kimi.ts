import { readdirSync } from "node:fs";
import type { AgentId, AgentSession, NormalizedUsage, SessionMessage, TokenUsage } from "@tokenlens/shared";
import { getAgentName } from "@tokenlens/shared";
import {
  appDataDir,
  canonicalPathKey,
  expandHomePath,
  joinLoosePath,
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
  addTokens,
  applyContextSizes,
  asRecord,
  cursorsForFiles,
  deriveFilesTouched,
  emptyTokens,
  isExistingDir,
  isExistingFile,
  isSensitiveSqliteTable,
  isSensitiveFileName,
  isSensitivePath,
  isoFromTimestamp,
  openReadOnlySqlite,
  readJsonFile,
  readJsonLines,
  str,
  sumMessageTokens,
  sqliteTables,
  titleFromFirstUser,
  toForwardSlashes,
  type Row,
} from "./shared.ts";
import {
  parseGenericFile,
  parseSqliteDb,
  pathOrigin,
  tokensFromNestedRecord,
  tokensFromUsageRecord,
  usageRecordToNormalized,
} from "./generic.ts";
import type { AgentAdapter } from "./types.ts";

type KimiSurface = "cli" | "code" | "unknown";
type KimiRootKind = "code-override" | "override" | "current" | "legacy";

export function kimiRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  for (const root of [...kimiCodeHomeRoots(ctx), ...kimiOverrideRoots(ctx), ...kimiCurrentRoots(ctx), ...kimiLegacyRoots(ctx)]) {
    out.push(root);
    if (/[/\\]\.kimi(?:-code)?$/i.test(root)) out.push(platformJoin(ctx, root, "sessions"));
  }
  for (const d of ctx.extraDirs ?? []) pushUnique(out, d);
  return dedupeRoots(out);
}

function pushUnique(out: string[], value: string | undefined): void {
  if (value && !out.includes(value)) out.push(value);
}

function dedupeRoots(values: string[]): string[] {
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

function kimiOverrideRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const value = ctx.env.KIMI_DATA_DIR?.trim();
  if (value) out.push(expandHomePath(ctx, value));
  return dedupeRoots(out);
}

function kimiCodeHomeRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const value = ctx.env.KIMI_CODE_HOME?.trim();
  if (value) out.push(expandHomePath(ctx, value));
  return dedupeRoots(out);
}

function kimiCurrentRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  out.push(platformJoin(ctx, ctx.homedir, ".kimi-code"));
  out.push(platformJoin(ctx, userProfileDir(ctx), ".kimi-code"));
  if (ctx.platform === "win32") {
    pushUnique(out, platformJoin(ctx, ctx.env.USERPROFILE?.trim() || ctx.homedir, ".kimi-code"));
  }
  // XDG data location is used by some packaged builds; harmless fallback.
  pushUnique(out, platformJoin(ctx, xdgDataHome(ctx), "kimi-code"));
  // Kimi Code Desktop may share ~/.kimi-code or use its own Electron app
  // folder. Check those fallbacks after the primary ~/.kimi-code root.
  for (const p of [
    platformJoin(ctx, ctx.homedir, ".config", "kimi"),
    platformJoin(ctx, ctx.homedir, ".config", "kimi-code"),
    platformJoin(ctx, ctx.homedir, ".local", "share", "kimi"),
    platformJoin(ctx, xdgConfigHome(ctx), "kimi"),
    platformJoin(ctx, xdgConfigHome(ctx), "kimi-code"),
    platformJoin(ctx, xdgDataHome(ctx), "kimi"),
  ]) pushUnique(out, p);
  if (ctx.platform === "win32" || ctx.isWsl) {
    for (const p of [
      platformJoin(ctx, appDataDir(ctx), "Kimi"),
      platformJoin(ctx, appDataDir(ctx), "Kimi Code"),
      platformJoin(ctx, localAppDataDir(ctx), "Kimi"),
      platformJoin(ctx, localAppDataDir(ctx), "Kimi Code"),
    ]) pushUnique(out, p);
  }
  if (ctx.platform === "darwin") {
    for (const p of [
      platformJoin(ctx, macAppSupport(ctx), "Kimi"),
      platformJoin(ctx, macAppSupport(ctx), "Kimi Code"),
    ]) pushUnique(out, p);
  }
  if (ctx.isWsl) {
    for (const d of wslUserDirs(ctx, [".kimi-code"])) pushUnique(out, d);
    for (const d of wslUserDirs(ctx, [".config", "kimi"])) pushUnique(out, d);
    for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "Kimi"])) pushUnique(out, d);
    for (const d of wslUserDirs(ctx, ["AppData", "Local", "Kimi"])) pushUnique(out, d);
    for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "Kimi Code"])) pushUnique(out, d);
    for (const d of wslUserDirs(ctx, ["AppData", "Local", "Kimi Code"])) pushUnique(out, d);
  }
  for (const d of ctx.extraDirs ?? []) {
    if (/\.kimi(?:-code)?$/i.test(d)) pushUnique(out, d);
  }
  return dedupeRoots(out);
}

function kimiLegacyRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  out.push(platformJoin(ctx, ctx.homedir, ".kimi"));
  if (ctx.platform === "win32") {
    pushUnique(out, platformJoin(ctx, ctx.env.USERPROFILE?.trim() || ctx.homedir, ".kimi"));
  }
  if (ctx.isWsl) {
    for (const d of wslUserDirs(ctx, [".kimi"])) pushUnique(out, d);
  }
  return dedupeRoots(out);
}

function rowsIndicateCode(rows: unknown[]): boolean {
  for (const raw of rows) {
    const r = asRecord(raw);
    if (!r) continue;
    const clientKind = str(r.client_kind).toLowerCase();
    const origin = (str(r.origin) || str(r.source) || str(r.client) || str(r.surface)).toLowerCase();
    if (clientKind.includes("code") || (origin.includes("code") && !origin.includes("cli"))) return true;
    if (str(r.type).toLowerCase().includes("kimi-code")) return true;
    const nested = asRecord(r.metadata) ?? asRecord(r.meta) ?? asRecord(r.payload) ?? asRecord(r.event) ?? asRecord(r.extra);
    if (nested && rowsIndicateCode([nested])) return true;
  }
  return false;
}

function rowsIndicateCli(rows: unknown[]): boolean {
  for (const raw of rows) {
    const r = asRecord(raw);
    if (!r) continue;
    const clientKind = str(r.client_kind).toLowerCase();
    const origin = (str(r.origin) || str(r.source) || str(r.client) || str(r.surface)).toLowerCase();
    if (clientKind.includes("cli") || origin.includes("cli")) return true;
    if (str(r.type).toLowerCase().includes("kimi-cli")) return true;
    const nested = asRecord(r.metadata) ?? asRecord(r.meta) ?? asRecord(r.payload) ?? asRecord(r.event) ?? asRecord(r.extra);
    if (nested && rowsIndicateCli([nested])) return true;
  }
  return false;
}

function surfaceFromRows(rows: unknown[]): KimiSurface {
  if (rowsIndicateCode(rows)) return "code";
  if (rowsIndicateCli(rows)) return "cli";
  return "unknown";
}

function shouldSkipDir(parentName: string, dirName: string): boolean {
  const lower = dirName.toLowerCase();
  if (lower === "credentials" || lower === "mcp-oauth" || lower === "subagents" || lower === "node_modules" || lower === ".git") return true;
  if (parentName.toLowerCase() === "agents" && lower.startsWith("agent-")) return true;
  return false;
}

function walkFiles(root: string, opts: { includeRootJson: boolean; includeStateWire: boolean }): string[] {
  const out: string[] = [];
  const walk = (dir: string, parentName: string, depth: number): void => {
    if (depth > 9) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isSymbolicLink()) continue;
      const full = joinLoosePath(dir, entry.name);
      if (isSensitivePath(full) || isSensitiveFileName(entry.name)) continue;
      if (entry.isDirectory()) {
        if (shouldSkipDir(parentName, entry.name)) continue;
        walk(full, entry.name, depth + 1);
      } else if (entry.isFile()) {
        const lower = entry.name.toLowerCase();
        if (opts.includeStateWire && (lower === "state.json" || lower === "wire.jsonl")) {
          if (lower === "wire.jsonl") {
            // Only the main agent's wire log is a top-level session log; N
            // subagents live under agents/agent-* and are excluded above.
            const m = /\/agents\/([^/]+)\/wire\.jsonl$/i.exec(full.replace(/\\/g, "/"));
            if (m && m[1]!.toLowerCase() !== "main") continue;
          }
          out.push(full);
        } else if (opts.includeRootJson && (lower.endsWith(".jsonl") || lower.endsWith(".json"))) {
          if (lower === "session_index.jsonl") continue;
          out.push(full);
        }
      }
    }
  };
  walk(root, "", 0);
  return out;
}

function groupKeyForFile(root: string, file: string): string {
  const rel = file.replace(/\\/g, "/").slice(root.replace(/\\/g, "/").replace(/\/$/, "").length).replace(/^\/+/, "");
  const parts = rel.split("/").filter(Boolean);
  const sessionsIdx = parts.findIndex((p) => p.toLowerCase() === "sessions");
  if (sessionsIdx >= 0 && parts.length > sessionsIdx + 1) {
    return `${root}::sessions::${parts[sessionsIdx + 1]}`;
  }
  const base = parts[parts.length - 1]?.toLowerCase() ?? "";
  if (base === "state.json" || base === "wire.jsonl") {
    const agentsIdx = parts.findIndex((p) => p.toLowerCase() === "agents");
    if (agentsIdx > 0) {
      return `${root}::dir::${parts.slice(0, agentsIdx).join("/")}`;
    }
    return `${root}::dir::${parts.slice(0, -1).join("/")}`;
  }
  return file;
}

function usageStatusTokens(value: unknown): TokenUsage | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const total = asRecord(rec.total);
  if (total) {
    const t = tokensFromUsageRecord(total);
    if (t && t.total > 0) return t;
  }
  const byModel = asRecord(rec.byModel);
  if (byModel) {
    const sum = emptyTokens();
    let any = false;
    for (const entry of Object.values(byModel)) {
      const recEntry = asRecord(entry);
      const t = recEntry ? tokensFromUsageRecord(recEntry) : undefined;
      if (t && t.total > 0) { addTokens(sum, t); any = true; }
    }
    if (any) return sum;
  }
  const direct = tokensFromUsageRecord(rec);
  return direct && direct.total > 0 ? direct : null;
}

function findUsageStatusInRecord(record: Row | null, depth = 0): TokenUsage | null {
  if (!record || depth > 3) return null;
  for (const key of ["usageStatus", "usage_status", "tokenUsage", "token_usage", "usage", "tokens", "metrics"]) {
    const value = record[key];
    const rec = asRecord(value);
    if (!rec) continue;
    if (key === "usageStatus" || key === "usage_status") {
      const t = usageStatusTokens(rec);
      if (t) return t;
    }
    const direct = tokensFromUsageRecord(rec);
    if (direct && direct.total > 0) return direct;
    const nested = findUsageStatusInRecord(rec, depth + 1);
    if (nested) return nested;
  }
  for (const key of ["state", "data", "session", "meta", "metadata", "payload", "event"]) {
    const nestedRec = asRecord(record[key]);
    if (!nestedRec) continue;
    const nested = findUsageStatusInRecord(nestedRec, depth + 1);
    if (nested) return nested;
  }
  const direct = tokensFromUsageRecord(record);
  if (direct && direct.total > 0) return direct;
  return null;
}

function metadataFromRows(rows: unknown[]): {
  sessionId: string; title: string; cwd: string; model: string;
  startedAt: string | null; updatedAt: string | null;
} {
  let sessionId = ""; let title = ""; let cwd = ""; let model = "";
  let startedAt: string | null = null; let updatedAt: string | null = null;
  for (const raw of rows) {
    const row = asRecord(raw);
    if (!row) continue;
    const inner = asRecord(row.metadata) ?? asRecord(row.meta) ?? asRecord(row.payload) ?? asRecord(row.session) ?? asRecord(row.data) ?? row;
    sessionId ||= str(inner.sessionId) || str(inner.session_id)
      || (inner !== row && !str(inner.type) ? str(inner.id) : "")
      || str(row.sessionId) || str(row.session_id);
    title ||= str(inner.title) || str(inner.name) || str(row.title);
    cwd ||= str(inner.cwd) || str(inner.projectPath) || str(inner.project_path) || str(inner.directory) || str(row.cwd) || str(row.projectPath);
    model ||= str(inner.model) || str(asRecord(inner.model)?.id) || str(inner.modelID) || str(inner.modelId) || str(row.model);
    const created = isoFromTimestamp(row.timestamp ?? row.time ?? row.createdAt ?? row.created_at ?? inner.createdAt ?? inner.created_at ?? inner.timestamp);
    const updated = isoFromTimestamp(row.updatedAt ?? row.updated_at ?? inner.updatedAt ?? inner.updated_at ?? row.timestamp ?? row.time);
    if (created) {
      startedAt = earlierIso(startedAt, created);
    }
    if (updated) {
      updatedAt = laterIso(updatedAt, updated);
    }
  }
  return { sessionId, title, cwd, model, startedAt, updatedAt };
}

function earlierIso(current: string | null, candidate: string): string {
  if (!current) return candidate;
  return Date.parse(candidate) < Date.parse(current) ? candidate : current;
}

function laterIso(current: string | null, candidate: string): string {
  if (!current) return candidate;
  return Date.parse(candidate) > Date.parse(current) ? candidate : current;
}

interface ParsedFile {
  file: string;
  kind: "state" | "wire" | "other";
  rows: unknown[];
  session: AgentSession | null;
  usage: NormalizedUsage[];
  surface: KimiSurface;
  usageStatusTokens: TokenUsage | null;
}

function parseFile(agentId: AgentId, file: string, kind: ParsedFile["kind"]): ParsedFile {
  const lower = file.toLowerCase();
  if (lower.endsWith(".json") && !lower.endsWith(".jsonl")) {
    const root = readJsonFile(file);
    const rows: unknown[] = Array.isArray(root) ? root : [root];
    const generic = parseGenericFile(agentId, file);
    const statusRoot = asRecord(root);
    return {
      file, kind, rows, session: generic.session, usage: generic.usage,
      surface: surfaceFromRows(rows),
      usageStatusTokens: statusRoot ? findUsageStatusInRecord(statusRoot) : null,
    };
  }
  const rows = readJsonLines(file);
  const generic = parseGenericFile(agentId, file);
  let statusTokens: TokenUsage | null = null;
  for (const row of rows) {
    const rec = asRecord(row);
    const t = rec ? findUsageStatusInRecord(rec) : null;
    if (t) statusTokens = t; // latest metadata/status snapshot wins; never sum snapshots
  }
  return {
    file, kind, rows, session: generic.session, usage: generic.usage,
    surface: surfaceFromRows(rows), usageStatusTokens: statusTokens,
  };
}

function reattributeUsage(
  agentId: AgentId,
  sessionId: string,
  sourcePath: string,
  usage: NormalizedUsage[],
): NormalizedUsage[] {
  return usage.map((u, index) => ({
    ...u,
    id: stableRecordId({
      agentId,
      sessionId,
      requestId: u.requestId,
      messageId: u.messageId,
      sequenceKey: u.requestId || u.messageId ? undefined : `${u.sourcePath || sourcePath}|${index}|${u.timestamp}|${u.totalTokens}`,
    }),
    agentId,
    agentName: getAgentName(agentId),
    sessionId,
    sourcePath: u.sourcePath || sourcePath,
  }));
}

function filterMeaningfulMessages(messages: SessionMessage[]): SessionMessage[] {
  const rich = messages.filter((m) => m.text.trim() || m.toolCalls.length > 0 || m.reasoning?.trim());
  if (rich.length > 0) return rich;
  return messages;
}

function mergeMessages(primary: SessionMessage[], secondary: SessionMessage[]): SessionMessage[] {
  if (primary.length === 0) return secondary;
  if (secondary.length === 0) return primary;
  const byId = new Map<string, SessionMessage>();
  for (const m of [...primary, ...secondary]) {
    if (!byId.has(m.id)) byId.set(m.id, m);
  }
  return [...byId.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

function buildRawSession(
  agentId: AgentId,
  groupKey: string,
  rootKind: KimiRootKind,
  files: ParsedFile[],
  metaById: Map<string, Row>,
): {
  session: AgentSession | null;
  usage: NormalizedUsage[];
  surface: KimiSurface;
  rootKind: KimiRootKind;
  files: string[];
} {
  const allRows = files.flatMap((f) => f.rows);
  const stateParts = files.filter((f) => f.kind === "state");
  const wireParts = files.filter((f) => f.kind === "wire");
  const otherParts = files.filter((f) => f.kind === "other");
  const meta = metadataFromRows(allRows);
  const folderSessionId = (/::sessions::([^/]+)$/.exec(groupKey)?.[1]
    ?? /::dir::(.+)$/.exec(groupKey)?.[1]?.split("/").filter(Boolean).pop()
    ?? "")
    .replace(/\.(jsonl?|json)$/i, "");
  const indexMetadata = metaById.get(meta.sessionId || folderSessionId);
  const sessionId = meta.sessionId
    || str(indexMetadata?.session_id)
    || str(indexMetadata?.sessionId)
    || folderSessionId
    || files.find((f) => f.session?.id)?.session?.id
    || groupKey.split(/[\\/]/).pop()?.replace(/\.(jsonl?|json)$/i, "")
    || `${agentId}-session`;
  const chosenSession = stateParts.find((f) => f.session)?.session
    ?? otherParts.find((f) => f.session)?.session
    ?? wireParts.find((f) => f.session)?.session
    ?? null;
  let messages = chosenSession?.messages ?? [];
  if (messages.length === 0) {
    const wireMessages = wireParts.flatMap((f) => f.session?.messages ?? []);
    const otherMessages = otherParts.flatMap((f) => f.session?.messages ?? []);
    messages = mergeMessages(wireMessages, otherMessages);
  } else if (wireParts.length > 0) {
    // State v2 is complete; only pull wire messages when state had none.
    messages = filterMeaningfulMessages(messages);
  }
  messages = filterMeaningfulMessages(messages).map((m) => ({ ...m }));

  let rawUsage = wireParts.flatMap((f) => f.usage);
  if (rawUsage.length === 0) rawUsage = stateParts.flatMap((f) => f.usage);
  if (rawUsage.length === 0) rawUsage = otherParts.flatMap((f) => f.usage);
  let usage = reattributeUsage(agentId, sessionId, files[0]?.file ?? groupKey, rawUsage);

  if (usage.length === 0 && files.length > 0) {
    const statusTokens = stateParts.find((f) => f.usageStatusTokens)?.usageStatusTokens
      ?? wireParts.find((f) => f.usageStatusTokens)?.usageStatusTokens
      ?? files.find((f) => f.usageStatusTokens)?.usageStatusTokens
      ?? null;
    if (statusTokens) {
      const ts = meta.updatedAt ?? meta.startedAt ?? messages[messages.length - 1]?.timestamp ?? new Date(0).toISOString();
      usage = [usageRecordToNormalized({
        agentId, sessionId, model: meta.model || chosenSession?.primaryModel || undefined,
        timestamp: ts, tokens: statusTokens, sourcePath: files[0]!.file,
        granularity: "session", sequenceKey: "usage-status",
      })];
      if (messages.length === 0) {
        messages.push({
          id: `kimi-${sessionId}-total`, role: "assistant", timestamp: ts, text: "", toolCalls: [],
          ...(meta.model ? { model: meta.model } : {}),
          tokens: statusTokens,
          estimatedCostUsd: estimateCostUsd(meta.model || "unknown", statusTokens),
          accounting: "provider-reported",
        });
      }
    }
  }
  // If messages carry usage but no explicit usage rows, derive records from messages.
  if (usage.length === 0 && messages.length > 0) {
    const temp: AgentSession = {
      id: sessionId, agent: agentId, title: meta.title, projectPath: meta.cwd,
      startedAt: meta.startedAt ?? messages[0]?.timestamp ?? new Date(0).toISOString(),
      updatedAt: meta.updatedAt ?? messages[messages.length - 1]?.timestamp ?? new Date(0).toISOString(),
      primaryModel: meta.model || messages.find((m) => m.model)?.model || "unknown",
      accounting: "provider-reported", totalTokens: sumMessageTokens(messages),
      estimatedCostUsd: messages.reduce((s, m) => s + (m.estimatedCostUsd ?? 0), 0),
      filesTouched: deriveFilesTouched(messages), messages,
    };
    const derived = [
      ...usageFromMessages(temp, files[0]?.file ?? groupKey),
    ];
    usage = derived;
  }
  if (messages.length === 0 && usage.length === 0) {
    return {
      session: null, usage: [],
      surface: surfaceFromRows([...allRows, ...(indexMetadata ? [indexMetadata] : [])]),
      rootKind, files: files.map((f) => f.file),
    };
  }
  if (messages.length === 0 && usage.length > 0) {
    const u = usage[0]!;
    messages.push({
      id: `kimi-${sessionId}-aggregate`, role: "assistant", timestamp: u.timestamp, text: "", toolCalls: [],
      ...(u.model ? { model: u.model } : {}),
      tokens: { input: u.inputTokens, output: u.outputTokens, reasoning: u.reasoningTokens, cacheRead: u.cacheReadTokens, cacheWrite: u.cacheWriteTokens, total: u.totalTokens },
      estimatedCostUsd: u.cost ?? 0, accounting: "provider-reported",
    });
  }
  applyContextSizes(messages);
  const usageTotal = usage.reduce((acc, u) => {
    acc.input += u.inputTokens; acc.output += u.outputTokens; acc.reasoning += u.reasoningTokens;
    acc.cacheRead += u.cacheReadTokens; acc.cacheWrite += u.cacheWriteTokens; acc.total += u.totalTokens;
    return acc;
  }, emptyTokens());
  const messageTotal = sumMessageTokens(messages);
  const totalTokens = usage.length > 0 ? usageTotal : messageTotal;
  const allTimestamps = [
    ...messages.map((m) => m.timestamp),
    ...usage.map((u) => u.timestamp),
    ...(meta.startedAt ? [meta.startedAt] : []),
    ...(meta.updatedAt ? [meta.updatedAt] : []),
  ].filter((x) => x && x !== new Date(0).toISOString()).sort();
  const startedAt = allTimestamps[0] ?? messages[0]?.timestamp ?? new Date(0).toISOString();
  const updatedAt = allTimestamps[allTimestamps.length - 1] ?? startedAt;
  const indexTitle = indexMetadata ? str(indexMetadata.title) : "";
  const indexCwd = indexMetadata ? str(indexMetadata.cwd) : "";
  const model = meta.model || chosenSession?.primaryModel || usage.find((u) => u.model)?.model || messages.find((m) => m.model)?.model || "unknown";
  const session: AgentSession = {
    id: sessionId,
    agent: agentId,
    title: meta.title || indexTitle || chosenSession?.title || titleFromFirstUser(messages),
    projectPath: toForwardSlashes(meta.cwd || indexCwd || chosenSession?.projectPath || ""),
    startedAt,
    updatedAt,
    primaryModel: model,
    accounting: "provider-reported",
    totalTokens,
    estimatedCostUsd: usage.reduce((s, u) => s + (u.cost ?? 0), 0) || messages.reduce((s, m) => s + (m.estimatedCostUsd ?? 0), 0),
    filesTouched: deriveFilesTouched(messages),
    messages,
  };
  return {
    session,
    usage,
    surface: surfaceFromRows([...allRows, ...(indexMetadata ? [indexMetadata] : [])]),
    rootKind,
    files: files.map((f) => f.file),
  };
}

function usageFromMessages(session: AgentSession, sourcePath: string): NormalizedUsage[] {
  const out: NormalizedUsage[] = [];
  for (let index = 0; index < session.messages.length; index += 1) {
    const m = session.messages[index]!;
    if (!m.tokens || m.tokens.total <= 0) continue;
    const model = m.model ?? session.primaryModel;
    out.push(usageRecordToNormalized({
      agentId: session.agent, sessionId: session.id, messageId: m.id, model: model || undefined,
      timestamp: m.timestamp, tokens: m.tokens, sourcePath, sequenceKey: `${index}:${m.id}`,
    }));
  }
  return out;
}

function parseKimiSessionIndexJsonl(
  agentId: AgentId,
  file: string,
): { rawSessions: Array<{ id: string; session: AgentSession; usage: NormalizedUsage[]; surface: KimiSurface; rows: unknown[] }>; metaById: Map<string, Row> } {
  const rows = readJsonLines(file);
  const rawSessions: Array<{ id: string; session: AgentSession; usage: NormalizedUsage[]; surface: KimiSurface; rows: unknown[] }> = [];
  const metaById = new Map<string, Row>();
  let lineNo = 0;
  for (const raw of rows) {
    const row = asRecord(raw);
    if (!row) continue;
    lineNo += 1;
    const id = str(row.session_id) || str(row.sessionId) || str(row.id) || `kimi-index-${lineNo}`;
    metaById.set(id, row);
    const stats = findUsageStatusInRecord(row);
    const directUsageRec = asRecord(row.usage) ?? asRecord(row.tokens) ?? asRecord(row.token_usage);
    const directTokens = directUsageRec ? tokensFromUsageRecord(directUsageRec) : undefined;
    const tokens = stats ?? directTokens;
    if (!tokens || tokens.total <= 0) continue;
    const ts = isoFromTimestamp(row.timestamp ?? row.updated_at ?? row.updatedAt ?? row.created_at ?? row.createdAt) ?? new Date(0).toISOString();
    const model = str(row.model) || str(asRecord(row.model)?.id) || undefined;
    const usage = [usageRecordToNormalized({
      agentId, sessionId: id, model, timestamp: ts, tokens, sourcePath: file,
      granularity: "session", sequenceKey: `index-${lineNo}`,
    })];
    const session: AgentSession = {
      id, agent: agentId, title: str(row.title) || `Kimi session ${id}`,
      projectPath: toForwardSlashes(str(row.cwd) || str(row.projectPath) || ""),
      startedAt: ts, updatedAt: ts, primaryModel: model || "unknown",
      accounting: "provider-reported", totalTokens: tokens,
      estimatedCostUsd: estimateCostUsd(model || "unknown", tokens),
      filesTouched: [],
      messages: [{
        id: `kimi-index-${id}`, role: "assistant", timestamp: ts, text: "", toolCalls: [],
        ...(model ? { model } : {}), tokens, estimatedCostUsd: estimateCostUsd(model || "unknown", tokens),
        accounting: "provider-reported",
      }],
    };
    rawSessions.push({ id, session, usage, surface: surfaceFromRows([row]), rows: [row] });
  }
  return { rawSessions, metaById };
}

function parseKimiIndexDb(
  agentId: AgentId,
  dbPath: string,
): {
  rawSessions: Array<{ id: string; session: AgentSession; usage: NormalizedUsage[]; surface: KimiSurface; rows: unknown[] }>;
  metaById: Map<string, Row>;
} {
  const rawSessions: Array<{ id: string; session: AgentSession; usage: NormalizedUsage[]; surface: KimiSurface; rows: unknown[] }> = [];
  const metaById = new Map<string, Row>();
  let db;
  try { db = openReadOnlySqlite(dbPath); } catch { return { rawSessions, metaById }; }
  try {
    const tables = sqliteTables(db).filter((t) => !isSensitiveSqliteTable(t));
    const table = tables.find((t) => /session/i.test(t)) ?? tables.find((t) => /thread|conversation/i.test(t));
    if (!table) return { rawSessions, metaById };
    let rows: Row[];
    try {
      rows = db.prepare(`SELECT * FROM "${table.replace(/"/g, '""')}"`).all() as unknown as Row[];
    } catch {
      rows = [];
    }
    let seq = 0;
    for (const row of rows) {
      const id = str(row.id) || str(row.session_id) || str(row.sessionId);
      if (!id) continue;
      metaById.set(id, row);
      const parent = row.parent_id ?? row.parentId;
      if ((typeof parent === "string" && parent.trim() !== "") || (typeof parent === "number" && parent > 0)) continue;
      const tokens = tokensFromNestedRecord(row);
      if (!tokens || tokens.total <= 0) continue;
      const ts = isoFromTimestamp(
        row.updated_at ?? row.updatedAt ?? row.created_at ?? row.createdAt ?? row.timestamp,
      ) ?? new Date(0).toISOString();
      const model = str(row.model) || str(asRecord(row.model)?.id) || undefined;
      const usage = [usageRecordToNormalized({
        agentId, sessionId: id, model, timestamp: ts, tokens, sourcePath: dbPath,
        granularity: "session", sequenceKey: `index-db-${(seq += 1)}`,
      })];
      const session: AgentSession = {
        id, agent: agentId,
        title: str(row.title) || str(row.name) || `Kimi session ${id}`,
        projectPath: toForwardSlashes(str(row.cwd) || str(row.projectPath) || str(row.project_path) || ""),
        startedAt: isoFromTimestamp(row.created_at ?? row.createdAt) ?? ts,
        updatedAt: ts,
        primaryModel: model || "unknown",
        accounting: "provider-reported",
        totalTokens: tokens,
        estimatedCostUsd: estimateCostUsd(model || "unknown", tokens),
        filesTouched: [],
        messages: [{
          id: `kimi-index-db-${id}`, role: "assistant", timestamp: ts, text: "", toolCalls: [],
          ...(model ? { model } : {}), tokens,
          estimatedCostUsd: estimateCostUsd(model || "unknown", tokens), accounting: "provider-reported",
        }],
      };
      rawSessions.push({ id, session, usage, surface: surfaceFromRows([row]), rows: [row] });
    }
    if (rawSessions.length === 0) {
      // Some builds store message-level rows instead of summary tokens; use
      // the defensive SQLite parser only when a message table exists.
      const parsed = parseSqliteDb(agentId, dbPath);
      for (const session of parsed.sessions) {
        const usage = reattributeUsage(agentId, session.id, dbPath, parsed.usage.filter((u) => u.sessionId === session.id));
        rawSessions.push({ id: session.id, session, usage, surface: "unknown", rows: [] });
      }
    }
  } catch {
    /* corrupt/locked index db must not break other roots */
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
  return { rawSessions, metaById };
}

interface DiscoveredRaw {
  id: string;
  session: AgentSession;
  usage: NormalizedUsage[];
  surface: KimiSurface;
  rootKind: KimiRootKind;
  root: string;
  files: string[];
}

function rootKindRank(kind: KimiRootKind): number {
  return kind === "code-override" ? 4 : kind === "override" ? 3 : kind === "current" ? 2 : 1;
}

function isRichSession(session: AgentSession): boolean {
  return session.messages.some((m) => m.text.trim() || m.toolCalls.length > 0 || (m.reasoning?.trim().length ?? 0) > 0);
}

function mergeWithinRoot(existing: DiscoveredRaw, incoming: DiscoveredRaw): DiscoveredRaw {
  const chooseIncoming = (() => {
    const existingRich = isRichSession(existing.session);
    const incomingRich = isRichSession(incoming.session);
    if (incomingRich && !existingRich) return true;
    if (existingRich && !incomingRich) return false;
    if (incoming.session.messages.length !== existing.session.messages.length) {
      return incoming.session.messages.length > existing.session.messages.length;
    }
    return incoming.session.totalTokens.total > existing.session.totalTokens.total;
  })();
  const primary = chooseIncoming ? incoming : existing;
  const secondary = chooseIncoming ? existing : incoming;
  const messages = mergeMessages(primary.session.messages, secondary.session.messages);
  // Prefer the richer usage set rather than summing index summaries with
  // per-message usage (which would double-count the same session).
  const usage = primary.usage.length >= secondary.usage.length ? primary.usage : secondary.usage;
  const total = usage.reduce((acc, u) => {
    acc.input += u.inputTokens; acc.output += u.outputTokens; acc.reasoning += u.reasoningTokens;
    acc.cacheRead += u.cacheReadTokens; acc.cacheWrite += u.cacheWriteTokens; acc.total += u.totalTokens;
    return acc;
  }, emptyTokens());
  const session: AgentSession = {
    ...primary.session,
    title: primary.session.title || secondary.session.title,
    projectPath: primary.session.projectPath || secondary.session.projectPath,
    primaryModel: primary.session.primaryModel !== "unknown" ? primary.session.primaryModel : secondary.session.primaryModel,
    startedAt: primary.session.startedAt <= secondary.session.startedAt ? primary.session.startedAt : secondary.session.startedAt,
    updatedAt: primary.session.updatedAt >= secondary.session.updatedAt ? primary.session.updatedAt : secondary.session.updatedAt,
    totalTokens: usage.length > 0 ? total : sumMessageTokens(messages),
    estimatedCostUsd: usage.reduce((s, u) => s + (u.cost ?? 0), 0) || Math.max(primary.session.estimatedCostUsd, secondary.session.estimatedCostUsd),
    filesTouched: deriveFilesTouched(messages),
    messages,
  };
  return {
    ...primary,
    session,
    usage,
    surface: primary.surface !== "unknown" ? primary.surface : secondary.surface,
    files: [...new Set([...existing.files, ...incoming.files])],
  };
}

function discoverAllKimi(agentId: AgentId, ctx: DiscoveryContext): {
  roots: string[];
  sessions: DiscoveredRaw[];
  allFiles: string[];
  rootKinds: Array<{ root: string; kind: KimiRootKind }>;
} {
  const rootsToScan: Array<{ root: string; kind: KimiRootKind }> = [];
  for (const r of kimiCodeHomeRoots(ctx)) rootsToScan.push({ root: r, kind: "code-override" });
  for (const r of kimiOverrideRoots(ctx)) rootsToScan.push({ root: r, kind: "override" });
  for (const r of kimiCurrentRoots(ctx)) rootsToScan.push({ root: r, kind: "current" });
  for (const r of kimiLegacyRoots(ctx)) rootsToScan.push({ root: r, kind: "legacy" });
  const seenRoots = new Set<string>();
  const rootKinds = rootsToScan.filter(({ root }) => {
    const key = canonicalPathKey(root);
    if (seenRoots.has(key)) return false;
    seenRoots.add(key);
    return true;
  });

  const sessionsByRoot = new Map<string, DiscoveredRaw[]>();
  const allFiles: string[] = [];

  for (const { root, kind } of rootKinds) {
    if (!isExistingDir(root) && !isExistingFile(root)) continue;
    const rootRaw: DiscoveredRaw[] = [];
    const metaById = new Map<string, Row>();
    const pushRaw = (raw: Omit<DiscoveredRaw, "root" | "rootKind">) => {
      rootRaw.push({ ...raw, root, rootKind: kind });
    };
    if (isExistingFile(root)) {
      const base = root.split(/[\\/]/).pop() ?? "kimi";
      const lower = base.toLowerCase();
      const pf = parseFile(agentId, root, lower === "state.json" ? "state" : lower === "wire.jsonl" ? "wire" : "other");
      allFiles.push(root);
      const built = buildRawSession(agentId, root, kind, [pf], metaById);
      if (built.session) pushRaw({ id: built.session.id, ...built, session: built.session });
      sessionsByRoot.set(root, rootRaw);
      continue;
    }

    const indexJsonl = platformJoin(ctx, root, "session_index.jsonl");
    if (isExistingFile(indexJsonl)) {
      allFiles.push(indexJsonl);
      const parsedIndex = parseKimiSessionIndexJsonl(agentId, indexJsonl);
      for (const [id, row] of parsedIndex.metaById) {
        if (!metaById.has(id)) metaById.set(id, row);
      }
      for (const raw of parsedIndex.rawSessions) {
        pushRaw({
          id: raw.id,
          session: raw.session,
          usage: raw.usage,
          surface: raw.surface,
          files: [indexJsonl],
        });
      }
    }
    const indexDb = platformJoin(ctx, root, "database", "session-index-v5.sqlite");
    if (isExistingFile(indexDb)) {
      allFiles.push(indexDb);
      try {
        const parsed = parseKimiIndexDb(agentId, indexDb);
        for (const [id, row] of parsed.metaById) {
          if (!metaById.has(id)) metaById.set(id, row);
        }
        for (const raw of parsed.rawSessions) {
          pushRaw({
            id: raw.id,
            session: raw.session,
            usage: raw.usage,
            surface: raw.surface,
            files: [indexDb],
          });
        }
      } catch { /* corrupt/locked index db must not break other roots */ }
    }

    const sessionsDir = platformJoin(ctx, root, "sessions");
    const legacySessionsDir = kind === "legacy" ? sessionsDir : null;
    const rootIsSessions = /^sessions$/i.test(root.split(/[\\/]/).filter(Boolean).pop() ?? "");
    let files: string[] = [];
    if (kind === "override" || rootIsSessions) {
      files = walkFiles(root, { includeRootJson: true, includeStateWire: true });
    } else if (isExistingDir(sessionsDir)) {
      files = walkFiles(sessionsDir, { includeRootJson: true, includeStateWire: true });
    } else if (isExistingDir(root)) {
      files = walkFiles(root, { includeRootJson: false, includeStateWire: true });
    }
    if (legacySessionsDir && !isExistingDir(legacySessionsDir) && isExistingDir(root)) {
      files = walkFiles(root, { includeRootJson: true, includeStateWire: true });
    }
    const groups = new Map<string, ParsedFile[]>();
    for (const file of files) {
      if (!isExistingFile(file)) continue;
      if (file === indexJsonl || file === indexDb) continue;
      const base = file.split(/[\\/]/).pop()?.toLowerCase() ?? "";
      const parsedKind: ParsedFile["kind"] = base === "state.json" ? "state" : base === "wire.jsonl" ? "wire" : "other";
      const parsed = parseFile(agentId, file, parsedKind);
      allFiles.push(file);
      const key = groupKeyForFile(root, file);
      const arr = groups.get(key) ?? [];
      arr.push(parsed);
      groups.set(key, arr);
    }
    for (const [groupKey, parts] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const built = buildRawSession(agentId, groupKey, kind, parts, metaById);
      if (!built.session) continue;
      pushRaw({ id: built.session.id, ...built, session: built.session });
    }
    // Merge index summaries and file-derived views within the same root.
    const merged = new Map<string, DiscoveredRaw>();
    for (const raw of rootRaw) {
      const existing = merged.get(raw.id);
      merged.set(raw.id, existing ? mergeWithinRoot(existing, raw) : raw);
    }
    sessionsByRoot.set(root, [...merged.values()]);
  }

  // Cross-root precedence: KIMI_CODE_HOME/KIMI_DATA_DIR > ~/.kimi-code and
  // XDG/desktop current roots (in candidate order) > legacy ~/.kimi. Never
  // sum migrated copies from two roots.
  const byId = new Map<string, DiscoveredRaw>();
  const ordered = [...rootKinds].sort((a, b) => rootKindRank(b.kind) - rootKindRank(a.kind));
  for (const { root } of ordered) {
    for (const raw of sessionsByRoot.get(root) ?? []) {
      if (!byId.has(raw.id)) byId.set(raw.id, raw);
    }
  }
  const uniqueFiles = [...new Set(allFiles)].sort();
  return { roots: rootKinds.map((r) => r.root), sessions: [...byId.values()], allFiles: uniqueFiles, rootKinds };
}

function assignSurface(surface: KimiSurface, rootKind: KimiRootKind): "cli" | "code" {
  if (surface === "code") return "code";
  if (surface === "cli") return "cli";
  return rootKind === "legacy" || rootKind === "override" ? "cli" : "code";
}

function discoverForAdapter(agentId: "kimi-cli" | "kimi-code", ctx: DiscoveryContext): {
  roots: string[];
  sessions: AgentSession[];
  usage: NormalizedUsage[];
  files: string[];
} {
  const raw = discoverAllKimi(agentId, ctx);
  const selected = raw.sessions
    .map((s) => ({ ...s, assigned: assignSurface(s.surface, s.rootKind) }))
    .filter((s) => s.assigned === (agentId === "kimi-code" ? "code" : "cli"));
  return {
    roots: raw.roots,
    sessions: selected.map((s) => s.session),
    usage: selected.flatMap((s) => s.usage),
    files: [...new Set(selected.flatMap((s) => s.files))].sort(),
  };
}

function rootExists(ctx: DiscoveryContext): boolean {
  return [...kimiCodeHomeRoots(ctx), ...kimiOverrideRoots(ctx), ...kimiCurrentRoots(ctx), ...kimiLegacyRoots(ctx)]
    .some((root) => isExistingDir(root) || isExistingFile(root));
}

function makeKimiAdapter(agentId: "kimi-cli" | "kimi-code"): AgentAdapter {
  return {
    id: agentId,
    name: agentId === "kimi-code" ? "Kimi Code" : "Kimi CLI",
    adapterKey: "kimi-sessions",
    capability: "full-replay-and-tokens",
    async detect(ctx) {
      const install = probeAgentInstallation(ctx, agentId);
      const installed = rootExists(ctx) || install.installed;
      if (!installed) {
        return { agentId, installed: false, status: "not-installed", capability: "full-replay-and-tokens", detectedPaths: [] };
      }
      const discovered = discoverForAdapter(agentId, ctx);
      const detectedPaths = [...new Set([
        ...discovered.roots.filter((r) => isExistingDir(r) || isExistingFile(r)),
        ...discovered.files,
        ...(install.executable ? [install.executable] : []),
        ...(install.desktopApp ? [install.desktopApp] : []),
      ])];
      return {
        agentId,
        installed: true,
        status: discovered.usage.length > 0 ? "active" : "detected-no-usage",
        capability: "full-replay-and-tokens",
        detectedPaths,
        ...(discovered.usage.length === 0 ? {
          reason: agentId === "kimi-code"
            ? "Kimi Code installed; 0 token-bearing local sessions found yet"
            : "Kimi CLI installed; legacy/CLI sessions not found in local storage",
        } : {}),
      };
    },
    async discoverSources(ctx) {
      const roots = [...kimiCodeHomeRoots(ctx), ...kimiCurrentRoots(ctx), ...kimiLegacyRoots(ctx), ...kimiOverrideRoots(ctx)]
        .filter((r) => isExistingDir(r) || isExistingFile(r));
      const indexDbs = roots
        .map((r) => platformJoin(ctx, r, "database", "session-index-v5.sqlite"))
        .filter(isExistingFile);
      const envOverride = Boolean(ctx.env.KIMI_CODE_HOME || ctx.env.KIMI_DATA_DIR);
      return [
        ...roots.map((p) => ({
          path: p, canonicalPath: canonicalPathKey(p), kind: "directory" as const,
          origin: pathOrigin(ctx, p, envOverride),
        })),
        ...indexDbs.map((p) => ({
          path: p, canonicalPath: canonicalPathKey(p), kind: "sqlite" as const,
          origin: pathOrigin(ctx, p, envOverride),
        })),
      ];
    },
    async scan(ctx) {
      const discovered = discoverForAdapter(agentId, ctx);
      return {
        usageRecords: discovered.usage,
        sessions: discovered.sessions,
        cursors: cursorsForFiles(discovered.files),
        warnings: [],
      };
    },
  };
}

export const kimiCliAdapter = makeKimiAdapter("kimi-cli");
/** Kimi Code is the current product (Kimi CLI was archived Sept 23, 2026). */
export const kimiCodeAdapter = makeKimiAdapter("kimi-code");
export const kimiAdapter = kimiCliAdapter;
export function createKimiAdapter(id: "kimi-cli" | "kimi-code" = "kimi-cli"): AgentAdapter { return id === "kimi-code" ? kimiCodeAdapter : kimiCliAdapter; }
export { rowsIndicateCli, rowsIndicateCode };
