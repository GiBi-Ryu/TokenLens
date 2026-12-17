import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowUpFromLine,
  Bot,
  Brain,
  Check,
  ChevronDown,
  CircleDollarSign,
  Clock,
  Coins,
  Copy,
  FileText,
  Flame,
  Folder,
  MessageSquare,
  Sparkles,
  Terminal,
  Wrench,
} from "lucide-react";
import type { AgentSession, SessionMessage, ToolCall } from "@tokenlens/shared";
import {
  AGENT_SHORT_LABELS,
  getContextPoints,
  getPeakInfo,
  getSpikeInfo,
  isHotFile,
  isSpikeMessage,
  turnCount,
  turnNumberForMessage,
  type ContextPoint,
} from "../lib/data";
import {
  formatClockTime,
  formatCompact,
  formatNumber,
  formatPercent,
  formatUsd,
  pluralize,
  projectLabel,
  sessionToMarkdown,
} from "../lib/format";
import { AgentPill } from "./ui";

interface SessionDetailProps {
  session: AgentSession | undefined;
  anchorIso: string;
  highlightMessageId: string | null;
  highlightToolId: string | null;
  onBack?: (() => void) | undefined;
}

function formatRelativeLong(iso: string, anchorIso: string): string {
  const then = new Date(iso).getTime();
  const anchor = new Date(anchorIso).getTime();
  const diff = anchor - then;
  if (!Number.isFinite(diff) || diff < 60_000) return "just now";
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 60) return `${minutes} ${pluralize(minutes, "minute")} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${pluralize(hours, "hour")} ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days} ${pluralize(days, "day")} ago`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `${weeks} ${pluralize(weeks, "week")} ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} ${pluralize(months, "month")} ago`;
  const years = Math.floor(days / 365);
  return `${years} ${pluralize(years, "year")} ago`;
}

function formatSessionDuration(session: AgentSession): string {
  const start = new Date(session.startedAt).getTime();
  const end = new Date(session.updatedAt).getTime();
  let ms = end - start;
  if (!Number.isFinite(ms) || ms <= 0) {
    const times = session.messages
      .map((message) => new Date(message.timestamp).getTime())
      .filter((time) => Number.isFinite(time));
    if (times.length > 1) ms = Math.max(...times) - Math.min(...times);
  }
  if (!Number.isFinite(ms) || ms <= 0) return "0s";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    const remainder = seconds % 60;
    return remainder > 0 ? `${minutes}m ${remainder}s` : `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const remainder = minutes % 60;
    return remainder > 0 ? `${hours}h ${remainder}m` : `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  const remainderHours = hours % 24;
  return remainderHours > 0 ? `${days}d ${remainderHours}h` : `${days}d`;
}

function toolBadgeLabel(name: string): string {
  return name.toUpperCase();
}

function toolDisplayLabel(call: ToolCall): string {
  if (call.filePath) return call.filePath;
  const input = call.inputPreview.trim();
  if (input) return input.length > 72 ? `${input.slice(0, 72)}…` : input;
  return call.name;
}

function toolGroups(session: AgentSession): Array<{ name: string; calls: number; failed: number }> {
  const map = new Map<string, { name: string; calls: number; failed: number }>();
  for (const message of session.messages) {
    for (const call of message.toolCalls) {
      const row = map.get(call.name) ?? { name: call.name, calls: 0, failed: 0 };
      row.calls += 1;
      if (call.status === "error") row.failed += 1;
      map.set(call.name, row);
    }
  }
  return [...map.values()].sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name));
}

