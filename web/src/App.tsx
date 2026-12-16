import { useCallback, useEffect, useMemo, useState } from "react";
import type { AgentSession } from "@tokenlens/shared";
import { CommandPalette } from "./components/CommandPalette";
import { Navbar, type AppView } from "./components/Navbar";
import { Overview } from "./components/Overview";
import { SessionsView } from "./components/SessionsView";
import { AgentsStatusModal } from "./components/AgentsStatusModal";
import {
  getAllSessions,
  getModelOptions,
  getOverviewStats,
  getProviderOptions,
  getSessionById,
  getSessions,
  isDemoEnv,
  loadAgents,
  loadSessions,
  loadServerCapabilities,
  pickInitialSessionId,
  refreshSessions,
  stopServer,
  subscribeLiveUpdates,
  deriveAgentsFromSessions,
  normalizeModelFilter,
  normalizeModelKey,
  type AccountingFilter,
  type AgentFilter,
  type AgentRegistryEntry,
  type DateRangeFilter,
} from "./lib/data";

export default function App() {
  // Optional deep links: ?view=sessions&session=<id>&palette=1
  const initialParams = useMemo(() => new URLSearchParams(window.location.search), []);
  // Demo env: mock sessions are available synchronously. Live mode: sessions
  // arrive asynchronously from GET /api/sessions (see load effect below).
  const [sessions, setSessions] = useState<AgentSession[]>(() =>
    isDemoEnv ? getAllSessions() : [],
  );
  const [demoMode, setDemoMode] = useState<boolean>(isDemoEnv);
  const [loading, setLoading] = useState<boolean>(!isDemoEnv);
  const [refreshing, setRefreshing] = useState(false);
  const [view, setView] = useState<AppView>(() =>
    initialParams.get("view") === "sessions" ? "sessions" : "overview",
  );
  const [agentFilter, setAgentFilter] = useState<AgentFilter>("all");
  const [dateRange, setDateRange] = useState<DateRangeFilter>("30d");
  const [selectedSessionId, setSelectedSessionId] = useState<string>(() => {
    const fromUrl = initialParams.get("session");
    if (fromUrl && getSessionById(fromUrl)) return fromUrl;
    return isDemoEnv ? pickInitialSessionId(getAllSessions()) : (fromUrl ?? "");
  });
  const [highlightMessageId, setHighlightMessageId] = useState<string | null>(null);
  const [highlightToolId, setHighlightToolId] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(() => initialParams.get("palette") === "1");
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [agents, setAgents] = useState<AgentRegistryEntry[]>(() => deriveAgentsFromSessions(isDemoEnv ? getAllSessions() : []));
  const [agentsOpen, setAgentsOpen] = useState(false);
  const [modelFilter, setModelFilter] = useState("all");
  const [providerFilter, setProviderFilter] = useState("all");
  const [accountingFilter, setAccountingFilter] = useState<AccountingFilter>("all");
  const [canShutdown, setCanShutdown] = useState(false);
  const [stoppingServer, setStoppingServer] = useState(false);
  const [serverStopped, setServerStopped] = useState(false);

  // CLI daemon mode advertises POST /api/shutdown via /api/health; dev
  // mode (npm run dev) and demo-env never do, so the button stays hidden.
  useEffect(() => {
    if (isDemoEnv) return;
    let cancelled = false;
    void loadServerCapabilities().then((caps) => {
      if (!cancelled) setCanShutdown(caps.canShutdown);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  const handleStopServer = useCallback(async () => {
    if (stoppingServer || serverStopped) return;
    setStoppingServer(true);
    let stopped = false;
    try {
      await stopServer();
      stopped = true;
    } catch (e) {
      // The daemon closes right after responding; a dropped connection
      // here still means it is stopping. An explicit HTTP refusal does not.
      stopped = !(e instanceof Error && e.message.startsWith("/api/shutdown failed"));
    } finally {
      setStoppingServer(false);
    }
    if (stopped) setServerStopped(true);
  }, [stoppingServer, serverStopped]);

  // Load live sessions on startup (skipped in demo env; loadSessions itself
  // falls back to mock data when the API is unreachable).
  useEffect(() => {
    if (isDemoEnv) return;
    let cancelled = false;
    loadSessions()
      .then((result) => {
        if (cancelled) return;
        setSessions(result.sessions);
        setDemoMode(result.isDemoMode);
        void loadAgents(result.sessions).then((a) => { if (!cancelled) setAgents(a); });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Live SSE updates: reload sessions+agents when background scan completes.
  useEffect(() => {
    if (isDemoEnv || demoMode) return;
    const unsub = subscribeLiveUpdates(() => {
      void loadSessions().then((r) => { setSessions(r.sessions); setDemoMode(r.isDemoMode); }).catch(() => undefined);
      void loadAgents().then(setAgents).catch(() => undefined);
    });
    return unsub;
  }, [demoMode]);

  // Keep the selection valid once (live) sessions arrive or are refreshed.
  useEffect(() => {
    if (sessions.length === 0) return;
    if (!sessions.some((s) => s.id === selectedSessionId)) {
      setSelectedSessionId(pickInitialSessionId(sessions));
    }
  }, [sessions, selectedSessionId]);

  const modelOptions = useMemo(() => getModelOptions(sessions), [sessions]);
  const providerOptions = useMemo(() => getProviderOptions(sessions), [sessions]);
  const effectiveModelFilter = useMemo(() => {
    const key = normalizeModelFilter(modelFilter);
    if (!key) return "all";
    return modelOptions.find((option) => normalizeModelKey(option) === key) ?? "all";
  }, [modelFilter, modelOptions]);
  const effectiveProviderFilter = useMemo(() => {
    const provider = providerFilter.trim().toLowerCase();
    if (!provider || provider === "all") return "all";
    return providerOptions.find((option) => option.trim().toLowerCase() === provider) ?? "all";
  }, [providerFilter, providerOptions]);

  useEffect(() => {
    if (effectiveModelFilter !== modelFilter) setModelFilter(effectiveModelFilter);
  }, [effectiveModelFilter, modelFilter]);

  useEffect(() => {
    if (effectiveProviderFilter !== providerFilter) setProviderFilter(effectiveProviderFilter);
  }, [effectiveProviderFilter, providerFilter]);

  const filteredSessions = useMemo(
    () => getSessions({ agent: agentFilter, dateRange, model: effectiveModelFilter, provider: effectiveProviderFilter, accounting: accountingFilter }, sessions),
    [agentFilter, dateRange, sessions, effectiveModelFilter, effectiveProviderFilter, accountingFilter],
  );
  const stats = useMemo(
    () => getOverviewStats({ agent: agentFilter, dateRange, model: effectiveModelFilter, provider: effectiveProviderFilter, accounting: accountingFilter }, sessions),
    [agentFilter, dateRange, sessions, effectiveModelFilter, effectiveProviderFilter, accountingFilter],
  );
  const topAgents = useMemo(() => agents.filter((a) => a.status === "active").map((a) => a.id), [agents]);
  const detectedAgents = useMemo(
    () => agents.filter((a) => a.status === "active" || a.status === "detected-no-usage").map((a) => a.id),
    [agents],
  );
  const activeAgentCount = useMemo(() => agents.filter((a) => a.status === "active").length, [agents]);

  const openSession = useCallback(
    (sessionId: string, messageId?: string, toolCallId?: string) => {
      const session = getSessionById(sessionId, sessions);
      setSelectedSessionId(sessionId);
      setHighlightMessageId(messageId ?? null);
      setHighlightToolId(toolCallId ?? null);
      if (session && agentFilter !== "all" && session.agent !== agentFilter) {
        setAgentFilter(session.agent);
      }
      setView("sessions");
    },
    [agentFilter, sessions],
  );

  const selectSessionFromSidebar = useCallback((sessionId: string) => {
    setSelectedSessionId(sessionId);
    setHighlightMessageId(null);
    setHighlightToolId(null);
  }, []);

  const handleRefresh = useCallback(async () => {
    if (refreshing || isDemoEnv) return;
    setRefreshing(true);
    try {
      const result = await refreshSessions();
      setSessions(result.sessions);
      setDemoMode(result.isDemoMode);
      void loadAgents(result.sessions).then(setAgents).catch(() => undefined);
    } catch {
      // Keep the previous sessions on screen when a rescan fails.
    } finally {
      setRefreshing(false);
    }
  }, [refreshing]);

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

  if (serverStopped) {
    return (
      <div className="min-h-screen bg-canvas font-sans text-primary-text">
        <main className="mx-auto flex w-full max-w-[1440px] px-4 py-6 sm:px-6">
          <div className="flex w-full flex-col items-center justify-center gap-2 rounded-lg border border-line bg-card px-6 py-16 text-center">
            <p className="text-[15px] font-medium text-primary-text">TokenLens server stopped</p>
            <p className="max-w-md text-[13px] leading-5 text-muted-text">
              The background server has shut down cleanly. You can close this tab, and run
              {" "}<span className="font-mono text-secondary-text">tokenlens</span> whenever you want to start it again.
            </p>
          </div>
        </main>
      </div>
    );
  }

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
        isDemoMode={demoMode}
        onRefresh={demoMode ? undefined : handleRefresh}
        refreshing={refreshing || loading}
        topAgents={topAgents.length ? topAgents : undefined}
        detectedAgents={detectedAgents}
        activeAgentCount={activeAgentCount}
        onOpenAgents={() => setAgentsOpen(true)}
        onStopServer={canShutdown ? handleStopServer : undefined}
        stoppingServer={stoppingServer}
      />
      {loading ? (
        <main className="mx-auto flex w-full max-w-[1440px] px-4 py-6 sm:px-6">
          <div className="flex w-full flex-col items-center justify-center gap-2 rounded-lg border border-line bg-card px-6 py-16 text-center">
            <p className="text-[15px] font-medium text-primary-text">Loading local sessions…</p>
            <p className="text-[13px] text-muted-text">Reading sessions from this machine.</p>
          </div>
        </main>
      ) : !demoMode && sessions.length === 0 ? (
        <main className="mx-auto flex w-full max-w-[1440px] px-4 py-6 sm:px-6">
          <div className="flex w-full flex-col items-center justify-center gap-2 rounded-lg border border-line bg-card px-6 py-16 text-center">
            <p className="text-[15px] font-medium text-primary-text">No local sessions found</p>
            <p className="max-w-md text-[13px] leading-5 text-muted-text">
              TokenLens found no local agent sessions on this machine yet. Run a coding agent locally, then
              press Refresh to rescan. See the Agents registry for detection status.
            </p>
          </div>
        </main>
      ) : view === "overview" ? (
        <Overview
          stats={stats}
          sessions={filteredSessions}
          modelFilter={effectiveModelFilter}
          onModelFilterChange={setModelFilter}
          providerFilter={effectiveProviderFilter}
          onProviderFilterChange={setProviderFilter}
          accountingFilter={accountingFilter}
          onAccountingFilterChange={setAccountingFilter}
          modelOptions={modelOptions}
          providerOptions={providerOptions}
        />
      ) : (
        <SessionsView
          sessions={sessions}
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
        <CommandPalette
          sessions={sessions}
          onClose={() => setPaletteOpen(false)}
          onOpenSession={openSession}
        />
      )}
      {agentsOpen && (
        <AgentsStatusModal
          agents={agents}
          onClose={() => setAgentsOpen(false)}
          onSelectAgent={(id) => setAgentFilter(id)}
        />
      )}
    </div>
  );
}
