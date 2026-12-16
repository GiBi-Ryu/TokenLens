import { existsSync, readFileSync } from "node:fs";
import type { AgentId, AgentSession, NormalizedUsage, SessionMessage } from "@tokenlens/shared";
import { getAgentName } from "@tokenlens/shared";
import { estimateCostUsd } from "../pricing.ts";
import { platformJoin, canonicalPathKey, type DiscoveryContext } from "../platform/paths.ts";
import { stableRecordId } from "../scanner/dedup.ts";
import { asRecord, collectFiles, cursorsForFiles, deriveFilesTouched, emptyTokens, readJsonFile, readJsonLines, str, sumMessageTokens, titleFromFirstUser, applyContextSizes, isExistingDir, isExistingFile } from "./shared.ts";
import { detectionOnlyAdapter, makeGenericJsonlAdapter, tokensFromUsageRecord, usageRecordToNormalized, wslSuffixDirs } from "./generic.ts";
import type { AgentAdapter } from "./types.ts";

function home(ctx: DiscoveryContext, ...parts: string[]): string { return platformJoin(ctx, ctx.homedir, ...parts); }

/** OpenHands trajectory JSON: metrics.accumulated_token_usage {input_tokens, output_tokens, cache_read_tokens...} */
export function parseOpenHandsFile(filePath: string): { session: AgentSession | null; usage: NormalizedUsage[] } {
  const root = readJsonFile(filePath);
  const rec = asRecord(root); if (!rec) return { session: null, usage: [] };
  const metrics = asRecord(rec.metrics) ?? {};
  const acc = asRecord(metrics.accumulated_token_usage) ?? asRecord(rec.accumulated_token_usage) ?? {};
  const tokens = tokensFromUsageRecord(acc as never);
  if (!tokens || tokens.total === 0) {
    // fall through to generic message parse
    const generic = parseGenericText(filePath, rec);
    return generic;
  }
  const sid = str(rec.session_id) || str(rec.id) || filePath.split(/[\\/]/).pop()?.replace(/\.json$/i, "") || "openhands";
  const model = str(asRecord(rec.model)?.name) || str(rec.model) || str((metrics as Record<string, unknown>).model);
  const ts = (() => { const d = new Date(str(rec.timestamp) || str(rec.created_at) || new Date(0).toISOString()); return Number.isNaN(d.getTime()) ? new Date(0).toISOString() : d.toISOString(); })();
  const usage: NormalizedUsage[] = [usageRecordToNormalized({ agentId: "openhands", sessionId: sid, model: model || undefined, timestamp: ts, tokens, sourcePath: filePath, granularity: "session", sequenceKey: "accumulated" })];
  const session: AgentSession = {
    id: sid, agent: "openhands", title: str(rec.title) || "OpenHands session", projectPath: str(rec.cwd) || "",
    startedAt: ts, updatedAt: ts, primaryModel: model || "unknown", accounting: "provider-reported",
    totalTokens: tokens, estimatedCostUsd: estimateCostUsd(model || "unknown", tokens), filesTouched: [], messages: [{ id: `oh-${sid}`, role: "assistant", timestamp: ts, text: "", toolCalls: [], tokens, estimatedCostUsd: estimateCostUsd(model || "unknown", tokens), accounting: "provider-reported" }],
  };
  return { session, usage };
}

