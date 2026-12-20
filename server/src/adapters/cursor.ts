import { existsSync } from "node:fs";
import type { AgentId } from "@tokenlens/shared";
import {
  appDataDir,
  canonicalPathKey,
  isExistingFile,
  localAppDataDir,
  macAppSupport,
  platformJoin,
  userProfileDir,
  wslUserDirs,
  xdgConfigHome,
  xdgDataHome,
  type DiscoveryContext,
} from "../platform/paths.ts";
import { ideGlobalStorageRoots } from "../platform/ide-storage.ts";
import { probeAgentInstallation } from "../platform/binary.ts";
import { pathOrigin } from "./generic.ts";
import { openReadOnlySqlite, sqliteTables } from "./shared.ts";
import type { AgentAdapter } from "./types.ts";

export function cursorStateDbs(ctx: DiscoveryContext): string[] {
  return ideGlobalStorageRoots(ctx, "cursor").map((r) => platformJoin(ctx, r.root, "state.vscdb"));
}

export function cursorDataPaths(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const add = (p: string | undefined) => { if (p && !out.includes(p)) out.push(p); };
  const envRoot = ctx.env.CASS_CURSOR_PROJECTS_ROOT?.trim();
  if (envRoot) { add(envRoot); add(platformJoin(ctx, envRoot, "projects")); }
  add(platformJoin(ctx, ctx.homedir, ".cursor"));
  add(platformJoin(ctx, ctx.homedir, ".cursor-server"));
  add(platformJoin(ctx, xdgConfigHome(ctx), "Cursor"));
  add(platformJoin(ctx, xdgDataHome(ctx), "Cursor"));
  add(platformJoin(ctx, appDataDir(ctx), "Cursor"));
  add(platformJoin(ctx, localAppDataDir(ctx), "Cursor"));
  add(platformJoin(ctx, userProfileDir(ctx), ".cursor"));
  add(platformJoin(ctx, macAppSupport(ctx), "Cursor"));
  if (ctx.isWsl) {
    for (const d of wslUserDirs(ctx, [".cursor"])) add(d);
    for (const d of wslUserDirs(ctx, ["AppData", "Roaming", "Cursor"])) add(d);
    for (const d of wslUserDirs(ctx, ["AppData", "Local", "Cursor"])) add(d);
  }
  for (const d of ctx.extraDirs ?? []) add(d);
  return out;
}

/** Cursor tracks billing server-side; local state.vscdb has no trustworthy per-request token ledger in public tables. Never read auth/cookie keys. */
export const cursorAdapter: AgentAdapter = {
  id: "cursor", name: "Cursor", adapterKey: "cursor", capability: "detection-only",
  async detect(ctx) {
    const dbs = cursorStateDbs(ctx).filter((p) => isExistingFile(p));
    const ideRoots = ideGlobalStorageRoots(ctx, "cursor").map((r) => r.root).filter((p) => existsSync(p));
    const extraPaths = cursorDataPaths(ctx).filter((p) => existsSync(p));
    const install = probeAgentInstallation(ctx, "cursor");
    const found = [...new Set([
      ...dbs, ...ideRoots, ...extraPaths,
      ...(install.executable ? [install.executable] : []),
      ...(install.desktopApp ? [install.desktopApp] : []),
    ])];
    if (!found.length) return { agentId: "cursor", installed: false, status: "not-installed", capability: "detection-only", detectedPaths: [] };
    // Verify (read-only, table names only) whether any non-auth table exposes token columns; do not read auth tables.
    let hasTokenTable = false;
    for (const dbPath of dbs) {
      let db: ReturnType<typeof openReadOnlySqlite> | null = null;
      try {
        db = openReadOnlySqlite(dbPath);
        const tables = sqliteTables(db);
        hasTokenTable = tables.some((t) => /composer|aichat|bubble/i.test(t)) && tables.some((t) => /token/i.test(t));
      } catch { /* corrupt/locked: still detected */ } finally { try { db?.close(); } catch { /* ignore */ } }
    }
    void hasTokenTable;
    return { agentId: "cursor", installed: true, status: "detected-no-usage", capability: "detection-only", detectedPaths: found, reason: "Installed locally; Cursor tracks billing server-side (no trustworthy local per-request token ledger)" };
  },
  async discoverSources(ctx) {
    const sources = [];
    for (const p of cursorStateDbs(ctx).filter((p) => isExistingFile(p))) {
      sources.push({ path: p, canonicalPath: canonicalPathKey(p), kind: "sqlite" as const, origin: "ide-storage" as never, ideHost: "Cursor" });
    }
    for (const p of cursorDataPaths(ctx).filter((p) => existsSync(p))) {
      if (!sources.some((s) => s.path === p)) {
        sources.push({ path: p, canonicalPath: canonicalPathKey(p), kind: "directory" as const, origin: pathOrigin(ctx, p, Boolean(ctx.env.CASS_CURSOR_PROJECTS_ROOT)) });
      }
    }
    return sources;
  },
  async scan(ctx) {
    const installed = cursorStateDbs(ctx).some((p) => isExistingFile(p)) || cursorDataPaths(ctx).some((p) => existsSync(p));
    return {
      usageRecords: [], sessions: [], cursors: {},
      warnings: installed ? ["cursor: local token ledger unavailable (server-side billing)"] : [],
    };
  },
};
export function createCursorAdapter(): AgentAdapter { return cursorAdapter; }