function ToolCallCard({ call, forceOpen }: { call: ToolCall; forceOpen: boolean }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (forceOpen) setOpen(true);
  }, [forceOpen]);
  const isError = call.status === "error";
  const label = toolDisplayLabel(call);
  return (
    <div className="rounded border border-line bg-well">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors duration-150 hover:bg-hover"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full"
            style={{ backgroundColor: isError ? "var(--tl-err)" : "var(--tl-accent)" }}
            title={isError ? "Failed" : "OK"}
          />
          <span
            className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px] leading-3 ${
              isError
                ? "border-err/40 bg-err/10 text-err"
                : "border-line bg-card text-secondary-text"
            }`}
          >
            {toolBadgeLabel(call.name)}
          </span>
          <span className="truncate font-mono text-[12px] leading-4 text-primary-text" title={label}>
            {label}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          {isError ? (
            <span className="rounded border border-err/40 bg-err/10 px-1.5 py-0.5 font-mono text-[11px] leading-3 text-err tabular-nums">
              error
            </span>
          ) : (
            <span className="hidden font-mono text-[11px] leading-3 text-muted-text sm:inline">ok</span>
          )}
          <ChevronDown
            size={15}
            strokeWidth={1.5}
            className={`text-muted-text transition-transform duration-150 ${open ? "rotate-180" : ""}`}
          />
        </span>
      </button>
      {open && (
        <div className="space-y-2.5 border-t border-line bg-canvas px-3 py-2.5">
          {call.inputPreview && (
            <div>
              <div className="mb-1 text-[10px] font-medium uppercase tracking-[0.06em] text-muted-text">Input</div>
              <pre className="scroll-thin overflow-x-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-5 text-secondary-text">
                {call.inputPreview}
              </pre>
            </div>
          )}
          <div>
            <div className="mb-1 text-[10px] font-medium uppercase tracking-[0.06em] text-muted-text">Output</div>
            {call.outputPreview ? (
              <pre
                className={`scroll-thin overflow-x-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-5 ${
                  isError ? "text-err" : "text-secondary-text"
                }`}
              >
                {call.outputPreview}
              </pre>
            ) : (
              <p className="font-mono text-[11px] leading-5 text-muted-text">No output recorded.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function ReasoningAccordion({ message }: { message: SessionMessage }) {
  const [open, setOpen] = useState(false);
  if (!message.reasoning) return null;
  const reasoningTokens = message.tokens?.reasoning ?? 0;
  return (
    <div className="rounded border border-line bg-well">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center justify-between px-3 py-2 text-left transition-colors duration-150 hover:bg-hover"
      >
        <span className="flex items-center gap-2 font-mono text-[11px] leading-4 text-secondary-text tabular-nums">
          <Brain size={14} strokeWidth={1.5} className="text-warn" />
          <span>
            Thinking{reasoningTokens > 0 ? ` · ${formatNumber(reasoningTokens)} reasoning tokens` : ""}
          </span>
        </span>
        <ChevronDown
          size={15}
          strokeWidth={1.5}
          className={`text-muted-text transition-transform duration-150 ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open && (
        <p className="whitespace-pre-wrap border-t border-line px-3 pb-2.5 pt-2 font-mono text-[11px] leading-5 text-muted-text">
          {message.reasoning}
        </p>
      )}
    </div>
  );
}

function ContextTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: Array<{ payload?: ContextPoint }>;
}) {
  if (!active || !payload || payload.length === 0) return null;
  const point = payload[0]?.payload;
  if (!point) return null;
  return (
    <div className="rounded-lg border border-line-strong bg-card px-3 py-2.5 shadow-[var(--tl-shadow-popover)]">
      <div className="font-mono text-[11px] leading-4 text-muted-text tabular-nums">
        Turn {point.turn} · {formatClockTime(point.timestamp)}
      </div>
      <div className="font-mono text-[13px] leading-5 text-primary-text tabular-nums">
        {formatNumber(point.contextSize)} tokens
      </div>
      {point.delta !== null && (
        <div
          className={`font-mono text-[11px] leading-4 tabular-nums ${point.delta >= 50_000 ? "text-warn" : "text-muted-text"}`}
        >
          {point.delta >= 0 ? "+" : ""}
          {formatNumber(point.delta)} vs previous turn
        </div>
      )}
      {point.isSpike && <div className="mt-0.5 font-mono text-[11px] leading-4 text-warn">Context spike</div>}
      <div className="mt-1 text-[11px] leading-4 text-muted-text">Click to jump to this turn</div>
    </div>
  );
}

