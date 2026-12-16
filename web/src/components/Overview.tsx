import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { AgentSession } from "@tokenlens/shared";
import {
  AGENT_SHORT_LABELS,
  hasContextSpike,
  type ComputedOverviewStats,
} from "../lib/data";
import {
  formatCompact,
  formatDateLabel,
  formatNumber,
  formatPercent,
  formatRelativeTime,
  formatUsd,
  projectLabel,
} from "../lib/format";
import { AgentDot, SpikeDot } from "./ui";

type SortMode = "newest" | "tokens" | "cost";
type ChartMode = "tokens" | "cost";

const SORT_OPTIONS: Array<{ value: SortMode; label: string }> = [
  { value: "newest", label: "Newest first" },
  { value: "tokens", label: "Most tokens" },
  { value: "cost", label: "Highest cost" },
];

const SERIES = [
  { key: "input", label: "Input", color: "#52525B" },
  { key: "cacheRead", label: "Cache Read", color: "#10B981" },
  { key: "output", label: "Output", color: "#38BDF8" },
  { key: "reasoning", label: "Reasoning", color: "#F59E0B" },
] as const;

interface OverviewProps {
  stats: ComputedOverviewStats;
  sessions: AgentSession[];
  /** "Now" anchor for relative times (latest session update in the pool). */
  anchorIso: string;
  onOpenSession: (sessionId: string) => void;
}

function KpiCard({
  label,
  children,
  sub,
}: {
  label: string;
  children: React.ReactNode;
  sub: string;
}) {
  return (
    <div className="flex min-h-[104px] flex-col justify-between rounded-lg border border-line bg-card p-[18px]">
      <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-muted-text">{label}</span>
      <div className="mt-2 font-mono text-[24px] leading-8 tracking-[-0.02em] text-primary-text tabular-nums">
        {children}
      </div>
      <div className="mt-1 text-[12px] leading-[18px] text-secondary-text tabular-nums">{sub}</div>
    </div>
  );
}

function heatmapColor(tokens: number, max: number): string {
  if (tokens <= 0 || max <= 0) return "#0C0C0E";
  const ratio = tokens / max;
  if (ratio <= 0.2) return "rgba(16,185,129,0.28)";
  if (ratio <= 0.45) return "rgba(16,185,129,0.5)";
  if (ratio <= 0.75) return "rgba(16,185,129,0.75)";
  return "#10B981";
}

function ModelTooltip({
  active,
  payload,
  mode,
}: {
  active?: boolean;
  payload?: Array<{ payload?: Record<string, unknown> }>;
  mode: ChartMode;
}) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0]?.payload;
  if (!row) return null;
  const fmt = (key: string) => {
    const v = Number(row[mode === "tokens" ? key : `${key}Cost`] ?? 0);
    return mode === "tokens" ? `${formatNumber(v)} tokens` : formatUsd(v);
  };
  return (
    <div className="rounded-lg border border-line-strong bg-card px-3 py-2.5 shadow-[0_16px_40px_rgba(0,0,0,0.6)]">
      <div className="text-[13px] font-medium text-primary-text">{String(row.model ?? "")}</div>
      <div className="mb-1.5 font-mono text-[11px] text-muted-text tabular-nums">
        {String(row.agentLabel ?? "")} · {Number(row.sessions ?? 0)} sessions
      </div>
      <div className="space-y-1">
        {SERIES.map((series) => (
          <div key={series.key} className="flex items-center justify-between gap-6 font-mono text-[11px] tabular-nums">
            <span className="flex items-center gap-1.5 text-secondary-text">
              <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: series.color }} />
              {series.label}
            </span>
            <span className="text-primary-text">{fmt(series.key)}</span>
          </div>
        ))}
      </div>
      <div className="mt-1.5 flex items-center justify-between gap-6 border-t border-line pt-1.5 font-mono text-[11px] tabular-nums">
        <span className="text-muted-text">Total</span>
        <span className="text-primary-text">
          {mode === "tokens"
            ? `${formatNumber(Number(row.tokens ?? 0))} tokens · ${formatUsd(Number(row.costUsd ?? 0))}`
            : formatUsd(Number(row.costUsd ?? 0))}
        </span>
      </div>
    </div>
  );
}

