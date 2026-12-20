import type { AgentSession, NormalizedUsage } from "@tokenlens/shared";
import { probeAgentInstallation } from "../platform/binary.ts";
import { canonicalPathKey } from "../platform/paths.ts";
import { makeVscodeTaskAdapter, VSCODE_TASK_CONFIGS } from "./vscode-tasks.ts";
import { kiloCliDbPaths, scanKiloDatabases } from "./kilo-cli.ts";
import { pathOrigin } from "./generic.ts";
import { cursorsForFiles, isExistingFile } from "./shared.ts";
import type { AgentAdapter, AdapterScanResult } from "./types.ts";

const legacyAdapter = makeVscodeTaskAdapter(VSCODE_TASK_CONFIGS["kilo-code"]!);

function v7DbPaths(ctx: Parameters<typeof kiloCliDbPaths>[0]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of kiloCliDbPaths(ctx)) {
    const key = canonicalPathKey(p);
    if (seen.has(key) || !isExistingFile(p)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

/**
 * Kilo Code keeps legacy v5.x Roo-derived tasks under IDE globalStorage and
 * (v7+, GA April 2026) shares the OpenCode-derived `kilo.db` with Kilo CLI.
 * Both surfaces are scanned here; cross-agent registry dedup attributes the
 * shared database rows once when both adapters are enabled.
 */
export const kiloCodeAdapter: AgentAdapter = {
  id: "kilo-code",
  name: "Kilo Code",
  adapterKey: "kilo-task-json",
  capability: "full-replay-and-tokens",
  async detect(ctx) {
    const legacy = await legacyAdapter.detect(ctx);
    const dbPaths = v7DbPaths(ctx);
    const db = scanKiloDatabases("kilo-code", ctx);
    const install = probeAgentInstallation(ctx, "kilo-code");
    const detectedPaths = [...new Set([...legacy.detectedPaths, ...dbPaths])];
    const installed = legacy.installed || dbPaths.length > 0 || install.installed;
    if (!installed) {
      return { agentId: "kilo-code", installed: false, status: "not-installed", capability: "full-replay-and-tokens", detectedPaths: [] };
    }
    const active = legacy.status === "active" || db.usage.length > 0;
    return {
      agentId: "kilo-code",
      installed: true,
      status: active ? "active" : "detected-no-usage",
      capability: "full-replay-and-tokens",
      detectedPaths,
      ...(!active ? { reason: detectedPaths.length ? "Kilo Code installed; 0 token-bearing v5 tasks or v7 sessions found yet" : "Kilo Code installed; 0 local sessions found yet" } : {}),
    };
  },
  async discoverSources(ctx) {
    const legacy = await legacyAdapter.discoverSources(ctx);
    const v7 = v7DbPaths(ctx).map((p) => ({
      path: p,
      canonicalPath: canonicalPathKey(p),
      kind: "sqlite" as const,
      origin: pathOrigin(ctx, p, Boolean(ctx.env.KILO_DB_PATH || ctx.env.KILO_SQLITE_DB || ctx.env.KILO_DATA_DIR || ctx.env.KILO_HOME)),
    }));
    return [...legacy, ...v7];
  },
  async scan(ctx) {
    const legacy = await legacyAdapter.scan(ctx);
    const db = scanKiloDatabases("kilo-code", ctx);
    const sessionsById = new Map<string, AgentSession>();
    for (const s of [...legacy.sessions, ...db.sessions]) {
      const existing = sessionsById.get(s.id);
      if (!existing || s.messages.length > existing.messages.length || s.totalTokens.total > existing.totalTokens.total) sessionsById.set(s.id, s);
    }
    const usageByKey = new Map<string, NormalizedUsage>();
    for (const u of [...legacy.usageRecords, ...db.usage]) {
      const key = `${canonicalPathKey(u.sourcePath)}|${u.sessionId}|${u.requestId ?? u.messageId ?? u.timestamp}|${u.totalTokens}`;
      if (!usageByKey.has(key)) usageByKey.set(key, u);
    }
    return {
      usageRecords: [...usageByKey.values()],
      sessions: [...sessionsById.values()],
      cursors: { ...legacy.cursors, ...cursorsForFiles(db.dbPaths) },
      warnings: [...legacy.warnings, ...db.warnings],
    } satisfies AdapterScanResult;
  },
};

export function createKiloCodeAdapter(): AgentAdapter { return kiloCodeAdapter; }