function ContextChart({
  session,
  onSelectTurn,
}: {
  session: AgentSession;
  onSelectTurn: (messageId: string) => void;
}) {
  const points = useMemo(() => getContextPoints(session), [session]);
  const peak = useMemo(() => getPeakInfo(session), [session]);
  const spike = useMemo(() => getSpikeInfo(session), [session]);
  if (points.length === 0) return null;
  return (
    <section className="rounded-lg border border-line bg-card p-[var(--tl-card-pad)]" aria-label="Context window fill">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[13px] font-medium leading-5 text-primary-text">Context Window Fill</span>
        {peak && (
          <span className="inline-flex items-center gap-1.5 rounded border border-warn/40 bg-warn/10 px-2 py-0.5 font-mono text-[11px] leading-4 text-warn tabular-nums">
            <span className="h-1.5 w-1.5 rounded-full bg-warn" aria-hidden="true" />
            Peak: {formatNumber(peak.contextSize)} tokens at Turn {peak.turn}
            {spike && ` (+${formatCompact(spike.delta)} jump)`}
          </span>
        )}
      </div>
      <div className="mt-2 h-[150px] w-full cursor-pointer">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart
            data={points}
            margin={{ top: 6, right: 10, bottom: 0, left: 0 }}
            onClick={(state) => {
              const s = state as {
                activePayload?: Array<{ payload?: ContextPoint }>;
                activeLabel?: string | number;
                activeTooltipIndex?: number;
              } | null;
              const fromPayload = s?.activePayload?.[0]?.payload;
              const fromIndex =
                s && typeof s.activeTooltipIndex === "number"
                  ? points[s.activeTooltipIndex]
                  : undefined;
              const fromLabel =
                s?.activeLabel !== undefined
                  ? points.find((point) => point.label === String(s.activeLabel))
                  : undefined;
              const point = fromPayload ?? fromIndex ?? fromLabel;
              if (point) onSelectTurn(point.messageId);
            }}
          >
            <defs>
              <linearGradient id="contextFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--tl-accent)" stopOpacity={0.28} />
                <stop offset="100%" stopColor="var(--tl-accent)" stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} stroke="var(--tl-grid)" strokeDasharray="2 2" />
            <XAxis
              dataKey="label"
              axisLine={{ stroke: "var(--tl-grid)" }}
              tickLine={false}
              tick={{ fill: "var(--tl-axis)", fontSize: 11, fontFamily: "JetBrains Mono, monospace" }}
              interval="preserveStartEnd"
            />
            <YAxis
              width={44}
              axisLine={false}
              tickLine={false}
              tick={{ fill: "var(--tl-axis)", fontSize: 11, fontFamily: "JetBrains Mono, monospace" }}
              tickFormatter={(value) => formatCompact(Number(value))}
            />
            <Tooltip content={<ContextTooltip />} cursor={{ stroke: "var(--tl-border-strong)", strokeDasharray: "3 3" }} />
            <Area
              type="stepAfter"
              dataKey="contextSize"
              stroke="var(--tl-accent)"
              strokeWidth={2}
              fill="url(#contextFill)"
              dot={false}
              activeDot={{ r: 4, fill: "var(--tl-accent)", stroke: "var(--tl-surface)", strokeWidth: 1.5 }}
              isAnimationActive={false}
            />
            {peak && (
              <ReferenceLine
                x={peak.label}
                stroke="var(--tl-warn)"
                strokeWidth={1}
                strokeDasharray="3 3"
              />
            )}
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}