/** SWE-agent .traj JSON: info.model_stats / history with query+response counts. */
export function parseSweAgentFile(agentId: AgentId, filePath: string): { session: AgentSession | null; usage: NormalizedUsage[] } {
  const root = readJsonFile(filePath);
  const rec = asRecord(root); if (!rec) return { session: null, usage: [] };
  const info = asRecord(rec.info) ?? {};
  const stats = asRecord(info.model_stats) ?? asRecord(rec.model_stats) ?? {};
  const usage: NormalizedUsage[] = [];
  const messages: SessionMessage[] = [];
  const sid = str(rec.instance_id) || str(rec.session_id) || filePath.split(/[\\/]/).pop()?.replace(/\.traj$/i, "").replace(/\.json$/i, "") || "swe-agent";
  const model = str(info.model) || str(rec.model);
  let seq = 0;
  const history = Array.isArray(rec.history) ? rec.history : [];
  for (const raw of history) {
    const h = asRecord(raw); if (!h) continue;
    seq += 1;
    const action = str(h.action); const observation = str(h.observation);
    const text = action ? `Action: ${action}` : observation;
    const tokensRec = asRecord(h.usage) ?? asRecord(h.token_usage);
    const tokens = tokensRec ? tokensFromUsageRecord(tokensRec) : undefined;
    messages.push({ id: `swe-${seq}`, role: "assistant", timestamp: new Date(0).toISOString(), text: text.slice(0, 4000), toolCalls: [], ...(tokens ? { tokens, estimatedCostUsd: estimateCostUsd(model || "unknown", tokens), accounting: "provider-reported" as const } : {}) });
    if (tokens && tokens.total > 0) usage.push(usageRecordToNormalized({ agentId, sessionId: sid, model: model || undefined, timestamp: new Date(0).toISOString(), tokens, sourcePath: filePath, sequenceKey: `seq-${seq}` }));
  }
  if (!usage.length && Object.keys(stats).length) {
    const tokens = tokensFromUsageRecord(stats as never) ?? tokensFromUsageRecord({ input_tokens: stats.input_tokens ?? stats.query_tokens, output_tokens: stats.output_tokens ?? stats.response_tokens });
    if (tokens && tokens.total > 0) {
      usage.push(usageRecordToNormalized({ agentId, sessionId: sid, model: model || undefined, timestamp: new Date(0).toISOString(), tokens, sourcePath: filePath, granularity: "session", sequenceKey: "model-stats" }));
      if (!messages.length) messages.push({ id: `swe-${sid}`, role: "assistant", timestamp: new Date(0).toISOString(), text: "", toolCalls: [], tokens, estimatedCostUsd: estimateCostUsd(model || "unknown", tokens), accounting: "provider-reported" });
    }
  }
  if (!messages.length && !usage.length) return { session: null, usage: [] };
  applyContextSizes(messages);
  const session: AgentSession = {
    id: sid, agent: agentId, title: titleFromFirstUser(messages), projectPath: str(rec.cwd) || str(info.cwd) || "",
    startedAt: messages[0]?.timestamp ?? new Date(0).toISOString(), updatedAt: messages[messages.length - 1]?.timestamp ?? new Date(0).toISOString(),
    primaryModel: model || "unknown", accounting: "provider-reported",
    totalTokens: usage.length ? usage.reduce((a, u) => ({ input: a.input + u.inputTokens, output: a.output + u.outputTokens, reasoning: a.reasoning + u.reasoningTokens, cacheRead: a.cacheRead + u.cacheReadTokens, cacheWrite: a.cacheWrite + u.cacheWriteTokens, total: a.total + u.totalTokens }), emptyTokens()) : sumMessageTokens(messages),
    estimatedCostUsd: messages.reduce((s, m) => s + (m.estimatedCostUsd ?? 0), 0),
    filesTouched: deriveFilesTouched(messages), messages,
  };
  return { session, usage };
}

function parseGenericText(filePath: string, rec: Record<string, unknown>): { session: AgentSession | null; usage: NormalizedUsage[] } {
  void filePath; void rec;
  return { session: null, usage: [] };
}

