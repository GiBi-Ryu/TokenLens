import { useMemo } from "react";
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";
import type { TooltipContentProps } from "recharts";
import type { ProjectUsageSlice } from "../lib/data";
import { formatCompact, formatNumber, formatUsd } from "../lib/format";

function formatShare(percentage: number): string {
  return `${Number.isFinite(percentage) ? percentage.toFixed(1) : "0.0"}%`;
}

function ProjectTooltip({ active, payload }: TooltipContentProps) {
  if (!active || !payload || payload.length === 0) return null;
  const slice = payload[0]?.payload as ProjectUsageSlice | undefined;
  if (!slice) return null;

  return (
    <div className="max-w-[260px] rounded-lg border border-line-strong bg-[var(--tl-tooltip-bg)] px-3 py-2 text-xs shadow-xl">
      <div className="flex items-center gap-2 text-primary-text">
        <span
          className="h-2 w-2 shrink-0 rounded-[2px]"
          style={{ backgroundColor: slice.color }}
          aria-hidden="true"
        />
        <span className="font-medium">{slice.project}</span>
      </div>
      <div className="mt-1.5 space-y-1 font-mono text-[11px] leading-4 tabular-nums">
        <div className="flex items-center justify-between gap-6">
          <span className="text-muted-text">Tokens</span>
          <span className="text-primary-text">
            {formatCompact(slice.tokens)}{" "}
            <span className="text-muted-text">({formatNumber(slice.tokens)})</span>
          </span>
        </div>
        <div className="flex items-center justify-between gap-6">
          <span className="text-muted-text">Share</span>
          <span className="text-primary-text">{formatShare(slice.percentage)}</span>
        </div>
        {slice.cost !== null && (
          <div className="flex items-center justify-between gap-6">
            <span className="text-muted-text">Est. cost</span>
            <span className="text-primary-text">{formatUsd(slice.cost)}</span>
          </div>
        )}
        <div className="flex items-center justify-between gap-6">
          <span className="text-muted-text">Sessions</span>
          <span className="text-primary-text">
            {formatNumber(slice.sessions)} {slice.sessions === 1 ? "session" : "sessions"}
          </span>
        </div>
      </div>
      {slice.isOther && slice.groupedProjects && slice.groupedProjects.length > 0 && (
        <div className="mt-1.5 break-words border-t border-line pt-1.5 text-[11px] leading-4 text-muted-text">
          {slice.groupedProjects.length} projects grouped: {slice.groupedProjects.join(", ")}
        </div>
      )}
    </div>
  );
}

interface UsageByProjectCardProps {
  projectUsage: ProjectUsageSlice[];
}

export function UsageByProjectCard({ projectUsage }: UsageByProjectCardProps) {
  const totalProjectCount = useMemo(
    () =>
      projectUsage.reduce(
        (count, slice) =>
          count + (slice.isOther ? (slice.groupedProjects?.length ?? 1) : 1),
        0,
      ),
    [projectUsage],
  );
  const topSlice = projectUsage[0];

  return (
    <section
      aria-label="Usage by Project"
      className="flex h-full min-w-0 flex-col rounded-xl border border-line bg-card p-[var(--tl-card-pad)]"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium text-primary-text">Usage by Project</h2>
        <span className="shrink-0 text-xs text-muted-text tabular-nums">
          {totalProjectCount} {totalProjectCount === 1 ? "project" : "projects"}
        </span>
      </div>

      {projectUsage.length === 0 ? (
        <div className="mt-2 flex min-h-[140px] items-center justify-center rounded-lg border border-line bg-well px-4 text-center text-xs leading-5 text-muted-text">
          No project usage matches the current filters.
        </div>
      ) : (
        <div className="mt-2 grid grid-cols-1 items-center gap-4 sm:grid-cols-[156px_minmax(0,1fr)]">
          <div className="relative mx-auto h-[140px] w-[156px] max-w-full sm:mx-0 sm:w-full">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={projectUsage}
                  dataKey="tokens"
                  nameKey="project"
                  cx="50%"
                  cy="50%"
                  innerRadius="58%"
                  outerRadius="86%"
                  paddingAngle={2}
                  minAngle={3}
                  cornerRadius={2}
                  stroke="none"
                  isAnimationActive={false}
                >
                  {projectUsage.map((slice) => (
                    <Cell key={slice.id} fill={slice.color} />
                  ))}
                </Pie>
                <Tooltip
                  content={(props) => <ProjectTooltip {...props} />}
                  isAnimationActive={false}
                />
              </PieChart>
            </ResponsiveContainer>
            {topSlice && (
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                <span className="font-mono text-xs font-medium leading-none text-primary-text tabular-nums">
                  {formatShare(topSlice.percentage)}
                </span>
                <span className="mt-1 text-[11px] leading-none text-muted-text">top share</span>
              </div>
            )}
          </div>

          <ul className="min-w-0 space-y-0.5" aria-label="Project token shares">
            {projectUsage.map((slice) => (
              <li
                key={slice.id}
                tabIndex={0}
                aria-label={`${slice.project}: ${formatNumber(slice.tokens)} tokens, ${formatShare(slice.percentage)}`}
                title={`${slice.project} · ${formatNumber(slice.tokens)} tokens`}
                className="group flex items-center justify-between gap-2 rounded-md px-2 py-1 text-xs leading-tight transition-colors duration-150 hover:bg-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-line-strong"
              >
                <span className="flex min-w-0 items-center gap-1.5 text-secondary-text group-hover:text-primary-text">
                  <span
                    className="h-2 w-2 shrink-0 rounded-[2px]"
                    style={{ backgroundColor: slice.color }}
                    aria-hidden="true"
                  />
                  <span className="truncate" title={slice.project}>
                    {slice.project}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums">
                  <span className="text-muted-text">{formatCompact(slice.tokens)}</span>
                  <span className="w-10 text-right text-primary-text">
                    {formatShare(slice.percentage)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