function TranscriptTimeline({
  session,
  flashMessageId,
  highlightToolId,
}: {
  session: AgentSession;
  flashMessageId: string | null;
  highlightToolId: string | null;
}) {
  const spike = getSpikeInfo(session);
  return (
    <div className="space-y-4" aria-label="Conversation timeline">
      {session.messages.map((message) => {
        const turn = turnNumberForMessage(session, message.id) ?? 0;
        const isSpike = message.role === "assistant" && isSpikeMessage(session, message.id);
        const isFlash = flashMessageId === message.id;
        const baseId = `turn-${message.id}`;
        if (message.role === "user") {
          return (
            <article
              key={message.id}
              id={baseId}
              className={`scroll-mt-20 rounded-lg border border-line border-l-2 border-l-ok bg-card p-4 ${isFlash ? "turn-flash" : ""}`}
              style={{ scrollMarginTop: 76 }}
            >
              <div className="flex items-center justify-between">
                <span className="font-mono text-[11px] uppercase tracking-[0.06em] text-muted-text tabular-nums">
                  User · {formatClockTime(message.timestamp)}
                </span>
                <span className="font-mono text-[11px] text-muted-text tabular-nums">Turn {turn}</span>
              </div>
              <p className="mt-2 whitespace-pre-wrap text-[13px] leading-5 text-primary-text">{message.text}</p>
            </article>
          );
        }
        const tokens = message.tokens;
        return (
          <article
            key={message.id}
            id={baseId}
            className={`space-y-3 rounded-lg border bg-card p-4 ${isSpike ? "border-warn/40" : "border-line"} ${isFlash ? "turn-flash" : ""}`}
            style={{ scrollMarginTop: 76 }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2.5">
              <span className="flex min-w-0 items-center gap-2">
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: isSpike ? "var(--tl-warn)" : "var(--tl-accent)" }}
                />
                <span className="truncate font-mono text-[11px] uppercase tracking-[0.06em] text-secondary-text tabular-nums">
                  Assistant · {message.model ?? session.primaryModel} · {formatClockTime(message.timestamp)}
                </span>
                {isSpike && spike && (
                  <span className="shrink-0 rounded border border-warn/40 bg-warn/10 px-1.5 py-0.5 font-mono text-[10px] leading-3 text-warn tabular-nums">
                    Spike +{formatCompact(spike.delta)}
                  </span>
                )}
              </span>
              {tokens && (
                <span className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] leading-4 tabular-nums">
                  <span className="rounded border border-line bg-well px-1.5 py-0.5 text-secondary-text">
                    In {formatCompact(tokens.input)}
                  </span>
                  <span className="rounded border border-line bg-well px-1.5 py-0.5 text-ok">
                    Cache {formatCompact(tokens.cacheRead + tokens.cacheWrite)}
                  </span>
                  <span className="rounded border border-line bg-well px-1.5 py-0.5 text-secondary-text">
                    Out {formatCompact(tokens.output)}
                  </span>
                  {tokens.reasoning > 0 && (
                    <span className="rounded border border-line bg-well px-1.5 py-0.5 text-muted-text">
                      Reason {formatCompact(tokens.reasoning)}
                    </span>
                  )}
                  {message.estimatedCostUsd !== undefined && (
                    <span className="rounded border border-warn/30 bg-warn/10 px-1.5 py-0.5 text-warn">
                      {formatUsd(message.estimatedCostUsd)}
                    </span>
                  )}
                </span>
              )}
            </div>

            <ReasoningAccordion message={message} />

            {message.toolCalls.length > 0 && (
              <div className="space-y-2">
                {message.toolCalls.map((call) => (
                  <ToolCallCard
                    key={call.id}
                    call={call}
                    forceOpen={highlightToolId === call.id}
                  />
                ))}
              </div>
            )}

            <p className="whitespace-pre-wrap pt-1 text-[13px] leading-5 text-secondary-text">{message.text}</p>
          </article>
        );
      })}
      {session.messages.length === 0 && (
        <p className="py-6 text-center text-[13px] text-muted-text">No messages recorded for this session.</p>
      )}
    </div>
  );
}

