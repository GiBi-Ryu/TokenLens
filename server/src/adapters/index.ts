import type { AgentId, AgentSession, DetectionResult, NormalizedUsage } from "@tokenlens/shared";
import { SUPPORTED_AGENTS, getAgentSpec, normalizeLegacyAgentId, isCloudOnlyAgent, cloudOnlyAgentDetail } from "@tokenlens/shared";
import { isExistingDir, isExistingFile } from "./shared.ts";
import { discoverClaudeDirs, listClaudeSessions, claudeAdapter, type ClaudeListOptions } from "./claude.ts";
import { discoverCodexDirs, listCodexSessions, codexCliAdapter, codexDesktopAdapter, type CodexListOptions } from "./codex.ts";
import { discoverGeminiDirs, listGeminiSessions, geminiAdapter, type GeminiListOptions } from "./gemini.ts";
import { discoverOpenCodeDb, listOpenCodeSessions, opencodeAdapter, type ListOpenCodeSessionsOptions } from "./opencode.ts";
import { gooseAdapter } from "./goose.ts";
import { clineAdapter } from "./cline.ts";
import { rooCodeAdapter } from "./roo-code.ts";
import { kiloCodeAdapter } from "./kilo-code.ts";
import { kiloCliAdapter } from "./kilo-cli.ts";
import { continueAdapter } from "./continue.ts";
import { piAdapter } from "./pi.ts";
import { qwenCodeAdapter } from "./qwen-code.ts";
import { kimiCliAdapter, kimiCodeAdapter } from "./kimi.ts";
import { crushAdapter } from "./crush.ts";
import { ampAdapter } from "./amp.ts";
import { factoryDroidAdapter } from "./factory-droid.ts";
import { antigravityCliAdapter, antigravityIdeAdapter } from "./antigravity.ts";
import { aiderAdapter } from "./aider.ts";
import { zedAdapter } from "./zed.ts";
import { cursorAdapter } from "./cursor.ts";
import { windsurfAdapter } from "./windsurf.ts";
import { jetbrainsJunieAdapter } from "./jetbrains-junie.ts";
import { copilotCliAdapter, copilotIdeAdapter } from "./copilot.ts";
import { IDE_DETECTOR_ADAPTERS } from "./ide-detectors.ts";
import { AUTONOMOUS_AND_CLOUD_ADAPTERS } from "./autonomous-and-cloud.ts";
import type { AgentAdapter, AdapterScanResult, ScanCursor } from "./types.ts";
import { createDiscoveryContext, canonicalPathKey, type DiscoveryContext } from "../platform/paths.ts";
import { deduplicateSessions, deduplicateUsage } from "../scanner/dedup.ts";

/** Legacy source status (P1 agents) retained for backward-compatible endpoints/tests. */
export interface SourceStatus {
  agent: AgentId;
  found: boolean;
  path: string | null;
  sessionCount: number;
  disabled?: boolean | undefined;
}

export interface LoadAllSessionsOptions {
  opencode?: ListOpenCodeSessionsOptions;
  claude?: ClaudeListOptions;
  codex?: CodexListOptions;
  gemini?: GeminiListOptions;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}

export interface LoadAllSessionsResult {
  sessions: AgentSession[];
  sources: SourceStatus[];
}

export const AGENT_NAMES: AgentId[] = ["opencode", "claude-code", "codex-cli", "gemini-cli"];

function withShared<T extends { env?: NodeJS.ProcessEnv; homeDir?: string }>(specific: T | undefined, shared: LoadAllSessionsOptions): T {
  return { ...(specific as T | undefined), env: specific?.env ?? shared.env, homeDir: specific?.homeDir ?? shared.homeDir } as T;
}
function emptySource(agent: AgentId, path: string | null): SourceStatus { return { agent, found: path !== null, path, sessionCount: 0 }; }
function fileSource(agent: AgentId, dirs: string[], sessionCount: number): SourceStatus {
  const existing = dirs.filter((dir) => isExistingDir(dir) || isExistingFile(dir));
  return { agent, found: existing.length > 0 || sessionCount > 0, path: existing[0] ?? null, sessionCount };
}

