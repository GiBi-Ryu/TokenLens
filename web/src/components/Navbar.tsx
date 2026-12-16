import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Power, RefreshCw, Search } from "lucide-react";
import {
  AGENT_ORDER,
  AGENT_SHORT_LABELS,
  type AgentFilter,
  type DateRangeFilter,
} from "../lib/data";
import { AgentDot, Kbd, LogoMark } from "./ui";

export type AppView = "overview" | "sessions";

const DATE_OPTIONS: Array<{ value: DateRangeFilter; label: string }> = [
  { value: "7d", label: "Last 7 Days" },
  { value: "30d", label: "Last 30 Days" },
  { value: "90d", label: "Last 90 Days" },
  { value: "all", label: "All Time" },
];

interface NavbarProps {
  view: AppView;
  onViewChange: (view: AppView) => void;
  agentFilter: AgentFilter;
  onAgentFilterChange: (agent: AgentFilter) => void;
  dateRange: DateRangeFilter;
  onDateRangeChange: (range: DateRangeFilter) => void;
  onOpenPalette: () => void;
  /** True in demo/fallback mode; false when rendering live local sessions. */
  isDemoMode: boolean;
  /** Rescan local logs (`POST /api/refresh`) and reload sessions in place. */
  onRefresh?: (() => void) | undefined;
  refreshing?: boolean;
  /** Top active/detected agents to show inline (max 5 pills). */
  topAgents?: string[] | undefined;
  /** Locally detected agents (active or detected with unavailable usage) for the registry trigger. */
  detectedAgents?: string[] | undefined;
  activeAgentCount?: number | undefined;
  onOpenAgents?: (() => void) | undefined;
  /** Stop the background daemon (CLI mode only; hidden in dev/demo-env). */
  onStopServer?: (() => void) | undefined;
  stoppingServer?: boolean;
}