function makeTrajectoryAdapter(agentId: AgentId, adapterKey: string, opts: {
  roots: (ctx: DiscoveryContext) => string[];
  parse: (file: string) => { session: AgentSession | null; usage: NormalizedUsage[] };
  extensions: RegExp;
}): AgentAdapter {
  return {
    id: agentId, name: getAgentName(agentId), adapterKey, capability: "session-aggregate",
    async detect(ctx) {
      const roots = opts.roots(ctx).filter((r) => isExistingDir(r) || isExistingFile(r));
      if (!roots.length) return { agentId, installed: false, status: "not-installed", capability: "session-aggregate", detectedPaths: [] };
      let usageCount = 0;
      const files = collectFiles(roots, (p) => opts.extensions.test(p));
      for (const f of files.slice(0, 50)) { try { usageCount += opts.parse(f).usage.length; } catch { /* ignore */ } if (usageCount) break; }
      return { agentId, installed: true, status: usageCount ? "active" : "detected-no-usage", capability: "session-aggregate", detectedPaths: roots, ...(usageCount === 0 ? { reason: "Installed locally; no parseable token trajectory logs found" } : {}) };
    },
    async discoverSources(ctx) { return opts.roots(ctx).filter((r) => isExistingDir(r) || isExistingFile(r)).map((p) => ({ path: p, canonicalPath: canonicalPathKey(p), kind: "directory" as const, origin: "linux" as never })); },
    async scan(ctx, _prev) {
      const roots = opts.roots(ctx).filter((r) => isExistingDir(r) || isExistingFile(r));
      const files = collectFiles(roots, (p) => opts.extensions.test(p));
      const sessions: AgentSession[] = []; const usageRecords: NormalizedUsage[] = []; const warnings: string[] = [];
      for (const f of files) { try { const r = opts.parse(f); if (r.session) sessions.push(r.session); usageRecords.push(...r.usage); } catch (e) { warnings.push(`${f}: ${e instanceof Error ? e.message : String(e)}`); } }
      return { usageRecords, sessions, cursors: cursorsForFiles(files), warnings };
    },
  };
}

export const openHandsAdapter = makeTrajectoryAdapter("openhands", "openhands", {
  roots: (ctx) => {
    const out: string[] = [];
    const ov = ctx.env.OPENHANDS_DATA_DIR?.trim(); if (ov) out.push(ov);
    out.push(home(ctx, ".openhands", "sessions"), home(ctx, ".openhands"));
    if (ctx.isWsl) out.push(...wslSuffixDirs(ctx, [".openhands"]));
    return out;
  },
  parse: parseOpenHandsFile, extensions: /\.json$/i,
});
export const sweAgentAdapter = makeTrajectoryAdapter("swe-agent", "swe-agent", {
  roots: (ctx) => {
    const out: string[] = [];
    const ov = ctx.env.SWE_AGENT_TRAJ_DIR?.trim(); if (ov) out.push(ov);
    out.push(home(ctx, ".swe-agent", "trajectories"), home(ctx, "trajectories"));
    for (const d of ctx.projectDirs ?? []) out.push(platformJoin(ctx, d, "trajectories"));
    return out;
  },
  parse: (f) => parseSweAgentFile("swe-agent", f), extensions: /\.traj$/i,
});
export const miniSweAgentAdapter = makeTrajectoryAdapter("mini-swe-agent", "mini-swe-agent", {
  roots: (ctx) => {
    const out: string[] = [];
    const ov = ctx.env.MINI_SWE_AGENT_TRAJ_DIR?.trim() || ctx.env.SWE_AGENT_TRAJ_DIR?.trim(); if (ov) out.push(ov);
    out.push(home(ctx, ".mini-swe-agent"), home(ctx, "trajectories"));
    for (const d of ctx.projectDirs ?? []) out.push(platformJoin(ctx, d, "trajectories"));
    return out;
  },
  parse: (f) => parseSweAgentFile("mini-swe-agent", f), extensions: /\.(traj|json)$/i,
});
export const openInterpreterAdapter: AgentAdapter = makeGenericJsonlAdapter({
  agentId: "open-interpreter" as AgentId, adapterKey: "open-interpreter", capability: "detection-only",
  roots: (ctx) => {
    const out: string[] = [];
    const ov = ctx.env.OPEN_INTERPRETER_DATA_DIR?.trim(); if (ov) out.push(ov);
    out.push(home(ctx, ".openinterpreter"), home(ctx, ".config", "open-interpreter"));
    if (ctx.isWsl) out.push(...wslSuffixDirs(ctx, [".openinterpreter"]));
    return out;
  },
});
const gptPilotAdapter = makeTrajectoryAdapter("gpt-pilot" as AgentId, "gpt-pilot", {
  roots: (ctx) => [home(ctx, ".gpt-pilot"), ...(ctx.projectDirs ?? []).map((d) => platformJoin(ctx, d, ".gpt-pilot"))],
  parse: (f) => { const r = readJsonFile(f); const rec = asRecord(r); if (!rec) return { session: null, usage: [] }; void str; return { session: null, usage: [] }; },
  extensions: /\.json$/i,
});
export { gptPilotAdapter };
export const gptEngineerAdapter: AgentAdapter = detectionOnlyAdapter("gpt-engineer", {
  adapterKey: "gpt-engineer", capability: "detection-only",
  paths: (ctx) => [home(ctx, ".gpt-engineer"), ...(ctx.projectDirs ?? []).map((d) => platformJoin(ctx, d, ".gpt-engineer"))],
  reasonInstalled: "Installed locally; no trustworthy local token ledger found in project artifacts",
});
export const pythagoraAdapter: AgentAdapter = detectionOnlyAdapter("pythagora", {
  adapterKey: "pythagora", capability: "detection-only",
  paths: (ctx) => [home(ctx, ".pythagora"), home(ctx, ".config", "pythagora")],
  reasonInstalled: "Installed locally; usage is cloud-side (no local token ledger)",
});
export const metaGptAdapter: AgentAdapter = detectionOnlyAdapter("meta-gpt", {
  adapterKey: "metagpt", capability: "detection-only",
  paths: (ctx) => [home(ctx, ".metagpt"), home(ctx, "metagpt"), ...(ctx.projectDirs ?? []).map((d) => platformJoin(ctx, d, "workspace"))],
  reasonInstalled: "Installed locally; no trustworthy local token ledger in workspace artifacts",
});

