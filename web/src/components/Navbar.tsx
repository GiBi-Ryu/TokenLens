import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Check, ChevronDown, Power, RefreshCw, Search, Settings } from "lucide-react";
import { normalizeLegacyAgentId } from "@tokenlens/shared";
import {
  AGENT_LABELS,
  AGENT_SHORT_LABELS,
  type AgentFilter,
  type DateRangeFilter,
} from "../lib/data";
import { AgentDot, Kbd, LogoMark } from "./ui";

export type AppView = "overview" | "sessions" | "settings";

const DATE_OPTIONS: Array<{ value: DateRangeFilter; label: string; shortLabel: string }> = [
  { value: "7d", label: "Last 7 Days", shortLabel: "7d" },
  { value: "30d", label: "Last 30 Days", shortLabel: "30d" },
  { value: "90d", label: "Last 90 Days", shortLabel: "90d" },
  { value: "all", label: "All Time", shortLabel: "All" },
];

const CHIP_BASE =
  "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 py-1 text-xs leading-4 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-line-strong";

const TAB_BASE =
  "relative z-10 inline-flex h-7 items-center justify-center whitespace-nowrap rounded-md px-1.5 text-xs leading-4 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-line-strong sm:px-2 lg:px-2.5 lg:text-[13px]";

const FIT_SAFETY_BUFFER = 4;

function chipClass(active: boolean): string {
  return `${CHIP_BASE} ${
    active
      ? "border-line-strong bg-hover font-medium text-primary-text"
      : "border-line bg-well text-secondary-text hover:bg-hover hover:text-primary-text"
  }`;
}

function tabClass(active: boolean): string {
  return `${TAB_BASE} ${
    active
      ? "font-medium text-primary-text"
      : "text-secondary-text hover:text-primary-text"
  }`;
}

function agentShortLabel(agent: string): string {
  return AGENT_SHORT_LABELS[agent] ?? AGENT_LABELS[agent] ?? "Other";
}

