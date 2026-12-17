import { useEffect, useMemo, useState } from "react";
import { Search } from "lucide-react";
import { normalizeLegacyAgentId, type AgentSession } from "@tokenlens/shared";
import {
  AGENT_SHORT_LABELS,
  getAnchorIso,
  getSessionById,
  getSessions,
  type AgentFilter,
} from "../lib/data";
import { formatCompact, formatRelativeTime } from "../lib/format";
import { AgentDot } from "./ui";
import { SessionDetail } from "./SessionDetail";

interface SessionsViewProps {
  sessions: AgentSession[];
  agentFilter: AgentFilter;
  selectedSessionId: string;
  onSelectSession: (sessionId: string) => void;
  highlightMessageId: string | null;
  highlightToolId: string | null;
}

function formatRelativeShort(iso: string, anchorIso: string): string {
  const relative = formatRelativeTime(iso, anchorIso);
  return relative === "1d ago" ? "Yesterday" : relative;
}

export function SessionsView({
  sessions,
  agentFilter,
  selectedSessionId,
  onSelectSession,
  highlightMessageId,
  highlightToolId,
}: SessionsViewProps) {
  const [query, setQuery] = useState("");
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const anchorIso = useMemo(() => getAnchorIso(sessions), [sessions]);
  const canonicalAgentFilter = agentFilter === "all"
    ? "all"
    : (normalizeLegacyAgentId(String(agentFilter)) ?? String(agentFilter));

  const agentSessions = useMemo(
    () => getSessions({ agent: canonicalAgentFilter }, sessions),
    [canonicalAgentFilter, sessions],
  );

  const visibleSessions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return agentSessions;
    return agentSessions.filter((session) =>
      `${session.title} ${session.projectPath} ${session.primaryModel}`.toLowerCase().includes(q),
    );
  }, [agentSessions, query]);

  const selectedSession = getSessionById(selectedSessionId, sessions);
  const selectedMatchesFilter = selectedSession
    ? canonicalAgentFilter === "all" ||
      (normalizeLegacyAgentId(selectedSession.agent) ?? selectedSession.agent) === canonicalAgentFilter
    : false;
  const session = selectedMatchesFilter ? selectedSession : agentSessions[0];

  useEffect(() => {
    if (highlightMessageId || highlightToolId) setMobileDetailOpen(true);
  }, [highlightMessageId, highlightToolId]);

  const handleSelectSession = (sessionId: string) => {
    onSelectSession(sessionId);
    setMobileDetailOpen(true);
    window.requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: "smooth" }));
  };

  const handleBackToSessions = () => {
    setMobileDetailOpen(false);
    window.requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: "smooth" }));
  };

  return (
    <main className="mx-auto w-full max-w-[1440px] px-4 py-[var(--tl-page-pad-y)] sm:px-6">
      <header className="mb-[var(--tl-section-gap)] space-y-3">
        <div>
          <h1 className="text-xl font-semibold leading-7 tracking-[-0.01em] text-primary-text">Sessions</h1>
          <p className="mt-0.5 text-[13px] leading-5 text-muted-text">Browse and inspect your AI coding sessions.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative w-full sm:w-[280px]">
            <Search
              size={14}
              strokeWidth={1.5}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-text"
              aria-hidden="true"
            />
            <input
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search sessions..."
              aria-label="Search sessions"
              className="h-9 w-full rounded-lg border border-line bg-well pl-9 pr-3 text-[13px] leading-5 text-primary-text placeholder:text-muted-text focus:border-line-strong focus:outline-none"
            />
          </div>
        </div>
      </header>

      <div className="grid grid-cols-1 gap-[var(--tl-section-gap)] lg:grid-cols-[360px_minmax(0,1fr)]">
        <section
          aria-label="Session list"
          className={`overflow-hidden rounded-xl border border-line bg-card ${
            mobileDetailOpen ? "hidden lg:block" : "block"
          }`}
        >
          <div className="scroll-thin max-h-[calc(100vh-220px)] divide-y divide-line overflow-y-auto">
            {visibleSessions.map((item) => {
              const active = item.id === session?.id;
              const agentLabel = AGENT_SHORT_LABELS[item.agent] ?? item.agent;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectSession(item.id)}
                  aria-current={active ? "true" : undefined}
                  className={`flex w-full items-start justify-between gap-3 border-l-2 px-4 py-[var(--tl-row-pad)] text-left transition-colors duration-150 ${
                    active
                      ? "border-l-accent bg-hover"
                      : "border-l-transparent hover:bg-hover"
                  }`}
                >
                  <span className="flex min-w-0 flex-1 items-start gap-2.5">
                    <AgentDot agent={item.agent} className="mt-1.5" />
                    <span className="min-w-0">
                      <span
                        className={`line-clamp-2 block text-[13px] font-medium leading-5 ${
                          active ? "text-primary-text" : "text-secondary-text"
                        }`}
                        title={item.title}
                      >
                        {item.title}
                      </span>
                      <span
                        className="mt-1 block truncate font-mono text-[11px] leading-4 text-muted-text"
                        title={`${agentLabel} • ${item.primaryModel}`}
                      >
                        {agentLabel} • {item.primaryModel}
                      </span>
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end pt-0.5">
                    <span className="font-mono text-[13px] font-semibold leading-5 text-primary-text tabular-nums">
                      {formatCompact(item.totalTokens.total)}
                    </span>
                    <span className="text-[10px] uppercase tracking-[0.06em] text-muted-text">tokens</span>
                    <span className="mt-1.5 whitespace-nowrap font-mono text-[10px] leading-3 text-muted-text tabular-nums">
                      {formatRelativeShort(item.updatedAt, anchorIso)}
                    </span>
                  </span>
                </button>
              );
            })}
            {visibleSessions.length === 0 && (
              <div className="px-4 py-10 text-center">
                <p className="text-[13px] leading-5 text-secondary-text">No sessions found</p>
                <p className="mt-1 text-[12px] leading-4 text-muted-text">
                  {query.trim() ? `No sessions match “${query.trim()}”.` : "Try another agent filter."}
                </p>
              </div>
            )}
          </div>
        </section>

        <div className={mobileDetailOpen ? "min-w-0" : "hidden min-w-0 lg:block"}>
          <SessionDetail
            session={session}
            anchorIso={anchorIso}
            highlightMessageId={highlightMessageId}
            highlightToolId={highlightToolId}
            onBack={handleBackToSessions}
          />
        </div>
      </div>
    </main>
  );
}