function DetailKpi({ label, value, icon }: { label: string; value: string; icon: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-lg border border-line bg-well p-[var(--tl-card-pad)]">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-line bg-card">
        {icon}
      </span>
      <span className="min-w-0">
        <span className="block text-[11px] font-medium uppercase tracking-[0.06em] text-muted-text">{label}</span>
        <span
          className="mt-0.5 block truncate font-mono text-[18px] font-semibold leading-6 text-primary-text tabular-nums"
          title={value}
        >
          {value}
        </span>
      </span>
    </div>
  );
}

function MetadataItem({
  icon,
  label,
  value,
  title,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  title?: string;
}) {
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.06em] text-muted-text">
        {icon}
        <span>{label}</span>
      </div>
      <div className="mt-1 truncate text-[12px] font-medium leading-4 text-primary-text" title={title ?? value}>
        {value}
      </div>
    </div>
  );
}

function TokenBreakdown({ session }: { session: AgentSession }) {
  const tokens = session.totalTokens;
  const parts = [
    { key: "input", label: "Input", value: tokens.input, color: "var(--tl-series-input)" },
    { key: "output", label: "Output", value: tokens.output, color: "var(--tl-series-output)" },
    { key: "cache", label: "Cache", value: tokens.cacheRead + tokens.cacheWrite, color: "var(--tl-accent)" },
    { key: "reasoning", label: "Reasoning", value: tokens.reasoning, color: "var(--tl-series-reasoning)" },
  ] as const;
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  const ariaLabel = `Token breakdown: ${parts
    .map((part) => `${part.label} ${formatPercent(total > 0 ? part.value / total : 0)}`)
    .join(", ")}`;
  return (
    <section aria-label="Token Breakdown">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[13px] font-medium leading-5 text-primary-text">Token Breakdown</h2>
        <span className="font-mono text-[11px] leading-4 text-muted-text tabular-nums">
          {formatNumber(total)} total
        </span>
      </div>
      <div
        className="mt-2.5 flex h-2.5 w-full overflow-hidden rounded-full bg-hover"
        role="img"
        aria-label={ariaLabel}
      >
        {total > 0 &&
          parts.map((part) =>
            part.value > 0 ? (
              <span
                key={part.key}
                className="h-full"
                style={{ width: `${(part.value / total) * 100}%`, backgroundColor: part.color }}
              />
            ) : null,
          )}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1.5">
        {parts.map((part) => (
          <span key={part.key} className="inline-flex items-center gap-1.5 text-[12px] leading-4 text-secondary-text">
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: part.color }} aria-hidden="true" />
            <span>{part.label}</span>
            <span className="font-mono text-[11px] font-medium text-primary-text tabular-nums">
              {formatPercent(total > 0 ? part.value / total : 0)}
            </span>
          </span>
        ))}
      </div>
    </section>
  );
}

