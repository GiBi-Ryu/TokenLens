import { useMemo, useState } from "react";
import type { ReactNode } from "react";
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
  getModelOptions,
  getProviderOptions,
  getTimeSeriesBuckets,
  inferProviderLabel,
  type AccountingFilter,
  type ComputedOverviewStats,
  type GranularityFilter,
} from "../lib/data";
import {
  formatCompact,
  formatDateLabel,
  formatNumber,
  formatPercent,
  formatUsd,
} from "../lib/format";
import { AgentDot } from "./ui";
import { UsageByProjectCard } from "./UsageByProjectCard";
import { ConnectCard } from "./ConnectCard";

type ChartMode = "tokens" | "cost";

const SERIES = [
  { key: "input", label: "Input", color: "var(--tl-series-input)" },
  { key: "cacheRead", label: "Cache Read", color: "var(--tl-accent)" },
  { key: "output", label: "Output", color: "var(--tl-series-output)" },
  { key: "reasoning", label: "Reasoning", color: "var(--tl-series-reasoning)" },
] as const;

interface OverviewProps {
  stats: ComputedOverviewStats;
  sessions: AgentSession[];
  modelFilter?: string;
  onModelFilterChange?: (v: string) => void;
  providerFilter?: string;
  onProviderFilterChange?: (v: string) => void;
  accountingFilter?: AccountingFilter;
  onAccountingFilterChange?: (v: AccountingFilter) => void;
  /** Full-pool options so selecting one model/provider never shrinks the dropdowns. */
  modelOptions?: string[];
  providerOptions?: string[];
}

function KpiCard({
  label,
  children,
  sub,
}: {
  label: string;
  children: ReactNode;
  sub: string;
}) {
  return (
    <div className="flex min-w-0 flex-col rounded-xl border border-line bg-card px-[var(--tl-card-pad)] py-[var(--tl-card-pad-y)]">
      <span className="text-[11px] font-medium uppercase tracking-wider text-muted-text">
        {label}
      </span>
      <div className="mt-1 font-mono text-xl font-semibold leading-tight tracking-[-0.02em] text-primary-text tabular-nums xl:text-2xl">
        {children}
      </div>
      <div className="mt-0.5 truncate text-[11px] leading-4 text-muted-text tabular-nums" title={sub}>
        {sub}
      </div>
    </div>
  );
}

