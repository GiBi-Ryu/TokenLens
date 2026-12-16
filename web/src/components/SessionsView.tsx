import { useEffect, useMemo, useRef, useState } from "react";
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
  Brain,
  Check,
  ChevronRight,
  Copy,
  FileText,
  Flame,
  PanelRight,
  Search,
  Terminal,
} from "lucide-react";
import type { AgentSession, SessionMessage, ToolCall } from "@tokenlens/shared";
import {
  AGENT_ORDER,
  AGENT_SHORT_LABELS,
  getContextPoints,
  getPeakInfo,
  getSessionById,
  getSessions,
  getSpikeInfo,
  isHotFile,
  isSpikeMessage,
  turnCount,
  turnNumberForMessage,
  type AgentFilter,
  type ContextPoint,
} from "../lib/data";
import {
  formatCompact,
  formatNumber,
  formatPercent,
  formatUsd,
  pluralize,
  sessionToMarkdown,
  formatClockTime,
} from "../lib/format";
import { AgentDot, AgentPill } from "./ui";

interface SessionsViewProps {
  sessions: AgentSession[];
  agentFilter: AgentFilter;
  onAgentFilterChange: (agent: AgentFilter) => void;
  selectedSessionId: string;
  onSelectSession: (sessionId: string) => void;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
  highlightMessageId: string | null;
  highlightToolId: string | null;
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
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors duration-150 hover:bg-hover"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full"
            style={{ backgroundColor: isError ? "#F43F5E" : "#10B981" }}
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
          <ChevronRight
            size={15}
            strokeWidth={1.5}
            className={`text-muted-text transition-transform duration-150 ${open ? "rotate-90" : ""}`}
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
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between px-3 py-2 text-left transition-colors duration-150 hover:bg-hover"
      >
        <span className="flex items-center gap-2 font-mono text-[11px] leading-4 text-secondary-text tabular-nums">
          <Brain size={14} strokeWidth={1.5} className="text-warn" />
          <span>
            Thinking{reasoningTokens > 0 ? ` · ${formatNumber(reasoningTokens)} reasoning tokens` : ""}
          </span>
        </span>
        <ChevronRight
          size={15}
          strokeWidth={1.5}
          className={`text-muted-text transition-transform duration-150 ${open ? "rotate-90" : ""}`}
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
    <div className="rounded-lg border border-line-strong bg-card px-3 py-2.5 shadow-[0_16px_40px_rgba(0,0,0,0.6)]">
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
    <section className="rounded-lg border border-line bg-card p-3.5" aria-label="Context window fill">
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
                  ? points.find((p) => p.label === String(s.activeLabel))
                  : undefined;
              const point = fromPayload ?? fromIndex ?? fromLabel;
              if (point) onSelectTurn(point.messageId);
            }}
          >
            <defs>
              <linearGradient id="contextFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#10B981" stopOpacity={0.28} />
                <stop offset="100%" stopColor="#10B981" stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} stroke="#222226" strokeDasharray="2 2" />
            <XAxis
              dataKey="label"
              axisLine={{ stroke: "#222226" }}
              tickLine={false}
              tick={{ fill: "#71717A", fontSize: 11, fontFamily: "JetBrains Mono, monospace" }}
              interval="preserveStartEnd"
            />
            <YAxis
              width={44}
              axisLine={false}
              tickLine={false}
              tick={{ fill: "#71717A", fontSize: 11, fontFamily: "JetBrains Mono, monospace" }}
              tickFormatter={(v) => formatCompact(Number(v))}
            />
            <Tooltip content={<ContextTooltip />} cursor={{ stroke: "#2E2E34", strokeDasharray: "3 3" }} />
            <Area
              type="stepAfter"
              dataKey="contextSize"
              stroke="#10B981"
              strokeWidth={2}
              fill="url(#contextFill)"
              dot={false}
              activeDot={{ r: 4, fill: "#10B981", stroke: "#111113", strokeWidth: 1.5 }}
              isAnimationActive={false}
            />
            {peak && (
              <ReferenceLine
                x={peak.label}
                stroke="#F59E0B"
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

export function SessionsView({
  sessions,
  agentFilter,
  onAgentFilterChange,
  selectedSessionId,
  onSelectSession,
  inspectorOpen,
  onToggleInspector,
  highlightMessageId,
  highlightToolId,
}: SessionsViewProps) {
  const [query, setQuery] = useState("");
  const [inspectorTab, setInspectorTab] = useState<"files" | "tools">("files");
  const [copied, setCopied] = useState(false);
  const [flashMessageId, setFlashMessageId] = useState<string | null>(null);
  const flashTimer = useRef<number | null>(null);

  const agentSessions = useMemo(
    () => getSessions({ agent: agentFilter }, sessions),
    [agentFilter, sessions],
  );
  const presentAgents = useMemo(() => {
    const present = [...new Set(sessions.map((s) => s.agent))];
    return [...AGENT_ORDER.filter((a) => present.includes(a)), ...present.filter((a) => !AGENT_ORDER.includes(a))];
  }, [sessions]);
  const sidebarSessions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return agentSessions;
    return agentSessions.filter((s) =>
      `${s.title} ${s.projectPath} ${s.primaryModel}`.toLowerCase().includes(q),
    );
  }, [agentSessions, query]);

  const selectedSession = getSessionById(selectedSessionId, sessions);
  const session: AgentSession | undefined =
    selectedSession && (agentFilter === "all" || selectedSession.agent === agentFilter)
      ? selectedSession
      : (agentSessions[0] ?? selectedSession);
  const effectiveSessionId = session?.id ?? selectedSessionId;

  useEffect(() => {
    setInspectorTab("files");
    setCopied(false);
  }, [effectiveSessionId]);

  const scrollToMessage = (messageId: string) => {
    const el = document.getElementById(`turn-${messageId}`);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
    setFlashMessageId(messageId);
    if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlashMessageId(null), 1900);
  };

  useEffect(() => {
    if (!highlightMessageId || !session || highlightMessageId === "") return;
    if (!session.messages.some((m) => m.id === highlightMessageId)) return;
    const raf = window.requestAnimationFrame(() => scrollToMessage(highlightMessageId));
    return () => window.cancelAnimationFrame(raf);
    // scrollToMessage is stable enough for this demo surface; re-run on target change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlightMessageId, effectiveSessionId]);

  useEffect(
    () => () => {
      if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    },
    [],
  );

  const handleCopyMarkdown = async () => {
    if (!session) return;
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

  if (!session) {
    return (
      <main className="mx-auto flex w-full max-w-[1440px] flex-col items-center justify-center gap-2 px-6 py-24 text-center">
        <p className="text-[15px] font-medium text-primary-text">No sessions for this agent</p>
        <p className="text-[13px] text-muted-text">Try the All filter in the sidebar or the top navigation.</p>
      </main>
    );
  }

  const turns = turnCount(session);
  const spike = getSpikeInfo(session);
  const failedTools = session.messages.reduce(
    (count, m) => count + m.toolCalls.filter((c) => c.status === "error").length,
    0,
  );
  const totalReads = session.filesTouched.reduce((n, f) => n + f.reads, 0);
  const totalEdits = session.filesTouched.reduce((n, f) => n + f.edits, 0);
  const totalToolCalls = session.messages.reduce((n, m) => n + m.toolCalls.length, 0);

  return (
    <div className="mx-auto flex w-full max-w-[1440px] flex-col bg-canvas lg:h-[calc(100vh-52px)] lg:flex-row lg:overflow-hidden">
      {/* Left pane — session list */}
      <aside className="flex w-full shrink-0 flex-col border-b border-line bg-sidebar lg:w-[272px] lg:border-b-0 lg:border-r lg:min-h-0" aria-label="Session list">
        <div className="shrink-0 space-y-2.5 border-b border-line p-3">
          <div className="relative flex items-center">
            <Search size={14} strokeWidth={1.5} className="pointer-events-none absolute left-2.5 text-muted-text" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter sessions..."
              aria-label="Filter sessions"
              className="h-7 w-full rounded border border-line bg-well pl-7 pr-2.5 text-[12px] leading-4 text-primary-text placeholder:text-muted-text focus:border-line-strong focus:outline-none"
            />
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-muted-text">Agents</span>
            <div className="flex items-center gap-1" role="group" aria-label="Filter sidebar by agent">
              <button
                type="button"
                onClick={() => onAgentFilterChange("all")}
                aria-pressed={agentFilter === "all"}
                title="All agents"
                className={`rounded border px-1.5 py-0.5 font-mono text-[11px] leading-4 transition-colors duration-150 ${
                  agentFilter === "all"
                    ? "border-line bg-hover text-primary-text"
                    : "border-transparent text-secondary-text hover:bg-hover"
                }`}
              >
                All
              </button>
              {presentAgents.map((agent) => {
                const active = agentFilter === agent;
                return (
                  <button
                    key={agent}
                    type="button"
                    onClick={() => onAgentFilterChange(agent)}
                    aria-pressed={active}
                    title={AGENT_SHORT_LABELS[agent]}
                    aria-label={`Filter by ${AGENT_SHORT_LABELS[agent]}`}
                    className={`flex h-5 w-5 items-center justify-center rounded border transition-colors duration-150 ${
                      active ? "border-line bg-hover" : "border-transparent hover:bg-hover"
                    }`}
                  >
                    <AgentDot agent={agent} />
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="scroll-thin flex-1 divide-y divide-line overflow-y-auto lg:min-h-0">
          {sidebarSessions.map((item) => {
            const active = item.id === session.id;
            const itemSpike = getSpikeInfo(item);
            const itemPeak = getPeakInfo(item);
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectSession(item.id)}
                aria-current={active ? "true" : undefined}
                className={`flex min-h-[68px] w-full flex-col justify-center gap-1.5 px-3.5 py-2.5 text-left transition-colors duration-150 ${
                  active ? "bg-hover" : "hover:bg-hover/60"
                }`}
                style={active ? { boxShadow: `inset 2px 0 0 0 ${itemSpike ? "#F59E0B" : "#10B981"}` } : undefined}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <AgentDot agent={item.agent} />
                  <span
                    className={`truncate text-[13px] leading-5 ${active ? "font-medium text-primary-text" : "text-secondary-text"}`}
                    title={item.title}
                  >
                    {item.title}
                  </span>
                </span>
                <span className="flex items-center justify-between gap-2 pl-3.5">
                  <span className="truncate font-mono text-[11px] leading-4 text-muted-text tabular-nums">
                    {formatCompact(item.totalTokens.total)} tok · {formatUsd(item.estimatedCostUsd)} · {turnCount(item)} turns
                  </span>
                  {itemSpike && itemPeak && (
                    <span className="shrink-0 rounded border border-warn/40 bg-warn/10 px-1.5 py-0.5 font-mono text-[11px] leading-3 text-warn tabular-nums">
                      {formatCompact(itemPeak.contextSize)} peak
                    </span>
                  )}
                </span>
              </button>
            );
          })}
          {sidebarSessions.length === 0 && (
            <p className="px-4 py-8 text-center text-[12px] leading-5 text-muted-text">
              No sessions match “{query}”.
            </p>
          )}
        </div>
      </aside>

      {/* Center pane — replay */}
      <main className="flex min-w-0 flex-1 flex-col bg-canvas lg:min-h-0" aria-label="Session replay">
        <div className="scroll-thin flex-1 overflow-y-visible lg:overflow-y-auto lg:min-h-0">
          <div className="sticky top-[52px] z-20 flex min-h-[64px] items-center justify-between gap-4 border-b border-line bg-canvas px-5 py-2.5 lg:top-0">
            <div className="flex min-w-0 flex-col gap-1">
              <div className="flex min-w-0 items-center gap-2.5">
                <AgentPill agent={session.agent} />
                <h1 className="truncate text-[15px] font-semibold leading-6 text-primary-text" title={session.title}>
                  {session.title}
                </h1>
              </div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] leading-4 text-muted-text tabular-nums">
                <span className="max-w-[260px] truncate text-secondary-text" title={session.projectPath}>
                  {session.projectPath}
                </span>
                <span aria-hidden="true">·</span>
                <span className="rounded border border-line bg-card px-1.5 py-0.5 text-secondary-text">
                  {session.primaryModel}
                </span>
                {(session.accounting ?? session.messages.find((m) => m.accounting)?.accounting) && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="rounded border border-line bg-card px-1.5 py-0.5 text-secondary-text">
                      {(session.accounting ?? session.messages.find((m) => m.accounting)?.accounting) === "locally-estimated" ? "Estimated" : "Provider-reported"}
                    </span>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <span>
                  {turns} turns · {formatNumber(session.totalTokens.total)} tokens · {formatUsd(session.estimatedCostUsd)}
                </span>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => void handleCopyMarkdown()}
                className="inline-flex h-[30px] items-center gap-1.5 rounded border border-line bg-card px-2.5 text-[12px] leading-4 text-secondary-text transition-colors duration-150 hover:bg-hover hover:text-primary-text"
              >
                {copied ? (
                  <Check size={14} strokeWidth={1.5} className="text-ok" />
                ) : (
                  <Copy size={14} strokeWidth={1.5} />
                )}
                <span>{copied ? "Copied" : "Copy Markdown"}</span>
              </button>
              <button
                type="button"
                onClick={onToggleInspector}
                aria-pressed={inspectorOpen}
                title="Toggle Files Inspector"
                aria-label="Toggle Files Inspector"
                className={`inline-flex h-[30px] w-[30px] items-center justify-center rounded border transition-colors duration-150 ${
                  inspectorOpen
                    ? "border-line-strong bg-hover text-primary-text"
                    : "border-line bg-card text-secondary-text hover:bg-hover hover:text-primary-text"
                }`}
              >
                <PanelRight size={16} strokeWidth={1.5} />
              </button>
            </div>
          </div>

          <div className="space-y-4 p-5">
            <ContextChart session={session} onSelectTurn={scrollToMessage} />

            <section className="flex flex-col gap-4" aria-label="Conversation timeline">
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
                          style={{ backgroundColor: isSpike ? "#F59E0B" : "#10B981" }}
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
            </section>
          </div>
        </div>
      </main>

      {/* Right pane — inspector */}
      {inspectorOpen && (
        <aside className="flex w-full shrink-0 flex-col border-t border-line bg-sidebar lg:w-[288px] lg:border-l lg:border-t-0 lg:min-h-0" aria-label="Session inspector">
          <div className="shrink-0 border-b border-line px-4 pt-3">
            <h2 className="mb-2 text-[13px] font-medium leading-5 text-primary-text">Session Inspector</h2>
            <div className="flex items-center gap-5" role="tablist" aria-label="Inspector panels">
              {(
                [
                  { value: "files", label: `Files (${session.filesTouched.length})` },
                  { value: "tools", label: `Tools (${totalToolCalls})` },
                ] as Array<{ value: "files" | "tools"; label: string }>
              ).map((tab) => {
                const active = inspectorTab === tab.value;
                return (
                  <button
                    key={tab.value}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setInspectorTab(tab.value)}
                    className={`border-b-2 pb-2 text-[12px] leading-4 transition-colors duration-150 tabular-nums ${
                      active
                        ? "border-ok font-medium text-primary-text"
                        : "border-transparent text-secondary-text hover:text-primary-text"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="shrink-0 border-b border-line bg-well px-4 py-2.5 font-mono text-[11px] leading-4 text-secondary-text tabular-nums">
            {session.filesTouched.length} files touched · {totalReads} reads · {totalEdits} edits · {failedTools} failed{" "}
            {pluralize(failedTools, "tool")}
          </div>

          <div className="scroll-thin flex-1 overflow-y-auto lg:min-h-0">
            {inspectorTab === "files" ? (
              <div className="divide-y divide-line">
                {[...session.filesTouched]
                  .sort((a, b) => b.edits - a.edits || b.reads - a.reads || a.path.localeCompare(b.path))
                  .map((file) => {
                    const hot = isHotFile(file);
                    const activity = file.reads + file.edits;
                    const maxActivity = Math.max(
                      1,
                      ...session.filesTouched.map((f) => f.reads + f.edits),
                    );
                    return (
                      <div key={file.path} className={`space-y-1.5 px-4 py-3 ${hot ? "bg-hover/50" : ""}`}>
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <FileText
                              size={14}
                              strokeWidth={1.5}
                              className={`shrink-0 ${hot ? "text-warn" : "text-muted-text"}`}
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
                                backgroundColor: hot ? "#F59E0B" : "#10B981",
                              }}
                            />
                          </span>
                        </div>
                      </div>
                    );
                  })}
                {session.filesTouched.length === 0 && (
                  <p className="px-4 py-8 text-center text-[12px] text-muted-text">No files touched in this session.</p>
                )}
              </div>
            ) : (
              <div className="divide-y divide-line">
                {toolGroups(session).map((group) => (
                  <div key={group.name} className="flex items-center justify-between gap-3 px-4 py-3">
                    <span className="flex items-center gap-2">
                      <Terminal size={14} strokeWidth={1.5} className="text-muted-text" />
                      <span className="font-mono text-[11px] font-medium leading-4 text-primary-text">
                        {toolBadgeLabel(group.name)}
                      </span>
                    </span>
                    <span className="font-mono text-[11px] leading-4 tabular-nums">
                      <span className="text-secondary-text">
                        {group.calls} {pluralize(group.calls, "call")}
                      </span>
                      <span className={group.failed > 0 ? "text-err" : "text-muted-text"}>
                        {" "}· {group.failed} failed
                      </span>
                    </span>
                  </div>
                ))}
                {totalToolCalls === 0 && (
                  <p className="px-4 py-8 text-center text-[12px] text-muted-text">No tool calls in this session.</p>
                )}
              </div>
            )}
          </div>

          <TokenComposition session={session} />
        </aside>
      )}
    </div>
  );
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

function TokenComposition({ session }: { session: AgentSession }) {
  const t = session.totalTokens;
  const cache = t.cacheRead + t.cacheWrite;
  const parts = [
    { label: "Input", value: t.input, color: "#52525B" },
    { label: "Cache", value: cache, color: "#10B981" },
    { label: "Output", value: t.output, color: "#38BDF8" },
    { label: "Reasoning", value: t.reasoning, color: "#F59E0B" },
  ];
  const total = parts.reduce((n, p) => n + p.value, 0);
  return (
    <div className="shrink-0 border-t border-line bg-sidebar p-3.5">
      <div className="space-y-2.5 rounded-lg border border-line bg-card p-3">
        <div className="flex items-center justify-between">
          <span className="text-[12px] font-medium leading-4 text-primary-text">Token Composition</span>
          <span className="font-mono text-[11px] leading-4 text-muted-text tabular-nums">
            {formatCompact(t.total)}
          </span>
        </div>
        <div className="flex h-2 w-full gap-0.5 overflow-hidden rounded-full bg-well" aria-hidden="true">
          {total > 0 ? (
            parts.map((part) => (
              <span
                key={part.label}
                className="h-full"
                style={{ width: `${(part.value / total) * 100}%`, backgroundColor: part.color }}
              />
            ))
          ) : (
            <span className="h-full w-full" />
          )}
        </div>
        <div className="grid grid-cols-2 gap-x-2 gap-y-1 font-mono text-[11px] leading-4 tabular-nums">
          {parts.map((part) => (
            <div key={part.label} className="flex items-center justify-between gap-1">
              <span className="flex items-center gap-1.5 text-secondary-text">
                <span className="h-1.5 w-1.5 rounded-[2px]" style={{ backgroundColor: part.color }} />
                {part.label}
              </span>
              <span className="text-primary-text">{total > 0 ? formatPercent(part.value / total) : "0%"}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
