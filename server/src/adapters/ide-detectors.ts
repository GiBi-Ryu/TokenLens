import type { AgentId, AgentSession, NormalizedUsage } from "@tokenlens/shared";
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
import { ideConfigRoots, ideExtensionRoot, ideExtensionInstallRoots } from "../platform/ide-storage.ts";
import { probeAgentInstallation } from "../platform/binary.ts";
import { detectionOnlyAdapter, makeGenericJsonlAdapter, parseSqliteDb, pathOrigin } from "./generic.ts";
import { collectFiles, cursorsForFiles, isExistingDir, isExistingFile, isSensitiveFileName, isSensitivePath } from "./shared.ts";
import { hermesAdapter, openclawAdapter } from "./hermes-openclaw.ts";
import { codebuffAdapter } from "./codebuff.ts";
import type { AgentAdapter } from "./types.ts";

function ideExtPaths(ctx: DiscoveryContext, extIds: string[]): string[] {
  const out: string[] = [];
  for (const ext of extIds) for (const r of ideExtensionRoot(ctx, ext)) out.push(r.extensionRoot);
  return out;
}
function homePaths(ctx: DiscoveryContext, rel: string[][]): string[] {
  return rel.map((parts) => platformJoin(ctx, ctx.homedir, ...parts));
}
function joinLoose(dir: string, ...parts: string[]): string {
  return [dir.replace(/[\\/]+$/, ""), ...parts].join("/");
}
function pushAll(out: string[], values: Array<string | undefined>): void {
  for (const v of values) if (v && !out.includes(v)) out.push(v);
}

export const amazonQAdapter: AgentAdapter = detectionOnlyAdapter("amazon-q", {
  adapterKey: "amazon-q",
  capability: "detection-only",
  paths: (ctx) => {
    const out: string[] = [];
    const env = ctx.env.AMAZON_Q_DATA_DIR?.trim() || ctx.env.AMAZONQ_HOME?.trim();
    if (env) out.push(expandHomePath(ctx, env));
    pushAll(out, ideExtPaths(ctx, ["AmazonWebServices.amazon-q-vscode"]));
    pushAll(out, ideExtensionInstallRoots(ctx, "AmazonWebServices.amazon-q-vscode"));
    pushAll(out, homePaths(ctx, [
      [".amazonq"], [".aws", "amazonq"], [".local", "share", "amazon-q"],
      [".config", "amazon-q"], [".q"],
    ]));
    out.push(
      platformJoin(ctx, appDataDir(ctx), "Amazon Q"),
      platformJoin(ctx, localAppDataDir(ctx), "Amazon Q"),
      platformJoin(ctx, xdgConfigHome(ctx), "amazon-q"),
      platformJoin(ctx, xdgDataHome(ctx), "amazon-q"),
      platformJoin(ctx, macAppSupport(ctx), "Amazon Q"),
      platformJoin(ctx, macAppSupport(ctx), "amazon-q"),
    );
    if (ctx.isWsl) {
      for (const d of wslUserDirs(ctx, [".amazonq"])) out.push(d);
      for (const d of wslUserDirs(ctx, [".aws", "amazonq"])) out.push(d);
      for (const d of wslUserDirs(ctx, ["AppData", "Local", "Amazon Q"])) out.push(d);
      for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "Amazon Q"])) out.push(d);
    }
    return [...new Set(out)];
  },
  reasonInstalled: "Installed locally; Amazon Q usage is cloud-side (no local token ledger)",
});

