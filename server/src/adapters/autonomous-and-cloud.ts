import { existsSync, readFileSync, readdirSync } from "node:fs";
import type { AgentId, AgentSession, NormalizedUsage, SessionMessage } from "@tokenlens/shared";
import { getAgentName, cloudOnlyAgentDetail, JULES_SUNSET_NOTICE } from "@tokenlens/shared";
import { estimateCostUsd } from "../pricing.ts";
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
import { stableRecordId } from "../scanner/dedup.ts";
import { asRecord, collectFiles, cursorsForFiles, deriveFilesTouched, emptyTokens, isSensitiveFileName, isSensitivePath, isoFromTimestamp, readJsonFile, readJsonLines, str, sumMessageTokens, titleFromFirstUser, toForwardSlashes, applyContextSizes, isExistingDir, isExistingFile } from "./shared.ts";
import { detectionOnlyAdapter, makeGenericJsonlAdapter, parseGenericFile, parseSqliteDb, pathOrigin, tokensFromUsageRecord, usageRecordToNormalized, wslSuffixDirs } from "./generic.ts";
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
    // Fall back to message-level parsing when the aggregate metrics are absent.
    return parseGenericFile("openhands", filePath);
  }
  const sid = str(rec.session_id) || str(rec.id) || filePath.split(/[\\/]/).pop()?.replace(/\.json$/i, "") || "openhands";
  const model = str(asRecord(rec.model)?.name) || str(rec.model) || str((metrics as Record<string, unknown>).model);
  const ts = isoFromTimestamp(rec.timestamp ?? rec.created_at ?? rec.createdAt ?? rec.time) ?? new Date(0).toISOString();
  const usage: NormalizedUsage[] = [usageRecordToNormalized({ agentId: "openhands", sessionId: sid, model: model || undefined, timestamp: ts, tokens, sourcePath: filePath, granularity: "session", sequenceKey: "accumulated" })];
  const session: AgentSession = {
    id: sid, agent: "openhands", title: str(rec.title) || "OpenHands session", projectPath: toForwardSlashes(str(rec.cwd) || str(rec.project_path) || ""),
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
  const baseTs = isoFromTimestamp(rec.timestamp ?? rec.start_time ?? info.start_time ?? info.timestamp) ?? new Date(0).toISOString();
  let seq = 0;
  const history = Array.isArray(rec.history) ? rec.history : [];
  for (const raw of history) {
    const h = asRecord(raw); if (!h) continue;
    seq += 1;
    const action = str(h.action); const observation = str(h.observation);
    const text = action ? `Action: ${action}` : observation;
    const tokensRec = asRecord(h.usage) ?? asRecord(h.token_usage);
    const tokens = tokensRec ? tokensFromUsageRecord(tokensRec) : undefined;
    messages.push({ id: `swe-${seq}`, role: "assistant", timestamp: baseTs, text: text.slice(0, 4000), toolCalls: [], ...(tokens ? { tokens, estimatedCostUsd: estimateCostUsd(model || "unknown", tokens), accounting: "provider-reported" as const } : {}) });
    if (tokens && tokens.total > 0) usage.push(usageRecordToNormalized({ agentId, sessionId: sid, model: model || undefined, timestamp: baseTs, tokens, sourcePath: filePath, sequenceKey: `seq-${seq}` }));
  }
  if (!usage.length && Object.keys(stats).length) {
    const tokens = tokensFromUsageRecord(stats as never) ?? tokensFromUsageRecord({ input_tokens: stats.input_tokens ?? stats.query_tokens, output_tokens: stats.output_tokens ?? stats.response_tokens });
    if (tokens && tokens.total > 0) {
      usage.push(usageRecordToNormalized({ agentId, sessionId: sid, model: model || undefined, timestamp: baseTs, tokens, sourcePath: filePath, granularity: "session", sequenceKey: "model-stats" }));
      if (!messages.length) messages.push({ id: `swe-${sid}`, role: "assistant", timestamp: baseTs, text: "", toolCalls: [], tokens, estimatedCostUsd: estimateCostUsd(model || "unknown", tokens), accounting: "provider-reported" });
    }
  }
  if (!messages.length && !usage.length) return { session: null, usage: [] };
  applyContextSizes(messages);
  const session: AgentSession = {
    id: sid, agent: agentId, title: titleFromFirstUser(messages), projectPath: toForwardSlashes(str(rec.cwd) || str(info.cwd) || ""),
    startedAt: messages[0]?.timestamp ?? new Date(0).toISOString(), updatedAt: messages[messages.length - 1]?.timestamp ?? new Date(0).toISOString(),
    primaryModel: model || "unknown", accounting: "provider-reported",
    totalTokens: usage.length ? usage.reduce((a, u) => ({ input: a.input + u.inputTokens, output: a.output + u.outputTokens, reasoning: a.reasoning + u.reasoningTokens, cacheRead: a.cacheRead + u.cacheReadTokens, cacheWrite: a.cacheWrite + u.cacheWriteTokens, total: a.total + u.totalTokens }), emptyTokens()) : sumMessageTokens(messages),
    estimatedCostUsd: messages.reduce((s, m) => s + (m.estimatedCostUsd ?? 0), 0),
    filesTouched: deriveFilesTouched(messages), messages,
  };
  return { session, usage };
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
      if (!roots.length) {
        const install = probeAgentInstallation(ctx, agentId);
        if (install.installed) {
          return { agentId, installed: true, status: "detected-no-usage", capability: "session-aggregate", detectedPaths: [], reason: "Installed locally; 0 trajectory files found yet" };
        }
        return { agentId, installed: false, status: "not-installed", capability: "session-aggregate", detectedPaths: [] };
      }
      let usageCount = 0;
      const files = collectFiles(roots, (p) => opts.extensions.test(p));
      for (const f of files.slice(0, 50)) { try { usageCount += opts.parse(f).usage.length; } catch { /* ignore */ } if (usageCount) break; }
      return { agentId, installed: true, status: usageCount ? "active" : "detected-no-usage", capability: "session-aggregate", detectedPaths: roots, ...(usageCount === 0 ? { reason: "Installed locally; no parseable token trajectory logs found" } : {}) };
    },
    async discoverSources(ctx) { return opts.roots(ctx).filter((r) => isExistingDir(r) || isExistingFile(r)).map((p) => ({ path: p, canonicalPath: canonicalPathKey(p), kind: "directory" as const, origin: pathOrigin(ctx, p) })); },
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
    const ov = ctx.env.OPENHANDS_DATA_DIR?.trim(); if (ov) out.push(expandHomePath(ctx, ov));
    out.push(
      home(ctx, ".openhands", "sessions"), home(ctx, ".openhands"),
      platformJoin(ctx, appDataDir(ctx), "OpenHands"),
      platformJoin(ctx, localAppDataDir(ctx), "OpenHands"),
      platformJoin(ctx, macAppSupport(ctx), "OpenHands"),
      platformJoin(ctx, xdgDataHome(ctx), "openhands"),
    );
    if (ctx.isWsl) {
      out.push(...wslSuffixDirs(ctx, [".openhands"]));
      for (const d of wslUserDirs(ctx, ["AppData", "Local", "OpenHands"])) out.push(d);
      for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "OpenHands"])) out.push(d);
    }
    for (const d of ctx.extraDirs ?? []) out.push(d);
    return [...new Set(out)];
  },
  parse: parseOpenHandsFile, extensions: /\.json$/i,
});
export const sweAgentAdapter = makeTrajectoryAdapter("swe-agent", "swe-agent", {
  roots: (ctx) => {
    const out: string[] = [];
    const ov = ctx.env.SWE_AGENT_TRAJ_DIR?.trim() || ctx.env.SWE_AGENT_DATA_DIR?.trim(); if (ov) out.push(expandHomePath(ctx, ov));
    out.push(
      home(ctx, ".swe-agent", "trajectories"), home(ctx, ".swe-agent"), home(ctx, "trajectories"),
      platformJoin(ctx, xdgDataHome(ctx), "swe-agent", "trajectories"),
      platformJoin(ctx, appDataDir(ctx), "swe-agent", "trajectories"),
      platformJoin(ctx, localAppDataDir(ctx), "swe-agent", "trajectories"),
      platformJoin(ctx, macAppSupport(ctx), "swe-agent", "trajectories"),
    );
    for (const d of ctx.projectDirs ?? []) out.push(platformJoin(ctx, d, "trajectories"));
    if (ctx.isWsl) {
      for (const d of wslSuffixDirs(ctx, [".swe-agent", "trajectories"])) out.push(d);
    }
    return [...new Set(out)];
  },
  parse: (f) => parseSweAgentFile("swe-agent", f), extensions: /\.traj$/i,
});
export const miniSweAgentAdapter = makeTrajectoryAdapter("mini-swe-agent", "mini-swe-agent", {
  roots: (ctx) => {
    const out: string[] = [];
    const ov = ctx.env.MINI_SWE_AGENT_TRAJ_DIR?.trim() || ctx.env.MINI_SWE_AGENT_DIR?.trim() || ctx.env.SWE_AGENT_TRAJ_DIR?.trim(); if (ov) out.push(expandHomePath(ctx, ov));
    out.push(
      home(ctx, ".mini-swe-agent"), home(ctx, ".mini-swe-agent", "trajectories"), home(ctx, "trajectories"),
      platformJoin(ctx, xdgDataHome(ctx), "mini-swe-agent"),
      platformJoin(ctx, appDataDir(ctx), "mini-swe-agent"),
      platformJoin(ctx, localAppDataDir(ctx), "mini-swe-agent"),
      platformJoin(ctx, macAppSupport(ctx), "mini-swe-agent"),
    );
    for (const d of ctx.projectDirs ?? []) out.push(platformJoin(ctx, d, "trajectories"));
    if (ctx.isWsl) for (const d of wslSuffixDirs(ctx, [".mini-swe-agent"])) out.push(d);
    return [...new Set(out)];
  },
  parse: (f) => parseSweAgentFile("mini-swe-agent", f), extensions: /\.(traj|json)$/i,
});
export const openInterpreterAdapter: AgentAdapter = makeGenericJsonlAdapter({
  agentId: "open-interpreter" as AgentId, adapterKey: "open-interpreter", capability: "detection-only",
  roots: (ctx) => {
    const out: string[] = [];
    const ov = ctx.env.OPEN_INTERPRETER_DATA_DIR?.trim(); if (ov) out.push(expandHomePath(ctx, ov));
    out.push(
      home(ctx, ".openinterpreter"), home(ctx, ".open-interpreter"),
      home(ctx, ".config", "open-interpreter"),
      platformJoin(ctx, xdgConfigHome(ctx), "open-interpreter"),
      platformJoin(ctx, xdgDataHome(ctx), "open-interpreter"),
      platformJoin(ctx, appDataDir(ctx), "Open Interpreter"),
      platformJoin(ctx, localAppDataDir(ctx), "Open Interpreter"),
      platformJoin(ctx, macAppSupport(ctx), "Open Interpreter"),
    );
    if (ctx.isWsl) {
      out.push(...wslSuffixDirs(ctx, [".openinterpreter"]));
      for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "Open Interpreter"])) out.push(d);
    }
    for (const d of ctx.extraDirs ?? []) out.push(d);
    return [...new Set(out)];
  },
});
export function gptPilotRoots(ctx: DiscoveryContext): string[] {
  const out = [
    ...(ctx.env.GPT_PILOT_DATA_DIR?.trim() ? [expandHomePath(ctx, ctx.env.GPT_PILOT_DATA_DIR.trim())] : []),
    home(ctx, ".gpt-pilot"),
    platformJoin(ctx, appDataDir(ctx), "gpt-pilot"),
    platformJoin(ctx, localAppDataDir(ctx), "gpt-pilot"),
    platformJoin(ctx, macAppSupport(ctx), "gpt-pilot"),
    platformJoin(ctx, xdgDataHome(ctx), "gpt-pilot"),
    ...(ctx.projectDirs ?? []).map((d) => platformJoin(ctx, d, ".gpt-pilot")),
    ...(ctx.isWsl ? wslSuffixDirs(ctx, [".gpt-pilot"]) : []),
    ...(ctx.isWsl ? wslSuffixDirs(ctx, ["AppData", "Roaming", "gpt-pilot"]) : []),
    ...(ctx.isWsl ? wslSuffixDirs(ctx, ["AppData", "Local", "gpt-pilot"]) : []),
    ...(ctx.extraDirs ?? []),
  ];
  return [...new Set(out)];
}
export const gptPilotAdapter: AgentAdapter = makeGenericJsonlAdapter({
  agentId: "gpt-pilot" as AgentId,
  adapterKey: "gpt-pilot",
  capability: "session-aggregate",
  roots: gptPilotRoots,
});
export const gptEngineerAdapter: AgentAdapter = detectionOnlyAdapter("gpt-engineer", {
  adapterKey: "gpt-engineer", capability: "detection-only",
  paths: (ctx) => [
    ...(ctx.env.GPT_ENGINEER_DATA_DIR?.trim() ? [expandHomePath(ctx, ctx.env.GPT_ENGINEER_DATA_DIR.trim())] : []),
    home(ctx, ".gpt-engineer"), home(ctx, ".config", "gpt-engineer"),
    platformJoin(ctx, appDataDir(ctx), "gpt-engineer"),
    platformJoin(ctx, localAppDataDir(ctx), "gpt-engineer"),
    platformJoin(ctx, macAppSupport(ctx), "gpt-engineer"),
    ...(ctx.projectDirs ?? []).map((d) => platformJoin(ctx, d, ".gpt-engineer")),
    ...(ctx.isWsl ? wslSuffixDirs(ctx, [".gpt-engineer"]) : []),
    ...(ctx.isWsl ? wslSuffixDirs(ctx, ["AppData", "Roaming", "gpt-engineer"]) : []),
    ...(ctx.isWsl ? wslSuffixDirs(ctx, ["AppData", "Local", "gpt-engineer"]) : []),
    ...(ctx.extraDirs ?? []),
  ],
  reasonInstalled: "Installed locally; no trustworthy local token ledger found in project artifacts",
});
export const pythagoraAdapter: AgentAdapter = detectionOnlyAdapter("pythagora", {
  adapterKey: "pythagora", capability: "detection-only",
  paths: (ctx) => [
    home(ctx, ".pythagora"), home(ctx, ".config", "pythagora"),
    platformJoin(ctx, appDataDir(ctx), "pythagora"),
    platformJoin(ctx, localAppDataDir(ctx), "pythagora"),
    platformJoin(ctx, macAppSupport(ctx), "pythagora"),
    platformJoin(ctx, xdgConfigHome(ctx), "pythagora"),
    platformJoin(ctx, xdgDataHome(ctx), "pythagora"),
    ...(ctx.isWsl ? wslSuffixDirs(ctx, [".pythagora"]) : []),
    ...(ctx.isWsl ? wslSuffixDirs(ctx, ["AppData", "Roaming", "pythagora"]) : []),
    ...(ctx.isWsl ? wslSuffixDirs(ctx, ["AppData", "Local", "pythagora"]) : []),
    ...(ctx.extraDirs ?? []),
  ],
  reasonInstalled: "Installed locally; usage is cloud-side (no local token ledger)",
});
export const metaGptAdapter: AgentAdapter = detectionOnlyAdapter("meta-gpt", {
  adapterKey: "metagpt", capability: "detection-only",
  paths: (ctx) => [
    home(ctx, ".metagpt"), home(ctx, "metagpt"), home(ctx, ".config", "metagpt"),
    platformJoin(ctx, appDataDir(ctx), "metagpt"),
    platformJoin(ctx, localAppDataDir(ctx), "metagpt"),
    platformJoin(ctx, macAppSupport(ctx), "metagpt"),
    platformJoin(ctx, xdgConfigHome(ctx), "metagpt"),
    ...(ctx.projectDirs ?? []).map((d) => platformJoin(ctx, d, "workspace")),
    ...(ctx.isWsl ? wslSuffixDirs(ctx, [".metagpt"]) : []),
    ...(ctx.isWsl ? wslSuffixDirs(ctx, ["AppData", "Roaming", "metagpt"]) : []),
    ...(ctx.isWsl ? wslSuffixDirs(ctx, ["AppData", "Local", "metagpt"]) : []),
    ...(ctx.extraDirs ?? []),
  ],
  reasonInstalled: "Installed locally; no trustworthy local token ledger in workspace artifacts",
});

