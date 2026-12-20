import { readdirSync } from "node:fs";
import type { AgentId, AgentSession, NormalizedUsage, SessionMessage, TokenUsage } from "@tokenlens/shared";
import { getAgentName } from "@tokenlens/shared";
import {
  appDataDir,
  canonicalPathKey,
  expandHomePath,
  localAppDataDir,
  localizeConfigPath,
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
import {
  asRecord,
  cursorsForFiles,
  deriveFilesTouched,
  emptyTokens,
  isExistingDir,
  isExistingFile,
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
import { pathOrigin, tokensFromNestedRecord, tokensFromUsageRecord, usageRecordToNormalized } from "./generic.ts";
import type { AgentAdapter, AdapterScanResult } from "./types.ts";

function pushUnique(out: string[], value: string | undefined): void {
  if (value && !out.includes(value)) out.push(value);
}

function joinLoose(dir: string, ...parts: string[]): string {
  return [dir.replace(/[\\/]+$/, ""), ...parts].join("/");
}

interface CrushProjectRef {
  path: string;
  dataDir: string;
}

/** Parse `projects.json` in any of the shapes Crush has shipped:
 *  `{projects: [...]}`, a bare array, or an id-keyed map. */
export function parseCrushProjectsJson(value: unknown): CrushProjectRef[] {
  const out: CrushProjectRef[] = [];
  const visit = (entry: unknown): void => {
    if (typeof entry === "string") {
      const path = entry.trim();
      if (path) out.push({ path, dataDir: "" });
      return;
    }
    const rec = asRecord(entry);
    if (!rec) return;
    const path = str(rec.path) || str(rec.project_path) || str(rec.projectPath) || str(rec.root) || str(rec.workspace) || str(rec.dir);
    const dataDir = str(rec.data_dir) || str(rec.dataDir) || str(rec.dataPath) || str(rec.data_path) || str(rec.db_dir);
    if (path || dataDir) out.push({ path, dataDir });
  };
  if (Array.isArray(value)) {
    for (const item of value) visit(item);
    return out;
  }
  const rec = asRecord(value);
  if (!rec) return out;
  if (Array.isArray(rec.projects)) {
    for (const item of rec.projects) visit(item);
    return out;
  }
  const nestedProjects = asRecord(rec.projects);
  if (nestedProjects) {
    for (const item of Object.values(nestedProjects)) visit(item);
    return out;
  }
  // id-keyed map { "<id>": { path, data_dir } } or { "<id>": "path" }
  for (const entry of Object.values(rec)) {
    if (typeof entry === "string" || asRecord(entry)) visit(entry);
  }
  return out;
}

export function crushProjectsJsonPaths(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const add = (p: string | undefined) => { if (p) pushUnique(out, p); };
  const globalData = ctx.env.CRUSH_GLOBAL_DATA?.trim();
  if (globalData) {
    const expanded = expandHomePath(ctx, globalData);
    if (/\.json$/i.test(expanded)) add(expanded);
    else add(joinLoose(expanded, "projects.json"));
  }
  if (ctx.platform === "win32") {
    add(platformJoin(ctx, localAppDataDir(ctx), "crush", "projects.json"));
    add(platformJoin(ctx, appDataDir(ctx), "crush", "projects.json"));
  } else if (ctx.platform === "darwin") {
    add(platformJoin(ctx, macAppSupport(ctx), "crush", "projects.json"));
    add(platformJoin(ctx, ctx.homedir, ".local", "share", "crush", "projects.json"));
  } else {
    add(platformJoin(ctx, xdgDataHome(ctx), "crush", "projects.json"));
    add(platformJoin(ctx, ctx.homedir, ".local", "share", "crush", "projects.json"));
    add(platformJoin(ctx, xdgConfigHome(ctx), "crush", "projects.json"));
  }
  if (ctx.isWsl) {
    for (const d of wslUserDirs(ctx, ["AppData", "Local", "crush", "projects.json"])) add(d);
    for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "crush", "projects.json"])) add(d);
    for (const d of wslUserDirs(ctx, [".local", "share", "crush", "projects.json"])) add(d);
  }
  return out;
}

