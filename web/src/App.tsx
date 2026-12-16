import { useCallback, useEffect, useMemo, useState } from "react";
import { CommandPalette } from "./components/CommandPalette";
import { Navbar, type AppView } from "./components/Navbar";
import { Overview } from "./components/Overview";
import { SessionsView } from "./components/SessionsView";
import {
  getAllSessions,
  getOverviewStats,
  getSessionById,
  getSessions,
  type AgentFilter,
  type DateRangeFilter,
} from "./lib/data";

function initialSessionId(): string {
  const sessions = getAllSessions();
  // Default to the session with a context spike (its 178,640-token peak
  // matches the design reference), falling back to the largest session.
  const spikeSession = sessions.find((s) => {
    let prev: number | null = null;
    for (const m of s.messages) {
      if (m.role !== "assistant" || m.contextSize === undefined) continue;
      if (prev !== null && prev > 0 && m.contextSize - prev >= 50_000 && m.contextSize / prev >= 1.8) {
        return true;
      }
      prev = m.contextSize;
    }
    return false;
  });
  if (spikeSession) return spikeSession.id;
  const largest = [...sessions].sort((a, b) => b.totalTokens.total - a.totalTokens.total)[0];
  return largest?.id ?? sessions[0]?.id ?? "";
}

export default function App() {
  // Optional deep links: ?view=sessions&session=<id>&palette=1
  const initialParams = useMemo(() => new URLSearchParams(window.location.search), []);
  const [view, setView] = useState<AppView>(() =>
    initialParams.get("view") === "sessions" ? "sessions" : "overview",
  );
  const [agentFilter, setAgentFilter] = useState<AgentFilter>("all");
  const [dateRange, setDateRange] = useState<DateRangeFilter>("30d");
  const [selectedSessionId, setSelectedSessionId] = useState<string>(() => {
    const fromUrl = initialParams.get("session");
    return fromUrl && getSessionById(fromUrl) ? fromUrl : initialSessionId();
  });
  const [highlightMessageId, setHighlightMessageId] = useState<string | null>(null);
  const [highlightToolId, setHighlightToolId] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(() => initialParams.get("palette") === "1");
  const [inspectorOpen, setInspectorOpen] = useState(true);

  const filteredSessions = useMemo(
    () => getSessions({ agent: agentFilter, dateRange }),
    [agentFilter, dateRange],
  );
  const stats = useMemo(
    () => getOverviewStats({ agent: agentFilter, dateRange }),
    [agentFilter, dateRange],
  );

  const openSession = useCallback(
    (sessionId: string, messageId?: string, toolCallId?: string) => {
      const session = getSessionById(sessionId);
      setSelectedSessionId(sessionId);
      setHighlightMessageId(messageId ?? null);
      setHighlightToolId(toolCallId ?? null);
      if (session && agentFilter !== "all" && session.agent !== agentFilter) {
        setAgentFilter(session.agent);
      }
      setView("sessions");
    },
    [agentFilter],
  );

  const selectSessionFromSidebar = useCallback((sessionId: string) => {
    setSelectedSessionId(sessionId);
    setHighlightMessageId(null);
    setHighlightToolId(null);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="min-h-screen bg-canvas font-sans text-primary-text">
      <Navbar
        view={view}
        onViewChange={setView}
        agentFilter={agentFilter}
        onAgentFilterChange={setAgentFilter}
        dateRange={dateRange}
        onDateRangeChange={setDateRange}
        onOpenPalette={() => setPaletteOpen(true)}
      />
      {view === "overview" ? (
        <Overview stats={stats} sessions={filteredSessions} onOpenSession={openSession} />
      ) : (
        <SessionsView
          agentFilter={agentFilter}
          onAgentFilterChange={setAgentFilter}
          selectedSessionId={selectedSessionId}
          onSelectSession={selectSessionFromSidebar}
          inspectorOpen={inspectorOpen}
          onToggleInspector={() => setInspectorOpen((v) => !v)}
          highlightMessageId={highlightMessageId}
          highlightToolId={highlightToolId}
        />
      )}
      {paletteOpen && (
        <CommandPalette onClose={() => setPaletteOpen(false)} onOpenSession={openSession} />
      )}
    </div>
  );
}