// Cloud-only / honest stubs (never scrape browsers/cookies/APIs).
//
// No browser cookies, cloud accounts or network requests are touched here.
// The repository has no opt-in API-key provider pattern; if one is ever added
// (for example an explicitly configured DEVIN_API_KEY calling
// GET https://api.devin.ai/v1/sessions), it must remain manual opt-in and must
// never run automatically from detection or background scans.
export const devinAdapter: AgentAdapter = detectionOnlyAdapter("devin", {
  adapterKey: "devin",
  capability: "detection-only",
  cloudOnly: true,
  paths: () => [],
  reasonInstalled: `Installed (cloud-backed) — ${cloudOnlyAgentDetail("devin")}`,
  reasonUnavailable: cloudOnlyAgentDetail("devin"),
});

function isSqliteFilePath(path: string): boolean {
  return /\.(db|sqlite3?)$/i.test(path);
}

function pushUniquePath(out: string[], value: string | undefined): void {
  if (value && !out.includes(value)) out.push(value);
}

function stripTrailingSeparators(value: string): string {
  if (value === "/" || /^[A-Za-z]:[\\/]$/.test(value)) return value;
  return value.replace(/[\\/]+$/, "");
}

/**
 * Devin CLI (formerly Chisel) keeps a local SQLite ledger (`sessions` /
 * `message_nodes`) and config. This helper returns candidate `sessions.db`
 * paths in priority order:
 *   1. explicit env overrides (CASS_DEVIN_DATA_ROOT, CHISEL_SESSION_DB, DEVIN_SESSIONS_DIR)
 *   2. Windows %APPDATA%\devin\cli\sessions.db then %USERPROFILE%\.local\share\...
 *   3. macOS/Linux/WSL $XDG_DATA_HOME/devin/cli/sessions.db then ~/.local/share/...
 */