export function kiroPaths(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const add = (p: string | undefined) => { if (p && !out.includes(p)) out.push(p); };
  const kiroHome = ctx.env.KIRO_HOME?.trim();
  if (kiroHome) {
    const expanded = expandHomePath(ctx, kiroHome);
    add(expanded);
    add(joinLoose(expanded, "sessions"));
    add(joinLoose(expanded, "sessions", "cli"));
  }
  const sessionsDir = ctx.env.KIRO_SESSIONS_DIR?.trim();
  if (sessionsDir) add(expandHomePath(ctx, sessionsDir));
  for (const p of homePaths(ctx, [[".kiro"], [".kiro", "sessions"], [".kiro", "sessions", "cli"]])) add(p);
  for (const parts of [[".kiro"], [".kiro", "sessions"], [".kiro", "sessions", "cli"]]) {
    add(platformJoin(ctx, userProfileDir(ctx), ...parts));
  }
  if (ctx.platform === "darwin") {
    add(platformJoin(ctx, macAppSupport(ctx), "Kiro"));
    add(platformJoin(ctx, macAppSupport(ctx), "Kiro", "sessions"));
  } else if (ctx.platform === "win32") {
    add(platformJoin(ctx, appDataDir(ctx), "Kiro"));
    add(platformJoin(ctx, appDataDir(ctx), "Kiro", "sessions"));
    add(platformJoin(ctx, localAppDataDir(ctx), "Kiro"));
    add(platformJoin(ctx, localAppDataDir(ctx), "Kiro", "sessions"));
    add(platformJoin(ctx, userProfileDir(ctx), ".kiro", "sessions"));
    add(platformJoin(ctx, userProfileDir(ctx), ".kiro", "sessions", "cli"));
    add(platformJoin(ctx, ctx.homedir, ".kiro", "sessions"));
    add(platformJoin(ctx, ctx.homedir, ".kiro", "sessions", "cli"));
  } else {
    add(platformJoin(ctx, xdgConfigHome(ctx), "Kiro"));
    add(platformJoin(ctx, xdgDataHome(ctx), "Kiro"));
    add(platformJoin(ctx, xdgDataHome(ctx), "Kiro", "sessions"));
  }
  // Legacy Kiro agent workspace sessions across IDE globalStorage hosts.
  for (const r of ideExtensionRoot(ctx, "kiro.kiroagent")) {
    add(joinLoose(r.extensionRoot, "workspace-sessions"));
    add(r.extensionRoot);
  }
  for (const r of ideConfigRoots(ctx).filter((entry) => entry.host.id === "kiro")) {
    add(joinLoose(r.root, "User", "globalStorage", "kiro.kiroagent", "workspace-sessions"));
  }
  for (const p of ideExtensionInstallRoots(ctx, "kiro.kiroagent")) add(p);
  if (ctx.isWsl) {
    for (const suffix of [
      [".kiro"], [".kiro", "sessions"], [".kiro", "sessions", "cli"],
      ["AppData", "Roaming", "Kiro", "User", "globalStorage", "kiro.kiroagent", "workspace-sessions"],
      ["AppData", "Roaming", "Kiro", "sessions"],
      ["AppData", "Local", "Kiro"],
    ] as string[][]) {
      for (const d of wslUserDirs(ctx, suffix)) add(d);
    }
  }
  return [...new Set(out)];
}

export function kiroDbPaths(ctx: DiscoveryContext): string[] {
  const roots = kiroPaths(ctx).filter((p) => {
    const normalized = p.replace(/\\/g, "/");
    if (/workspace-sessions|globalStorage/i.test(normalized)) return false;
    // Avoid recursively walking the whole Kiro IDE Electron app-data tree;
    // SQLite session stores live under sessions/ or explicit ~/.kiro roots.
    if (/\/AppData\/(?:Roaming|Local)\/Kiro$/i.test(normalized)) return false;
    return true;
  });
  const files = collectFiles(roots, (p) => {
    const base = p.split(/[\\/]/).pop() ?? "";
    if (!/\.(db|sqlite3?)$/i.test(base)) return false;
    if (/^state\.vscdb$/i.test(base)) return false;
    if (isSensitiveFileName(base) || isSensitivePath(p)) return false;
    return true;
  });
  return [...new Set(files)];
}

export function kiroJsonRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const add = (p: string | undefined) => { if (p && !out.includes(p)) out.push(p); };
  for (const p of kiroPaths(ctx)) {
    if (/workspace-sessions/i.test(p.replace(/\\/g, "/"))) add(p);
    if (/[/\\]\.kiro[/\\]sessions(?:[/\\]cli)?$/i.test(p)) add(p);
  }
  for (const r of ideExtensionRoot(ctx, "kiro.kiroagent")) add(joinLoose(r.extensionRoot, "workspace-sessions"));
  for (const r of ideConfigRoots(ctx).filter((entry) => entry.host.id === "kiro")) {
    add(joinLoose(r.root, "User", "globalStorage", "kiro.kiroagent", "workspace-sessions"));
  }
  return [...new Set(out)];
}