export function Overview({ stats, sessions, anchorIso, onOpenSession }: OverviewProps) {
  const [sortBy, setSortBy] = useState<SortMode>("newest");
  const [sortOpen, setSortOpen] = useState(false);
  const [chartMode, setChartMode] = useState<ChartMode>("tokens");
  const [hoverDay, setHoverDay] = useState<number | null>(null);
  const sortRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!sortOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (sortRef.current && !sortRef.current.contains(e.target as Node)) setSortOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSortOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [sortOpen]);

  const sortedSessions = useMemo(() => {
    const copy = [...sessions];
    if (sortBy === "tokens") copy.sort((a, b) => b.totalTokens.total - a.totalTokens.total);
    else if (sortBy === "cost") copy.sort((a, b) => b.estimatedCostUsd - a.estimatedCostUsd);
    else copy.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return copy;
  }, [sessions, sortBy]);

  const maxDayTokens = useMemo(
    () => stats.dailyActivity.reduce((max, d) => Math.max(max, d.tokens), 0),
    [stats.dailyActivity],
  );
  const peakDayIndex = useMemo(() => {
    let best = 0;
    stats.dailyActivity.forEach((d, i) => {
      if (d.tokens > (stats.dailyActivity[best]?.tokens ?? 0)) best = i;
    });
    return best;
  }, [stats.dailyActivity]);
  const activeDay = stats.dailyActivity[hoverDay ?? peakDayIndex];
  const firstDay = stats.dailyActivity[0];
  const lastDay = stats.dailyActivity[stats.dailyActivity.length - 1];
  const heatmapCols = stats.dailyActivity.length <= 7 ? 7 : 10;

  const chartData = useMemo(
    () =>
      [...stats.byModelBreakdown]
        .sort((a, b) => (chartMode === "tokens" ? b.tokens - a.tokens : b.costUsd - a.costUsd))
        .map((row) => ({ ...row, agentLabel: AGENT_SHORT_LABELS[row.agent] })),
    [stats.byModelBreakdown, chartMode],
  );

  const sortLabel = SORT_OPTIONS.find((o) => o.value === sortBy)?.label ?? "Newest first";

  return (
    <main className="mx-auto w-full max-w-[1440px] space-y-4 px-4 py-6 sm:px-6">
      {/* KPI strip */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4" aria-label="Key metrics">
        <KpiCard
          label="Total Tokens"
          sub={`${formatCompact(stats.inputSideTokens)} input · ${formatCompact(stats.outputSideTokens)} output`}
        >
          {formatNumber(stats.totalTokens)}
        </KpiCard>
        <KpiCard
          label="Cache Hit Rate"
          sub={`${formatCompact(stats.cacheReadTokens)} cached tokens reused`}
        >
          <span className="flex flex-wrap items-center gap-2">
            {formatPercent(stats.cacheHitRate)}
            <span className="inline-flex items-center rounded border border-line bg-well px-1.5 py-0.5 font-mono text-[11px] leading-4 text-ok tabular-nums">
              {formatCompact(stats.cacheReadTokens)} cached
            </span>
          </span>
        </KpiCard>
        <KpiCard label="Est. API Value" sub="Local pricing table · Read-only">
          {formatUsd(stats.estimatedCostUsd)}
        </KpiCard>
        <KpiCard
          label="Sessions"
          sub={`${formatNumber(stats.messageCount)} messages across ${stats.agentCount} ${stats.agentCount === 1 ? "agent" : "agents"}`}
        >
          {formatNumber(stats.totalSessions)}
        </KpiCard>
      </section>

      {/* Analytics row */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Heatmap */}
        <div className="relative flex min-h-[300px] flex-col justify-between rounded-lg border border-line bg-card p-5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-[15px] font-medium text-primary-text">Daily Token Activity</h2>
            <div className="flex items-center gap-1.5 text-[12px] text-muted-text">
              <span>Less</span>
              <div className="flex items-center gap-1" aria-hidden="true">
                {[0, 0.28, 0.5, 0.75, 1].map((a) => (
                  <span
                    key={a}
                    className="h-2.5 w-2.5 rounded-[2px] border border-line"
                    style={{
                      backgroundColor: a === 0 ? "#0C0C0E" : a === 1 ? "#10B981" : `rgba(16,185,129,${a})`,
                    }}
                  />
                ))}
              </div>
              <span>More</span>
            </div>
          </div>

          <div className="my-auto flex flex-col items-center justify-center py-3">
            <div
              className="grid w-full max-w-[360px] gap-1.5"
              style={{ gridTemplateColumns: `repeat(${heatmapCols}, minmax(0, 1fr))` }}
              role="grid"
              aria-label="Daily token activity heatmap"
            >
              {stats.dailyActivity.map((day, index) => {
                const isActive = index === (hoverDay ?? peakDayIndex);
                return (
                  <button
                    key={day.date}
                    type="button"
                    role="gridcell"
                    aria-label={`${formatDateLabel(day.date)}: ${formatNumber(day.tokens)} tokens, ${day.sessions} sessions`}
                    onMouseEnter={() => setHoverDay(index)}
                    onFocus={() => setHoverDay(index)}
                    onClick={() => setHoverDay(index)}
                    className={`aspect-square w-full rounded-[4px] transition-shadow duration-150 ${
                      isActive ? "shadow-[0_0_0_1px_#2E2E34]" : ""
                    } ${day.tokens === 0 ? "border border-line" : "border border-transparent"}`}
                    style={{ backgroundColor: heatmapColor(day.tokens, maxDayTokens) }}
                  />
                );
              })}
            </div>
            <div className="mt-3 flex items-center gap-1.5 rounded border border-line bg-well px-2.5 py-1.5 font-mono text-[11px] leading-4 text-primary-text tabular-nums">
              <span className="h-1.5 w-1.5 rounded-full bg-ok" aria-hidden="true" />
              {activeDay ? (
                <span>
                  {formatDateLabel(activeDay.date)} · {formatNumber(activeDay.tokens)} tokens · {activeDay.sessions}{" "}
                  {activeDay.sessions === 1 ? "session" : "sessions"}
                </span>
              ) : (
                <span>No activity in this range</span>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between border-t border-line pt-2 font-mono text-[11px] leading-4 text-muted-text tabular-nums">
            <span>{firstDay ? formatDateLabel(firstDay.date) : ""}</span>
            <span>{stats.dailyActivity.length}-day rolling window</span>
            <span>{lastDay ? formatDateLabel(lastDay.date) : ""}</span>
          </div>
        </div>

        {/* Usage by model (Recharts) */}
        <div className="relative flex min-h-[300px] flex-col justify-between rounded-lg border border-line bg-card p-5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-[15px] font-medium text-primary-text">Usage by Model &amp; Agent</h2>
            <div className="flex items-center gap-0.5 rounded-lg border border-line bg-well p-0.5" role="group" aria-label="Chart metric">
              {(
                [
                  { value: "tokens", label: "Tokens" },
                  { value: "cost", label: "Est. Cost" },
                ] as Array<{ value: ChartMode; label: string }>
              ).map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setChartMode(option.value)}
                  aria-pressed={chartMode === option.value}
                  className={`rounded px-2 py-0.5 text-[12px] leading-[18px] transition-colors duration-150 ${
                    chartMode === option.value
                      ? "bg-hover font-medium text-primary-text"
                      : "text-secondary-text hover:text-primary-text"
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          {chartData.length > 0 ? (
            <div className="my-auto w-full pt-2">
              <div className="mb-2 space-y-1 px-0.5">
                {chartData.slice(0, 6).map((row) => (
                  <div key={row.label} className="flex items-center justify-between gap-3 text-[12px] leading-4">
                    <span className="flex min-w-0 items-center gap-2 text-primary-text">
                      <AgentDot agent={row.agent} />
                      <span className="truncate">
                        {row.model} <span className="text-muted-text">· {AGENT_SHORT_LABELS[row.agent]}</span>
                      </span>
                    </span>
                    <span className="shrink-0 font-mono text-[11px] text-secondary-text tabular-nums">
                      {formatNumber(row.tokens)} · {formatUsd(row.costUsd)}
                    </span>
                  </div>
                ))}
              </div>
              <ResponsiveContainer width="100%" height={168}>
                <BarChart
                  data={chartData}
                  layout="vertical"
                  margin={{ top: 0, right: 8, bottom: 0, left: 0 }}
                  barCategoryGap="28%"
                >
                  <CartesianGrid horizontal={false} stroke="#222226" strokeDasharray="2 2" />
                  <XAxis
                    type="number"
                    axisLine={{ stroke: "#222226" }}
                    tickLine={false}
                    tick={{ fill: "#71717A", fontSize: 11, fontFamily: "JetBrains Mono, monospace" }}
                    tickFormatter={(v: number) =>
                      chartMode === "tokens" ? formatCompact(Number(v)) : formatUsd(Number(v))
                    }
                  />
                  <YAxis type="category" dataKey="label" hide />
                  <Tooltip
                    cursor={{ fill: "rgba(24,24,27,0.6)" }}
                    content={<ModelTooltip mode={chartMode} />}
                    isAnimationActive={false}
                  />
                  <Bar
                    dataKey={chartMode === "tokens" ? "input" : "inputCost"}
                    stackId="stack"
                    fill="#52525B"
                    isAnimationActive={false}
                  />
                  <Bar
                    dataKey={chartMode === "tokens" ? "cacheRead" : "cacheCost"}
                    stackId="stack"
                    fill="#10B981"
                    isAnimationActive={false}
                  />
                  <Bar
                    dataKey={chartMode === "tokens" ? "output" : "outputCost"}
                    stackId="stack"
                    fill="#38BDF8"
                    isAnimationActive={false}
                  />
                  <Bar
                    dataKey={chartMode === "tokens" ? "reasoning" : "reasoningCost"}
                    stackId="stack"
                    fill="#F59E0B"
                    radius={[0, 4, 4, 0]}
                    isAnimationActive={false}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="my-auto py-10 text-center text-[13px] text-muted-text">
              No sessions in this range for the selected agent.
            </div>
          )}

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line pt-2 font-mono text-[11px] leading-4 text-muted-text">
            {SERIES.map((series) => (
              <span key={series.key} className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-[2px]" style={{ backgroundColor: series.color }} />
                {series.label}
              </span>
            ))}
          </div>
        </div>
      </section>

      {/* Recent sessions table */}
      <section className="overflow-hidden rounded-lg border border-line bg-card" aria-label="Recent sessions">
        <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <h2 className="text-[15px] font-medium text-primary-text">Recent Sessions</h2>
            <span className="rounded border border-line bg-well px-1.5 py-0.5 font-mono text-[11px] leading-4 text-secondary-text tabular-nums">
              {sortedSessions.length}
            </span>
          </div>
          <div className="relative" ref={sortRef}>
            <button
              type="button"
              onClick={() => setSortOpen((v) => !v)}
              aria-haspopup="menu"
              aria-expanded={sortOpen}
              className="flex h-7 items-center gap-1.5 rounded-lg border border-line bg-well px-2.5 text-[12px] text-secondary-text transition-colors duration-150 hover:bg-hover hover:text-primary-text"
            >
              <span>{sortLabel}</span>
              <ChevronDown size={14} strokeWidth={1.5} className="text-muted-text" />
            </button>
            {sortOpen && (
              <div
                role="menu"
                className="absolute right-0 top-[calc(100%+8px)] z-50 w-44 rounded-lg border border-line-strong bg-card p-1 shadow-[0_16px_40px_rgba(0,0,0,0.6)]"
              >
                {SORT_OPTIONS.map((option) => {
                  const active = sortBy === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="menuitemradio"
                      aria-checked={active}
                      onClick={() => {
                        setSortBy(option.value);
                        setSortOpen(false);
                      }}
                      className={`flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-[13px] transition-colors duration-150 ${
                        active ? "bg-hover text-primary-text" : "text-secondary-text hover:bg-hover hover:text-primary-text"
                      }`}
                    >
                      <span>{option.label}</span>
                      {active && <Check size={14} strokeWidth={1.5} className="text-ok" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="scroll-thin overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-line bg-well">
                {["Agent", "Session", "Project", "Model"].map((h) => (
                  <th key={h} className="py-2.5 pl-3 pr-3 text-left text-[11px] font-medium uppercase tracking-[0.06em] text-muted-text first:pl-5">
                    {h}
                  </th>
                ))}
                <th className="py-2.5 pl-3 pr-3 text-right text-[11px] font-medium uppercase tracking-[0.06em] text-muted-text">Tokens</th>
                <th className="py-2.5 pl-3 pr-3 text-right text-[11px] font-medium uppercase tracking-[0.06em] text-muted-text">Est. Cost</th>
                <th className="py-2.5 pl-3 pr-5 text-right text-[11px] font-medium uppercase tracking-[0.06em] text-muted-text">Updated</th>
                <th className="w-10 pr-2" aria-hidden="true" />
              </tr>
            </thead>
            <tbody>
              {sortedSessions.map((session) => {
                const spike = hasContextSpike(session);
                return (
                  <tr
                    key={session.id}
                    onClick={() => onOpenSession(session.id)}
                    className="group h-12 cursor-pointer border-b border-line/60 transition-colors duration-150 last:border-b-0 hover:bg-hover"
                    tabIndex={0}
                    role="button"
                    aria-label={`Open session: ${session.title}`}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onOpenSession(session.id);
                      }
                    }}
                  >
                    <td className="py-2.5 pl-5 pr-3">
                      <span className="inline-flex items-center gap-1.5 rounded-md border border-line bg-well px-2 py-0.5 text-[12px] leading-4 text-secondary-text">
                        <AgentDot agent={session.agent} />
                        {AGENT_SHORT_LABELS[session.agent]}
                      </span>
                    </td>
                    <td className="max-w-[340px] py-2.5 pl-3 pr-3">
                      <span className="flex min-w-0 items-center gap-2">
                        {spike && <SpikeDot title="Context spike in this session" />}
                        <span className="truncate text-[13px] leading-5 text-primary-text">{session.title}</span>
                      </span>
                    </td>
                    <td className="py-2.5 pl-3 pr-3 font-mono text-[12px] leading-4 text-secondary-text" title={session.projectPath}>
                      {projectLabel(session.projectPath)}
                    </td>
                    <td className="py-2.5 pl-3 pr-3 font-mono text-[12px] leading-4 text-muted-text">
                      {session.primaryModel}
                    </td>
                    <td className="py-2.5 pl-3 pr-3 text-right font-mono text-[12px] leading-4 text-primary-text tabular-nums">
                      {formatNumber(session.totalTokens.total)}
                    </td>
                    <td className="py-2.5 pl-3 pr-3 text-right font-mono text-[12px] leading-4 text-primary-text tabular-nums">
                      {formatUsd(session.estimatedCostUsd)}
                    </td>
                    <td className="py-2.5 pl-3 pr-2 text-right font-mono text-[11px] leading-4 text-muted-text tabular-nums">
                      {formatRelativeTime(session.updatedAt, anchorIso)}
                    </td>
                    <td className="py-2.5 pr-3 pl-1 text-right">
                      <ChevronRight
                        size={16}
                        strokeWidth={1.5}
                        className="ml-auto text-muted-text opacity-0 transition-opacity duration-150 group-hover:opacity-100"
                      />
                    </td>
                  </tr>
                );
              })}
              {sortedSessions.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-5 py-10 text-center text-[13px] text-muted-text">
                    No sessions match the current agent and date filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}
