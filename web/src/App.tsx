import { useCallback, useEffect, useMemo, useState } from "react";
import { normalizeLegacyAgentId, type AgentSession } from "@tokenlens/shared";
import { applyPricingOverridesToSessions } from "@tokenlens/shared/pricing";
import type { SettingsResponse } from "@tokenlens/shared/settings";
import { CommandPalette } from "./components/CommandPalette";
import { Navbar, type AppView } from "./components/Navbar";
import { Overview } from "./components/Overview";
import { SessionsView } from "./components/SessionsView";
import { AgentsStatusModal } from "./components/AgentsStatusModal";
import { SettingsView } from "./components/SettingsView";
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
  type ServerCapabilities,
} from "./lib/data";
import {
  adoptServerAppearanceIfUnset,
  applyAppearancePreferences,
  fetchServerSettings,
  getAppVersion,
  loadAppearancePreferences,
  loadOfflineSettings,
  patchServerSettings,
  saveAppearancePreferences,
  saveOfflineSettings,
  subscribeSystemTheme,
  type AppearancePreferences,
  type OfflineSettings,
} from "./lib/preferences";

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
  const [view, setView] = useState<AppView>(() => {
    const requested = initialParams.get("view");
    return requested === "sessions" || requested === "settings" ? requested : "overview";
  });
  const [appearance, setAppearance] = useState<AppearancePreferences>(() =>
    loadAppearancePreferences(),
  );
  const [offlineSettings, setOfflineSettings] = useState<OfflineSettings>(() =>
    loadOfflineSettings(),
  );
  const [settingsData, setSettingsData] = useState<SettingsResponse | null>(null);
  const [settingsLoading, setSettingsLoading] = useState<boolean>(() => !isDemoEnv);
  const [serverCapabilities, setServerCapabilities] = useState<ServerCapabilities | null>(null);
  const [serverCapabilitiesLoading, setServerCapabilitiesLoading] = useState<boolean>(() => !isDemoEnv);
  const [serverVersion, setServerVersion] = useState<string | undefined>(undefined);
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
  const [agents, setAgents] = useState<AgentRegistryEntry[]>(() => deriveAgentsFromSessions(isDemoEnv ? getAllSessions() : []));
  const [agentsOpen, setAgentsOpen] = useState(false);
  const [modelFilter, setModelFilter] = useState("all");
  const [providerFilter, setProviderFilter] = useState("all");
  const [accountingFilter, setAccountingFilter] = useState<AccountingFilter>("all");
  const [canShutdown, setCanShutdown] = useState(false);
  const [stoppingServer, setStoppingServer] = useState(false);
  const [serverStopped, setServerStopped] = useState(false);

  // Apply theme / accent / density immediately and follow OS changes in
  // System mode. The inline script in index.html handles the pre-paint state.
  useEffect(() => {
    applyAppearancePreferences(appearance);
    if (appearance.theme !== "system") return;
    return subscribeSystemTheme(() => {
      applyAppearancePreferences(appearance);
    });
  }, [appearance]);

  // CLI daemon mode advertises POST /api/shutdown via /api/health; dev
  // mode (npm run dev) and demo-env never do, so the button stays hidden.
  useEffect(() => {
    if (isDemoEnv) return;
    let cancelled = false;
    void loadServerCapabilities().then((caps) => {
      if (cancelled) return;
      setServerCapabilities(caps);
      setCanShutdown(caps.canShutdown);
      if (caps.version) setServerVersion(caps.version);
    }).catch(() => undefined).finally(() => {
      if (!cancelled) setServerCapabilitiesLoading(false);
    });
    void fetchServerSettings().then((data) => {
      if (cancelled) return;
      if (data) {
        setSettingsData(data);
        setServerVersion(data.version);
        const adopted = adoptServerAppearanceIfUnset(data.settings);
        if (adopted) setAppearance(adopted);
      }
    }).catch(() => undefined).finally(() => {
      if (!cancelled) setSettingsLoading(false);
    });
    return () => { cancelled = true; };
  }, []);

  const refreshSettings = useCallback(async (): Promise<SettingsResponse | null> => {
    if (isDemoEnv) return null;
    setSettingsLoading(true);
    try {
      const [data, caps] = await Promise.all([
        fetchServerSettings(),
        loadServerCapabilities({ refresh: true }).catch(() => null),
      ]);
      if (caps) {
        setServerCapabilities(caps);
        setCanShutdown(caps.canShutdown);
        if (caps.version) setServerVersion(caps.version);
      }
      if (data) {
        setSettingsData(data);
        setServerVersion(data.version);
        const adopted = adoptServerAppearanceIfUnset(data.settings);
        if (adopted) setAppearance(adopted);
      } else {
        setSettingsData(null);
      }
      return data;
    } catch {
      return null;
    } finally {
      setSettingsLoading(false);
    }
  }, []);

  // Refresh settings whenever the Settings view is opened (live daemon).
  useEffect(() => {
    if (view !== "settings" || isDemoEnv) return;
    void refreshSettings();
  }, [view, refreshSettings]);

  const handleAppearanceChange = useCallback((next: AppearancePreferences) => {
    const clean = saveAppearancePreferences(next);
    setAppearance(clean);
    if (!isDemoEnv) {
      void patchServerSettings({ appearance: clean })
        .then((response) => {
          setSettingsData(response);
          setServerVersion(response.version);
        })
        .catch(() => undefined);
    }
  }, []);

  const handleOfflineSettingsChange = useCallback((next: OfflineSettings) => {
    setOfflineSettings(saveOfflineSettings(next));
  }, []);

  const handleServerSettingsChange = useCallback((next: SettingsResponse) => {
    setSettingsData(next);
    setServerVersion(next.version);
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
    const unsub = subscribeLiveUpdates(
      () => {
        void loadSessions().then((r) => { setSessions(r.sessions); setDemoMode(r.isDemoMode); }).catch(() => undefined);
        void loadAgents().then(setAgents).catch(() => undefined);
      },
      () => {
        setServerStopped(true);
      },
    );
    return unsub;
  }, [demoMode]);

  const effectiveDisabledAgents = settingsData?.settings.disabledAgents ?? offlineSettings.disabledAgents;
  const effectivePricingOverrides = settingsData?.settings.pricingOverrides ?? offlineSettings.pricingOverrides;
  const disabledAgentSet = useMemo(
    () => new Set(effectiveDisabledAgents.map((id) => normalizeLegacyAgentId(id) ?? id)),
    [effectiveDisabledAgents],
  );

  // In demo/offline mode the sample dataset is filtered and priced locally
  // with the same shared pricing pipeline; the live server already applies
  // disabled agents and pricing overrides to /api/sessions.
  const displayedSessions = useMemo(() => {
    if (!demoMode) return sessions;
    const base = disabledAgentSet.size > 0
      ? sessions.filter((session) => {
          const id = normalizeLegacyAgentId(session.agent) ?? session.agent;
          return !disabledAgentSet.has(id);
        })
      : sessions;
    return Object.keys(effectivePricingOverrides).length > 0
      ? applyPricingOverridesToSessions(base, effectivePricingOverrides)
      : base;
  }, [demoMode, sessions, disabledAgentSet, effectivePricingOverrides]);

  const demoAgentsForSettings = useMemo(
    () => deriveAgentsFromSessions(sessions),
    [sessions],
  );

  // Keep the selection valid once (live) sessions arrive or filters change.
  useEffect(() => {
    if (displayedSessions.length === 0) return;
    if (!displayedSessions.some((s) => s.id === selectedSessionId)) {
      setSelectedSessionId(pickInitialSessionId(displayedSessions));
    }
  }, [displayedSessions, selectedSessionId]);

  const modelOptions = useMemo(() => getModelOptions(displayedSessions), [displayedSessions]);
  const providerOptions = useMemo(() => getProviderOptions(displayedSessions), [displayedSessions]);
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
    () => getSessions({ agent: agentFilter, dateRange, model: effectiveModelFilter, provider: effectiveProviderFilter, accounting: accountingFilter }, displayedSessions),
    [agentFilter, dateRange, displayedSessions, effectiveModelFilter, effectiveProviderFilter, accountingFilter],
  );
  const stats = useMemo(
    () => getOverviewStats({ agent: agentFilter, dateRange, model: effectiveModelFilter, provider: effectiveProviderFilter, accounting: accountingFilter }, displayedSessions),
    [agentFilter, dateRange, displayedSessions, effectiveModelFilter, effectiveProviderFilter, accountingFilter],
  );
  const topAgents = useMemo(() => {
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const agent of agents) {
      if (agent.status !== "active") continue;
      const id = normalizeLegacyAgentId(agent.id) ?? agent.id;
      if (!id || seen.has(id) || agent.disabled || disabledAgentSet.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
    return ids;
  }, [agents, disabledAgentSet]);
  const detectedAgents = useMemo(() => {
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const agent of agents) {
      if (agent.status !== "active" && agent.status !== "detected-no-usage") continue;
      const id = normalizeLegacyAgentId(agent.id) ?? agent.id;
      if (!id || seen.has(id) || agent.disabled || disabledAgentSet.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
    return ids;
  }, [agents, disabledAgentSet]);
  const activeAgentCount = topAgents.length;

  const openSession = useCallback(
    (sessionId: string, messageId?: string, toolCallId?: string) => {
      const session = getSessionById(sessionId, displayedSessions);
      setSelectedSessionId(sessionId);
      setHighlightMessageId(messageId ?? null);
      setHighlightToolId(toolCallId ?? null);
      if (session && agentFilter !== "all" && session.agent !== agentFilter) {
        setAgentFilter(session.agent);
      }
      setView("sessions");
    },
    [agentFilter, displayedSessions],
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

  // Reload live sessions/agents after a settings mutation or rescan.
  const handleSettingsDataChanged = useCallback(() => {
    if (isDemoEnv || demoMode) return;
    void loadSessions()
      .then((result) => {
        setSessions(result.sessions);
        setDemoMode(result.isDemoMode);
        void loadAgents(result.sessions).then(setAgents).catch(() => undefined);
      })
      .catch(() => undefined);
  }, [demoMode]);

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

  const activeTab = view;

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
      {view === "settings" ? (
        <div key={activeTab} className="tokenlens-view-enter">
          <SettingsView
            appearance={appearance}
            onAppearanceChange={handleAppearanceChange}
            settingsData={settingsData}
            settingsLoading={settingsLoading}
            serverCapabilities={serverCapabilities}
            serverCapabilitiesLoading={serverCapabilitiesLoading}
            offlineSettings={offlineSettings}
            onOfflineSettingsChange={handleOfflineSettingsChange}
            demoMode={demoMode}
            sessions={displayedSessions}
            fallbackAgents={demoAgentsForSettings}
            version={serverVersion ?? getAppVersion()}
            onServerSettingsChange={handleServerSettingsChange}
            onDataChanged={handleSettingsDataChanged}
            onRefreshSettings={refreshSettings}
          />
        </div>
      ) : loading ? (
        <main className="mx-auto flex w-full max-w-[1440px] px-4 py-6 sm:px-6">
          <div className="flex w-full flex-col items-center justify-center gap-2 rounded-lg border border-line bg-card px-6 py-16 text-center">
            <p className="text-[15px] font-medium text-primary-text">Loading local sessions…</p>
            <p className="text-[13px] text-muted-text">Reading sessions from this machine.</p>
          </div>
        </main>
      ) : !demoMode && displayedSessions.length === 0 ? (
        <main className="mx-auto flex w-full max-w-[1440px] px-4 py-6 sm:px-6">
          <div className="flex w-full flex-col items-center justify-center gap-2 rounded-lg border border-line bg-card px-6 py-16 text-center">
            <p className="text-[15px] font-medium text-primary-text">No local sessions found</p>
            <p className="max-w-md text-[13px] leading-5 text-muted-text">
              TokenLens found no local agent sessions on this machine yet. Run a coding agent locally, then
              press Refresh to rescan. See the Agents registry for detection status.
            </p>
          </div>
        </main>
      ) : (
        <div key={activeTab} className="tokenlens-view-enter">
          {activeTab === "overview" ? (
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
              sessions={displayedSessions}
              agentFilter={agentFilter}
              selectedSessionId={selectedSessionId}
              onSelectSession={selectSessionFromSidebar}
              highlightMessageId={highlightMessageId}
              highlightToolId={highlightToolId}
            />
          )}
        </div>
      )}
      {paletteOpen && (
        <CommandPalette
          sessions={displayedSessions}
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