// Cloud-only / honest stubs (never scrape browsers/cookies/APIs)
export const devinAdapter: AgentAdapter = detectionOnlyAdapter("devin", { adapterKey: "devin", capability: "detection-only", cloudOnly: true, paths: () => [], reasonInstalled: "Cloud-only; no local token ledger" });
export const devinCliAdapter: AgentAdapter = detectionOnlyAdapter("devin-cli", {
  adapterKey: "devin", capability: "detection-only", cloudOnly: true,
  paths: (ctx) => [home(ctx, ".devin"), home(ctx, ".config", "devin")],
  reasonInstalled: "Devin CLI config detected locally; usage is cloud-side (no local token ledger)",
});
export const julesAdapter: AgentAdapter = detectionOnlyAdapter("jules", { adapterKey: "jules", capability: "detection-only", cloudOnly: true, paths: () => [] });
export const replitAgentAdapter: AgentAdapter = detectionOnlyAdapter("replit-agent", { adapterKey: "replit", capability: "detection-only", cloudOnly: true, paths: () => [] });
export const boltAdapter: AgentAdapter = detectionOnlyAdapter("bolt", { adapterKey: "bolt", capability: "detection-only", cloudOnly: true, paths: () => [] });
export const lovableAdapter: AgentAdapter = detectionOnlyAdapter("lovable", { adapterKey: "lovable", capability: "detection-only", cloudOnly: true, paths: () => [] });
export const v0Adapter: AgentAdapter = detectionOnlyAdapter("v0", { adapterKey: "v0", capability: "detection-only", cloudOnly: true, paths: () => [] });
export const base44Adapter: AgentAdapter = detectionOnlyAdapter("base44", { adapterKey: "base44", capability: "detection-only", cloudOnly: true, paths: () => [] });

export const AUTONOMOUS_AND_CLOUD_ADAPTERS: AgentAdapter[] = [
  openHandsAdapter, sweAgentAdapter, miniSweAgentAdapter, openInterpreterAdapter,
  gptPilotAdapter, gptEngineerAdapter, pythagoraAdapter, metaGptAdapter,
  devinAdapter, devinCliAdapter, julesAdapter, replitAgentAdapter, boltAdapter, lovableAdapter, v0Adapter, base44Adapter,
];