export function crushDbPaths(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const add = (p: string | undefined) => { if (p) pushUnique(out, p); };

  const sqliteOverride = ctx.env.CRUSH_SQLITE_DB?.trim();
  if (sqliteOverride) {
    const expanded = expandHomePath(ctx, sqliteOverride);
    if (/\.db$/i.test(expanded)) add(expanded);
    else { add(joinLoose(expanded, "crush.db")); add(expanded); }
  }
  const legacyDir = ctx.env.CRUSH_DATA_DIR?.trim();
  if (legacyDir) {
    const expanded = expandHomePath(ctx, legacyDir);
    if (/\.db$/i.test(expanded)) add(expanded);
    else add(joinLoose(expanded, "crush.db"));
  }
  const globalData = ctx.env.CRUSH_GLOBAL_DATA?.trim();
  if (globalData) {
    const expanded = expandHomePath(ctx, globalData);
    if (/\.db$/i.test(expanded)) add(expanded);
    else if (/\.json$/i.test(expanded)) {
      // CRUSH_GLOBAL_DATA may point at projects.json itself; still add its
      // parent as a global data directory for .crush/crush.db discovery.
      add(expanded.replace(/[\\/][^\\/]+$/, ""));
    }
    else {
      add(joinLoose(expanded, "crush.db"));
      try {
        for (const entry of readdirSync(expanded, { withFileTypes: true })) {
          if (entry.isDirectory()) add(platformJoin(ctx, expanded, entry.name, "crush.db"));
        }
      } catch { /* missing global data dir */ }
    }
  }

  // Resolve per-project <project>/.crush/crush.db from projects.json.
  for (const jsonPath of crushProjectsJsonPaths(ctx)) {
    if (!isExistingFile(jsonPath)) continue;
    const refs = parseCrushProjectsJson(readJsonFile(jsonPath));
    for (const ref of refs) {
      const dataDir = ref.dataDir ? localizeConfigPath(ctx, ref.dataDir) : "";
      const projectPath = ref.path ? localizeConfigPath(ctx, ref.path) : "";
      if (dataDir) {
        if (/\.db$/i.test(dataDir)) add(dataDir);
        else {
          add(joinLoose(dataDir, "crush.db"));
          add(joinLoose(dataDir, ".crush", "crush.db"));
        }
      }
      if (projectPath) {
        add(joinLoose(projectPath, ".crush", "crush.db"));
        add(joinLoose(projectPath, "crush.db"));
      }
    }
  }

  const bases: string[] = [];
  if (ctx.platform === "darwin") {
    bases.push(
      platformJoin(ctx, macAppSupport(ctx), "crush"),
      platformJoin(ctx, ctx.homedir, ".local", "share", "crush"),
      platformJoin(ctx, ctx.homedir, ".crush"),
      platformJoin(ctx, xdgDataHome(ctx), "crush"),
    );
  } else if (ctx.platform === "win32") {
    bases.push(
      platformJoin(ctx, localAppDataDir(ctx), "crush"),
      platformJoin(ctx, appDataDir(ctx), "crush"),
      platformJoin(ctx, userProfileDir(ctx), ".crush"),
      platformJoin(ctx, userProfileDir(ctx), ".config", "crush"),
      platformJoin(ctx, xdgDataHome(ctx), "crush"),
    );
  } else {
    bases.push(
      platformJoin(ctx, xdgDataHome(ctx), "crush"),
      platformJoin(ctx, ctx.homedir, ".local", "share", "crush"),
      platformJoin(ctx, xdgConfigHome(ctx), "crush"),
      platformJoin(ctx, ctx.homedir, ".crush"),
    );
  }
  if (ctx.isWsl) {
    for (const d of wslUserDirs(ctx, [".crush", "crush.db"])) bases.push(d.replace(/\/crush\.db$/, ""));
    for (const d of wslUserDirs(ctx, [".local", "share", "crush"])) bases.push(d);
    for (const d of wslUserDirs(ctx, ["AppData", "Local", "crush"])) bases.push(d);
    for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "crush"])) bases.push(d);
  }
  for (const d of ctx.extraDirs ?? []) bases.push(d);
  for (const base of bases) {
    if (/\.db$/i.test(base)) add(base);
    else add(joinLoose(base, "crush.db"));
  }
  // project-local .crush/crush.db under explicit project dirs
  for (const p of ctx.projectDirs ?? []) add(platformJoin(ctx, p, ".crush", "crush.db"));
  const projEnv = ctx.env.TOKENLENS_PROJECT_DIRS?.trim();
  if (projEnv) {
    for (const p of projEnv.split(/[;:]/).filter(Boolean)) add(platformJoin(ctx, p, ".crush", "crush.db"));
  }

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const candidate of out) {
    const key = canonicalPathKey(candidate);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(candidate);
  }
  return unique;
}

