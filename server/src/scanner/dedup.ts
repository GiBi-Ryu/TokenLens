import { createHash } from "node:crypto";
import type { AgentId, AgentSession, NormalizedUsage } from "@tokenlens/shared";
import { canonicalPathKey, canonicalizePath } from "../platform/paths.ts";

export { canonicalPathKey, canonicalizePath };

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

/** Deterministic record id: sha256(agent|session|(request||message||sequence)). Never timestamp-only. */
export function stableRecordId(parts: {
  agentId: string;
  sessionId: string;
  requestId?: string | undefined;
  messageId?: string | undefined;
  sequenceKey?: string | undefined;
}): string {
  const key = parts.requestId || parts.messageId || parts.sequenceKey || "0";
  return sha256Hex(`${parts.agentId}|${parts.sessionId}|${key}`);
}

export function stableHash(input: string): string { return sha256Hex(input); }

export function pathsEquivalent(a: string, b: string): boolean {
  return canonicalPathKey(a) === canonicalPathKey(b);
}

/** Deduplicate usage records by deterministic id; later (correction) record wins. */
export function deduplicateUsage(records: NormalizedUsage[]): NormalizedUsage[] {
  const byId = new Map<string, NormalizedUsage>();
  for (const r of records) {
    // Re-derive id when source supplied one inconsistently? Keep supplied id as identity.
    byId.set(r.id, r);
  }
  return [...byId.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id));
}

export function dedupeUsage(records: NormalizedUsage[]): NormalizedUsage[] {
  return deduplicateUsage(records);
}

/** Deduplicate sessions by agent+id, keeping the one with more messages/tokens (snapshot replacement). */
export function deduplicateSessions(sessions: AgentSession[]): AgentSession[] {
  const byKey = new Map<string, AgentSession>();
  for (const s of sessions) {
    const key = `${s.agent}:${s.id}`;
    const existing = byKey.get(key);
    if (!existing) { byKey.set(key, s); continue; }
    const score = (x: AgentSession) => x.messages.length * 1_000_000 + x.totalTokens.total;
    if (score(s) > score(existing)) byKey.set(key, s);
  }
  return [...byKey.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function dedupeSessions(sessions: AgentSession[]): AgentSession[] {
  return deduplicateSessions(sessions);
}

export function makeUsageId(agentId: AgentId | string, sessionId: string, key: string): string {
  return stableRecordId({ agentId, sessionId, sequenceKey: key });
}