function AccordionSection({
  id,
  title,
  subtitle,
  open,
  onToggle,
  children,
}: {
  id: string;
  title: string;
  subtitle: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-lg border border-line bg-well">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={id}
        className="flex w-full items-center justify-between gap-3 px-4 py-[var(--tl-row-pad)] text-left transition-colors duration-150 hover:bg-hover"
      >
        <span className="min-w-0">
          <span className="block text-[13px] font-medium leading-5 text-primary-text">{title}</span>
          <span className="mt-0.5 block text-[12px] leading-4 text-muted-text">{subtitle}</span>
        </span>
        <ChevronDown
          size={16}
          strokeWidth={1.5}
          aria-hidden="true"
          className={`shrink-0 text-muted-text transition-transform duration-150 ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open && (
        <div id={id} className="border-t border-line p-[var(--tl-card-pad)]">
          {children}
        </div>
      )}
    </section>
  );
}

function ToolSummary({ session }: { session: AgentSession }) {
  const groups = toolGroups(session);
  const totalCalls = groups.reduce((sum, group) => sum + group.calls, 0);
  const failedCalls = groups.reduce((sum, group) => sum + group.failed, 0);
  return (
    <section className="rounded-lg border border-line bg-card p-[var(--tl-card-pad)]" aria-label="Tool calls summary">
      <div className="flex items-center justify-between gap-3">
        <span className="flex items-center gap-2 text-[13px] font-medium leading-5 text-primary-text">
          <Wrench size={14} strokeWidth={1.5} className="text-muted-text" aria-hidden="true" />
          Tool Calls
        </span>
        <span className="font-mono text-[11px] leading-4 text-muted-text tabular-nums">
          {totalCalls} {pluralize(totalCalls, "call")} · {failedCalls} failed
        </span>
      </div>
      <div className="mt-2.5 divide-y divide-line">
        {groups.map((group) => (
          <div key={group.name} className="flex items-center justify-between gap-3 py-2 text-[12px] first:pt-0 last:pb-0">
            <span className="flex min-w-0 items-center gap-2">
              <Terminal size={13} strokeWidth={1.5} className="shrink-0 text-muted-text" aria-hidden="true" />
              <span className="truncate font-mono text-[11px] font-medium text-secondary-text">
                {toolBadgeLabel(group.name)}
              </span>
            </span>
            <span className="shrink-0 font-mono text-[11px] leading-4 tabular-nums">
              <span className="text-secondary-text">
                {group.calls} {pluralize(group.calls, "call")}
              </span>
              <span className={group.failed > 0 ? "text-err" : "text-muted-text"}> · {group.failed} failed</span>
            </span>
          </div>
        ))}
        {groups.length === 0 && (
          <p className="py-4 text-center text-[12px] text-muted-text">No tool calls in this session.</p>
        )}
      </div>
    </section>
  );
}

function FilesInspector({ session }: { session: AgentSession }) {
  const totalReads = session.filesTouched.reduce((sum, file) => sum + file.reads, 0);
  const totalEdits = session.filesTouched.reduce((sum, file) => sum + file.edits, 0);
  const maxActivity = Math.max(1, ...session.filesTouched.map((file) => file.reads + file.edits));
  const sortedFiles = [...session.filesTouched].sort(
    (a, b) => b.edits - a.edits || b.reads - a.reads || a.path.localeCompare(b.path),
  );
  return (
    <section className="rounded-lg border border-line bg-card p-[var(--tl-card-pad)]" aria-label="Files inspector">
      <div className="flex items-center justify-between gap-3">
        <span className="flex items-center gap-2 text-[13px] font-medium leading-5 text-primary-text">
          <FileText size={14} strokeWidth={1.5} className="text-muted-text" aria-hidden="true" />
          Files Inspector
        </span>
        <span className="font-mono text-[11px] leading-4 text-muted-text tabular-nums">
          {session.filesTouched.length} {pluralize(session.filesTouched.length, "file")} · {totalReads} reads · {totalEdits} edits
        </span>
      </div>
      <div className="mt-2.5 divide-y divide-line">
        {sortedFiles.map((file) => {
          const hot = isHotFile(file);
          const activity = file.reads + file.edits;
          return (
            <div key={file.path} className={`space-y-1.5 py-2 first:pt-0 last:pb-0 ${hot ? "bg-hover" : ""}`}>
              <div className="flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-1.5">
                  <FileText
                    size={13}
                    strokeWidth={1.5}
                    className={`shrink-0 ${hot ? "text-warn" : "text-muted-text"}`}
                    aria-hidden="true"
                  />
                  <span
                    className={`truncate font-mono text-[11px] leading-4 ${hot ? "text-primary-text" : "text-secondary-text"}`}
                    title={file.path}
                  >
                    {file.path}
                  </span>
                </span>
                {hot && (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded border border-warn/40 bg-warn/10 px-1.5 py-0.5 font-mono text-[10px] leading-3 text-warn">
                    <Flame size={10} strokeWidth={1.5} />
                    Hot
                  </span>
                )}
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] leading-4 text-muted-text tabular-nums">
                  {file.reads} {pluralize(file.reads, "read")} · {file.edits} {pluralize(file.edits, "edit")}
                </span>
                <span className="flex h-1 w-16 shrink-0 overflow-hidden rounded-full bg-well" aria-hidden="true">
                  <span
                    className="h-full"
                    style={{
                      width: `${Math.round((activity / maxActivity) * 100)}%`,
                      backgroundColor: hot ? "var(--tl-warn)" : "var(--tl-accent)",
                    }}
                  />
                </span>
              </div>
            </div>
          );
        })}
        {sortedFiles.length === 0 && (
          <p className="py-4 text-center text-[12px] text-muted-text">No files touched in this session.</p>
        )}
      </div>
    </section>
  );
}

export function SessionDetail({
  session,
  anchorIso,
  highlightMessageId,
  highlightToolId,
  onBack,
}: SessionDetailProps) {
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [flashMessageId, setFlashMessageId] = useState<string | null>(null);
  const flashTimer = useRef<number | null>(null);
  const lastSessionIdRef = useRef<string | undefined>(session?.id);
  const effectiveSessionId = session?.id ?? "";

  useEffect(() => {
    if (!effectiveSessionId || lastSessionIdRef.current === effectiveSessionId) return;
    lastSessionIdRef.current = effectiveSessionId;
    setTranscriptOpen(false);
    setAdvancedOpen(false);
    setCopied(false);
    setFlashMessageId(null);
    window.requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: "smooth" }));
  }, [effectiveSessionId]);

  useEffect(
    () => () => {
      if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    },
    [],
  );

  const scrollToMessage = (messageId: string) => {
    setTranscriptOpen(true);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const el = document.getElementById(`turn-${messageId}`);
        if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    });
    setFlashMessageId(messageId);
    if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlashMessageId(null), 1900);
  };

  useEffect(() => {
    if (!highlightMessageId || !session || highlightMessageId === "") return;
    if (!session.messages.some((message) => message.id === highlightMessageId)) return;
    setTranscriptOpen(true);
    const raf = window.requestAnimationFrame(() => scrollToMessage(highlightMessageId));
    return () => window.cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlightMessageId, effectiveSessionId]);

  useEffect(() => {
    if (!highlightToolId) return;
    setTranscriptOpen(true);
  }, [highlightToolId, effectiveSessionId]);

  if (!session) {
    return (
      <section
        aria-label="Session details"
        className="min-w-0 rounded-xl border border-line bg-card p-[var(--tl-card-pad)]"
      >
        <div className="flex min-h-[320px] flex-col items-center justify-center gap-2 text-center">
          <p className="text-[15px] font-medium text-primary-text">No session selected</p>
          <p className="text-[13px] leading-5 text-muted-text">
            Choose a session from the list or adjust the filters.
          </p>
        </div>
      </section>
    );
  }

  const handleCopyMarkdown = async () => {
    const markdown = sessionToMarkdown(session);
    try {
      await navigator.clipboard.writeText(markdown);
    } catch {
      const textarea = document.createElement("textarea");
      textarea.value = markdown;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      document.body.removeChild(textarea);
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const turns = turnCount(session);
  const project = projectLabel(session.projectPath) || "—";
  const agentName = AGENT_SHORT_LABELS[session.agent] ?? session.agent;

  return (
    <section
      aria-label="Session details"
      className="min-w-0 rounded-xl border border-line bg-card p-[var(--tl-card-pad)]"
    >
      <div className="space-y-[calc(var(--tl-section-gap)*1.6)]">
        <header>
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="mb-3 inline-flex items-center gap-1.5 text-[12px] leading-4 text-secondary-text transition-colors duration-150 hover:text-primary-text lg:hidden"
            >
              <ArrowLeft size={14} strokeWidth={1.5} aria-hidden="true" />
              <span>Back to sessions</span>
            </button>
          )}
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h1
                className="text-xl font-semibold leading-7 tracking-[-0.01em] text-primary-text"
                title={session.title}
              >
                {session.title}
              </h1>
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <AgentPill agent={session.agent} />
                <span className="inline-flex items-center rounded-md border border-line bg-well px-2 py-0.5 font-mono text-[11px] leading-4 text-secondary-text">
                  {session.primaryModel}
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-md border border-line bg-well px-2 py-0.5 font-mono text-[11px] leading-4 text-secondary-text tabular-nums">
                  <Clock size={12} strokeWidth={1.5} aria-hidden="true" />
                  {formatRelativeLong(session.updatedAt, anchorIso)}
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleCopyMarkdown()}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-line bg-well px-2.5 text-[12px] leading-4 text-secondary-text transition-colors duration-150 hover:bg-hover hover:text-primary-text"
              aria-label="Copy session Markdown"
            >
              {copied ? (
                <Check size={14} strokeWidth={1.5} className="text-ok" />
              ) : (
                <Copy size={14} strokeWidth={1.5} />
              )}
              <span className="hidden sm:inline">{copied ? "Copied" : "Copy Markdown"}</span>
            </button>
          </div>
        </header>

        <div className="grid grid-cols-2 gap-[var(--tl-card-pad-y)] xl:grid-cols-4">
          <DetailKpi
            label="Total Tokens"
            value={formatNumber(session.totalTokens.total)}
            icon={<Coins size={15} strokeWidth={1.5} className="text-accent" />}
          />
          <DetailKpi
            label="Estimated Cost"
            value={formatUsd(session.estimatedCostUsd)}
            icon={<CircleDollarSign size={15} strokeWidth={1.5} className="text-accent" />}
          />
          <DetailKpi
            label="Input"
            value={formatNumber(session.totalTokens.input)}
            icon={<ArrowDownToLine size={15} strokeWidth={1.5} className="text-[var(--tl-series-output)]" />}
          />
          <DetailKpi
            label="Output"
            value={formatNumber(session.totalTokens.output)}
            icon={<ArrowUpFromLine size={15} strokeWidth={1.5} className="text-warn" />}
          />
        </div>

        <TokenBreakdown session={session} />

        <div className="grid grid-cols-2 gap-[var(--tl-card-pad-y)] border-y border-line py-[var(--tl-row-pad)] sm:grid-cols-5">
          <MetadataItem
            icon={<Folder size={13} strokeWidth={1.5} aria-hidden="true" />}
            label="Project"
            value={project}
            title={session.projectPath}
          />
          <MetadataItem
            icon={<Bot size={13} strokeWidth={1.5} aria-hidden="true" />}
            label="Agent"
            value={agentName}
          />
          <MetadataItem
            icon={<Sparkles size={13} strokeWidth={1.5} aria-hidden="true" />}
            label="Model"
            value={session.primaryModel}
          />
          <MetadataItem
            icon={<MessageSquare size={13} strokeWidth={1.5} aria-hidden="true" />}
            label="Turns"
            value={formatNumber(turns)}
          />
          <MetadataItem
            icon={<Clock size={13} strokeWidth={1.5} aria-hidden="true" />}
            label="Duration"
            value={formatSessionDuration(session)}
          />
        </div>

        <div className="space-y-3">
          <AccordionSection
            id="session-transcript"
            title="Session Transcript"
            subtitle="View the conversation details..."
            open={transcriptOpen}
            onToggle={() => setTranscriptOpen((value) => !value)}
          >
            <TranscriptTimeline
              session={session}
              flashMessageId={flashMessageId}
              highlightToolId={highlightToolId}
            />
          </AccordionSection>

          <AccordionSection
            id="advanced-details"
            title="Advanced Details"
            subtitle="Files, tools and more"
            open={advancedOpen}
            onToggle={() => setAdvancedOpen((value) => !value)}
          >
            <div className="space-y-4">
              <ContextChart session={session} onSelectTurn={scrollToMessage} />
              <div className="grid gap-4 xl:grid-cols-2">
                <ToolSummary session={session} />
                <FilesInspector session={session} />
              </div>
            </div>
          </AccordionSection>
        </div>
      </div>
    </section>
  );
}
