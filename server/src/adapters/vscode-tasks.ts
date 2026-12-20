import { existsSync, readdirSync, statSync } from "node:fs";
import type { AgentId, AgentSession, SessionMessage, NormalizedUsage } from "@tokenlens/shared";
import { getAgentName } from "@tokenlens/shared";
import { estimateCostUsd, inferProvider } from "../pricing.ts";
import { platformJoin, joinLoosePath, canonicalPathKey, splitPathList, type DiscoveryContext } from "../platform/paths.ts";
import { ideExtensionRoot, ideExtensionInstallRoots, firstIdeExtensionInstall } from "../platform/ide-storage.ts";
import { probeAgentInstallation } from "../platform/binary.ts";
import { stableRecordId } from "../scanner/dedup.ts";
import { asRecord, collectFiles, cursorsForFiles, deriveFilesTouched, emptyTokens, readJsonFile, readJsonLines, str, sumMessageTokens, titleFromFirstUser, toForwardSlashes, truncate, applyContextSizes, isExistingDir } from "./shared.ts";
import { tokensFromUsageRecord, usageRecordToNormalized, textFromContent } from "./generic.ts";
import type { AgentAdapter, DetectionResult } from "./types.ts";

export interface VscodeTaskConfig {
  agentId: AgentId;
  extensionId: string;
  adapterKey: string;
}

export const VSCODE_TASK_CONFIGS: Record<string, VscodeTaskConfig> = {
  cline: { agentId: "cline", extensionId: "saoudrizwan.claude-dev", adapterKey: "cline-task-json" },
  "roo-code": { agentId: "roo-code", extensionId: "rooveterinaryinc.roo-cline", adapterKey: "roo-task-json" },
  "kilo-code": { agentId: "kilo-code", extensionId: "kilocode.kilo-code", adapterKey: "kilo-task-json" },
};