const kiroJsonPart = makeGenericJsonlAdapter({
  agentId: "kiro" as AgentId,
  adapterKey: "kiro",
  capability: "session-aggregate",
  roots: kiroJsonRoots,
});

export const kiroAdapter: AgentAdapter = {
  id: "kiro",
  name: "Kiro",
  adapterKey: "kiro",
  capability: "session-aggregate",
  async detect(ctx) {
    const existingPaths = kiroPaths(ctx).filter((p) => isExistingDir(p) || isExistingFile(p));
    const dbs = kiroDbPaths(ctx);
    const jsonRoots = kiroJsonRoots(ctx).filter((p) => isExistingDir(p) || isExistingFile(p));
    const install = probeAgentInstallation(ctx, "kiro");
    const detectedPaths = [...new Set([
      ...existingPaths, ...dbs, ...jsonRoots,
      ...(install.executable ? [install.executable] : []),
      ...(install.desktopApp ? [install.desktopApp] : []),
    ])];
    if (!detectedPaths.length) {
      return { agentId: "kiro", installed: false, status: "not-installed", capability: "session-aggregate", detectedPaths: [] };
    }
    let usageCount = 0;
    for (const p of dbs) {
      try { usageCount += parseSqliteDb("kiro", p).usage.length; } catch { /* ignore */ }
      if (usageCount > 0) break;
    }
    if (usageCount === 0 && jsonRoots.length) {
      const det = await kiroJsonPart.detect(ctx);
      if (det.status === "active") usageCount += 1;
    }
    return {
      agentId: "kiro",
      installed: true,
      status: usageCount > 0 ? "active" : "detected-no-usage",
      capability: "session-aggregate",
      detectedPaths,
      ...(usageCount === 0 ? { reason: "Installed locally; no trustworthy Kiro local token ledger found (checked ~/.kiro, KIRO_HOME, KIRO_SESSIONS_DIR and legacy workspace-sessions)" } : {}),
    };
  },
  async discoverSources(ctx) {
    const envOverride = Boolean(ctx.env.KIRO_HOME || ctx.env.KIRO_SESSIONS_DIR);
    const paths = [...new Set([
      ...kiroDbPaths(ctx),
      ...kiroJsonRoots(ctx).filter((p) => isExistingDir(p) || isExistingFile(p)),
      ...kiroPaths(ctx).filter((p) => isExistingDir(p) || isExistingFile(p)),
    ])];
    return paths.map((p) => ({
      path: p, canonicalPath: canonicalPathKey(p),
      kind: /\.(db|sqlite3?)$/i.test(p) ? "sqlite" as const : /\.jsonl?$/i.test(p) ? "json" as const : "directory" as const,
      origin: pathOrigin(ctx, p, envOverride),
    }));
  },
  async scan(ctx) {
    const dbs = kiroDbPaths(ctx);
    const sessionsById = new Map<string, AgentSession>();
    const usageByKey = new Map<string, NormalizedUsage>();
    const warnings: string[] = [];
    for (const p of dbs) {
      try {
        const parsed = parseSqliteDb("kiro", p);
        for (const s of parsed.sessions) {
          const existing = sessionsById.get(s.id);
          if (!existing || s.messages.length > existing.messages.length || s.totalTokens.total > existing.totalTokens.total) sessionsById.set(s.id, s);
        }
        for (const u of parsed.usage) {
          const key = `${u.sessionId}|${u.messageId ?? ""}|${u.timestamp}|${u.totalTokens}`;
          if (!usageByKey.has(key)) usageByKey.set(key, u);
        }
      } catch (e) { warnings.push(`${p}: ${e instanceof Error ? e.message : String(e)}`); }
    }
    const j = await kiroJsonPart.scan(ctx);
    for (const s of j.sessions) {
      const existing = sessionsById.get(s.id);
      if (!existing || s.messages.length > existing.messages.length || s.totalTokens.total > existing.totalTokens.total) sessionsById.set(s.id, s);
    }
    for (const u of j.usageRecords) {
      const key = `${u.sessionId}|${u.messageId ?? ""}|${u.timestamp}|${u.totalTokens}`;
      if (!usageByKey.has(key)) usageByKey.set(key, u);
    }
    const jsonFiles = collectFiles(kiroJsonRoots(ctx).filter((p) => isExistingDir(p) || isExistingFile(p)), (p) => /\.(jsonl|json)$/i.test(p));
    return {
      usageRecords: [...usageByKey.values()],
      sessions: [...sessionsById.values()],
      cursors: { ...cursorsForFiles(dbs), ...j.cursors, ...cursorsForFiles(jsonFiles) },
      warnings: [...warnings, ...j.warnings],
    };
  },
};