function heatmapColor(tokens: number, max: number): string {
  if (tokens <= 0 || max <= 0) return "var(--tl-heat-0)";
  const ratio = tokens / max;
  if (ratio <= 0.2) return "var(--tl-heat-1)";
  if (ratio <= 0.45) return "var(--tl-heat-2)";
  if (ratio <= 0.75) return "var(--tl-heat-3)";
  return "var(--tl-heat-4)";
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
    const value = Number(row[mode === "tokens" ? key : `${key}Cost`] ?? 0);
    return mode === "tokens" ? `${formatNumber(value)} tokens` : formatUsd(value);
  };
  return (
    <div className="rounded-lg border border-line-strong bg-[var(--tl-tooltip-bg)] px-3 py-2 shadow-xl">
      <div className="text-xs font-medium text-primary-text">{String(row.model ?? "")}</div>
      <div className="mb-1.5 font-mono text-[11px] text-muted-text tabular-nums">
        {String(row.agentLabel ?? "")} · {Number(row.sessions ?? 0)} sessions
      </div>
      <div className="space-y-1">
        {SERIES.map((series) => (
          <div
            key={series.key}
            className="flex items-center justify-between gap-6 font-mono text-[11px] tabular-nums"
          >
            <span className="flex items-center gap-1.5 text-secondary-text">
              <span
                className="h-2 w-2 rounded-[2px]"
                style={{ backgroundColor: series.color }}
              />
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

export function Overview({
  stats,
  sessions,
  modelFilter = "all",
  onModelFilterChange,
  providerFilter = "all",
  onProviderFilterChange,
  accountingFilter = "all",
  onAccountingFilterChange,
  modelOptions,
  providerOptions,
}: OverviewProps) {
  const [chartMode, setChartMode] = useState<ChartMode>("tokens");
  const [hoverDay, setHoverDay] = useState<number | null>(null);
  const [granularity, setGranularity] = useState<GranularityFilter>("day");
  const [breakdownTab, setBreakdownTab] = useState<"model" | "agent" | "provider">("model");

  const activity = useMemo(
    () =>
      granularity === "day"
        ? stats.dailyActivity
        : getTimeSeriesBuckets(sessions, granularity).map((bucket) => ({
            date: bucket.date,
            tokens: bucket.tokens,
            sessions: bucket.sessions,
          })),
    [granularity, sessions, stats.dailyActivity],
  );
  const maxActivityTokens = useMemo(
    () => activity.reduce((max, day) => Math.max(max, day.tokens), 0),
    [activity],
  );
  const peakDayIndex = useMemo(() => {
    let best = 0;
    activity.forEach((day, index) => {
      if (day.tokens > (activity[best]?.tokens ?? 0)) best = index;
    });
    return best;
  }, [activity]);
  const activeDayIndex =
    hoverDay !== null && hoverDay >= 0 && hoverDay < activity.length
      ? hoverDay
      : peakDayIndex;
  const activeDay = activity[activeDayIndex];
  const firstDay = activity[0];
  const lastDay = activity[activity.length - 1];
  const heatmapCols =
    activity.length <= 7 ? 7 : activity.length <= 30 ? 10 : activity.length <= 60 ? 12 : 15;
  const heatmapMaxWidth = activity.length <= 7 ? 280 : 480;

  const chartData = useMemo(
    () =>
      [...stats.byModelBreakdown]
        .sort((a, b) => (chartMode === "tokens" ? b.tokens - a.tokens : b.costUsd - a.costUsd))
        .map((row) => ({ ...row, agentLabel: AGENT_SHORT_LABELS[row.agent] })),
    [stats.byModelBreakdown, chartMode],
  );

  const breakdownRows = useMemo(() => {
    if (breakdownTab === "model") return chartData;
    const groups = new Map<
      string,
      {
        model: string;
        agent: AgentSession["agent"];
        label: string;
        tokens: number;
        costUsd: number;
        input: number;
        cacheRead: number;
        output: number;
        reasoning: number;
        inputCost: number;
        cacheCost: number;
        outputCost: number;
        reasoningCost: number;
        sessions: number;
        agentLabel: string;
      }
    >();
    for (const session of sessions) {
      const key =
        breakdownTab === "agent"
          ? session.agent
          : (session.provider ?? inferProviderLabel(session.primaryModel) ?? "unknown");
      const label =
        breakdownTab === "agent"
          ? (AGENT_SHORT_LABELS[session.agent] ?? session.agent)
          : key || "unknown";
      const row =
        groups.get(key) ??
        {
          model: label,
          agent: session.agent,
          label,
          tokens: 0,
          costUsd: 0,
          input: 0,
          cacheRead: 0,
          output: 0,
          reasoning: 0,
          inputCost: 0,
          cacheCost: 0,
          outputCost: 0,
          reasoningCost: 0,
          sessions: 0,
          agentLabel: label,
        };
      const t = session.totalTokens;
      row.tokens += t.total;
      row.costUsd += session.estimatedCostUsd;
      row.input += t.input;
      row.cacheRead += t.cacheRead + t.cacheWrite;
      row.output += t.output;
      row.reasoning += t.reasoning;
      row.sessions += 1;
      if (t.total > 0) {
        row.inputCost += session.estimatedCostUsd * (t.input / t.total);
        row.cacheCost +=
          session.estimatedCostUsd * ((t.cacheRead + t.cacheWrite) / t.total);
        row.outputCost += session.estimatedCostUsd * (t.output / t.total);
        row.reasoningCost += session.estimatedCostUsd * (t.reasoning / t.total);
      }
      groups.set(key, row);
    }
    return [...groups.values()].sort((a, b) =>
      chartMode === "tokens" ? b.tokens - a.tokens : b.costUsd - a.costUsd,
    );
  }, [breakdownTab, chartData, chartMode, sessions]);

  const resolvedModelOptions = useMemo(
    () => modelOptions ?? getModelOptions(sessions),
    [modelOptions, sessions],
  );
  const resolvedProviderOptions = useMemo(
    () => providerOptions ?? getProviderOptions(sessions),
    [providerOptions, sessions],
  );

  return (
    <main className="mx-auto w-full max-w-[1600px] space-y-[var(--tl-section-gap)] px-3 py-[var(--tl-page-pad-y)] sm:px-4 xl:px-5">
      {/* Row A: Global filters (Agent + Date Range live in Navbar) */}
      {(onModelFilterChange || onProviderFilterChange || onAccountingFilterChange) && (
        <section
          className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg border border-line bg-card px-[var(--tl-card-pad)] py-[var(--tl-row-pad)]"
          aria-label="Overview filters"
        >
          <label className="flex min-w-0 items-center gap-2">
            <span className="text-[11px] font-medium uppercase tracking-wider text-muted-text">
              Model
            </span>
            <select
              aria-label="Filter by model"
              value={modelFilter}
              onChange={(event) => onModelFilterChange?.(event.target.value)}
              className="h-7 min-w-0 max-w-[240px] rounded-md border border-line bg-well px-2 text-xs text-primary-text outline-none transition-colors duration-150 focus:border-line-strong"
            >
              <option value="all">All models</option>
              {resolvedModelOptions.map((model) => (
                <option key={model} value={model}>
                  {model}
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-w-0 items-center gap-2">
            <span className="text-[11px] font-medium uppercase tracking-wider text-muted-text">
              Provider
            </span>
            <select
              aria-label="Filter by provider"
              value={providerFilter}
              onChange={(event) => onProviderFilterChange?.(event.target.value)}
              className="h-7 min-w-0 max-w-[180px] rounded-md border border-line bg-well px-2 text-xs text-primary-text outline-none transition-colors duration-150 focus:border-line-strong"
            >
              <option value="all">All providers</option>
              {resolvedProviderOptions.map((provider) => (
                <option key={provider} value={provider}>
                  {provider}
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-w-0 items-center gap-2">
            <span className="text-[11px] font-medium uppercase tracking-wider text-muted-text">
              Accounting
            </span>
            <select
              aria-label="Filter by accounting type"
              value={accountingFilter}
              onChange={(event) =>
                onAccountingFilterChange?.(event.target.value as AccountingFilter)
              }
              className="h-7 min-w-0 rounded-md border border-line bg-well px-2 text-xs text-primary-text outline-none transition-colors duration-150 focus:border-line-strong"
            >
              <option value="all">All</option>
              <option value="provider-reported">Provider-Reported</option>
              <option value="locally-estimated">Estimated</option>
            </select>
          </label>
        </section>
      )}

      {/* Row B: Summary KPIs */}
      <section
        className="grid grid-cols-2 gap-[var(--tl-section-gap)] lg:grid-cols-4"
        aria-label="Key metrics"
      >
        <KpiCard
          label="Total Tokens"
          sub={`${formatCompact(stats.inputTokens)} input · ${formatCompact(stats.outputTokens)} output · ${formatCompact(stats.reasoningTokens)} reasoning`}
        >
          {formatNumber(stats.totalTokens)}
        </KpiCard>
        <KpiCard
          label="Cache Hit Rate"
          sub={`${formatCompact(stats.cacheReadTokens)} read · ${formatCompact(stats.cacheWriteTokens)} written`}
        >
          {formatPercent(stats.cacheHitRate)}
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

      {/* Row C: Daily activity + Usage by model */}
      <section className="grid grid-cols-1 gap-[var(--tl-section-gap)] lg:grid-cols-2">
        <div className="flex min-w-0 flex-col rounded-xl border border-line bg-card p-[var(--tl-card-pad)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h2 className="text-sm font-medium text-primary-text">
                {granularity === "day"
                  ? "Daily"
                  : granularity === "week"
                    ? "Weekly"
                    : "Monthly"}{" "}
                Token Activity
              </h2>
              <div
                className="flex items-center gap-0.5 rounded-md border border-line bg-well p-0.5"
                role="group"
                aria-label="Time granularity"
              >
                {(["day", "week", "month"] as GranularityFilter[]).map((option) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => setGranularity(option)}
                    aria-pressed={granularity === option}
                    className={`rounded px-1.5 py-0.5 text-[11px] capitalize leading-4 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-line-strong ${
                      granularity === option
                        ? "bg-hover font-medium text-primary-text"
                        : "text-secondary-text hover:text-primary-text"
                    }`}
                  >
                    {option}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-text">
              <span>Less</span>
              <div className="flex items-center gap-1" aria-hidden="true">
                {[0, 0.28, 0.5, 0.75, 1].map((alpha) => (
                  <span
                    key={alpha}
                    className="h-2.5 w-2.5 rounded-[2px] border border-line"
                    style={{
                      backgroundColor:
                        alpha === 0
                          ? "var(--tl-heat-0)"
                          : alpha <= 0.28
                            ? "var(--tl-heat-1)"
                            : alpha <= 0.5
                              ? "var(--tl-heat-2)"
                              : alpha <= 0.75
                                ? "var(--tl-heat-3)"
                                : "var(--tl-heat-4)",
                    }}
                  />
                ))}
              </div>
              <span>More</span>
            </div>
          </div>

          <div className="flex flex-1 flex-col items-center justify-center py-2.5">
            <div
              className="grid w-full gap-1.5"
              style={{
                gridTemplateColumns: `repeat(${heatmapCols}, minmax(0, 1fr))`,
                maxWidth: heatmapMaxWidth,
              }}
              role="grid"
              aria-label="Daily token activity heatmap"
            >
              {activity.map((day, index) => {
                const isActive = index === activeDayIndex;
                return (
                  <button
                    key={day.date}
                    type="button"
                    role="gridcell"
                    aria-label={`${formatDateLabel(day.date)}: ${formatNumber(day.tokens)} tokens, ${day.sessions} sessions`}
                    onMouseEnter={() => setHoverDay(index)}
                    onFocus={() => setHoverDay(index)}
                    onClick={() => setHoverDay(index)}
                    className={`aspect-square w-full rounded-[4px] transition-shadow duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-line-strong ${
                      isActive ? "shadow-[0_0_0_1px_var(--tl-border-strong)]" : ""
                    } ${day.tokens === 0 ? "border border-line" : "border border-transparent"}`}
                    style={{ backgroundColor: heatmapColor(day.tokens, maxActivityTokens) }}
                  />
                );
              })}
            </div>
            <div className="mt-2.5 flex max-w-full items-center gap-1.5 rounded-md border border-line bg-well px-2.5 py-1.5 font-mono text-[11px] leading-4 text-primary-text tabular-nums">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-ok" aria-hidden="true" />
              {activeDay ? (
                <span className="truncate">
                  {formatDateLabel(activeDay.date)} · {formatNumber(activeDay.tokens)} tokens ·{" "}
                  {activeDay.sessions} {activeDay.sessions === 1 ? "session" : "sessions"}
                </span>
              ) : (
                <span>No activity in this range</span>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between border-t border-line pt-2 font-mono text-[11px] leading-4 text-muted-text tabular-nums">
            <span>{firstDay ? formatDateLabel(firstDay.date) : ""}</span>
            <span>
              {activity.length} {granularity} bucket{activity.length === 1 ? "" : "s"}
            </span>
            <span>{lastDay ? formatDateLabel(lastDay.date) : ""}</span>
          </div>
        </div>

        <div className="flex min-w-0 flex-col rounded-xl border border-line bg-card p-[var(--tl-card-pad)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h2 className="text-sm font-medium text-primary-text">
                Usage by{" "}
                {breakdownTab === "model"
                  ? "Model"
                  : breakdownTab === "agent"
                    ? "Agent"
                    : "Provider"}
              </h2>
              <div
                className="flex items-center gap-0.5 rounded-md border border-line bg-well p-0.5"
                role="group"
                aria-label="Breakdown dimension"
              >
                {(["agent", "model", "provider"] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setBreakdownTab(tab)}
                    aria-pressed={breakdownTab === tab}
                    className={`rounded px-1.5 py-0.5 text-[11px] capitalize leading-4 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-line-strong ${
                      breakdownTab === tab
                        ? "bg-hover font-medium text-primary-text"
                        : "text-secondary-text hover:text-primary-text"
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>
            </div>
            <div
              className="flex items-center gap-0.5 rounded-md border border-line bg-well p-0.5"
              role="group"
              aria-label="Chart metric"
            >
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
                  className={`rounded px-1.5 py-0.5 text-[11px] leading-4 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-line-strong ${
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

          {breakdownRows.length > 0 ? (
            <div className="flex flex-1 flex-col pt-2">
              <div className="space-y-0.5">
                {breakdownRows.slice(0, 4).map((row) => (
                  <div
                    key={row.label}
                    className="flex items-center justify-between gap-3 text-xs leading-tight"
                  >
                    <span className="flex min-w-0 items-center gap-2 text-primary-text">
                      <AgentDot agent={row.agent} />
                      <span
                        className="truncate"
                        title={
                          breakdownTab === "model"
                            ? `${row.model} · ${AGENT_SHORT_LABELS[row.agent] ?? row.agent}`
                            : row.label
                        }
                      >
                        {breakdownTab === "agent" ? (
                          row.label
                        ) : breakdownTab === "provider" ? (
                          row.model
                        ) : (
                          <>
                            {row.model}{" "}
                            <span className="text-muted-text">
                              · {AGENT_SHORT_LABELS[row.agent] ?? row.agent}
                            </span>
                          </>
                        )}
                      </span>
                    </span>
                    <span className="shrink-0 font-mono text-[11px] text-secondary-text tabular-nums">
                      {formatNumber(row.tokens)} · {formatUsd(row.costUsd)}
                    </span>
                  </div>
                ))}
              </div>
              <div className="mt-1.5 h-[140px] w-full min-w-0 2xl:h-[180px]">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={breakdownRows}
                    layout="vertical"
                    margin={{ top: 0, right: 8, bottom: 0, left: 0 }}
                    barCategoryGap="24%"
                  >
                    <CartesianGrid horizontal={false} stroke="var(--tl-grid)" strokeDasharray="2 2" />
                    <XAxis
                      type="number"
                      axisLine={{ stroke: "var(--tl-grid)" }}
                      tickLine={false}
                      height={20}
                      tickMargin={2}
                      tick={{
                        fill: "var(--tl-axis)",
                        fontSize: 11,
                        fontFamily: "JetBrains Mono, monospace",
                      }}
                      tickFormatter={(value: number) =>
                        chartMode === "tokens"
                          ? formatCompact(Number(value))
                          : formatUsd(Number(value))
                      }
                    />
                    <YAxis type="category" dataKey="label" hide />
                    <Tooltip
                      cursor={{ fill: "var(--tl-surface-hover)" }}
                      content={<ModelTooltip mode={chartMode} />}
                      isAnimationActive={false}
                    />
                    <Bar
                      dataKey={chartMode === "tokens" ? "input" : "inputCost"}
                      stackId="stack"
                      fill="var(--tl-series-input)"
                      isAnimationActive={false}
                    />
                    <Bar
                      dataKey={chartMode === "tokens" ? "cacheRead" : "cacheCost"}
                      stackId="stack"
                      fill="var(--tl-accent)"
                      isAnimationActive={false}
                    />
                    <Bar
                      dataKey={chartMode === "tokens" ? "output" : "outputCost"}
                      stackId="stack"
                      fill="var(--tl-series-output)"
                      isAnimationActive={false}
                    />
                    <Bar
                      dataKey={chartMode === "tokens" ? "reasoning" : "reasoningCost"}
                      stackId="stack"
                      fill="var(--tl-series-reasoning)"
                      radius={[0, 4, 4, 0]}
                      isAnimationActive={false}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          ) : (
            <div className="flex min-h-[200px] flex-1 items-center justify-center text-center text-xs text-muted-text">
              No usage matches the current filters.
            </div>
          )}

          <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line pt-1.5 font-mono text-[11px] leading-4 text-muted-text">
            {SERIES.map((series) => (
              <span key={series.key} className="flex items-center gap-1.5 whitespace-nowrap">
                <span
                  className="h-2 w-2 rounded-[2px]"
                  style={{ backgroundColor: series.color }}
                />
                {series.label}
              </span>
            ))}
          </div>
        </div>
      </section>

      {/* Row D: Usage by Project + Connect */}
      <section className="grid grid-cols-1 items-stretch gap-[var(--tl-section-gap)] lg:grid-cols-[minmax(0,1fr)_240px] xl:grid-cols-[minmax(0,1fr)_268px]">
        <UsageByProjectCard projectUsage={stats.projectUsage} />
        <ConnectCard />
      </section>
    </main>
  );
}