/** Synchronous legacy loader for the four P1 adapters. Never throws. */
export function loadAllSessions(options: LoadAllSessionsOptions = {}): LoadAllSessionsResult {
  const sources: SourceStatus[] = [];
  const byKey = new Map<string, AgentSession>();
  const addAll = (sessions: AgentSession[]) => { for (const s of sessions) { const k = `${s.agent}:${s.id}`; if (!byKey.has(k)) byKey.set(k, s); } };
  const ocOpts = withShared(options.opencode, options);
  let ocPath: string | null = null;
  try {
    const explicitDbPath = ocOpts.dbPath?.trim();
    ocPath = explicitDbPath
      ? (isExistingFile(explicitDbPath) ? explicitDbPath : null)
      : discoverOpenCodeDb(ocOpts).dbPath;
    const sessions = ocPath ? listOpenCodeSessions(ocOpts) : [];
    addAll(sessions);
    sources.push({ agent: "opencode", found: ocPath !== null, path: ocPath, sessionCount: sessions.length });
  } catch { sources.push(emptySource("opencode", ocPath)); }
  const clOpts = withShared(options.claude, options);
  try { const dirs = discoverClaudeDirs(clOpts); const sessions = listClaudeSessions(clOpts); addAll(sessions); sources.push(fileSource("claude-code", dirs, sessions.length)); } catch { sources.push(emptySource("claude-code", null)); }
  const cxOpts = withShared(options.codex, options);
  try { const dirs = discoverCodexDirs(cxOpts); const sessions = listCodexSessions(cxOpts); addAll(sessions); sources.push(fileSource("codex-cli", dirs, sessions.length)); } catch { sources.push(emptySource("codex-cli", null)); }
  const gmOpts = withShared(options.gemini, options);
  try { const dirs = discoverGeminiDirs(gmOpts); const sessions = listGeminiSessions(gmOpts); addAll(sessions); sources.push(fileSource("gemini-cli", dirs, sessions.length)); } catch { sources.push(emptySource("gemini-cli", null)); }
  const sessions = deduplicateSessions([...byKey.values()]);
  for (const source of sources) {
    source.sessionCount = sessions.filter((s) => s.agent === source.agent).length;
    if (source.sessionCount > 0) source.found = true;
  }
  return { sessions, sources };
}
export const listAllSessions = loadAllSessions;
export const getAllSessions = loadAllSessions;

// --- Full 53-agent modular registry ---
const byId = new Map<string, AgentAdapter>();
function register(a: AgentAdapter) { if (!byId.has(a.id)) byId.set(a.id, a); }
for (const a of [
  claudeAdapter, codexCliAdapter, codexDesktopAdapter, geminiAdapter,
  antigravityCliAdapter, opencodeAdapter, aiderAdapter, gooseAdapter,
  piAdapter, qwenCodeAdapter, kimiCliAdapter, kimiCodeAdapter, crushAdapter,
  ampAdapter, factoryDroidAdapter, clineAdapter, rooCodeAdapter, kiloCodeAdapter,
  kiloCliAdapter, continueAdapter, zedAdapter, cursorAdapter, windsurfAdapter,
  jetbrainsJunieAdapter, copilotCliAdapter, copilotIdeAdapter, antigravityIdeAdapter,
  ...IDE_DETECTOR_ADAPTERS, ...AUTONOMOUS_AND_CLOUD_ADAPTERS,
] as AgentAdapter[]) register(a);

export const AGENTS: AgentAdapter[] = SUPPORTED_AGENTS.map((spec) => byId.get(spec.id)).filter((a): a is AgentAdapter => Boolean(a));
export const ALL_ADAPTERS = AGENTS;
export const ADAPTERS = AGENTS;

export function getAdapter(agentId: string): AgentAdapter | undefined {
  return byId.get(normalizeLegacyAgentId(agentId) ?? agentId);
}

