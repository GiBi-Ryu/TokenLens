import type { AgentSession } from "@tokenlens/shared";
import {
  exportFilename,
  sessionsToCsv,
  sessionsToJson,
  type ExportFormat,
} from "@tokenlens/shared/export";

export {
  SESSION_CSV_COLUMNS,
  buildUsageExport,
  escapeCsvField,
  exportFilename,
  sessionsToCsv,
  sessionsToJson,
} from "@tokenlens/shared/export";
export type { ExportFormat, UsageExportPayload } from "@tokenlens/shared/export";

export function parseContentDispositionFilename(header: string | null): string | null {
  if (!header) return null;
  const match = /filename="?([^";]+)"?/i.exec(header);
  return match?.[1]?.trim() || null;
}

export function downloadTextFile(filename: string, content: string, mimeType: string): void {
  if (
    typeof document === "undefined" ||
    typeof Blob === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return;
  }
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => {
    try {
      URL.revokeObjectURL(url);
    } catch {
      /* ignore */
    }
  }, 1000);
}

export function downloadSessionsExport(
  format: ExportFormat,
  sessions: AgentSession[],
  options: { version?: string | undefined; date?: Date | undefined } = {},
): string {
  const filename = exportFilename(format, options.date);
  const content = format === "csv"
    ? sessionsToCsv(sessions)
    : sessionsToJson(sessions, { version: options.version });
  downloadTextFile(
    filename,
    content,
    format === "csv" ? "text/csv;charset=utf-8" : "application/json;charset=utf-8",
  );
  return filename;
}
