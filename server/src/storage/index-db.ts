import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AgentSession, DetectionResult, NormalizedUsage, OverviewStats, ProviderStats, TimeSeriesBucket } from "@tokenlens/shared";
import { normalizeLegacyAgentId } from "@tokenlens/shared";
import { canonicalPathKey } from "../platform/paths.ts";
import type { ScanCursor } from "../adapters/types.ts";

export interface UsageQuery {
  agent?: string | undefined;
  /** Canonical agent ids excluded from this query (tracks disabled agents). */
  excludeAgents?: readonly string[] | undefined;
  model?: string | undefined;
  provider?: string | undefined;
  accounting?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface OverviewQuery extends UsageQuery {
  granularity?: "day" | "week" | "month";
  /** Optional read-time cost adjustment (pricing overrides); never mutates the DB. */
  costTransform?: ((record: NormalizedUsage) => number) | undefined;
}

const SCHEMA_VERSION = 1;

export class IndexDb {
  private db: DatabaseSync;
  readonly path: string;
  private closed = false;

  constructor(dbPath: string) {
    this.path = dbPath;
    if (dbPath !== ":memory:") {
      try { mkdirSync(dirname(dbPath), { recursive: true }); } catch { /* ignore */ }
    }
    this.db = new DatabaseSync(dbPath, { timeout: 5000 });
    // WAL only on TokenLens's own DB (never on sources)
    try { this.db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;"); } catch { /* memory db */ }
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS usage_records (
        id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, agent_name TEXT, session_id TEXT NOT NULL,
        message_id TEXT, request_id TEXT, provider TEXT, model TEXT, timestamp TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0, cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        reasoning_tokens INTEGER NOT NULL DEFAULT 0, total_tokens INTEGER NOT NULL DEFAULT 0,
        cost REAL, cost_accounting TEXT, accounting TEXT NOT NULL DEFAULT 'provider-reported',
        granularity TEXT, source_path TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_usage_ts ON usage_records(timestamp DESC);
      CREATE INDEX IF NOT EXISTS idx_usage_agent_ts ON usage_records(agent_id, timestamp DESC);
      CREATE INDEX IF NOT EXISTS idx_usage_model ON usage_records(model);
      CREATE INDEX IF NOT EXISTS idx_usage_provider ON usage_records(provider);
      CREATE INDEX IF NOT EXISTS idx_usage_session ON usage_records(session_id);
      CREATE INDEX IF NOT EXISTS idx_usage_accounting ON usage_records(accounting);
      CREATE TABLE IF NOT EXISTS sessions_cache (
        composite_id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, session_id TEXT NOT NULL,
        title TEXT, project_path TEXT, model TEXT, provider TEXT, started_at TEXT, updated_at TEXT,
        total_tokens INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0, payload_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS scan_cursors (
        canonical_path TEXT PRIMARY KEY, agent_id TEXT, mtime_ms REAL, size INTEGER,
        wal_mtime_ms REAL, wal_size INTEGER, byte_offset INTEGER, remainder TEXT, last_scanned_at TEXT
      );
      CREATE TABLE IF NOT EXISTS agent_status (
        agent_id TEXT PRIMARY KEY, status TEXT, installed INTEGER, capability TEXT,
        session_count INTEGER NOT NULL DEFAULT 0, usage_count INTEGER NOT NULL DEFAULT 0,
        detected_paths_json TEXT, reason TEXT, checked_at TEXT
      );
    `);
    const row = this.db.prepare("SELECT version FROM schema_migrations WHERE version=?").get(SCHEMA_VERSION);
    if (!row) {
      this.db.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?,?)")
        .run(SCHEMA_VERSION, new Date().toISOString());
    }
  }

  upsertUsage(records: NormalizedUsage[]): number {
    if (records.length === 0) return 0;
    const now = new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT INTO usage_records(id,agent_id,agent_name,session_id,message_id,request_id,provider,model,timestamp,
        input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,reasoning_tokens,total_tokens,cost,cost_accounting,accounting,granularity,source_path,updated_at)
      VALUES (@id,@agent_id,@agent_name,@session_id,@message_id,@request_id,@provider,@model,@timestamp,
        @input_tokens,@output_tokens,@cache_read_tokens,@cache_write_tokens,@reasoning_tokens,@total_tokens,@cost,@cost_accounting,@accounting,@granularity,@source_path,@updated_at)
      ON CONFLICT(id) DO UPDATE SET agent_id=excluded.agent_id,agent_name=excluded.agent_name,session_id=excluded.session_id,
        message_id=excluded.message_id,request_id=excluded.request_id,provider=excluded.provider,model=excluded.model,timestamp=excluded.timestamp,
        input_tokens=excluded.input_tokens,output_tokens=excluded.output_tokens,cache_read_tokens=excluded.cache_read_tokens,
        cache_write_tokens=excluded.cache_write_tokens,reasoning_tokens=excluded.reasoning_tokens,total_tokens=excluded.total_tokens,
        cost=excluded.cost,cost_accounting=excluded.cost_accounting,accounting=excluded.accounting,granularity=excluded.granularity,
        source_path=excluded.source_path,updated_at=excluded.updated_at
    `);
    this.db.exec("BEGIN");
    try {
      for (const r of records) {
        stmt.run({
          id: r.id, agent_id: r.agentId, agent_name: r.agentName ?? null, session_id: r.sessionId,
          message_id: r.messageId ?? null, request_id: r.requestId ?? null, provider: r.provider ?? null,
          model: r.model ?? null, timestamp: r.timestamp,
          input_tokens: num(r.inputTokens), output_tokens: num(r.outputTokens),
          cache_read_tokens: num(r.cacheReadTokens), cache_write_tokens: num(r.cacheWriteTokens),
          reasoning_tokens: num(r.reasoningTokens), total_tokens: num(r.totalTokens),
          cost: typeof r.cost === "number" && Number.isFinite(r.cost) ? r.cost : null,
          cost_accounting: r.costAccounting ?? null, accounting: r.accounting ?? "provider-reported",
          granularity: r.granularity ?? null, source_path: r.sourcePath ?? "", updated_at: now,
        } as never);
      }
      this.db.exec("COMMIT");
    } catch (e) {
      try { this.db.exec("ROLLBACK"); } catch { /* ignore */ }
      throw e;
    }
    return records.length;
  }

  upsertSessions(sessions: AgentSession[]): number {
    if (sessions.length === 0) return 0;
    const stmt = this.db.prepare(`
      INSERT INTO sessions_cache(composite_id,agent_id,session_id,title,project_path,model,provider,started_at,updated_at,total_tokens,cost_usd,payload_json)
      VALUES (@cid,@agent_id,@session_id,@title,@project_path,@model,@provider,@started_at,@updated_at,@total_tokens,@cost_usd,@payload)
      ON CONFLICT(composite_id) DO UPDATE SET title=excluded.title,project_path=excluded.project_path,model=excluded.model,
        provider=excluded.provider,started_at=excluded.started_at,updated_at=excluded.updated_at,total_tokens=excluded.total_tokens,
        cost_usd=excluded.cost_usd,payload_json=excluded.payload_json
    `);
    this.db.exec("BEGIN");
    try {
      for (const s of sessions) {
        const agentId = normalizeLegacyAgentId(s.agent) ?? s.agent;
        stmt.run({
          cid: `${agentId}:${s.id}`, agent_id: agentId, session_id: s.id, title: s.title ?? null,
          project_path: s.projectPath ?? null, model: s.primaryModel ?? null, provider: s.provider ?? null,
          started_at: s.startedAt ?? null, updated_at: s.updatedAt ?? null,
          total_tokens: s.totalTokens?.total ?? 0, cost_usd: s.estimatedCostUsd ?? 0,
          payload: JSON.stringify(s),
        } as never);
      }
      this.db.exec("COMMIT");
    } catch (e) {
      try { this.db.exec("ROLLBACK"); } catch { /* ignore */ }
      throw e;
    }
    return sessions.length;
  }

  setCursor(cursor: ScanCursor, agentId?: string): void {
    this.db.prepare(`
      INSERT INTO scan_cursors(canonical_path,agent_id,mtime_ms,size,wal_mtime_ms,wal_size,byte_offset,remainder,last_scanned_at)
      VALUES (?,?,?,?,?,?,?,?,?)
      ON CONFLICT(canonical_path) DO UPDATE SET agent_id=excluded.agent_id,mtime_ms=excluded.mtime_ms,size=excluded.size,
        wal_mtime_ms=excluded.wal_mtime_ms,wal_size=excluded.wal_size,byte_offset=excluded.byte_offset,remainder=excluded.remainder,last_scanned_at=excluded.last_scanned_at
    `).run(cursor.canonicalPath, agentId ?? null, cursor.mtimeMs ?? null, cursor.size ?? null,
      cursor.walMtimeMs ?? null, cursor.walSize ?? null, cursor.byteOffset ?? null, cursor.remainder ?? null, new Date().toISOString());
  }

  setCursors(cursors: Record<string, ScanCursor>, agentId?: string): void {
    for (const c of Object.values(cursors)) this.setCursor(c, agentId);
  }

  getCursor(canonicalPath: string): ScanCursor | null {
    const key = canonicalPathKey(canonicalPath);
    const rows = this.db.prepare("SELECT * FROM scan_cursors").all() as Array<Record<string, unknown>>;
    const row = rows.find((r) => String(r.canonical_path) === key || canonicalPathKey(String(r.canonical_path)) === key);
    if (!row) return null;
    return rowToCursor(row);
  }

  getAllCursors(): Record<string, ScanCursor> {
    const rows = this.db.prepare("SELECT * FROM scan_cursors").all() as Array<Record<string, unknown>>;
    const out: Record<string, ScanCursor> = {};
    for (const r of rows) { const c = rowToCursor(r); out[c.canonicalPath] = c; }
    return out;
  }

  clearCursors(): void { this.db.exec("DELETE FROM scan_cursors"); }

  upsertAgentStatus(d: DetectionResult, sessionCount = 0, usageCount = 0): void {
    this.db.prepare(`
      INSERT INTO agent_status(agent_id,status,installed,capability,session_count,usage_count,detected_paths_json,reason,checked_at)
      VALUES (?,?,?,?,?,?,?,?,?)
      ON CONFLICT(agent_id) DO UPDATE SET status=excluded.status,installed=excluded.installed,capability=excluded.capability,
        session_count=excluded.session_count,usage_count=excluded.usage_count,detected_paths_json=excluded.detected_paths_json,
        reason=excluded.reason,checked_at=excluded.checked_at
    `).run(d.agentId, d.status, d.installed ? 1 : 0, d.capability, sessionCount, usageCount,
      JSON.stringify(d.detectedPaths ?? []), d.reason ?? null, new Date().toISOString());
  }

  queryUsage(q: UsageQuery = {}): NormalizedUsage[] {
    const { clauses, params } = buildWhere(q);
    const limit = q.limit && q.limit > 0 ? Math.floor(q.limit) : 5000;
    const offset = q.offset && q.offset > 0 ? Math.floor(q.offset) : 0;
    const rows = this.db.prepare(
      `SELECT * FROM usage_records ${clauses} ORDER BY timestamp DESC, id ASC LIMIT ? OFFSET ?`,
    ).all(...params, limit, offset) as Array<Record<string, unknown>>;
    return rows.map(rowToUsage);
  }

  countUsage(q: UsageQuery = {}): number {
    const { clauses, params } = buildWhere(q);
    const row = this.db.prepare(`SELECT COUNT(*) as c FROM usage_records ${clauses}`).get(...params) as { c: number } | undefined;
    return Number(row?.c ?? 0);
  }

  listSessions(q: UsageQuery & { q?: string | undefined } = {}): AgentSession[] {
    let rows = this.db.prepare("SELECT payload_json FROM sessions_cache ORDER BY updated_at DESC").all() as Array<{ payload_json: string }>;
    let sessions = rows.map((r) => { try { return JSON.parse(r.payload_json) as AgentSession; } catch { return null; } }).filter(Boolean) as AgentSession[];
    const agent = q.agent ? normalizeLegacyAgentId(q.agent) : null;
    if (q.agent && q.agent !== "all") sessions = agent ? sessions.filter((s) => normalizeLegacyAgentId(s.agent) === agent) : [];
    const excludedAgents = new Set<string>();
    for (const raw of q.excludeAgents ?? []) {
      const id = normalizeLegacyAgentId(raw) ?? raw.trim();
      if (id) excludedAgents.add(id);
    }
    if (excludedAgents.size > 0) {
      sessions = sessions.filter((s) => !excludedAgents.has(normalizeLegacyAgentId(s.agent) ?? s.agent));
    }
    const modelKey = normalizeModelFilter(q.model);
    if (modelKey) sessions = sessions.filter((s) => sessionMatchesModel(s, modelKey));
    if (q.provider) sessions = sessions.filter((s) => (s.provider ?? "").toLowerCase() === q.provider!.toLowerCase() || s.messages.some((m) => (m.provider ?? "").toLowerCase() === q.provider!.toLowerCase()));
    if (q.accounting) sessions = sessions.filter((s) => s.accounting === q.accounting || s.messages.some((m) => m.accounting === q.accounting));
    if (q.from) sessions = sessions.filter((s) => s.startedAt >= q.from!);
    if (q.to) sessions = sessions.filter((s) => s.startedAt <= q.to!);
    if (q.q) {
      const needle = q.q.toLowerCase();
      sessions = sessions.filter((s) => `${s.title} ${s.projectPath} ${s.primaryModel} ${s.id}`.toLowerCase().includes(needle));
    }
    return sessions;
  }

  getSession(compositeOrId: string): AgentSession | null {
    const direct = this.db.prepare("SELECT payload_json FROM sessions_cache WHERE composite_id=? OR session_id=?").get(compositeOrId, compositeOrId) as { payload_json: string } | undefined;
    if (direct) { try { return JSON.parse(direct.payload_json) as AgentSession; } catch { return null; } }
    // try agent:id split
    const idx = compositeOrId.indexOf(":");
    if (idx > 0) {
      const agent = normalizeLegacyAgentId(compositeOrId.slice(0, idx));
      const sid = compositeOrId.slice(idx + 1);
      if (agent) return this.getSession(`${agent}:${sid}`);
    }
    return null;
  }

  overview(q: OverviewQuery = {}): OverviewStats {
    const { clauses, params } = buildWhere(q);
    const agg = this.db.prepare(`
      SELECT COUNT(*) as records, COALESCE(SUM(total_tokens),0) as total, COALESCE(SUM(input_tokens),0) as inp,
        COALESCE(SUM(output_tokens),0) as outp, COALESCE(SUM(cache_read_tokens),0) as cr,
        COALESCE(SUM(cache_write_tokens),0) as cw, COALESCE(SUM(reasoning_tokens),0) as reas,
        COALESCE(SUM(cost),0) as cost
      FROM usage_records ${clauses}`).get(...params) as Record<string, unknown>;
    const total = n(agg.total); const inp = n(agg.inp); const cr = n(agg.cr); const cw = n(agg.cw);
    const denom = inp + cr + cw;
    const byAgentRows = this.db.prepare(`
      SELECT agent_id, agent_name, COALESCE(SUM(total_tokens),0) as tokens, COALESCE(SUM(cost),0) as cost_usd,
        COUNT(DISTINCT session_id) as sessions, COUNT(*) as records
      FROM usage_records ${clauses} GROUP BY agent_id, agent_name ORDER BY tokens DESC`).all(...params) as Array<Record<string, unknown>>;
    const byModelRows = this.db.prepare(`
      SELECT COALESCE(model,'unknown') as model, agent_id, COALESCE(SUM(total_tokens),0) as tokens, COALESCE(SUM(cost),0) as cost_usd
      FROM usage_records ${clauses} GROUP BY model, agent_id ORDER BY tokens DESC`).all(...params) as Array<Record<string, unknown>>;
    const byProviderRows = this.db.prepare(`
      SELECT COALESCE(provider,'unknown') as provider, COALESCE(SUM(total_tokens),0) as tokens,
        COALESCE(SUM(input_tokens),0) as inp, COALESCE(SUM(output_tokens),0) as outp,
        COALESCE(SUM(cache_read_tokens),0) as cr, COALESCE(SUM(cache_write_tokens),0) as cw,
        COALESCE(SUM(reasoning_tokens),0) as reas, COALESCE(SUM(cost),0) as cost_usd, COUNT(*) as records
      FROM usage_records ${clauses} GROUP BY provider ORDER BY tokens DESC`).all(...params) as Array<Record<string, unknown>>;
    const rawUsageRows = this.queryUsage({ ...q, limit: 200000 });
    const costTransform = q.costTransform;
    const usageRows = costTransform
      ? rawUsageRows.map((row) => ({ ...row, cost: costTransform(row) }))
      : rawUsageRows;
    const granularity = q.granularity ?? "day";
    const buckets = bucketize(usageRows, granularity);
    const cost = costTransform
      ? usageRows.reduce((sum, row) => sum + (row.cost ?? 0), 0)
      : n(agg.cost);
    const agentCosts = new Map<string, number>();
    const modelCosts = new Map<string, number>();
    const providerCosts = new Map<string, number>();
    if (costTransform) {
      for (const row of usageRows) {
        const rowCost = row.cost ?? 0;
        const agentKey = normalizeLegacyAgentId(String(row.agentId)) ?? String(row.agentId);
        agentCosts.set(agentKey, (agentCosts.get(agentKey) ?? 0) + rowCost);
        const modelKey = `${agentKey}\u0000${row.model || "unknown"}`;
        modelCosts.set(modelKey, (modelCosts.get(modelKey) ?? 0) + rowCost);
        const providerKey = row.provider ?? "unknown";
        providerCosts.set(providerKey, (providerCosts.get(providerKey) ?? 0) + rowCost);
      }
    }
    // Session totals from sessions_cache honoring agent filter when usage is empty
    const hasSessionFilter = Boolean(
      (q.agent && q.agent !== "all") ||
      normalizeModelFilter(q.model) ||
      (q.provider && q.provider !== "all") ||
      (q.accounting && q.accounting !== "all") ||
      q.from ||
      q.to,
    );
    const sessCountRow = this.db.prepare("SELECT COUNT(*) as c FROM sessions_cache").get() as { c: number } | undefined;
    const totalSessions = hasSessionFilter
      ? this.listSessions({ agent: q.agent, model: q.model, provider: q.provider, accounting: q.accounting, from: q.from, to: q.to }).length
      : Number(sessCountRow?.c ?? 0);
    return {
      totalTokens: total,
      inputTokens: inp, outputTokens: n(agg.outp), cacheReadTokens: cr, cacheWriteTokens: cw, reasoningTokens: n(agg.reas),
      cacheHitRate: denom > 0 ? cr / denom : 0,
      estimatedCostUsd: cost, estCostUsd: cost,
      totalSessions,
      dailyActivity: buckets.map((b) => ({ date: b.date, tokens: b.tokens, sessions: b.sessions })),
      byModel: byModelRows.map((r) => {
        const agent = normalizeLegacyAgentId(String(r.agent_id)) ?? String(r.agent_id);
        const model = String(r.model);
        const lookupModel = model || "unknown";
        return {
          model,
          agent: agent as never,
          tokens: n(r.tokens),
          costUsd: costTransform ? (modelCosts.get(`${agent}\u0000${lookupModel}`) ?? 0) : n(r.cost_usd),
        };
      }),
      byAgent: byAgentRows.map((r) => {
        const agent = normalizeLegacyAgentId(String(r.agent_id)) ?? String(r.agent_id);
        return {
          agent: agent as never,
          name: String(r.agent_name ?? r.agent_id),
          tokens: n(r.tokens),
          costUsd: costTransform ? (agentCosts.get(agent) ?? 0) : n(r.cost_usd),
          sessions: n(r.sessions),
          records: n(r.records),
        };
      }),
      byProvider: byProviderRows.map((r): ProviderStats => {
        const provider = String(r.provider);
        return {
          provider,
          tokens: n(r.tokens),
          inputTokens: n(r.inp),
          outputTokens: n(r.outp),
          cacheReadTokens: n(r.cr),
          cacheWriteTokens: n(r.cw),
          reasoningTokens: n(r.reas),
          costUsd: costTransform ? (providerCosts.get(provider) ?? 0) : n(r.cost_usd),
          records: n(r.records),
        };
      }),
      timeSeries: buckets,
      granularity,
    };
  }

  counts(): { usage: number; sessions: number } {
    const u = this.db.prepare("SELECT COUNT(*) as c FROM usage_records").get() as { c: number } | undefined;
    const s = this.db.prepare("SELECT COUNT(*) as c FROM sessions_cache").get() as { c: number } | undefined;
    return { usage: Number(u?.c ?? 0), sessions: Number(s?.c ?? 0) };
  }

  /** Real total token count across all indexed usage records (no cap, no estimate). */
  totalTokens(): number {
    const row = this.db
      .prepare("SELECT COALESCE(SUM(total_tokens),0) as t FROM usage_records")
      .get() as { t?: unknown } | undefined;
    return typeof row?.t === "number" && Number.isFinite(row.t) ? row.t : 0;
  }

  agentTotals(): Map<string, { tokens: number; costUsd: number }> {
    const rows = this.db.prepare("SELECT agent_id, COALESCE(SUM(total_tokens),0) as t, COALESCE(SUM(cost),0) as c FROM usage_records GROUP BY agent_id").all() as Array<Record<string, unknown>>;
    const m = new Map<string, { tokens: number; costUsd: number }>();
    for (const r of rows) m.set(String(r.agent_id), { tokens: n(r.t), costUsd: n(r.c) });
    return m;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try { this.db.close(); } catch { /* ignore */ }
  }
}

function num(v: number | undefined): number { return typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0; }
function n(v: unknown): number { return typeof v === "number" && Number.isFinite(v) ? v : 0; }

function normalizeModelValue(model: string | null | undefined): string {
  return (model ?? "").trim().toLowerCase();
}

function normalizeModelFilter(model: string | null | undefined): string {
  const key = normalizeModelValue(model);
  return key && key !== "all" ? key : "";
}

function sessionMatchesModel(session: AgentSession, modelKey: string): boolean {
  if (!modelKey) return true;
  if (normalizeModelValue(session.primaryModel) === modelKey) return true;
  return session.messages.some((message) => normalizeModelValue(message.model) === modelKey);
}

function buildWhere(q: UsageQuery): { clauses: string; params: string[] } {
  const parts: string[] = []; const params: string[] = [];
  if (q.agent && q.agent !== "all") {
    const a = normalizeLegacyAgentId(q.agent);
    if (a) { parts.push("agent_id=?"); params.push(a); } else { parts.push("1=0"); }
  }
  const excludedAgents: string[] = [];
  for (const raw of q.excludeAgents ?? []) {
    const id = normalizeLegacyAgentId(raw) ?? raw.trim();
    if (id && !excludedAgents.includes(id)) excludedAgents.push(id);
  }
  if (excludedAgents.length > 0) {
    parts.push(`agent_id NOT IN (${excludedAgents.map(() => "?").join(",")})`);
    params.push(...excludedAgents);
  }
  const modelKey = normalizeModelFilter(q.model);
  if (modelKey) { parts.push("LOWER(TRIM(COALESCE(model,''))) = ?"); params.push(modelKey); }
  if (q.provider) { parts.push("LOWER(COALESCE(provider,''))=?"); params.push(q.provider.toLowerCase()); }
  if (q.accounting) { parts.push("accounting=?"); params.push(q.accounting); }
  if (q.from) { parts.push("timestamp>=?"); params.push(q.from); }
  if (q.to) { parts.push("timestamp<=?"); params.push(q.to); }
  return { clauses: parts.length ? `WHERE ${parts.join(" AND ")}` : "", params };
}

function rowToUsage(r: Record<string, unknown>): NormalizedUsage {
  return {
    id: String(r.id), agentId: (normalizeLegacyAgentId(String(r.agent_id)) ?? String(r.agent_id)) as never,
    agentName: String(r.agent_name ?? r.agent_id), sessionId: String(r.session_id),
    ...(r.message_id ? { messageId: String(r.message_id) } : {}),
    ...(r.request_id ? { requestId: String(r.request_id) } : {}),
    ...(r.provider ? { provider: String(r.provider) } : {}),
    ...(r.model ? { model: String(r.model) } : {}),
    timestamp: String(r.timestamp),
    inputTokens: n(r.input_tokens), outputTokens: n(r.output_tokens),
    cacheReadTokens: n(r.cache_read_tokens), cacheWriteTokens: n(r.cache_write_tokens),
    reasoningTokens: n(r.reasoning_tokens), totalTokens: n(r.total_tokens),
    ...(typeof r.cost === "number" ? { cost: r.cost } : {}),
    ...(r.cost_accounting ? { costAccounting: String(r.cost_accounting) as never } : {}),
    accounting: (String(r.accounting ?? "provider-reported")) as never,
    ...(r.granularity ? { granularity: String(r.granularity) as never } : {}),
    sourcePath: String(r.source_path ?? ""),
  };
}

function rowToCursor(r: Record<string, unknown>): ScanCursor {
  return {
    canonicalPath: String(r.canonical_path),
    mtimeMs: n(r.mtime_ms), size: n(r.size),
    ...(typeof r.wal_mtime_ms === "number" ? { walMtimeMs: r.wal_mtime_ms } : {}),
    ...(typeof r.wal_size === "number" ? { walSize: r.wal_size } : {}),
    ...(typeof r.byte_offset === "number" ? { byteOffset: r.byte_offset } : {}),
    ...(typeof r.remainder === "string" && r.remainder ? { remainder: r.remainder } : {}),
  };
}

function bucketize(records: NormalizedUsage[], granularity: "day" | "week" | "month"): TimeSeriesBucket[] {
  const map = new Map<string, TimeSeriesBucket>();
  const sessionsByBucket = new Map<string, Set<string>>();
  for (const r of records) {
    const d = new Date(r.timestamp);
    let bucket: string; let date: string;
    if (granularity === "month") {
      date = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
      bucket = date.slice(0, 7);
    } else if (granularity === "week") {
      const day = (d.getUTCDay() + 6) % 7; // Monday start
      const monday = new Date(d); monday.setUTCDate(d.getUTCDate() - day);
      date = monday.toISOString().slice(0, 10); bucket = date;
    } else {
      date = r.timestamp.slice(0, 10); bucket = date;
    }
    const e = map.get(bucket) ?? { bucket, date, tokens: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, costUsd: 0, sessions: 0, records: 0 };
    e.tokens += r.totalTokens; e.inputTokens += r.inputTokens; e.outputTokens += r.outputTokens;
    e.cacheReadTokens += r.cacheReadTokens; e.cacheWriteTokens += r.cacheWriteTokens; e.reasoningTokens += r.reasoningTokens;
    e.costUsd += r.cost ?? 0; e.records += 1;
    const set = sessionsByBucket.get(bucket) ?? new Set<string>(); set.add(`${r.agentId}:${r.sessionId}`); sessionsByBucket.set(bucket, set);
    map.set(bucket, e);
  }
  for (const [k, e] of map) e.sessions = sessionsByBucket.get(k)?.size ?? 0;
  return [...map.values()].sort((a, b) => a.bucket.localeCompare(b.bucket));
}