/** Ensure every SUPPORTED_AGENT has an adapter (detection-only fallback generated on the fly). */
function ensureAdapters(): AgentAdapter[] {
  const missing = SUPPORTED_AGENTS.filter((s) => !byId.has(s.id));
  for (const spec of missing) {
    const isCloud = isCloudOnlyAgent(spec.id);
    register({
      id: spec.id, name: spec.name, adapterKey: spec.adapter, capability: "detection-only",
      async detect() { return { agentId: spec.id, installed: false, status: isCloud ? "cloud-only" : "not-installed", capability: "detection-only", detectedPaths: [], ...(isCloud ? { reason: cloudOnlyAgentDetail(spec.id) } : {}) }; },
      async discoverSources() { return []; },
      async scan() { return { usageRecords: [], sessions: [], cursors: {}, warnings: [] }; },
    } as AgentAdapter);
  }
  return SUPPORTED_AGENTS.map((s) => byId.get(s.id)!).filter(Boolean);
}

export interface ScanAllResult {
  detections: DetectionResult[];
  usageRecords: NormalizedUsage[];
  sessions: AgentSession[];
  cursors: Record<string, ScanCursor>;
  warnings: string[];
  sources: SourceStatus[];
}

export interface ScanAllOptions {
  /** Canonical agent ids excluded from scanning (read-only detection still runs). */
  disabledAgents?: readonly string[] | undefined;
}