export const traeAdapter: AgentAdapter = detectionOnlyAdapter("trae", {
  adapterKey: "trae",
  capability: "detection-only",
  paths: (ctx) => {
    const out: string[] = [...homePaths(ctx, [
      [".trae"], [".trae", "cli", "sessions"], [".trae", "cli", "archived_sessions"],
      [".config", "Trae"], [".config", "Trae", "User"],
    ])];
    if (ctx.platform === "win32") {
      out.push(
        platformJoin(ctx, appDataDir(ctx), "Trae", "User"),
        platformJoin(ctx, localAppDataDir(ctx), "Trae", "User"),
        platformJoin(ctx, localAppDataDir(ctx), "Programs", "Trae", "User"),
      );
    } else if (ctx.platform === "darwin") {
      out.push(platformJoin(ctx, macAppSupport(ctx), "Trae", "User"));
    } else {
      out.push(platformJoin(ctx, xdgConfigHome(ctx), "Trae", "User"));
    }
    for (const r of ideConfigRoots(ctx).filter((entry) => entry.host.id === "trae")) {
      out.push(r.root, joinLoose(r.root, "User"));
    }
    if (ctx.isWsl) {
      for (const suffix of [
        ["AppData", "Roaming", "Trae", "User"],
        [".trae", "cli", "sessions"],
        [".trae", "cli", "archived_sessions"],
      ] as string[][]) {
        for (const d of wslUserDirs(ctx, suffix)) out.push(d);
      }
    }
    for (const d of ctx.extraDirs ?? []) out.push(d);
    return [...new Set(out)];
  },
  reasonInstalled: "Installed locally; Trae usage is cloud-side (no local token ledger)",
});

export const tabbyAdapter: AgentAdapter = detectionOnlyAdapter("tabby", {
  adapterKey: "tabby",
  capability: "detection-only",
  paths: (ctx) => {
    const out: string[] = [];
    for (const key of ["TABBY_HOME", "TABBY_DATA_DIR"] as const) {
      const v = ctx.env[key]?.trim();
      if (v) out.push(expandHomePath(ctx, v));
    }
    pushAll(out, homePaths(ctx, [
      [".tabby"], [".tabby-client"], [".config", "tabby"], [".local", "share", "tabby"],
    ]));
    out.push(
      platformJoin(ctx, appDataDir(ctx), "Tabby"),
      platformJoin(ctx, localAppDataDir(ctx), "Tabby"),
      platformJoin(ctx, xdgConfigHome(ctx), "tabby"),
      platformJoin(ctx, xdgDataHome(ctx), "tabby"),
      platformJoin(ctx, macAppSupport(ctx), "Tabby"),
    );
    if (ctx.isWsl) {
      for (const d of wslUserDirs(ctx, [".tabby"])) out.push(d);
      for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "Tabby"])) out.push(d);
      for (const d of wslUserDirs(ctx, ["AppData", "Local", "Tabby"])) out.push(d);
    }
    for (const d of ctx.extraDirs ?? []) out.push(d);
    return [...new Set(out)];
  },
  reasonInstalled: "Installed locally; Tabby does not expose a trustworthy local token ledger",
});