function agentFullLabel(agent: string): string {
  return AGENT_LABELS[agent] ?? AGENT_SHORT_LABELS[agent] ?? "Other";
}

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
  /** Detected/active agents to show inline (deduped by canonical id). */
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
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [stripFit, setStripFit] = useState({ visibleCount: 0, overflowActive: false });
  const [stripMeasured, setStripMeasured] = useState(false);
  const [tabIndicator, setTabIndicator] = useState({ left: 0, width: 0, ready: false });
  const [overflowMenuLeft, setOverflowMenuLeft] = useState(0);

  const stopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dateRef = useRef<HTMLDivElement>(null);
  const middleRef = useRef<HTMLDivElement>(null);
  const tabTrackRef = useRef<HTMLElement>(null);
  const tabRefs = useRef<Record<AppView, HTMLButtonElement | null>>({
    overview: null,
    sessions: null,
    settings: null,
  });
  const stripRef = useRef<HTMLDivElement>(null);
  const agentsBtnRef = useRef<HTMLButtonElement>(null);
  const allMeasureRef = useRef<HTMLSpanElement>(null);
  const agentMeasureRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const overflowMeasureRef = useRef<HTMLSpanElement>(null);
  const activeOverflowMeasureRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const overflowTriggerRef = useRef<HTMLButtonElement>(null);
  const overflowMenuRef = useRef<HTMLDivElement>(null);
  const overflowItemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const activeDateOption = DATE_OPTIONS.find((o) => o.value === dateRange) ?? DATE_OPTIONS[1]!;
  const activeDateLabel = activeDateOption.label;

  const activeAgentFilter = useMemo(() => {
    const raw = String(agentFilter ?? "all").trim();
    if (!raw || raw.toLowerCase() === "all") return "all";
    return normalizeLegacyAgentId(raw) ?? raw;
  }, [agentFilter]);

  // Strictly dedupe by canonical agent id; preserve active-then-detected order.
  const agentIds = useMemo(() => {
    const seen = new Set<string>();
    const ids: string[] = [];
    const add = (raw: string | undefined) => {
      if (!raw) return;
      const normalized = normalizeLegacyAgentId(raw) ?? raw.trim();
      if (!normalized || normalized.toLowerCase() === "all" || seen.has(normalized)) return;
      seen.add(normalized);
      ids.push(normalized);
    };
    for (const raw of topAgents ?? []) add(raw);
    for (const raw of detectedAgents ?? []) add(raw);
    if (activeAgentFilter !== "all") add(activeAgentFilter);
    return ids;
  }, [topAgents, detectedAgents, activeAgentFilter]);

  const detectedAgentTitle = useMemo(() => {
    const seen = new Set<string>();
    const names: string[] = [];
    for (const raw of detectedAgents ?? []) {
      const id = normalizeLegacyAgentId(raw) ?? raw.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      names.push(agentFullLabel(id));
    }
    return names.length > 0 ? `Detected agents: ${names.join(", ")}` : "No local agents detected";
  }, [detectedAgents]);

  const measureTabIndicator = useCallback(() => {
    if (view === "settings") return;
    const track = tabTrackRef.current;
    const activeTab = tabRefs.current[view];
    if (!track || !activeTab) return;
    const trackRect = track.getBoundingClientRect();
    const activeRect = activeTab.getBoundingClientRect();
    if (activeRect.width <= 0 || trackRect.width <= 0) return;
    const left = activeRect.left - trackRect.left - track.clientLeft;
    const width = activeRect.width;
    setTabIndicator((current) => {
      if (
        current.ready &&
        Math.abs(current.left - left) < 0.25 &&
        Math.abs(current.width - width) < 0.25
      ) {
        return current;
      }
      return { left, width, ready: true };
    });
  }, [view]);

  useLayoutEffect(() => {
    measureTabIndicator();
  }, [measureTabIndicator]);

  useEffect(() => {
    const track = tabTrackRef.current;
    if (!track) return;
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => measureTabIndicator())
        : null;
    observer?.observe(track);
    for (const tab of Object.values(tabRefs.current)) {
      if (tab) observer?.observe(tab);
    }
    window.addEventListener("resize", measureTabIndicator);
    let cancelled = false;
    if (typeof document !== "undefined" && document.fonts?.ready) {
      void document.fonts.ready
        .then(() => {
          if (!cancelled) measureTabIndicator();
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
      observer?.disconnect();
      window.removeEventListener("resize", measureTabIndicator);
    };
  }, [measureTabIndicator]);

  const visibleCount = stripMeasured
    ? Math.min(stripFit.visibleCount, agentIds.length)
    : agentIds.length;
  const visibleAgentIds = agentIds.slice(0, visibleCount);
  const overflowAgents = agentIds.slice(visibleCount);
  const activeAgentInOverflow =
    overflowAgents.length > 0 &&
    activeAgentFilter !== "all" &&
    overflowAgents.includes(activeAgentFilter);

  const measureStrip = useCallback(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const available = strip.clientWidth - FIT_SAFETY_BUFFER;
    if (available <= 0) return;

    const allWidth = allMeasureRef.current?.getBoundingClientRect().width ?? 0;
    const agentWidths = agentIds.map(
      (_, index) => agentMeasureRefs.current[index]?.getBoundingClientRect().width ?? 0,
    );
    const normalOverflowWidth =
      overflowMeasureRef.current?.getBoundingClientRect().width ?? 0;
    const activeOverflowWidths = agentIds.map(
      (_, index) =>
        activeOverflowMeasureRefs.current[index]?.getBoundingClientRect().width ?? 0,
    );
    const computedGap = Number.parseFloat(getComputedStyle(strip).columnGap || "0");
    const gap = Number.isFinite(computedGap) && computedGap > 0 ? computedGap : 4;
    const activeIndex = agentIds.indexOf(activeAgentFilter);
    const agentsWidth = onOpenAgents && agentsBtnRef.current
      ? agentsBtnRef.current.getBoundingClientRect().width + gap + 4
      : 0;

    const allAgentsWidth =
      allWidth + agentWidths.reduce((sum, width) => sum + gap + width, 0) + agentsWidth;
    if (allAgentsWidth <= available) {
      setStripFit({ visibleCount: agentIds.length, overflowActive: false });
      setStripMeasured(true);
      return;
    }

    let nextFit = {
      visibleCount: 0,
      overflowActive: activeIndex >= 0,
    };
    for (let count = agentIds.length - 1; count >= 0; count -= 1) {
      const prefixWidth = agentWidths
        .slice(0, count)
        .reduce((sum, width) => sum + gap + width, 0);
      const activeOverflow = activeIndex >= 0 && activeIndex >= count;
      const triggerWidth = activeOverflow
        ? Math.max(
            normalOverflowWidth,
            activeOverflowWidths[activeIndex] ?? normalOverflowWidth,
          )
        : normalOverflowWidth;
      const totalWidth = allWidth + prefixWidth + gap + triggerWidth + agentsWidth;
      if (totalWidth <= available) {
        nextFit = { visibleCount: count, overflowActive: activeOverflow };
        break;
      }
    }
    setStripFit(nextFit);
    setStripMeasured(true);
  }, [agentIds, activeAgentFilter, onOpenAgents]);

  useLayoutEffect(() => {
    measureStrip();
  }, [measureStrip]);

  const updateOverflowMenuPosition = useCallback(() => {
    const middle = middleRef.current;
    const trigger = overflowTriggerRef.current;
    if (!middle || !trigger) return;
    const middleRect = middle.getBoundingClientRect();
    const triggerRect = trigger.getBoundingClientRect();
    const maxLeft = Math.max(0, middleRect.width - 208);
    const left = Math.max(0, Math.min(triggerRect.left - middleRect.left, maxLeft));
    setOverflowMenuLeft(left);
  }, []);

  useEffect(() => {
    if (!overflowOpen) return;
    updateOverflowMenuPosition();
    window.addEventListener("resize", updateOverflowMenuPosition);
    return () => window.removeEventListener("resize", updateOverflowMenuPosition);
  }, [overflowOpen, overflowAgents.length, updateOverflowMenuPosition]);

  useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => measureStrip())
        : null;
    observer?.observe(strip);
    window.addEventListener("resize", measureStrip);
    let cancelled = false;
    if (typeof document !== "undefined" && document.fonts?.ready) {
      void document.fonts.ready
        .then(() => {
          if (!cancelled) measureStrip();
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
      observer?.disconnect();
      window.removeEventListener("resize", measureStrip);
    };
  }, [measureStrip]);

  useEffect(() => {
    if (overflowAgents.length === 0) setOverflowOpen(false);
  }, [overflowAgents.length]);

  useEffect(() => {
    if (!overflowOpen) return;
    const targetIndex = overflowAgents.findIndex((id) => id === activeAgentFilter);
    const target = overflowItemRefs.current[targetIndex >= 0 ? targetIndex : 0];
    target?.focus();
  }, [overflowOpen, activeAgentFilter, overflowAgents.length]);

  useEffect(() => {
    if (!overflowOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (overflowTriggerRef.current?.contains(target)) return;
      if (overflowMenuRef.current?.contains(target)) return;
      setOverflowOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOverflowOpen(false);
        overflowTriggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [overflowOpen]);

  useEffect(() => {
    if (!dateOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (dateRef.current && !dateRef.current.contains(event.target as Node)) {
        setDateOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDateOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [dateOpen]);

  useEffect(
    () => () => {
      if (stopTimer.current) clearTimeout(stopTimer.current);
    },
    [],
  );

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

  const handleOverflowMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const items = overflowAgents
      .map((_, index) => overflowItemRefs.current[index])
      .filter((item): item is HTMLButtonElement => item !== null);
    if (items.length === 0) return;
    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      items[(currentIndex + 1 + items.length) % items.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      items[(currentIndex - 1 + items.length) % items.length]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items[items.length - 1]?.focus();
    } else if (event.key === "Escape") {
      event.preventDefault();
      setOverflowOpen(false);
      overflowTriggerRef.current?.focus();
    }
  };

  const selectOverflowAgent = (agent: string) => {
    onAgentFilterChange(agent);
    setOverflowOpen(false);
    window.requestAnimationFrame(() => overflowTriggerRef.current?.focus());
  };

  const stopButton = onStopServer ? (
    <button
      type="button"
      onClick={handleStopClick}
      disabled={stoppingServer}
      aria-label={stopArmed ? "Confirm stop TokenLens server" : "Stop TokenLens server"}
      title={
        stopArmed
          ? "Click again to stop the TokenLens server"
          : "Stop the background TokenLens server"
      }
      className={`inline-flex h-8 w-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border text-xs transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-60 xl:w-auto xl:px-2.5 ${
        stopArmed
          ? "border-line-strong bg-hover text-err"
          : "border-line bg-well text-secondary-text hover:bg-hover hover:text-primary-text"
      }`}
    >
      <Power size={14} strokeWidth={1.5} aria-hidden="true" />
      <span className="hidden xl:inline">
        {stoppingServer ? "Stopping…" : stopArmed ? "Confirm stop" : "Stop Server"}
      </span>
    </button>
  ) : null;

  const refreshTitle = isDemoMode
    ? "Demo dataset — refresh unavailable"
    : onRefresh
      ? "Refresh local sessions"
      : "Refresh unavailable";

  const overflowTriggerLabel = activeAgentInOverflow
    ? `${agentShortLabel(activeAgentFilter)} +${overflowAgents.length}`
    : `+${overflowAgents.length}`;

  const renderAgentChip = (agent: string, keySuffix = "desktop") => {
    const active = activeAgentFilter === agent;
    return (
      <button
        key={`${agent}-${keySuffix}`}
        type="button"
        onClick={() => onAgentFilterChange(agent)}
        aria-pressed={active}
        className={chipClass(active)}
      >
        <AgentDot agent={agent} />
        <span>{agentShortLabel(agent)}</span>
      </button>
    );
  };

  return (
    <header className="sticky top-0 z-40 shrink-0 border-b border-line bg-canvas">
      <div className="mx-auto flex h-12 w-full max-w-[1600px] items-center gap-2 px-3 xl:gap-3 xl:px-4">
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => onViewChange("overview")}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center gap-2 rounded-md text-primary-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-line-strong sm:w-auto sm:justify-start"
            aria-label="TokenLens overview"
            title={isDemoMode ? "TokenLens · Demo dataset" : "TokenLens"}
          >
            <LogoMark className="h-4 w-4 text-primary-text" />
            <span className="hidden text-sm font-semibold tracking-[-0.01em] sm:inline">
              TokenLens
            </span>
          </button>
          <nav
            ref={tabTrackRef}
            className="relative inline-flex items-center rounded-lg border border-line bg-sidebar p-0.5"
            aria-label="Primary"
          >
            <span
              aria-hidden="true"
              className={`tokenlens-tab-indicator pointer-events-none absolute inset-y-0.5 left-0 z-0 rounded-md border border-accent-border bg-accent-soft shadow-[0_0_12px_var(--tl-accent-glow)] ${
                tabIndicator.ready ? "" : "opacity-0"
              } ${view === "settings" ? "opacity-0" : "opacity-100"}`}
              style={{
                width: tabIndicator.width,
                transform: `translateX(${tabIndicator.left}px)`,
              }}
            />
            {(["overview", "sessions"] as AppView[]).map((tab) => {
              const active = view === tab;
              return (
                <button
                  key={tab}
                  ref={(element) => {
                    tabRefs.current[tab] = element;
                  }}
                  type="button"
                  onClick={() => onViewChange(tab)}
                  aria-current={active ? "page" : undefined}
                  className={tabClass(active)}
                >
                  <span className="capitalize">{tab}</span>
                </button>
              );
            })}
          </nav>
          <span className="hidden h-4 w-px bg-line lg:block" aria-hidden="true" />
        </div>

        {/* Desktop agent filter strip: measured dynamically from real widths. */}
        <div
          ref={middleRef}
          className="relative hidden min-w-0 flex-1 items-center justify-start gap-1.5 lg:flex"
          role="group"
          aria-label="Filter by agent"
        >
          <div
            ref={stripRef}
            className="flex min-w-0 flex-1 items-center justify-start gap-1.5 overflow-hidden"
          >
            <button
              type="button"
              onClick={() => onAgentFilterChange("all")}
              aria-pressed={activeAgentFilter === "all"}
              className={chipClass(activeAgentFilter === "all")}
            >
              All
            </button>
            {visibleAgentIds.map((agent) => renderAgentChip(agent))}
            {overflowAgents.length > 0 && (
              <button
                ref={overflowTriggerRef}
                type="button"
                onClick={() => {
                  updateOverflowMenuPosition();
                  setOverflowOpen((open) => !open);
                }}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown") {
                    event.preventDefault();
                    updateOverflowMenuPosition();
                    setOverflowOpen(true);
                  } else if (event.key === "Escape") {
                    setOverflowOpen(false);
                  }
                }}
                aria-haspopup="menu"
                aria-expanded={overflowOpen}
                aria-controls="agent-overflow-menu"
                aria-label={
                  activeAgentInOverflow
                    ? `Active agent ${agentShortLabel(activeAgentFilter)}. Show ${overflowAgents.length} more agents`
                    : `Show ${overflowAgents.length} more agents`
                }
                title={
                  activeAgentInOverflow
                    ? `Active: ${agentFullLabel(activeAgentFilter)}`
                    : "More agents"
                }
                className={chipClass(activeAgentInOverflow)}
              >
                {activeAgentInOverflow && <AgentDot agent={activeAgentFilter} />}
                <span>{overflowTriggerLabel}</span>
              </button>
            )}
            {onOpenAgents && (
              <button
                ref={agentsBtnRef}
                type="button"
                onClick={() => onOpenAgents()}
                className="ml-1 flex shrink-0 items-center whitespace-nowrap border-l border-line py-1 pl-2 pr-1 text-xs leading-4 text-secondary-text transition-colors duration-150 hover:text-primary-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-line-strong"
                title={detectedAgentTitle}
                aria-haspopup="dialog"
              >
                Agents ({activeAgentCount ?? 0}/53)
              </button>
            )}
          </div>

          {overflowOpen && overflowAgents.length > 0 && (
            <div
              ref={overflowMenuRef}
              id="agent-overflow-menu"
              role="menu"
              aria-label="More agents"
              onKeyDown={handleOverflowMenuKeyDown}
              style={{ left: overflowMenuLeft }}
              className="scroll-thin absolute top-[calc(100%+8px)] z-50 w-max min-w-[196px] max-w-[280px] overflow-y-auto rounded-lg border border-line-strong bg-card p-1 shadow-[var(--tl-shadow-popover)]"
            >
              {overflowAgents.map((agent, index) => {
                const active = activeAgentFilter === agent;
                return (
                  <button
                    key={agent}
                    ref={(element) => {
                      overflowItemRefs.current[index] = element;
                    }}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    tabIndex={-1}
                    onClick={() => selectOverflowAgent(agent)}
                    className={`flex w-full items-center justify-between gap-3 whitespace-nowrap rounded px-2.5 py-1.5 text-left text-xs leading-4 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-line-strong ${
                      active
                        ? "bg-hover font-medium text-primary-text"
                        : "text-secondary-text hover:bg-hover hover:text-primary-text"
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <AgentDot agent={agent} />
                      <span>{agentFullLabel(agent)}</span>
                    </span>
                    {active && (
                      <Check size={14} strokeWidth={1.5} className="shrink-0 text-ok" />
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {/* Offscreen measurement mirror for complete, unclipped chip widths. */}
          <div
            className="pointer-events-none invisible absolute left-0 top-0 h-0 w-0 overflow-hidden"
            aria-hidden="true"
          >
            <div className="flex w-max items-center gap-1.5 whitespace-nowrap">
              <span ref={allMeasureRef} className={chipClass(true)}>
                All
              </span>
              {agentIds.map((agent, index) => (
                <span
                  key={`measure-${agent}`}
                  ref={(element) => {
                    agentMeasureRefs.current[index] = element;
                  }}
                  className={chipClass(true)}
                >
                  <AgentDot agent={agent} />
                  <span>{agentShortLabel(agent)}</span>
                </span>
              ))}
              <span ref={overflowMeasureRef} className={chipClass(false)}>
                +{agentIds.length}
              </span>
              {agentIds.map((agent, index) => (
                <span
                  key={`measure-active-${agent}`}
                  ref={(element) => {
                    activeOverflowMeasureRefs.current[index] = element;
                  }}
                  className={chipClass(true)}
                >
                  <AgentDot agent={agent} />
                  <span>
                    {agentShortLabel(agent)} +{agentIds.length}
                  </span>
                </span>
              ))}
            </div>
          </div>
        </div>

        {/* Right utilities */}
        <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-1.5 xl:gap-2">
          <div className="relative shrink-0" ref={dateRef}>
            <button
              type="button"
              onClick={() => setDateOpen((value) => !value)}
              aria-haspopup="menu"
              aria-expanded={dateOpen}
              aria-label={`Date range: ${activeDateLabel}`}
              className="flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-line bg-well px-2 text-xs text-secondary-text transition-colors duration-150 hover:bg-hover hover:text-primary-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-line-strong sm:gap-1.5 sm:px-2.5"
            >
              <span className="hidden sm:inline">{activeDateLabel}</span>
              <span className="sm:hidden">{activeDateOption.shortLabel}</span>
              <ChevronDown size={14} strokeWidth={1.5} className="shrink-0 text-muted-text" />
            </button>
            {dateOpen && (
              <div
                role="menu"
                className="absolute right-0 top-[calc(100%+8px)] z-50 w-44 rounded-lg border border-line-strong bg-card p-1 shadow-[var(--tl-shadow-popover)]"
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
                      className={`flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-xs transition-colors duration-150 ${
                        active
                          ? "bg-hover text-primary-text"
                          : "text-secondary-text hover:bg-hover hover:text-primary-text"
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
            aria-label="Search sessions, tool commands, and files (Control K)"
            title="Search (Ctrl K)"
            className="flex h-8 w-8 shrink-0 items-center justify-center gap-2 rounded-lg border border-line bg-well px-0 text-muted-text transition-colors duration-150 hover:border-line-strong hover:text-secondary-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-line-strong xl:w-36 xl:justify-between xl:px-2.5 2xl:w-52"
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <Search size={14} strokeWidth={1.5} className="shrink-0" />
              <span className="hidden truncate text-xs xl:inline 2xl:hidden">Search</span>
              <span className="hidden truncate text-xs 2xl:inline">Search sessions...</span>
            </span>
            <span className="hidden shrink-0 xl:inline-flex">
              <Kbd>
                <span>Ctrl&nbsp;K</span>
              </Kbd>
            </span>
          </button>

          <button
            type="button"
            onClick={() => onRefresh?.()}
            disabled={!onRefresh || refreshing}
            aria-label={refreshTitle}
            title={refreshTitle}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-well text-secondary-text transition-colors duration-150 hover:bg-hover hover:text-primary-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-line-strong disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RefreshCw
              size={14}
              strokeWidth={1.5}
              aria-hidden="true"
              className={refreshing && onRefresh ? "animate-spin" : undefined}
            />
          </button>

          <div className="group relative shrink-0">
            <button
              type="button"
              onClick={() =>
                onViewChange(view === "settings" ? "overview" : "settings")
              }
              aria-label="Settings"
              aria-pressed={view === "settings"}
              title="Settings"
              className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-line-strong ${
                view === "settings"
                  ? "border-accent-border bg-accent-soft text-accent"
                  : "border-line bg-well text-secondary-text hover:bg-hover hover:text-primary-text"
              }`}
            >
              <Settings size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
            <span
              role="tooltip"
              aria-hidden="true"
              className="pointer-events-none absolute left-1/2 top-[calc(100%+6px)] z-50 -translate-x-1/2 whitespace-nowrap rounded-md border border-line-strong bg-card px-2 py-1 text-[11px] leading-4 text-primary-text opacity-0 shadow-[var(--tl-shadow-popover)] transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100"
            >
              Settings
            </span>
          </div>

          {stopButton}
        </div>
      </div>

      {/* Compact secondary agent strip below lg. All + Agents stay pinned; chips scroll horizontally. */}
      <div
        className="flex min-w-0 items-center gap-2 border-t border-line bg-canvas px-3 py-1.5 lg:hidden"
        role="group"
        aria-label="Filter by agent"
      >
        <button
          type="button"
          onClick={() => onAgentFilterChange("all")}
          aria-pressed={activeAgentFilter === "all"}
          className={chipClass(activeAgentFilter === "all")}
        >
          All
        </button>
        <div className="min-w-0 flex-1 overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <div className="flex w-max items-center gap-1.5">
            {agentIds.map((agent) => renderAgentChip(agent, "mobile"))}
          </div>
        </div>
        {onOpenAgents && (
          <button
            type="button"
            onClick={() => onOpenAgents()}
            className="ml-1 flex shrink-0 items-center whitespace-nowrap border-l border-line py-1 pl-2 pr-1 text-xs leading-4 text-secondary-text transition-colors duration-150 hover:text-primary-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-line-strong"
            title={detectedAgentTitle}
            aria-haspopup="dialog"
          >
            Agents ({activeAgentCount ?? 0}/53)
          </button>
        )}
      </div>
    </header>
  );
}
