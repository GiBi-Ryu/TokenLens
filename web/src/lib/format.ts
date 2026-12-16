import type { AgentSession } from "@tokenlens/shared";
import { AGENT_LABELS } from "./data";

/** 4,821,940 */
export function formatNumber(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

function trimOneDecimal(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

/** 178.6k · 4.8M · 950 */
export function formatCompact(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${trimOneDecimal(Math.round((value / 1_000_000) * 10) / 10)}M`;
  if (abs >= 1_000) return `${trimOneDecimal(Math.round((value / 1_000) * 10) / 10)}k`;
  return String(Math.round(value));
}

export function formatUsd(value: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

/** fraction 0..1 -> "80.0%" */
export function formatPercent(fraction: number, digits = 1): string {
  if (!Number.isFinite(fraction)) return "0%";
  return `${(fraction * 100).toFixed(digits)}%`;
}

/** "2h ago" relative to an anchor (defaults to now; demo passes the dataset anchor). */
export function formatRelativeTime(iso: string, anchorIso?: string): string {
  const then = new Date(iso).getTime();
  const anchor = anchorIso ? new Date(anchorIso).getTime() : Date.now();
  const diffMs = anchor - then;
  if (!Number.isFinite(diffMs) || diffMs < 60_000) return "just now";
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `${weeks}w ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** Accepts "2026-12-15" or a full ISO timestamp; timezone-safe (UTC date parts). */
export function formatDateLabel(value: string): string {
  const [datePart] = value.split("T");
  const parts = (datePart ?? value).split("-");
  const month = MONTHS[Number(parts[1]) - 1] ?? "";
  const day = Number(parts[2] ?? "");
  return month && Number.isFinite(day) ? `${month} ${day}` : value;
}

export function formatDateFull(value: string): string {
  const [datePart] = value.split("T");
  const parts = (datePart ?? value).split("-");
  const month = MONTHS[Number(parts[1]) - 1] ?? "";
  const day = Number(parts[2] ?? "");
  const year = parts[0] ?? "";
  return month && Number.isFinite(day) ? `${month} ${day}, ${year}` : value;
}

/** 14:22:08 (UTC, matching the recorded transcript timestamps) */
export function formatClockTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

export function pluralize(count: number, singular: string, plural?: string): string {
  return count === 1 ? singular : (plural ?? `${singular}s`);
}

export function projectLabel(projectPath: string): string {
  const parts = projectPath.replace(/\/+$/, "").split("/").filter(Boolean);
  return parts[parts.length - 1] ?? projectPath;
}

function toolLabel(name: string): string {
  return name.toUpperCase();
}

/** Clean Markdown export of a full session (used by "Copy Markdown"). */
export function sessionToMarkdown(session: AgentSession): string {
  const t = session.totalTokens;
  const lines: string[] = [
    `# ${session.title}`,
    "",
    `- **Agent:** ${AGENT_LABELS[session.agent] ?? session.agent} (${session.agent})`,
    `- **Project:** \`${session.projectPath}\``,
    `- **Model:** \`${session.primaryModel}\``,
    `- **Started:** ${session.startedAt}`,
    `- **Updated:** ${session.updatedAt}`,
    `- **Tokens:** ${formatNumber(t.total)} (input ${formatNumber(t.input)}, cache read ${formatNumber(t.cacheRead)}, cache write ${formatNumber(t.cacheWrite)}, output ${formatNumber(t.output)}, reasoning ${formatNumber(t.reasoning)})`,
    `- **Estimated cost:** ${formatUsd(session.estimatedCostUsd)}`,
    "",
    "## Files touched",
    "",
    "| File | Reads | Edits |",
    "| --- | ---: | ---: |",
  ];
  for (const f of session.filesTouched) {
    lines.push(`| \`${f.path}\` | ${f.reads} | ${f.edits} |`);
  }
  lines.push("", "## Conversation", "");

  let turn = 0;
  for (const message of session.messages) {
    if (message.role === "assistant") turn += 1;
    const turnLabel = message.role === "assistant" ? turn : turn + 1;
    const heading = message.role === "user" ? "User" : `Assistant${message.model ? ` (${message.model})` : ""}`;
    lines.push(`### Turn ${turnLabel} — ${heading} · ${formatClockTime(message.timestamp)}`, "");
    lines.push(message.text, "");
    if (message.reasoning) {
      lines.push("#### Reasoning", "", `> ${message.reasoning.replace(/\n/g, "\n> ")}`, "");
    }
    if (message.toolCalls.length > 0) {
      lines.push("#### Tool calls", "");
      for (const call of message.toolCalls) {
        const target = call.filePath ? ` \`${call.filePath}\`` : "";
        lines.push(`- **${toolLabel(call.name)}**${target} — ${call.status}`);
        if (call.inputPreview) lines.push(`  - Input: \`${call.inputPreview.replace(/`/g, "'")}\``);
        if (call.outputPreview) lines.push(`  - Output: ${call.outputPreview}`);
      }
      lines.push("");
    }
    if (message.tokens) {
      const mt = message.tokens;
      lines.push(
        `_Tokens: input ${formatNumber(mt.input)} · cache read ${formatNumber(mt.cacheRead)} · cache write ${formatNumber(mt.cacheWrite)} · output ${formatNumber(mt.output)} · reasoning ${formatNumber(mt.reasoning)} · total ${formatNumber(mt.total)}${message.estimatedCostUsd !== undefined ? ` · ${formatUsd(message.estimatedCostUsd)}` : ""}_`,
        "",
      );
    }
  }
  return lines.join("\n").trimEnd() + "\n";
}