export const sourcegraphCodyAdapter: AgentAdapter = detectionOnlyAdapter("sourcegraph-cody", {
  adapterKey: "cody",
  capability: "detection-only",
  paths: (ctx) => {
    const out: string[] = [];
    const env = ctx.env.CODY_DATA_DIR?.trim();
    if (env) out.push(expandHomePath(ctx, env));
    pushAll(out, ideExtPaths(ctx, ["sourcegraph.cody-ai"]));
    pushAll(out, ideExtensionInstallRoots(ctx, "sourcegraph.cody-ai"));
    pushAll(out, homePaths(ctx, [
      [".cody"], [".config", "cody"], [".local", "share", "cody"],
    ]));
    out.push(
      platformJoin(ctx, appDataDir(ctx), "cody"),
      platformJoin(ctx, localAppDataDir(ctx), "cody"),
      platformJoin(ctx, xdgConfigHome(ctx), "cody"),
      platformJoin(ctx, xdgDataHome(ctx), "cody"),
      platformJoin(ctx, macAppSupport(ctx), "Cody"),
      platformJoin(ctx, macAppSupport(ctx), "Sourcegraph Cody"),
    );
    if (ctx.isWsl) {
      for (const d of wslUserDirs(ctx, [".cody"])) out.push(d);
    }
    return [...new Set(out)];
  },
  reasonInstalled: "Installed locally; Cody usage is cloud-side (no local token ledger)",
});

export const warpOzAdapter: AgentAdapter = detectionOnlyAdapter("warp-oz", {
  adapterKey: "warp",
  capability: "detection-only",
  paths: (ctx) => {
    const out: string[] = [...homePaths(ctx, [
      [".warp"], [".local", "share", "warp"], [".config", "warp"],
    ])];
    if (ctx.platform === "darwin") {
      out.push(
        platformJoin(ctx, macAppSupport(ctx), "dev.warp.Warp-Stable"),
        platformJoin(ctx, ctx.homedir, "Library", "Caches", "dev.warp.Warp-Stable"),
      );
    } else if (ctx.platform === "win32") {
      out.push(
        platformJoin(ctx, localAppDataDir(ctx), "warp"),
        platformJoin(ctx, appDataDir(ctx), "warp"),
        platformJoin(ctx, localAppDataDir(ctx), "Programs", "Warp"),
      );
    } else {
      out.push(
        platformJoin(ctx, xdgConfigHome(ctx), "warp"),
        platformJoin(ctx, xdgDataHome(ctx), "warp"),
      );
    }
    if (ctx.isWsl) {
      for (const d of wslUserDirs(ctx, [".warp"])) out.push(d);
      for (const d of wslUserDirs(ctx, [".local", "share", "warp"])) out.push(d);
    }
    return [...new Set(out)];
  },
  reasonInstalled: "Installed locally; Warp/Oz does not expose a trustworthy local token ledger",
});

/** Plandex: no public local token ledger; detection-only with cross-OS roots. */
export const plandexAdapter: AgentAdapter = makeGenericJsonlAdapter({
  agentId: "plandex" as AgentId,
  adapterKey: "plandex",
  capability: "detection-only",
  roots: (ctx) => {
    const out: string[] = [];
    for (const key of ["PLANDEX_DATA_DIR", "PLANDEX_HOME"] as const) {
      const v = ctx.env[key]?.trim();
      if (v) out.push(expandHomePath(ctx, v));
    }
    out.push(...homePaths(ctx, [
      [".plandex"], ["plandex"], [".config", "plandex"], [".local", "share", "plandex"],
    ]));
    out.push(
      platformJoin(ctx, appDataDir(ctx), "plandex"),
      platformJoin(ctx, localAppDataDir(ctx), "plandex"),
      platformJoin(ctx, xdgConfigHome(ctx), "plandex"),
      platformJoin(ctx, xdgDataHome(ctx), "plandex"),
      platformJoin(ctx, macAppSupport(ctx), "plandex"),
    );
    if (ctx.isWsl) {
      for (const d of wslUserDirs(ctx, [".plandex"])) out.push(d);
      for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "plandex"])) out.push(d);
    }
    for (const d of ctx.extraDirs ?? []) out.push(d);
    return [...new Set(out)];
  },
});

export { hermesAdapter, openclawAdapter, codebuffAdapter, canonicalPathKey };

export const IDE_DETECTOR_ADAPTERS: AgentAdapter[] = [
  amazonQAdapter, kiroAdapter, traeAdapter, tabbyAdapter, sourcegraphCodyAdapter,
  warpOzAdapter, plandexAdapter, hermesAdapter, openclawAdapter, codebuffAdapter,
];
