import { existsSync } from "node:fs";
import type { AgentId } from "@tokenlens/shared";
import { platformJoin, canonicalPathKey, isExistingFile, type DiscoveryContext } from "../platform/paths.ts";
import { ideGlobalStorageRoots } from "../platform/ide-storage.ts";
import { openReadOnlySqlite, sqliteTables } from "./shared.ts";
import type { AgentAdapter } from "./types.ts";

export function cursorStateDbs(ctx: DiscoveryContext): string[] {
  return ideGlobalStorageRoots(ctx, "cursor").map((r) => platformJoin(ctx, r.root, "state.vscdb"));
}

/** Cursor tracks billing server-side; local state.vscdb has no trustworthy per-request token ledger in public tables. Never read auth/cookie keys. */
export const cursorAdapter: AgentAdapter = {
  id: "cursor", name: "Cursor", adapterKey: "cursor", capability: "detection-only",
  async detect(ctx) {
    const dbs = cursorStateDbs(ctx).filter((p) => isExistingFile(p));
    const ideRoots = ideGlobalStorageRoots(ctx, "cursor").map((r) => r.root).filter((p) => existsSync(p));
    const found = [...dbs, ...ideRoots.filter((p) => !dbs.includes(p))];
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
    return cursorStateDbs(ctx).filter((p) => isExistingFile(p)).map((p) => ({ path: p, canonicalPath: canonicalPathKey(p), kind: "sqlite" as const, origin: "ide-storage" as never, ideHost: "Cursor" }));
  },
  async scan() { return { usageRecords: [], sessions: [], cursors: {}, warnings: ["cursor: local token ledger unavailable (server-side billing)"] }; },
};
export function createCursorAdapter(): AgentAdapter { return cursorAdapter; }