export function devinCliDbPaths(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const walkDbs = (root: string, depth = 0): void => {
    if (depth > 3) return;
    let entries;
    try { entries = readdirSync(root, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = platformJoin(ctx, root, entry.name);
      if (entry.isDirectory()) {
        if (["node_modules", ".git", "credentials", "mcp-oauth"].includes(entry.name.toLowerCase())) continue;
        walkDbs(full, depth + 1);
      } else if (isSqliteFilePath(entry.name)) {
        if (isSensitiveFileName(entry.name) || isSensitivePath(full) || /^(state\.vscdb|cookies\.sqlite)$/i.test(entry.name)) continue;
        pushUniquePath(out, full);
      }
    }
  };
  const addFromOverride = (raw: string | undefined, opts: { nestedCli?: boolean } = {}): void => {
    const value = raw?.trim();
    if (!value) return;
    const expanded = stripTrailingSeparators(expandHomePath(ctx, value));
    if (!expanded) return;
    if (isSqliteFilePath(expanded)) {
      pushUniquePath(out, expanded);
      return;
    }
    pushUniquePath(out, platformJoin(ctx, expanded, "sessions.db"));
    if (opts.nestedCli) {
      pushUniquePath(out, platformJoin(ctx, expanded, "cli", "sessions.db"));
      pushUniquePath(out, platformJoin(ctx, expanded, "devin", "cli", "sessions.db"));
    }
    walkDbs(expanded);
  };

  // Env overrides have the highest priority.
  addFromOverride(ctx.env.CASS_DEVIN_DATA_ROOT, { nestedCli: true });
  addFromOverride(ctx.env.CHISEL_SESSION_DB);
  addFromOverride(ctx.env.DEVIN_SESSIONS_DIR);

  // Platform defaults.
  if (ctx.platform === "win32") {
    pushUniquePath(out, platformJoin(ctx, appDataDir(ctx), "devin", "cli", "sessions.db"));
    pushUniquePath(out, platformJoin(ctx, userProfileDir(ctx), ".local", "share", "devin", "cli", "sessions.db"));
  } else {
    pushUniquePath(out, platformJoin(ctx, xdgDataHome(ctx), "devin", "cli", "sessions.db"));
    pushUniquePath(out, home(ctx, ".local", "share", "devin", "cli", "sessions.db"));
    if (ctx.platform === "darwin") {
      pushUniquePath(out, platformJoin(ctx, macAppSupport(ctx), "devin", "cli", "sessions.db"));
    }
  }

  // WSL can also see Windows-side installs (secondary to the native Linux paths).
  if (ctx.isWsl) {
    for (const suffix of [
      [".local", "share", "devin", "cli", "sessions.db"],
      ["AppData", "Roaming", "devin", "cli", "sessions.db"],
      ["AppData", "Local", "devin", "cli", "sessions.db"],
      [".devin", "sessions.db"],
    ] as string[][]) {
      for (const d of wslUserDirs(ctx, suffix)) pushUniquePath(out, d);
    }
  }

  // Legacy lower-priority locations kept for existing Devin/Chisel installs.
  if (ctx.platform === "win32") {
    pushUniquePath(out, platformJoin(ctx, localAppDataDir(ctx), "devin", "cli", "sessions.db"));
  }
  pushUniquePath(out, home(ctx, ".devin", "sessions.db"));
  pushUniquePath(out, home(ctx, ".config", "devin", "sessions.db"));
  pushUniquePath(out, platformJoin(ctx, userProfileDir(ctx), ".devin", "sessions.db"));

  for (const d of ctx.extraDirs ?? []) {
    const expanded = stripTrailingSeparators(expandHomePath(ctx, d));
    if (isSqliteFilePath(expanded)) pushUniquePath(out, expanded);
    else pushUniquePath(out, platformJoin(ctx, expanded, "sessions.db"));
  }
  return [...new Set(out)];
}

/**
 * Directories that prove a local Devin CLI install (`devin/cli`), including
 * env override roots and the platform data directories. Used for detection so
 * an empty-but-present `devin\cli` folder still counts as installed.
 */
export function devinCliDataDirs(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const add = (value: string | undefined) => pushUniquePath(out, value ? stripTrailingSeparators(value) : undefined);
  const addFromOverride = (raw: string | undefined, nestedCli: boolean): void => {
    const value = raw?.trim();
    if (!value) return;
    const expanded = stripTrailingSeparators(expandHomePath(ctx, value));
    if (!expanded) return;
    if (isSqliteFilePath(expanded)) {
      const parent = expanded.replace(/[\\/][^\\/]+$/, "");
      if (parent && parent !== expanded) add(parent);
      return;
    }
    add(expanded);
    add(platformJoin(ctx, expanded, "cli"));
    if (nestedCli) add(platformJoin(ctx, expanded, "devin", "cli"));
  };

  addFromOverride(ctx.env.CASS_DEVIN_DATA_ROOT, true);
  addFromOverride(ctx.env.CHISEL_SESSION_DB, false);
  addFromOverride(ctx.env.DEVIN_SESSIONS_DIR, false);

  if (ctx.platform === "win32") {
    add(platformJoin(ctx, appDataDir(ctx), "devin", "cli"));
    add(platformJoin(ctx, userProfileDir(ctx), ".local", "share", "devin", "cli"));
  } else {
    add(platformJoin(ctx, xdgDataHome(ctx), "devin", "cli"));
    add(home(ctx, ".local", "share", "devin", "cli"));
    if (ctx.platform === "darwin") add(platformJoin(ctx, macAppSupport(ctx), "devin", "cli"));
  }
  if (ctx.isWsl) {
    for (const suffix of [
      [".local", "share", "devin", "cli"],
      ["AppData", "Roaming", "devin", "cli"],
      ["AppData", "Local", "devin", "cli"],
    ] as string[][]) {
      for (const d of wslUserDirs(ctx, suffix)) add(d);
    }
  }
  return [...new Set(out)];
}

export function devinCliJsonlRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const add = (p: string | undefined) => { if (p && !out.includes(p)) out.push(p); };
  add(home(ctx, ".devin"));
  add(home(ctx, ".config", "devin"));
  add(platformJoin(ctx, ctx.env.USERPROFILE?.trim() || ctx.homedir, ".devin"));
  add(platformJoin(ctx, xdgConfigHome(ctx), "devin"));
  add(platformJoin(ctx, xdgDataHome(ctx), "devin"));
  add(platformJoin(ctx, appDataDir(ctx), "devin"));
  add(platformJoin(ctx, localAppDataDir(ctx), "devin"));
  add(platformJoin(ctx, macAppSupport(ctx), "devin"));
  if (ctx.isWsl) {
    for (const d of wslUserDirs(ctx, [".devin"])) add(d);
    for (const d of wslUserDirs(ctx, [".config", "devin"])) add(d);
  }
  for (const d of ctx.extraDirs ?? []) add(d);
  return [...new Set(out)];
}

