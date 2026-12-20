import { existsSync, readFileSync, statSync } from "node:fs";
import type { AgentId, AgentSession, NormalizedUsage, SessionMessage } from "@tokenlens/shared";
import { getAgentName } from "@tokenlens/shared";
import { estimateCostUsd, inferProvider } from "../pricing.ts";
import { appDataDir, canonicalPathKey, expandHomePath, localAppDataDir, macAppSupport, platformJoin, splitPathList, userProfileDir, wslUserDirs, xdgConfigHome, type DiscoveryContext } from "../platform/paths.ts";
import { probeAgentInstallation } from "../platform/binary.ts";
import { stableRecordId } from "../scanner/dedup.ts";
import { asRecord, collectFiles, cursorsForFiles, deriveFilesTouched, emptyTokens, isSensitivePath, isoFromTimestamp, readJsonLines, str, sumMessageTokens, titleFromFirstUser, applyContextSizes } from "./shared.ts";
import { tokensFromUsageRecord } from "./generic.ts";
import type { AgentAdapter } from "./types.ts";

const FOOTER_RE = /Tokens:\s*([\d,._]+)\s*sent,\s*([\d,._]+)\s*received\.\s*Cost:\s*\$([\d.]+)/i;

export function aiderCandidateFiles(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const push = (p: string) => { if (p && !out.includes(p)) out.push(p); };
  const analytics = ctx.env.AIDER_ANALYTICS_LOG?.trim();
  if (analytics) {
    const expanded = expandHomePath(ctx, analytics);
    push(/\.(jsonl?|log)$/i.test(expanded) ? expanded : platformJoin(ctx, expanded, "analytics.jsonl"));
  }
  const dataDir = ctx.env.AIDER_DATA_DIR?.trim();
  if (dataDir) {
    const expanded = expandHomePath(ctx, dataDir);
    push(/\.(jsonl?|log)$/i.test(expanded) ? expanded : platformJoin(ctx, expanded, "analytics.jsonl"));
  }
  const historyEnv = ctx.env.AIDER_HISTORY_FILE?.trim(); if (historyEnv) push(expandHomePath(ctx, historyEnv));
  push(platformJoin(ctx, ctx.homedir, ".aider.chat.history.md"));
  push(platformJoin(ctx, ctx.homedir, ".aider", "analytics.jsonl"));
  push(platformJoin(ctx, userProfileDir(ctx), ".aider.chat.history.md"));
  push(platformJoin(ctx, userProfileDir(ctx), ".aider", "analytics.jsonl"));
  push(platformJoin(ctx, appDataDir(ctx), "aider", "analytics.jsonl"));
  push(platformJoin(ctx, localAppDataDir(ctx), "aider", "analytics.jsonl"));
  push(platformJoin(ctx, macAppSupport(ctx), "aider", "analytics.jsonl"));
  push(platformJoin(ctx, xdgConfigHome(ctx), "aider", "analytics.jsonl"));
  if (ctx.isWsl) {
    for (const d of wslUserDirs(ctx, [".aider.chat.history.md"])) push(d);
    for (const d of wslUserDirs(ctx, [".aider", "analytics.jsonl"])) push(d);
  }
  for (const d of ctx.projectDirs ?? []) push(platformJoin(ctx, d, ".aider.chat.history.md"));
  const projEnv = ctx.env.TOKENLENS_PROJECT_DIRS?.trim();
  if (projEnv) for (const p of splitPathList(projEnv, ctx.platform)) push(platformJoin(ctx, p, ".aider.chat.history.md"));
  for (const d of ctx.extraDirs ?? []) {
    push(d);
    push(platformJoin(ctx, d, ".aider.chat.history.md"));
    push(platformJoin(ctx, d, "analytics.jsonl"));
  }
  const seen = new Set<string>();
  return out.filter((p) => {
    const key = canonicalPathKey(p);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function aiderConfigExists(ctx: DiscoveryContext): boolean {
  const candidates = [
    platformJoin(ctx, ctx.homedir, ".aider.conf.yml"),
    platformJoin(ctx, ctx.homedir, ".aider.conf.yaml"),
    platformJoin(ctx, ctx.homedir, ".aider"),
    platformJoin(ctx, userProfileDir(ctx), ".aider.conf.yml"),
    platformJoin(ctx, userProfileDir(ctx), ".aider.conf.yaml"),
    platformJoin(ctx, userProfileDir(ctx), ".aider"),
    platformJoin(ctx, appDataDir(ctx), "aider"),
    platformJoin(ctx, localAppDataDir(ctx), "aider"),
    platformJoin(ctx, macAppSupport(ctx), "aider"),
    platformJoin(ctx, xdgConfigHome(ctx), "aider"),
  ];
  return candidates.some((p) => existsSync(p));
}

export function parseAiderFile(agentId: AgentId, filePath: string): { session: AgentSession | null; usage: NormalizedUsage[] } {
  const usage: NormalizedUsage[] = [];
  const messages: SessionMessage[] = [];
  let seq = 0;
  if (/\.jsonl$/i.test(filePath)) {
    for (const raw of readJsonLines(filePath)) {
      const row = asRecord(raw); if (!row) continue;
      seq += 1;
      const tokens = tokensFromUsageRecord(row) ?? tokensFromUsageRecord(asRecord(row.usage) ?? {});
      if (!tokens || tokens.total === 0) continue;
      const sid = str(row.session_id) || str(row.sessionId) || filePath.split(/[\\/]/).pop()?.replace(/\.jsonl$/i, "") || "aider";
      const ts = isoFromTimestamp(row.timestamp ?? row.time ?? row.created_at ?? row.createdAt) ?? new Date(0).toISOString();
      const model = str(row.model) || str(row.model_id);
      usage.push({
        id: stableRecordId({ agentId, sessionId: sid, requestId: str(row.request_id) || undefined, messageId: str(row.id) || undefined, sequenceKey: `seq-${seq}` }),
        agentId, agentName: getAgentName(agentId), sessionId: sid,
        ...(model ? { model } : {}), ...(inferProvider(model) ? { provider: inferProvider(model) } : {}), timestamp: ts,
        inputTokens: tokens.input, outputTokens: tokens.output, cacheReadTokens: tokens.cacheRead, cacheWriteTokens: tokens.cacheWrite, reasoningTokens: tokens.reasoning, totalTokens: tokens.total,
        cost: typeof row.cost === "number" ? row.cost : undefined, accounting: "provider-reported", granularity: "request", sourcePath: filePath,
      });
      messages.push({ id: str(row.id) || `aider-${seq}`, role: "assistant", timestamp: ts, text: str(row.content ?? row.text), toolCalls: [], ...(model ? { model } : {}), tokens, estimatedCostUsd: estimateCostUsd(model || "unknown", tokens), accounting: "provider-reported" });
    }
  } else if (/\.md$/i.test(filePath)) {
    if (isSensitivePath(filePath)) return { session: null, usage: [] };
    let text = "";
    try { text = readFileSync(filePath, "utf8"); } catch { return { session: null, usage: [] }; }
    // Split on footer lines; each footer closes a turn with real reported sent/received/cost.
    const lines = text.split(/\r?\n/);
    let turnText: string[] = [];
    for (const line of lines) {
      const m = FOOTER_RE.exec(line);
      if (m) {
        seq += 1;
        const sent = parseFooterNumber(m[1]);
        const recv = parseFooterNumber(m[2]);
        const cost = Number(m[3] ?? 0);
        const tokens = { input: sent, output: recv, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: sent + recv };
        const ts = new Date(0).toISOString();
        usage.push({
          id: stableRecordId({ agentId, sessionId: filePath, sequenceKey: `footer-${seq}` }),
          agentId, agentName: getAgentName(agentId), sessionId: filePath.split(/[\\/]/).pop() ?? "aider-history",
          timestamp: ts, inputTokens: sent, outputTokens: recv, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, totalTokens: sent + recv,
          cost, accounting: "provider-reported", granularity: "message", sourcePath: filePath,
        });
        messages.push({ id: `aider-${seq}`, role: "assistant", timestamp: ts, text: turnText.join("\n").slice(0, 8000), toolCalls: [], tokens, estimatedCostUsd: cost, accounting: "provider-reported" });
        turnText = [];
      } else {
        turnText.push(line);
      }
    }
  }
  if (!messages.length && !usage.length) return { session: null, usage: [] };
  applyContextSizes(messages);
  const sid = usage[0]?.sessionId || filePath.split(/[\\/]/).pop()?.replace(/\.(md|jsonl)$/i, "") || "aider";
  const session: AgentSession = {
    id: sid, agent: agentId, title: titleFromFirstUser(messages),
    projectPath: filePath.replace(/[/\\][^/\\]+$/, ""),
    startedAt: messages[0]?.timestamp ?? new Date(0).toISOString(),
    updatedAt: messages[messages.length - 1]?.timestamp ?? new Date(0).toISOString(),
    primaryModel: messages.find((m) => m.model)?.model || "unknown",
    accounting: "provider-reported",
    totalTokens: usage.length ? usage.reduce((a, u) => ({ input: a.input + u.inputTokens, output: a.output + u.outputTokens, reasoning: a.reasoning + u.reasoningTokens, cacheRead: a.cacheRead + u.cacheReadTokens, cacheWrite: a.cacheWrite + u.cacheWriteTokens, total: a.total + u.totalTokens }), emptyTokens()) : sumMessageTokens(messages),
    estimatedCostUsd: usage.reduce((s, u) => s + (u.cost ?? 0), 0),
    filesTouched: deriveFilesTouched(messages), messages,
  };
  return { session, usage };
}

export const aiderAdapter: AgentAdapter = {
  id: "aider", name: "Aider", adapterKey: "aider", capability: "session-aggregate",
  async detect(ctx) {
    const installed = aiderConfigExists(ctx) || aiderCandidateFiles(ctx).some((f) => existsSync(f)) || probeAgentInstallation(ctx, "aider").installed;
    if (!installed) return { agentId: "aider", installed: false, status: "not-installed", capability: "session-aggregate", detectedPaths: [] };
    let usageCount = 0; const found: string[] = [];
    for (const f of aiderCandidateFiles(ctx)) {
      if (!existsSync(f)) continue; found.push(f);
      try { usageCount += parseAiderFile("aider", f).usage.length; } catch { /* ignore */ }
    }
    return { agentId: "aider", installed: true, status: usageCount ? "active" : "detected-no-usage", capability: "session-aggregate", detectedPaths: found, ...(usageCount === 0 ? { reason: "Aider installed locally; no analytics log or chat-history token footers found (enable AIDER_ANALYTICS_LOG for token records)" } : {}) };
  },
  async discoverSources(ctx) {
    return aiderCandidateFiles(ctx).filter((f) => existsSync(f)).map((p) => ({ path: p, canonicalPath: canonicalPathKey(p), kind: /\.md$/i.test(p) ? "markdown" as const : "jsonl" as const, origin: (ctx.env.AIDER_ANALYTICS_LOG || ctx.env.AIDER_DATA_DIR || ctx.env.AIDER_HISTORY_FILE ? "env-override" : ctx.isWsl && /^\/mnt\/[a-zA-Z]\//.test(p) ? "wsl-windows" : ctx.platform === "win32" ? "windows" : ctx.platform === "darwin" ? "macos" : "linux") as never }));
  },
  async scan(ctx, _prev) {
    const files = aiderCandidateFiles(ctx).filter((f) => { try { return statSync(f).isFile(); } catch { return false; } });
    const sessions: AgentSession[] = []; const usageRecords: NormalizedUsage[] = [];
    for (const f of files) { try { const r = parseAiderFile("aider", f); if (r.session) sessions.push(r.session); usageRecords.push(...r.usage); } catch { /* ignore */ } }
    void collectFiles;
    return { usageRecords, sessions, cursors: cursorsForFiles(files), warnings: [] };
  },
};
export function createAiderAdapter(): AgentAdapter { return aiderAdapter; }

function parseFooterNumber(value: string | undefined): number {
  if (!value) return 0;
  // Aider prints integer token counts, sometimes with thousands separators.
  const cleaned = value.replace(/[,._\s]/g, "");
  const n = Number(cleaned);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}