/** Crush stores created_at/updated_at as Unix SECONDS (not milliseconds). */
function crushTimestampToIso(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    const ms = value < 1e12 ? value * 1000 : value;
    return isoFromTimestamp(ms);
  }
  return isoFromTimestamp(value);
}

function extractCrushPartsText(parts: unknown): string {
  if (typeof parts === "string") {
    try {
      const parsed = JSON.parse(parts) as unknown;
      const nested = extractCrushPartsText(parsed);
      return nested || parts;
    } catch {
      return parts;
    }
  }
  if (!Array.isArray(parts)) {
    const rec = asRecord(parts);
    if (!rec) return "";
    const data = asRecord(rec.data) ?? asRecord(rec.content);
    return str(rec.text) || str(data?.text) || str(rec.content) || str(data?.content);
  }
  const texts: string[] = [];
  for (const item of parts) {
    const rec = asRecord(item);
    if (!rec) { if (typeof item === "string") texts.push(item); continue; }
    const type = str(rec.type);
    if (type === "tool_call" || type === "tool_result" || type === "tool") continue;
    const data = asRecord(rec.data) ?? {};
    const text = str(rec.text) || str(data.text) || str(rec.content) || str(data.content);
    if (text) texts.push(text);
  }
  return texts.join("\n");
}

function extractCrushTokens(value: unknown, depth = 0): TokenUsage | undefined {
  if (depth > 5 || value === null || value === undefined) return undefined;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed || (trimmed[0] !== "{" && trimmed[0] !== "[")) return undefined;
    try { return extractCrushTokens(JSON.parse(trimmed) as unknown, depth + 1); } catch { return undefined; }
  }
  if (Array.isArray(value)) {
    const sum = emptyTokens();
    let any = false;
    for (const item of value) {
      const t = extractCrushTokens(item, depth + 1);
      if (!t || t.total <= 0) continue;
      sum.input += t.input; sum.output += t.output; sum.reasoning += t.reasoning;
      sum.cacheRead += t.cacheRead; sum.cacheWrite += t.cacheWrite; sum.total += t.total;
      any = true;
    }
    return any ? sum : undefined;
  }
  const rec = asRecord(value);
  if (!rec) return undefined;
  const direct = tokensFromNestedRecord(rec);
  if (direct && direct.total > 0) return direct;
  for (const key of ["parts", "data", "content", "payload", "message", "result"]) {
    if (rec[key] === undefined) continue;
    const nested = extractCrushTokens(rec[key], depth + 1);
    if (nested && nested.total > 0) return nested;
  }
  return undefined;
}