const devinCliJsonl = makeGenericJsonlAdapter({
  agentId: "devin-cli" as AgentId,
  adapterKey: "devin",
  capability: "session-aggregate",
  roots: devinCliJsonlRoots,
});

export const devinCliAdapter: AgentAdapter = {
  id: "devin-cli",
  name: getAgentName("devin-cli"),
  adapterKey: "devin",
  capability: "session-aggregate",
  async detect(ctx) {
    const dbs = devinCliDbPaths(ctx).filter(isExistingFile);
    const dataDirs = devinCliDataDirs(ctx).filter(isExistingDir);
    const jsonlRoots = devinCliJsonlRoots(ctx).filter((r) => isExistingDir(r) || isExistingFile(r));
    const install = probeAgentInstallation(ctx, "devin-cli");
    const executablePaths = [install.executable, install.desktopApp].filter((p): p is string => Boolean(p));
    const detectedPaths = [...new Set([...executablePaths, ...dbs, ...dataDirs, ...jsonlRoots])];
    if (!detectedPaths.length) {
      return { agentId: "devin-cli", installed: false, status: "not-installed", capability: "session-aggregate", detectedPaths: [] };
    }
    let usageCount = 0;
    let sessionCount = 0;
    for (const p of dbs) {
      try {
        const parsed = parseSqliteDb("devin-cli", p, { includeEmptySessions: true });
        usageCount += parsed.usage.length;
        sessionCount += parsed.sessions.length;
      } catch { /* ignore unreadable DBs */ }
    }
    if (usageCount === 0 && jsonlRoots.length) {
      const det = await devinCliJsonl.detect(ctx);
      if (det.status === "active") usageCount += 1;
    }
    return {
      agentId: "devin-cli", installed: true,
      status: usageCount > 0 ? "active" : "detected-no-usage",
      capability: "session-aggregate", detectedPaths,
      ...(usageCount === 0 ? {
        reason: sessionCount > 0
          ? "Devin CLI local sessions found; token columns absent (0 provider-reported tokens)"
          : "Devin CLI installed; 0 local session stores found yet",
      } : {}),
    };
  },
  async discoverSources(ctx) {
    const paths = [...new Set([...devinCliDbPaths(ctx).filter(isExistingFile), ...devinCliJsonlRoots(ctx).filter((r) => isExistingDir(r) || isExistingFile(r))])];
    return paths.map((p) => ({
      path: p, canonicalPath: canonicalPathKey(p),
      kind: /\.(db|sqlite3?)$/i.test(p) ? "sqlite" as const : "directory" as const,
      origin: pathOrigin(ctx, p, Boolean(ctx.env.CASS_DEVIN_DATA_ROOT || ctx.env.CHISEL_SESSION_DB || ctx.env.DEVIN_SESSIONS_DIR)),
    }));
  },
  async scan(ctx) {
    const dbs = devinCliDbPaths(ctx).filter(isExistingFile);
    const sessionsById = new Map<string, AgentSession>();
    const usageByKey = new Map<string, NormalizedUsage>();
    const warnings: string[] = [];
    for (const p of dbs) {
      try {
        // Strictly read-only, WAL-safe connection with busy timeout; tokenless
        // session rows are kept with 0 tokens rather than dropped or invented.
        const parsed = parseSqliteDb("devin-cli", p, { includeEmptySessions: true });
        for (const s of parsed.sessions) sessionsById.set(s.id, s);
        for (const u of parsed.usage) {
          const key = `${u.sessionId}|${u.messageId ?? ""}|${u.timestamp}|${u.totalTokens}`;
          if (!usageByKey.has(key)) usageByKey.set(key, u);
        }
      } catch (e) { warnings.push(`${p}: ${e instanceof Error ? e.message : String(e)}`); }
    }
    const j = await devinCliJsonl.scan(ctx);
    for (const s of j.sessions) if (!sessionsById.has(s.id)) sessionsById.set(s.id, s);
    for (const u of j.usageRecords) {
      const key = `${u.sessionId}|${u.messageId ?? ""}|${u.timestamp}|${u.totalTokens}`;
      if (!usageByKey.has(key)) usageByKey.set(key, u);
    }
    return {
      usageRecords: [...usageByKey.values()],
      sessions: [...sessionsById.values()],
      cursors: { ...cursorsForFiles(dbs), ...j.cursors },
      warnings: [...warnings, ...j.warnings],
    };
  },
};

