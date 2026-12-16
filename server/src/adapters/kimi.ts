import type { AgentId } from "@tokenlens/shared";
import { platformJoin, type DiscoveryContext } from "../platform/paths.ts";
import { makeGenericJsonlAdapter, wslSuffixDirs } from "./generic.ts";
import { asRecord, str } from "./shared.ts";
import type { AgentAdapter } from "./types.ts";

export function kimiRoots(ctx: DiscoveryContext): string[] {
  const out: string[] = [];
  const push = (p: string) => { if (!out.includes(p)) out.push(p); };
  const ov = ctx.env.KIMI_DATA_DIR?.trim(); if (ov) push(ov);
  push(platformJoin(ctx, ctx.homedir, ".kimi", "sessions"));
  push(platformJoin(ctx, ctx.homedir, ".kimi"));
  if (ctx.isWsl) for (const d of wslSuffixDirs(ctx, [".kimi", "sessions"])) push(d);
  for (const d of ctx.extraDirs ?? []) push(d);
  return out;
}

function rowsIndicateCode(rows: unknown[]): boolean {
  for (const raw of rows) {
    const r = asRecord(raw); if (!r) continue;
    const origin = (str(r.origin) || str(r.source) || str(r.client) || str(r.surface)).toLowerCase();
    if (origin.includes("code") && !origin.includes("cli")) return true;
    if (str(r.type).toLowerCase().includes("kimi-code")) return true;
  }
  return false;
}
function rowsIndicateCli(rows: unknown[]): boolean {
  for (const raw of rows) {
    const r = asRecord(raw); if (!r) continue;
    const origin = (str(r.origin) || str(r.source) || str(r.client) || str(r.surface)).toLowerCase();
    if (origin.includes("cli")) return true;
    if (str(r.type).toLowerCase().includes("kimi-cli")) return true;
  }
  return false;
}

export const kimiCliAdapter: AgentAdapter = makeGenericJsonlAdapter({
  agentId: "kimi-cli" as AgentId, adapterKey: "kimi-sessions", capability: "full-replay-and-tokens", roots: kimiRoots,
  fileFilter: (_f, rows) => !rowsIndicateCode(rows),
});
/** Kimi Code claims only files explicitly marked as Code surface; unmarked files stay with CLI (no double-count). */
export const kimiCodeAdapter: AgentAdapter = makeGenericJsonlAdapter({
  agentId: "kimi-code" as AgentId, adapterKey: "kimi-sessions", capability: "full-replay-and-tokens", roots: kimiRoots,
  fileFilter: (_f, rows) => rowsIndicateCode(rows),
});
export const kimiAdapter = kimiCliAdapter;
export function createKimiAdapter(id: "kimi-cli" | "kimi-code" = "kimi-cli"): AgentAdapter { return id === "kimi-code" ? kimiCodeAdapter : kimiCliAdapter; }
export { rowsIndicateCli };