export function parseCrushDb(agentId: AgentId, dbPath: string): {
  sessions: AgentSession[];
  usage: NormalizedUsage[];
} {
  const sessions: AgentSession[] = [];
  const usage: NormalizedUsage[] = [];
  let db;
  try { db = openReadOnlySqlite(dbPath); } catch { return { sessions, usage }; }
  try {
    const tables = sqliteTables(db);
    if (!tables.includes("sessions")) return { sessions, usage };
    const sessionRows = db.prepare("SELECT * FROM sessions").all() as unknown as Row[];
    const hasMessages = tables.includes("messages");
    const messageRows = hasMessages
      ? (db.prepare("SELECT * FROM messages ORDER BY rowid").all() as unknown as Row[])
      : [];
    const bySession = new Map<string, Row[]>();
    for (const m of messageRows) {
      const sid = str(m.session_id) || str(m.sessionId);
      if (!sid) continue;
      const arr = bySession.get(sid) ?? [];
      arr.push(m);
      bySession.set(sid, arr);
    }

    for (const srow of sessionRows) {
      // Skip child/subagent sessions to avoid double-counting the parent tree.
      const parentRef = srow.parent_session_id ?? srow.parentSessionId;
      if ((typeof parentRef === "string" && parentRef.trim() !== "") || (typeof parentRef === "number" && parentRef > 0)) continue;
      const sid = str(srow.id) || str(srow.session_id);
      if (!sid) continue;
      const usageStart = usage.length;
      const rows = bySession.get(sid) ?? [];
      const messages: SessionMessage[] = [];
      let messageUsageCount = 0;
      let seq = 0;
      let model = str(srow.model) || str(asRecord(srow.model)?.name) || str(srow.model_name);
      for (const m of rows) {
        seq += 1;
        const ts = crushTimestampToIso(m.created_at ?? m.createdAt ?? m.timestamp ?? m.ts ?? m.updated_at)
          ?? new Date(0).toISOString();
        const mModel = str(m.model) || str(m.model_name) || model;
        if (mModel && !model) model = mModel;
        const role = str(m.role) === "user" ? "user" : "assistant";
        const rawParts = m.parts ?? m.data ?? m.content_json ?? m.contentJson ?? m.content ?? m.text;
        const text = extractCrushPartsText(rawParts);
        const tokens = tokensFromNestedRecord(m)
          ?? extractCrushTokens(m.parts)
          ?? extractCrushTokens(m.data)
          ?? tokensFromUsageRecord(m);
        const mid = str(m.id) || `crush-${sid}-${seq}`;
        if (text || tokens) {
          messages.push({
            id: mid, role, timestamp: ts, text: truncate(text, 8000), toolCalls: [],
            ...(mModel ? { model: mModel } : {}),
            ...(tokens && tokens.total > 0 ? {
              tokens,
              estimatedCostUsd: estimateCostUsd(mModel || "unknown", tokens),
              accounting: "provider-reported",
            } : {}),
          });
        }
        if (tokens && tokens.total > 0) {
          messageUsageCount += 1;
          usage.push(usageRecordToNormalized({
            agentId, sessionId: sid, messageId: mid, model: mModel || undefined,
            provider: str(m.provider) || undefined, timestamp: ts, tokens, sourcePath: dbPath,
            sequenceKey: `seq-${seq}`,
          }));
        }
      }

      if (messageUsageCount === 0) {
        const prompt = num(srow.prompt_tokens ?? srow.input_tokens ?? srow.tokens_input);
        const completion = num(srow.completion_tokens ?? srow.output_tokens ?? srow.tokens_output);
        const cacheRead = num(srow.cache_read_tokens ?? srow.cached_tokens);
        const reasoning = num(srow.reasoning_tokens);
        const totalCol = num(srow.total_tokens);
        if (prompt + completion + cacheRead + reasoning + totalCol > 0) {
          const tokens: TokenUsage = prompt + completion > 0
            ? { input: prompt, output: completion, reasoning, cacheRead, cacheWrite: 0, total: prompt + completion + cacheRead + reasoning }
            : { input: totalCol || cacheRead, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: totalCol || cacheRead };
          const ts = crushTimestampToIso(srow.updated_at ?? srow.updatedAt ?? srow.created_at)
            ?? new Date(0).toISOString();
          const cost = typeof srow.cost === "number" && srow.cost > 0 ? srow.cost : estimateCostUsd(model || "unknown", tokens);
          usage.push(usageRecordToNormalized({
            agentId, sessionId: sid, model: model || undefined, timestamp: ts, tokens,
            sourcePath: dbPath, cost, granularity: "session", sequenceKey: "session-total",
          }));
          if (messages.length === 0) {
            messages.push({
              id: `crush-${sid}-total`, role: "assistant", timestamp: ts,
              text: str(srow.title) || "", toolCalls: [], ...(model ? { model } : {}),
              tokens, estimatedCostUsd: cost, accounting: "provider-reported",
            });
          }
        }
      }
      if (messages.length === 0 && usage.length === usageStart) continue;
      const created = crushTimestampToIso(srow.created_at ?? srow.createdAt)
        ?? messages[0]?.timestamp ?? new Date(0).toISOString();
      const updated = crushTimestampToIso(srow.updated_at ?? srow.updatedAt)
        ?? messages[messages.length - 1]?.timestamp ?? created;
      const sessionUsage = usage.filter((u) => u.sessionId === sid);
      const total = sessionUsage.reduce((acc, u) => {
        acc.input += u.inputTokens; acc.output += u.outputTokens; acc.reasoning += u.reasoningTokens;
        acc.cacheRead += u.cacheReadTokens; acc.cacheWrite += u.cacheWriteTokens; acc.total += u.totalTokens;
        return acc;
      }, emptyTokens());
      sessions.push({
        id: sid, agent: agentId,
        title: str(srow.title) || titleFromFirstUser(messages),
        projectPath: toForwardSlashes(str(srow.project_path) || str(srow.projectPath) || str(srow.cwd)),
        startedAt: created, updatedAt: updated, primaryModel: model || "unknown",
        accounting: "provider-reported", totalTokens: total,
        estimatedCostUsd: typeof srow.cost === "number" && srow.cost > 0
          ? srow.cost
          : sessionUsage.reduce((s, u) => s + (u.cost ?? 0), 0),
        filesTouched: deriveFilesTouched(messages), messages,
      });
    }
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
  return { sessions, usage };
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export const crushAdapter: AgentAdapter = {
  id: "crush",
  name: getAgentName("crush"),
  adapterKey: "crush-sqlite",
  capability: "session-aggregate",
  async detect(ctx) {
    const paths = crushDbPaths(ctx).filter(isExistingFile);
    const install = probeAgentInstallation(ctx, "crush");
    if (!paths.length) {
      if (install.installed) {
        return { agentId: "crush", installed: true, status: "detected-no-usage", capability: "session-aggregate", detectedPaths: [], reason: "Crush installed; 0 local session databases found yet" };
      }
      return { agentId: "crush", installed: false, status: "not-installed", capability: "session-aggregate", detectedPaths: [] };
    }
    let usageCount = 0;
    for (const p of paths) {
      try { usageCount += parseCrushDb("crush", p).usage.length; } catch { /* corrupt/locked db */ }
      if (usageCount > 0) break;
    }
    return {
      agentId: "crush", installed: true,
      status: usageCount > 0 ? "active" : "detected-no-usage",
      capability: "session-aggregate", detectedPaths: paths,
      ...(usageCount === 0 ? { reason: "Crush database found; 0 provider-reported token records yet" } : {}),
    };
  },
  async discoverSources(ctx) {
    return crushDbPaths(ctx).filter(isExistingFile).map((p) => ({
      path: p, canonicalPath: canonicalPathKey(p), kind: "sqlite" as const,
      origin: pathOrigin(ctx, p, Boolean(ctx.env.CRUSH_SQLITE_DB || ctx.env.CRUSH_DATA_DIR || ctx.env.CRUSH_GLOBAL_DATA)),
    }));
  },
  async scan(ctx) {
    const paths = crushDbPaths(ctx).filter(isExistingFile);
    const bySession = new Map<string, AgentSession>();
    const usageByKey = new Map<string, NormalizedUsage>();
    const warnings: string[] = [];
    for (const p of paths) {
      try {
        const parsed = parseCrushDb("crush", p);
        for (const s of parsed.sessions) {
          const existing = bySession.get(s.id);
          if (!existing || s.messages.length > existing.messages.length) bySession.set(s.id, s);
        }
        for (const u of parsed.usage) {
          const key = `${u.sessionId}|${u.messageId ?? ""}|${u.timestamp}|${u.totalTokens}`;
          if (!usageByKey.has(key)) usageByKey.set(key, u);
        }
      } catch (e) {
        warnings.push(`${p}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return {
      usageRecords: [...usageByKey.values()],
      sessions: [...bySession.values()],
      cursors: cursorsForFiles(paths),
      warnings,
    } satisfies AdapterScanResult;
  },
};

export function createCrushAdapter(): AgentAdapter { return crushAdapter; }
export { isExistingDir };