export const julesAdapter: AgentAdapter = detectionOnlyAdapter("jules", {
  adapterKey: "jules",
  capability: "detection-only",
  cloudOnly: true,
  paths: () => [],
  reasonInstalled: `Cloud-only · installed (cloud-backed) — ${JULES_SUNSET_NOTICE}; no local token ledger (never scraped)`,
  reasonUnavailable: `Cloud-only — ${cloudOnlyAgentDetail("jules")} (never scraped)`,
});

function cloudOnlyAdapter(agentId: AgentId, adapterKey: string): AgentAdapter {
  const detail = cloudOnlyAgentDetail(agentId);
  return detectionOnlyAdapter(agentId, {
    adapterKey,
    capability: "detection-only",
    cloudOnly: true,
    paths: () => [],
    reasonInstalled: `Installed (cloud-backed) — ${detail}`,
    reasonUnavailable: detail,
  });
}

export const replitAgentAdapter = cloudOnlyAdapter("replit-agent", "replit");
export const boltAdapter = cloudOnlyAdapter("bolt", "bolt");
export const lovableAdapter = cloudOnlyAdapter("lovable", "lovable");
export const v0Adapter = cloudOnlyAdapter("v0", "v0");
export const base44Adapter = cloudOnlyAdapter("base44", "base44");

export const AUTONOMOUS_AND_CLOUD_ADAPTERS: AgentAdapter[] = [
  openHandsAdapter, sweAgentAdapter, miniSweAgentAdapter, openInterpreterAdapter,
  gptPilotAdapter, gptEngineerAdapter, pythagoraAdapter, metaGptAdapter,
  devinAdapter, devinCliAdapter, julesAdapter, replitAgentAdapter, boltAdapter, lovableAdapter, v0Adapter, base44Adapter,
];