export function Navbar({
  view,
  onViewChange,
  agentFilter,
  onAgentFilterChange,
  dateRange,
  onDateRangeChange,
  onOpenPalette,
  isDemoMode,
  onRefresh,
  refreshing = false,
  topAgents,
  detectedAgents,
  activeAgentCount,
  onOpenAgents,
  onStopServer,
  stoppingServer = false,
}: NavbarProps) {
  const [dateOpen, setDateOpen] = useState(false);
  const [stopArmed, setStopArmed] = useState(false);
  const stopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dateRef = useRef<HTMLDivElement>(null);
  const activeDateLabel = DATE_OPTIONS.find((o) => o.value === dateRange)?.label ?? "All Time";

  useEffect(() => () => {
    if (stopTimer.current) clearTimeout(stopTimer.current);
  }, []);

  const handleStopClick = () => {
    if (!onStopServer || stoppingServer) return;
    if (!stopArmed) {
      setStopArmed(true);
      if (stopTimer.current) clearTimeout(stopTimer.current);
      stopTimer.current = setTimeout(() => setStopArmed(false), 3_000);
      return;
    }
    if (stopTimer.current) clearTimeout(stopTimer.current);
    setStopArmed(false);
    onStopServer();
  };

  const stopButton = onStopServer ? (
    <button
      type="button"
      onClick={handleStopClick}
      disabled={stoppingServer}
      aria-label="Stop TokenLens server"
      title={stopArmed ? "Click again to stop the TokenLens server" : "Stop the background TokenLens server"}
      className={`hidden h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-60 md:inline-flex ${
        stopArmed
          ? "border-line-strong bg-hover text-err"
          : "border-line bg-well text-secondary-text hover:bg-hover hover:text-primary-text"
      }`}
    >
      <Power size={14} strokeWidth={1.5} aria-hidden="true" />
      <span>{stoppingServer ? "Stopping…" : stopArmed ? "Confirm stop" : "Stop Server"}</span>
    </button>
  ) : null;

  useEffect(() => {
    if (!dateOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (dateRef.current && !dateRef.current.contains(e.target as Node)) setDateOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDateOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [dateOpen]);

  const inlineAgents = (topAgents && topAgents.length ? topAgents : [...AGENT_ORDER]).slice(0, 5);
  const agentOptions: Array<{ value: AgentFilter; label: string }> = [
    { value: "all", label: "All" },
    ...inlineAgents.map((agent) => ({ value: agent as AgentFilter, label: AGENT_SHORT_LABELS[agent] ?? agent })),
  ];
  const detectedIds = (detectedAgents ?? []).filter(Boolean);
  const shownDetectedAgents = detectedIds.slice(0, 2);
  const detectedOverflow = Math.max(0, detectedIds.length - shownDetectedAgents.length);
  const detectedNames = detectedIds.map((id) => AGENT_SHORT_LABELS[id] ?? id);
  const detectedSummary = detectedNames.length > 0
    ? `Detected: ${detectedNames.join(", ")}`
    : "No local agents detected";

  return (
    <header className="sticky top-0 z-40 shrink-0 border-b border-line bg-canvas lg:h-[52px]">
      <div className="mx-auto flex h-[52px] w-full max-w-[1440px] items-center justify-between gap-3 px-4 sm:px-6">
        <div className="flex h-full shrink-0 items-center gap-4">
          <button
            type="button"
            onClick={() => onViewChange("overview")}
            className="flex items-center gap-2 text-primary-text"
            aria-label="TokenLens home"
          >
            <LogoMark className="h-4 w-4 text-primary-text" />
            <span className="text-[15px] font-semibold tracking-[-0.01em]">TokenLens</span>
          </button>
          <div className="hidden h-4 w-px bg-line sm:block" aria-hidden="true" />
          <nav className="hidden h-full items-center gap-5 md:flex" aria-label="Primary">
            {(["overview", "sessions"] as AppView[]).map((tab) => {
              const active = view === tab;
              return (
                <button
                  key={tab}
                  type="button"
                  onClick={() => onViewChange(tab)}
                  aria-current={active ? "page" : undefined}
                  className={`relative flex h-full items-center text-[13px] transition-colors duration-150 ${
                    active ? "font-medium text-primary-text" : "text-secondary-text hover:text-primary-text"
                  }`}
                >
                  <span className="capitalize">{tab}</span>
                  {active && (
                    <span className="absolute inset-x-0 bottom-0 h-[2px] bg-ok" aria-hidden="true" />
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Center segmented agent filter (desktop) */}
        <div
          className="hidden min-w-0 items-center gap-0.5 rounded-lg border border-line bg-well p-0.5 lg:flex"
          role="group"
          aria-label="Filter by agent"
        >
          {agentOptions.map((option) => {
            const active = agentFilter === option.value;
            return (
              <button
                key={option.value}
                type="button"
                onClick={() => onAgentFilterChange(option.value)}
                aria-pressed={active}
                className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded px-2 py-1 text-[12px] leading-4 transition-colors duration-150 ${
                  active
                    ? "bg-hover font-medium text-primary-text"
                    : "text-secondary-text hover:bg-hover hover:text-primary-text"
                }`}
              >
                {option.value !== "all" && <AgentDot agent={option.value} />}
                <span>{option.label}</span>
              </button>
            );
          })}
          {onOpenAgents && (
            <button
              type="button"
              onClick={() => onOpenAgents()}
              className="flex min-w-0 items-center gap-2 rounded px-2 py-1 text-[12px] leading-4 text-secondary-text transition-colors duration-150 hover:bg-hover hover:text-primary-text"
              aria-label={`Open agents registry — Agents (${activeAgentCount ?? 0}/53). ${detectedSummary}.`}
              title={`${detectedSummary} · ${activeAgentCount ?? 0} active / 53 recognized`}
            >
              <span className="sr-only">{detectedSummary}</span>
              {detectedAgents !== undefined && (
                <>
                  <span className="flex min-w-0 items-center gap-1.5 overflow-hidden" aria-hidden="true">
                    {shownDetectedAgents.map((id) => (
                      <span key={id} className="inline-flex shrink-0 items-center gap-1 text-[11px] text-secondary-text">
                        <AgentDot agent={id} />
                        <span className="max-w-[64px] truncate">{AGENT_SHORT_LABELS[id] ?? id}</span>
                      </span>
                    ))}
                    {detectedOverflow > 0 && (
                      <span className="shrink-0 font-mono text-[11px] text-muted-text tabular-nums">+{detectedOverflow}</span>
                    )}
                    {detectedIds.length === 0 && (
                      <span className="shrink-0 text-[11px] text-muted-text">None</span>
                    )}
                  </span>
                  <span className="h-3 w-px shrink-0 bg-line" aria-hidden="true" />
                </>
              )}
              <span className="shrink-0 whitespace-nowrap">Agents ({activeAgentCount ?? 0}/53)</span>
            </button>
          )}
        </div>

        {/* Right controls */}
        <div className="flex shrink-0 items-center gap-2 xl:gap-2.5">
          <div className="relative" ref={dateRef}>
            <button
              type="button"
              onClick={() => setDateOpen((v) => !v)}
              aria-haspopup="menu"
              aria-expanded={dateOpen}
              className="hidden h-8 items-center gap-1.5 rounded-lg border border-line bg-well px-2.5 text-[12px] text-secondary-text transition-colors duration-150 hover:bg-hover hover:text-primary-text sm:flex"
            >
              <span>{activeDateLabel}</span>
              <ChevronDown size={15} strokeWidth={1.5} className="text-muted-text" />
            </button>
            {dateOpen && (
              <div
                role="menu"
                className="absolute right-0 top-[calc(100%+8px)] z-50 w-44 rounded-lg border border-line-strong bg-card p-1 shadow-[0_16px_40px_rgba(0,0,0,0.6)]"
              >
                {DATE_OPTIONS.map((option) => {
                  const active = dateRange === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="menuitemradio"
                      aria-checked={active}
                      onClick={() => {
                        onDateRangeChange(option.value);
                        setDateOpen(false);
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

          <button
            type="button"
            onClick={onOpenPalette}
            className="flex h-8 w-44 items-center justify-between gap-3 rounded-lg border border-line bg-well px-2.5 text-[12px] text-muted-text transition-colors duration-150 hover:border-line-strong hover:text-secondary-text md:w-48"
            aria-label="Search sessions, tool commands, and files (Control K)"
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <Search size={14} strokeWidth={1.5} className="shrink-0" />
              <span className="truncate">Search sessions...</span>
            </span>
            <Kbd>
              <span>Ctrl&nbsp;K</span>
            </Kbd>
          </button>

          {isDemoMode ? (
            <>
              <span className="hidden h-8 items-center gap-1.5 rounded-lg border border-line bg-well px-2.5 text-[12px] text-secondary-text sm:inline-flex">
                <span className="h-1.5 w-1.5 rounded-full bg-warn" aria-hidden="true" />
                <span>Demo Mode</span>
              </span>
              {stopButton}
            </>
          ) : (
            <>
              {onRefresh && (
                <button
                  type="button"
                  onClick={() => onRefresh()}
                  disabled={refreshing}
                  aria-label="Refresh local sessions"
                  title="Refresh local sessions"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-line bg-well text-secondary-text transition-colors duration-150 hover:bg-hover hover:text-primary-text disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <RefreshCw
                    size={14}
                    strokeWidth={1.5}
                    className={refreshing ? "animate-spin" : undefined}
                  />
                </button>
              )}
              {stopButton}
            </>
          )}
        </div>
      </div>

      {/* Mobile tab + agent row */}
      <div className="flex items-center gap-1 overflow-x-auto border-t border-line bg-canvas px-4 py-1.5 lg:hidden">
        {(["overview", "sessions"] as AppView[]).map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => onViewChange(tab)}
            className={`rounded px-2.5 py-1 text-[12px] capitalize ${
              view === tab ? "bg-hover font-medium text-primary-text" : "text-secondary-text"
            }`}
          >
            {tab === "overview" ? "Overview" : "Sessions"}
          </button>
        ))}
        <span className="mx-1 h-4 w-px bg-line" aria-hidden="true" />
        {agentOptions.map((option) => (
          <button
            key={option.value}
            type="button"
            onClick={() => onAgentFilterChange(option.value)}
            aria-pressed={agentFilter === option.value}
            className={`flex shrink-0 items-center gap-1.5 rounded px-2 py-1 text-[12px] ${
              agentFilter === option.value
                ? "bg-hover font-medium text-primary-text"
                : "text-secondary-text"
            }`}
          >
            {option.value !== "all" && <AgentDot agent={option.value} />}
            {option.label}
          </button>
        ))}
        {onOpenAgents && (
          <button
            type="button"
            onClick={() => onOpenAgents()}
            className="ml-auto flex shrink-0 items-center gap-1.5 rounded px-2 py-1 text-[12px] text-secondary-text"
            aria-label={`Open agents registry — Agents (${activeAgentCount ?? 0}/53). ${detectedSummary}.`}
          >
            <span className="sr-only">{detectedSummary}</span>
            <span>Agents ({activeAgentCount ?? 0}/53)</span>
          </button>
        )}
      </div>
    </header>
  );
}
