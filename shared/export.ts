import type { AgentSession } from "./types.ts";

/** Clean, local export helpers shared by the server route and web fallback. */

export type ExportFormat = "csv" | "json";

export const SESSION_CSV_COLUMNS = [
  "session_id",
  "agent",
  "title",
  "project_path",
  "primary_model",
  "provider",
  "started_at",
  "updated_at",
  "input_tokens",
  "output_tokens",
  "reasoning_tokens",
  "cache_read_tokens",
  "cache_write_tokens",
  "total_tokens",
  "estimated_cost_usd",
  "message_count",
] as const;

/** RFC-4180 field escaping: quote fields with commas, quotes, or line breaks. */
export function escapeCsvField(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function sessionsToCsv(sessions: AgentSession[]): string {
  const lines = [SESSION_CSV_COLUMNS.join(",")];
  for (const session of sessions) {
    const total = session.totalTokens;
    lines.push(
      [
        session.id,
        session.agent,
        session.title,
        session.projectPath,
        session.primaryModel,
        session.provider ?? "",
        session.startedAt,
        session.updatedAt,
        total.input,
        total.output,
        total.reasoning,
        total.cacheRead,
        total.cacheWrite,
        total.total,
        session.estimatedCostUsd,
        session.messages.length,
      ]
        .map(escapeCsvField)
        .join(","),
    );
  }
  return `${lines.join("\r\n")}\r\n`;
}

export interface UsageExportPayload {
  application: "TokenLens";
  formatVersion: 1;
  version: string;
  exportedAt: string;
  sessionCount: number;
  totalTokens: number;
  estimatedCostUsd: number;
  sessions: AgentSession[];
}

export function buildUsageExport(
  sessions: AgentSession[],
  options: { version?: string | undefined; exportedAt?: string | undefined } = {},
): UsageExportPayload {
  return {
    application: "TokenLens",
    formatVersion: 1,
    version: options.version ?? "0.1.0",
    exportedAt: options.exportedAt ?? new Date().toISOString(),
    sessionCount: sessions.length,
    totalTokens: sessions.reduce((sum, session) => sum + session.totalTokens.total, 0),
    estimatedCostUsd: sessions.reduce((sum, session) => sum + session.estimatedCostUsd, 0),
    sessions,
  };
}

export function sessionsToJson(
  sessions: AgentSession[],
  options: { version?: string | undefined; exportedAt?: string | undefined } = {},
): string {
  return `${JSON.stringify(buildUsageExport(sessions, options), null, 2)}\n`;
}

export function exportFilename(format: ExportFormat, date: Date = new Date()): string {
  const day = Number.isNaN(date.getTime())
    ? new Date().toISOString().slice(0, 10)
    : date.toISOString().slice(0, 10);
  return `tokenlens-usage-${day}.${format}`;
}