export async function scanAllAdapters(
  ctx: DiscoveryContext = createDiscoveryContext(),
  previousCursors: Record<string, ScanCursor> = {},
  options: ScanAllOptions = {},
): Promise<ScanAllResult> {
  const adapters = ensureAdapters();
  const disabledAgents = new Set<string>();
  for (const raw of options.disabledAgents ?? []) {
    const normalized = normalizeLegacyAgentId(raw) ?? raw.trim();
    if (normalized) disabledAgents.add(normalized);
  }
  const detections: DetectionResult[] = [];
  const allUsage: NormalizedUsage[] = [];
  const allSessions: AgentSession[] = [];
  const cursors: Record<string, ScanCursor> = { ...previousCursors };
  const warnings: string[] = [];
  // Run with fault isolation; sequential to bound resource use (local files)
  for (const adapter of adapters) {
    let detection: DetectionResult;
    try { detection = await adapter.detect(ctx); } catch (e) {
      const spec = getAgentSpec(adapter.id);
      detection = { agentId: adapter.id, installed: false, status: "not-installed", capability: adapter.capability, detectedPaths: [], reason: `Detection failed: ${e instanceof Error ? e.message : String(e)}` };
      void spec;
    }
    // Disabled agents are still detected (so the registry can show their
    // read-only source status) but never scanned; their existing index rows
    // and source files are left completely untouched.
    if (disabledAgents.has(adapter.id)) {
      detections.push({ ...detection, disabled: true });
      continue;
    }
    let result: AdapterScanResult = { usageRecords: [], sessions: [], cursors: {}, warnings: [] };
    try { result = await adapter.scan(ctx, previousCursors); } catch (e) { warnings.push(`${adapter.id}: ${e instanceof Error ? e.message : String(e)}`); }
    // Honesty correction: active requires usage; detected paths without usage => detected-no-usage
    if (detection.status === "active" && result.usageRecords.length === 0) {
      detection = { ...detection, status: detection.detectedPaths.length ? "detected-no-usage" : "not-installed", ...(detection.detectedPaths.length ? { reason: detection.reason ?? "Installed locally; 0 sessions with provider-reported tokens found" } : {}) };
    }
    if (result.usageRecords.length > 0 && detection.status !== "cloud-only") {
      detection = { ...detection, status: "active", installed: true };
    }
    detections.push(detection);
    allUsage.push(...result.usageRecords);
    allSessions.push(...result.sessions);
    Object.assign(cursors, result.cursors);
    warnings.push(...result.warnings.map((w) => `${adapter.id}: ${w}`));
  }
  // Kilo Code v7+ and Kilo CLI share the same OpenCode-derived `kilo.db`.
  // Keep the shared database attributed to `kilo-cli` (the package owner)
  // so the same session/message is never counted twice when both adapters run.
  const sharedUsageKey = (u: NormalizedUsage): string =>
    `${canonicalPathKey(u.sourcePath)}|${u.sessionId}|${u.requestId ?? ""}|${u.messageId ?? ""}|${u.timestamp}|${u.totalTokens}`;
  const kiloCliSourceKeys = new Set(
    allUsage
      .filter((u) => u.agentId === "kilo-cli" && Boolean(u.sourcePath))
      .map((u) => canonicalPathKey(u.sourcePath)),
  );
  const kiloCliDbKeys = new Set(
    allUsage
      .filter((u) => u.agentId === "kilo-cli" && Boolean(u.sourcePath) && kiloCliSourceKeys.has(canonicalPathKey(u.sourcePath)))
      .map(sharedUsageKey),
  );
  const droppedKiloCodeSessionIds = new Set<string>();
  const dedupedUsage = allUsage.filter((u) => {
    if (
      u.agentId === "kilo-code"
      && Boolean(u.sourcePath)
      && kiloCliSourceKeys.has(canonicalPathKey(u.sourcePath))
      && kiloCliDbKeys.has(sharedUsageKey(u))
    ) {
      droppedKiloCodeSessionIds.add(u.sessionId);
      return false;
    }
    return true;
  });
  // Also dedupe tokenless shared-db sessions: if a session id appears under
  // both kilo-cli and kilo-code, keep the kilo-cli copy.
  const kiloCliSessionIds = new Set(allSessions.filter((s) => s.agent === "kilo-cli").map((s) => s.id));
  const sharedKiloDbPresent = detections.some(
    (d) => d.agentId === "kilo-cli" && d.detectedPaths.some((p) => kiloCliSourceKeys.has(canonicalPathKey(p)) || /kilo(?:-desktop)?\.db$/i.test(p)),
  );
  if (sharedKiloDbPresent) {
    for (const s of allSessions) {
      if (s.agent === "kilo-code" && kiloCliSessionIds.has(s.id)) droppedKiloCodeSessionIds.add(s.id);
    }
  }
  const dedupedSessions = allSessions.filter(
    (s) => !(s.agent === "kilo-code" && droppedKiloCodeSessionIds.has(s.id)),
  );
  if (kiloCliDbKeys.size > 0) {
    const kiloCodeUsage = dedupedUsage.filter((u) => u.agentId === "kilo-code").length;
    if (kiloCodeUsage === 0) {
      const idx = detections.findIndex((d) => d.agentId === "kilo-code");
      if (idx >= 0 && detections[idx]!.status === "active") {
        detections[idx] = {
          ...detections[idx]!,
          status: "detected-no-usage",
          reason: "Kilo Code v7 shared kilo.db sessions are attributed to kilo-cli to prevent double-counting",
        };
      }
    }
  }
  const usageRecords = deduplicateUsage(dedupedUsage);
  const sessions = deduplicateSessions(dedupedSessions);
  // Backfill usage sourcePath canonical-ish already; keep original readable path in records (IndexDb stores as-is)
  const disabledSources: SourceStatus[] = detections
    .filter((d) => d.disabled)
    .map((d) => ({
      agent: d.agentId,
      found: d.installed || d.detectedPaths.length > 0,
      path: d.detectedPaths[0] ?? null,
      sessionCount: 0,
      disabled: true,
    }));
  const activeSources: SourceStatus[] = detections
    .filter((d) => !d.disabled)
    .map((d) => ({
      agent: d.agentId,
      found: d.installed || d.detectedPaths.length > 0 || sessions.some((s) => s.agent === d.agentId),
      path: d.detectedPaths[0] ?? null,
      sessionCount: sessions.filter((s) => s.agent === d.agentId).length,
    }));
  // Preserve registry order.
  const sourceByAgent = new Map<string, SourceStatus>();
  for (const source of [...disabledSources, ...activeSources]) sourceByAgent.set(source.agent, source);
  const orderedSources = detections
    .map((d) => sourceByAgent.get(d.agentId))
    .filter((s): s is SourceStatus => Boolean(s));
  return { detections, usageRecords, sessions, cursors, warnings, sources: orderedSources };
}
export const loadAllSessionsAsync = scanAllAdapters;
export const scanAll = scanAllAdapters;