export function vscodeTaskRoots(ctx: DiscoveryContext, extensionId: string): string[] {
  const roots: string[] = [];
  const add = (p: string | undefined) => {
    if (p && !roots.includes(p)) roots.push(p);
  };
  for (const r of ideExtensionRoot(ctx, extensionId)) {
    const tasks = platformJoin(ctx, r.extensionRoot, "tasks");
    add(tasks);
    // Case-insensitive on-disk extension folder (notably lowercase
    // `kilocode.kilo-code` in older VS Code globalStorage trees on Linux).
    try {
      const gsRoot = r.root;
      for (const entry of readdirSync(gsRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (entry.name.toLowerCase() !== extensionId.toLowerCase()) continue;
        add(platformJoin(ctx, gsRoot, entry.name, "tasks"));
      }
    } catch { /* globalStorage missing */ }
  }
  const envKeys: readonly string[] = [
    "TOKENLENS_PROJECT_DIRS",
    ...(extensionId === "saoudrizwan.claude-dev"
      ? ["CLINE_SESSION_DATA_DIR", "CLINE_DATA_DIR", "CLINE_DIR"]
      : extensionId === "rooveterinaryinc.roo-cline"
        ? ["ROO_SESSION_DATA_DIR", "ROO_DATA_DIR", "ROO_DIR"]
        : ["KILO_SESSION_DATA_DIR", "KILO_CODE_DATA_DIR"]),
  ];
  for (const key of envKeys) {
    const raw = ctx.env[key]?.trim();
    if (!raw) continue;
    const values = key === "TOKENLENS_PROJECT_DIRS" ? splitPathList(raw, ctx.platform) : [raw];
    for (const value of values) {
      if (key === "TOKENLENS_PROJECT_DIRS") {
        add(platformJoin(ctx, value, extensionId, "tasks"));
        continue;
      }
      add(value);
      add(platformJoin(ctx, value, "tasks"));
      add(platformJoin(ctx, value, extensionId, "tasks"));
      add(platformJoin(ctx, value, "globalStorage", extensionId, "tasks"));
    }
  }
  for (const d of ctx.extraDirs ?? []) {
    add(platformJoin(ctx, d, extensionId, "tasks"));
    add(d);
  }
  return roots;
}

/** Parse one task dir: ui_messages.json (api_req_started payloads) + api_conversation_history.json messages. */
export function parseVscodeTaskDir(agentId: AgentId, taskDir: string): { session: AgentSession | null; usage: NormalizedUsage[]; warnings: string[] } {
  const warnings: string[] = [];
  const taskId = taskDir.split(/[\\/]/).filter(Boolean).pop() ?? "task";
  const uiPath = joinPlatform(taskDir, "ui_messages.json");
  const histPath = joinPlatform(taskDir, "api_conversation_history.json");
  const uiMessages = readJsonFile(uiPath);
  const history = readJsonFile(histPath);
  const messages: SessionMessage[] = [];
  const usage: NormalizedUsage[] = [];
  let title = "";
  let seq = 0;
  const addUsageFromPayload = (payloadRaw: unknown, ts: string, mid: string) => {
    const p = asRecord(payloadRaw);
    if (!p) return;
    const tokensIn = numField(p.tokensIn ?? p.inputTokens ?? p.input_tokens);
    const tokensOut = numField(p.tokensOut ?? p.outputTokens ?? p.output_tokens);
    const cacheReads = numField(p.cacheReads ?? p.cacheRead ?? p.cache_read_input_tokens);
    const cacheWrites = numField(p.cacheWrites ?? p.cacheWrite ?? p.cache_creation_input_tokens);
    const total = numField(p.totalTokens ?? p.total_tokens);
    const computed = tokensIn + tokensOut + cacheReads + cacheWrites;
    if (computed === 0 && total === 0) return;
    const tokens = { input: tokensIn, output: tokensOut, reasoning: 0, cacheRead: cacheReads, cacheWrite: cacheWrites, total: computed || total };
    const model = str(p.model) || str(p.modelId) || str(p.modelID);
    const provider = str(p.modelProvider) || str(p.provider) || inferProvider(model);
    const cost = typeof p.cost === "number" && Number.isFinite(p.cost) ? p.cost : undefined;
    usage.push(usageRecordToNormalized({
      agentId, sessionId: taskId, messageId: mid, requestId: str(p.requestId) || undefined,
      model: model || undefined, provider, timestamp: ts, tokens, sourcePath: uiPath, cost,
      sequenceKey: `api-req-${seq}`,
    }));
  };
  // ui_messages drives usage (per-request), history drives replay text - never sum both summaries
  const uiList: unknown[] = Array.isArray(uiMessages)
    ? uiMessages
    : (Array.isArray(asRecord(uiMessages)?.messages) ? asRecord(uiMessages)!.messages as unknown[] : []);
  for (const raw of uiList) {
    const row = asRecord(raw);
    if (!row) continue;
    seq += 1;
    const ts = tsOf(row.timestamp ?? row.ts ?? row.time) ?? new Date(0).toISOString();
    const type = str(row.type);
    const mid = str(row.id) || str(row.messageId) || `ui-${seq}`;
    if (type === "api_req_started") {
      // payload may be JSON string or object
      let payload: unknown = row.payload ?? row.text ?? row.message;
      if (typeof payload === "string") { try { payload = JSON.parse(payload); } catch { /* ignore */ } }
      const p = asRecord(payload);
      if (p && str(p.tokensIn) === "" && p.tokensIn === undefined && p.totalTokens === undefined) {
        // payload is the display text; try whole row
        addUsageFromPayload(row, ts, mid);
      } else {
        addUsageFromPayload(payload, ts, mid);
      }
      continue;
    }
    const text = textFromContent(row.content ?? row.text ?? row.message);
    if (type === "user_feedback" || type === "say" || type === "ask") {
      if (!title && text) title = text.slice(0, 80);
    }
    if (text && (type === "say" || type === "user_feedback")) {
      messages.push({ id: mid, role: type === "say" ? "assistant" : "user", timestamp: ts, text: truncate(text, 8000), toolCalls: [] });
    }
  }
  const histList: unknown[] = Array.isArray(history) ? history : (asRecord(history)?.messages as unknown[] ?? []);
  for (const raw of histList) {
    const row = asRecord(raw);
    if (!row) continue;
    seq += 1;
    const ts = tsOf(row.timestamp ?? row.ts ?? row.time) ?? new Date(0).toISOString();
    const role = str(row.role) === "user" ? "user" : "assistant";
    const text = textFromContent(row.content ?? row.text ?? row.message);
    const mid = str(row.id) || str(row.messageId) || `hist-${seq}`;
    // Attach usage already captured from ui to matching assistant turn by order later; here only replay text
    if (text) messages.push({ id: mid, role: role as "user" | "assistant", timestamp: ts, text: truncate(text, 8000), toolCalls: [] });
  }
  // If no replay messages but usage exists, synthesize one assistant message per usage record (aggregate, clearly labeled)
  if (messages.length === 0 && usage.length) {
    for (const u of usage) {
      messages.push({
        id: u.messageId ?? u.id, role: "assistant", timestamp: u.timestamp, text: "", toolCalls: [],
        ...(u.model ? { model: u.model } : {}), ...(u.provider ? { provider: u.provider } : {}),
        tokens: { input: u.inputTokens, output: u.outputTokens, reasoning: u.reasoningTokens, cacheRead: u.cacheReadTokens, cacheWrite: u.cacheWriteTokens, total: u.totalTokens },
        estimatedCostUsd: u.cost ?? 0, accounting: "provider-reported",
      });
    }
  } else {
    // Distribute usage onto assistant messages in order for replay cost display
    let ui = 0;
    for (const m of messages) {
      if (m.role !== "assistant") continue;
      const u = usage[ui++]; if (!u) break;
      m.tokens = { input: u.inputTokens, output: u.outputTokens, reasoning: u.reasoningTokens, cacheRead: u.cacheReadTokens, cacheWrite: u.cacheWriteTokens, total: u.totalTokens };
      m.estimatedCostUsd = u.cost ?? estimateCostUsd(u.model ?? "unknown", m.tokens);
      m.accounting = "provider-reported";
      if (u.model && !m.model) m.model = u.model;
      if (u.provider) m.provider = u.provider;
    }
  }
  if (messages.length === 0 && usage.length === 0) return { session: null, usage: [], warnings };
  messages.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  applyContextSizes(messages);
  const session: AgentSession = {
    id: taskId, agent: agentId,
    title: title || titleFromFirstUser(messages),
    projectPath: toForwardSlashes(taskDir),
    startedAt: messages[0]?.timestamp ?? new Date(0).toISOString(),
    updatedAt: messages[messages.length - 1]?.timestamp ?? messages[0]?.timestamp ?? new Date(0).toISOString(),
    primaryModel: usage.find((u) => u.model)?.model || messages.find((m) => m.model)?.model || "unknown",
    ...(inferProvider(usage.find((u) => u.model)?.model) ? { provider: inferProvider(usage.find((u) => u.model)?.model) } : {}),
    accounting: "provider-reported",
    totalTokens: usage.length ? usage.reduce((a, u) => ({ input: a.input + u.inputTokens, output: a.output + u.outputTokens, reasoning: a.reasoning + u.reasoningTokens, cacheRead: a.cacheRead + u.cacheReadTokens, cacheWrite: a.cacheWrite + u.cacheWriteTokens, total: a.total + u.totalTokens }), emptyTokens()) : sumMessageTokens(messages),
    estimatedCostUsd: usage.length ? usage.reduce((s, u) => s + (u.cost ?? 0), 0) : messages.reduce((s, m) => s + (m.estimatedCostUsd ?? 0), 0),
    filesTouched: deriveFilesTouched(messages),
    messages,
  };
  return { session, usage, warnings };
}

function joinPlatform(dir: string, file: string): string {
  return joinLoosePath(dir, file);
}
function numField(v: unknown): number { return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0; }
function tsOf(v: unknown): string | null {
  if (typeof v === "number" && v > 0) { const d = new Date(v > 1e12 ? v : v * 1000); return Number.isNaN(d.getTime()) ? null : d.toISOString(); }
  if (typeof v === "string" && v) { const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d.toISOString(); }
  return null;
}

export function makeVscodeTaskAdapter(cfg: VscodeTaskConfig): AgentAdapter {
  return {
    id: cfg.agentId, name: getAgentName(cfg.agentId), adapterKey: cfg.adapterKey, capability: "full-replay-and-tokens",
    async detect(ctx) {
      const allRoots = vscodeTaskRoots(ctx, cfg.extensionId);
      const roots = allRoots.filter((r) => isExistingDir(r));
      // installed if the extension/config root exists even with 0 tasks
      const extRoots: string[] = [];
      for (const r of ideExtensionRoot(ctx, cfg.extensionId)) {
        if (isExistingDir(r.extensionRoot) && !extRoots.includes(r.extensionRoot)) extRoots.push(r.extensionRoot);
        try {
          for (const entry of readdirSync(r.root, { withFileTypes: true })) {
            if (!entry.isDirectory() || entry.name.toLowerCase() !== cfg.extensionId.toLowerCase()) continue;
            const p = platformJoin(ctx, r.root, entry.name);
            if (isExistingDir(p) && !extRoots.includes(p)) extRoots.push(p);
          }
        } catch { /* globalStorage missing */ }
      }
      const install = probeAgentInstallation(ctx, cfg.agentId);
      const installedExt = firstIdeExtensionInstall(ctx, cfg.extensionId);
      const installed = extRoots.length > 0 || roots.length > 0 || Boolean(installedExt) || install.installed;
      if (!installed) return { agentId: cfg.agentId, installed: false, status: "not-installed", capability: "full-replay-and-tokens", detectedPaths: [] };
      let usageCount = 0;
      for (const root of roots) {
        try {
          const tasks = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory());
          for (const t of tasks.slice(0, 50)) { usageCount += parseVscodeTaskDir(cfg.agentId, joinPlatform(root, t.name)).usage.length; if (usageCount) break; }
        } catch { /* ignore */ }
        if (usageCount) break;
      }
      const detectedPaths = [...new Set([...roots, ...extRoots, ...(installedExt ? [installedExt] : [])])];
      return { agentId: cfg.agentId, installed, status: usageCount ? "active" : "detected-no-usage", capability: "full-replay-and-tokens", detectedPaths, ...(!usageCount ? { reason: roots.length ? "Installed locally; 0 tasks with provider-reported token records found" : "Installed locally; 0 sessions found yet" } : {}) };
    },
    async discoverSources(ctx) {
      const taskRoots = vscodeTaskRoots(ctx, cfg.extensionId).filter((r) => isExistingDir(r)).map((p) => ({ path: p, canonicalPath: canonicalPathKey(p), kind: "directory" as const, origin: "ide-storage" as never }));
      const extRoots = ideExtensionInstallRoots(ctx, cfg.extensionId).map((p) => ({ path: p, canonicalPath: canonicalPathKey(p), kind: "directory" as const, origin: "ide-storage" as never }));
      return [...taskRoots, ...extRoots];
    },
    async scan(ctx, _prev) {
      const roots = vscodeTaskRoots(ctx, cfg.extensionId).filter((r) => isExistingDir(r));
      const sessions: AgentSession[] = []; const usageRecords: NormalizedUsage[] = []; const warnings: string[] = [];
      const taskDirs: string[] = [];
      for (const root of roots) {
        try {
          for (const entry of readdirSync(root, { withFileTypes: true })) {
            if (entry.isDirectory()) taskDirs.push(joinPlatform(root, entry.name));
          }
        } catch { /* ignore */ }
      }
      for (const td of taskDirs.sort()) {
        try { const r = parseVscodeTaskDir(cfg.agentId, td); if (r.session) sessions.push(r.session); usageRecords.push(...r.usage); warnings.push(...r.warnings); } catch (e) { warnings.push(`${td}: ${e instanceof Error ? e.message : String(e)}`); }
      }
      const files = collectFiles(taskDirs, (p) => p.endsWith(".json"));
      return { usageRecords, sessions, cursors: cursorsForFiles(files), warnings };
    },
  } satisfies AgentAdapter;
}
