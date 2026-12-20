import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Activity,
  Check,
  CircleDollarSign,
  ExternalLink,
  Info,
  Loader2,
  Monitor,
  Moon,
  Palette,
  RefreshCw,
  RotateCcw,
  Search,
  Sun,
  X,
} from "lucide-react";
import type { AgentSession } from "@tokenlens/shared";
import {
  MODEL_PRICING_TABLE,
  isFreeModel,
  type PricingCategory,
  type PricingOverride,
  type PricingRule,
} from "@tokenlens/shared/pricing";
import {
  POLL_INTERVAL_OPTIONS,
  type AgentTrackingStatus,
  type RescanResponse,
  type SettingsPatch,
  type SettingsResponse,
  type TokenLensSettings,
} from "@tokenlens/shared/settings";
import { SOCIAL_LINKS } from "../config/social";
import {
  loadServerCapabilities,
  type AgentRegistryEntry,
  type ServerCapabilities,
} from "../lib/data";
import { formatNumber, formatRelativeTime } from "../lib/format";
import {
  ACCENT_PRESETS,
  getAppVersion,
  patchServerSettings,
  resetOfflineSettings,
  resetServerSettings,
  resetPreferences,
  rescanServer,
  updateOfflineSettings,
  type AppearancePreferences,
  type OfflineSettings,
} from "../lib/preferences";
import { AgentDot, LogoMark } from "./ui";

type CategoryId = "appearance" | "tracking" | "pricing" | "about";

const CATEGORIES: ReadonlyArray<{
  id: CategoryId;
  label: string;
  icon: ReactNode;
}> = [
  { id: "appearance", label: "Appearance", icon: <Palette size={14} strokeWidth={1.5} /> },
  { id: "tracking", label: "Tracking", icon: <Activity size={14} strokeWidth={1.5} /> },
  { id: "pricing", label: "Pricing", icon: <CircleDollarSign size={14} strokeWidth={1.5} /> },
  { id: "about", label: "About", icon: <Info size={14} strokeWidth={1.5} /> },
];

interface SettingsViewProps {
  appearance: AppearancePreferences;
  onAppearanceChange: (next: AppearancePreferences) => void;
  settingsData: SettingsResponse | null;
  settingsLoading: boolean;
  serverCapabilities: ServerCapabilities | null;
  serverCapabilitiesLoading: boolean;
  offlineSettings: OfflineSettings;
  onOfflineSettingsChange: (next: OfflineSettings) => void;
  /** Mock dataset is being displayed (demo env or --demo daemon). */
  demoMode: boolean;
  /** Accessible sessions used for offline tracking totals. */
  sessions: AgentSession[];
  /** Demo/offline agent list derived from the displayed dataset. */
  fallbackAgents: AgentRegistryEntry[];
  version: string;
  onServerSettingsChange: (next: SettingsResponse) => void;
  /** Re-fetch sessions/agents after a live settings mutation or rescan. */
  onDataChanged: () => void;
  /** Re-fetch GET /api/settings (e.g. after a rescan). */
  onRefreshSettings: () => Promise<SettingsResponse | null>;
}

function pollLabel(ms: number): string {
  if (ms === 0) return "Manual only";
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  if (ms % 60_000 === 0 && ms < 3_600_000) return `${Math.round(ms / 60_000)}m`;
  if (ms % 3_600_000 === 0) return `${Math.round(ms / 3_600_000)}h`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function buildPollOptions(currentMs: number): Array<{ value: number; label: string }> {
  const values: number[] = [...POLL_INTERVAL_OPTIONS];
  if (!values.includes(currentMs)) values.unshift(currentMs);
  return values.map((value) => ({ value, label: value === 0 ? "Manual only" : pollLabel(value) }));
}

function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${formatRelativeTime(iso)} · ${date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}

type PricingCategoryFilter = "all" | PricingCategory;

const PRICING_CATEGORY_FILTERS: ReadonlyArray<{ value: PricingCategoryFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "closed", label: "Closed-Source" },
  { value: "open-weight", label: "Open-Weight" },
  { value: "local", label: "Local / Free" },
];

const PRICING_CATEGORY_LABELS: Record<PricingCategory, string> = {
  closed: "Closed-Source",
  "open-weight": "Open-Weight",
  local: "Local / Free",
};

const PROVIDER_LABELS: Record<string, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  xai: "xAI",
  alibaba: "Alibaba",
  deepseek: "DeepSeek",
  zhipu: "Zhipu / Z.ai",
  moonshot: "Moonshot",
  minimax: "MiniMax",
  meta: "Meta",
  mistral: "Mistral",
  amazon: "Amazon",
  hy: "HY",
  subq: "SubQ",
  local: "Local",
};

function providerDisplayName(provider: string): string {
  return PROVIDER_LABELS[provider] ?? provider;
}

type PricingRateField = "input" | "output" | "cacheRead";

interface PricingDraft {
  input: string;
  output: string;
  cacheRead: string;
}

function parseRateInput(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function rateToInput(value: number): string {
  return Number.isFinite(value) ? String(value) : "0";
}

function draftFromRule(rule: PricingRule, override?: PricingOverride): PricingDraft {
  return {
    input: rateToInput(override?.inputPerMillion ?? rule.input),
    output: rateToInput(override?.outputPerMillion ?? rule.output),
    cacheRead: rateToInput(override?.cacheReadPerMillion ?? rule.cacheRead),
  };
}

function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: T;
  options: ReadonlyArray<{ value: T; label: string; icon?: ReactNode }>;
  onChange: (value: T) => void;
  ariaLabel: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className="inline-flex w-fit max-w-full items-center gap-0.5 rounded-lg border border-line bg-well p-0.5"
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(option.value)}
            className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 py-1 text-xs leading-4 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-line-strong ${
              active
                ? "border-accent-border bg-accent-soft font-medium text-primary-text"
                : "border-transparent text-secondary-text hover:bg-hover hover:text-primary-text"
            }`}
          >
            {option.icon}
            <span>{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}

function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  busy = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const titleId = useId();
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onCancel]);
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-[var(--tl-overlay)] p-4"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-[420px] rounded-xl border border-line-strong bg-card p-4 shadow-[var(--tl-shadow-popover)]"
      >
        <h2 id={titleId} className="text-sm font-medium text-primary-text">
          {title}
        </h2>
        <p className="mt-1.5 text-[13px] leading-5 text-secondary-text">{description}</p>
        <div className="mt-4 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="inline-flex h-8 items-center rounded-lg border border-line bg-well px-3 text-xs text-secondary-text transition-colors duration-150 hover:bg-hover hover:text-primary-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-line-strong disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-accent-border bg-accent-soft px-3 text-xs font-medium text-primary-text transition-colors duration-150 hover:bg-accent/20 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-line-strong disabled:cursor-not-allowed disabled:opacity-60"
          >
            {busy && <Loader2 size={13} strokeWidth={1.5} className="animate-spin" />}
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function SettingsCard({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-xl border border-line bg-card p-[var(--tl-card-pad)]">
      {children}
    </div>
  );
}

function Row({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2 py-[var(--tl-row-pad)] sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <div className="min-w-0">
        <div className="text-[13px] font-medium leading-5 text-primary-text">{label}</div>
        {hint && <div className="mt-0.5 text-xs leading-4 text-muted-text">{hint}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function Divider() {
  return <div className="border-t border-line" />;
}

export function SettingsView({
  appearance,
  onAppearanceChange,
  settingsData,
  settingsLoading,
  serverCapabilities,
  serverCapabilitiesLoading,
  offlineSettings,
  onOfflineSettingsChange,
  demoMode,
  sessions,
  fallbackAgents,
  version,
  onServerSettingsChange,
  onDataChanged,
  onRefreshSettings,
}: SettingsViewProps) {
  const [category, setCategory] = useState<CategoryId>("appearance");
  const [busy, setBusy] = useState<string | null>(null);
  const [rescanning, setRescanning] = useState(false);
  const [rescanFeedback, setRescanFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [resetDialogOpen, setResetDialogOpen] = useState(false);
  const [pricingResetOpen, setPricingResetOpen] = useState(false);
  const [pricingQuery, setPricingQuery] = useState("");
  const [pricingCategory, setPricingCategory] = useState<PricingCategoryFilter>("all");
  const [pricingDrafts, setPricingDrafts] = useState<Record<string, PricingDraft>>({});

  const remote = settingsData !== null;
  const effectiveSettings: TokenLensSettings = remote
    ? settingsData.settings
    : {
        disabledAgents: offlineSettings.disabledAgents,
        pollIntervalMs: offlineSettings.pollIntervalMs,
        pricingOverrides: offlineSettings.pricingOverrides,
        appearance,
      };
  const disabledAgents = effectiveSettings.disabledAgents;
  const pollIntervalMs = effectiveSettings.pollIntervalMs;
  const pricingOverrides = effectiveSettings.pricingOverrides;
  const overridesCount = Object.keys(pricingOverrides).length;
  const resolvedVersion = settingsData?.version || version || getAppVersion();
  const serverConnected = remote || serverCapabilities?.connected === true;
  const checkingServer = !remote && (settingsLoading || serverCapabilitiesLoading);

  const pricingOverridesRef = useRef<Record<string, PricingOverride>>(pricingOverrides);
  const pricingOverridesPropRef = useRef<Record<string, PricingOverride>>(pricingOverrides);
  const pricingPendingSavesRef = useRef(0);
  const pricingSaveChainRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    pricingOverridesPropRef.current = pricingOverrides;
    if (pricingPendingSavesRef.current === 0) {
      pricingOverridesRef.current = pricingOverrides;
    }
  }, [pricingOverrides]);

  // Reset transient feedback when switching categories.
  useEffect(() => {
    setError(null);
    setNotice(null);
    setPricingDrafts({});
  }, [category]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const demoDatasetAgents = useMemo<AgentTrackingStatus[]>(() => {
    const disabled = new Set(disabledAgents);
    return fallbackAgents
      .filter((agent) => agent.status === "active" || agent.status === "detected-no-usage")
      .map((agent) => ({
        id: agent.id,
        name: agent.name,
        category: agent.category,
        adapter: agent.adapter,
        status: agent.status,
        installed: agent.installed,
        capability: agent.capability,
        detectedPaths: agent.detectedPaths,
        disabled: disabled.has(agent.id),
        ...(agent.reason ? { reason: agent.reason } : {}),
        sessionCount: agent.sessionCount,
        usageCount: agent.usageCount,
        totalTokens: agent.totalTokens,
        costUsd: agent.costUsd,
        sources: [],
      }));
  }, [fallbackAgents, disabledAgents]);

  const liveAgents = useMemo<AgentTrackingStatus[]>(() => {
    const all = settingsData?.agents ?? [];
    return all.filter(
      (agent) =>
        agent.status !== "cloud-only" &&
        (agent.disabled ||
          agent.installed ||
          agent.status === "active" ||
          agent.status === "detected-no-usage"),
    );
  }, [settingsData]);

  const agentsForList = demoMode ? demoDatasetAgents : liveAgents;

  const trackingSummary = useMemo(() => {
    const disabledCount = new Set(disabledAgents).size;
    if (remote && settingsData) {
      return {
        ...settingsData.tracking,
        disabledAgentCount: disabledCount,
        activeAgentCount: demoMode
          ? demoDatasetAgents.filter((a) => !a.disabled).length
          : settingsData.tracking.activeAgentCount,
        detectedAgentCount: demoMode
          ? demoDatasetAgents.length
          : settingsData.tracking.detectedAgentCount,
      };
    }
    if (demoMode || (serverCapabilities?.connected === true && serverCapabilities.demoMode)) {
      return {
        mode: "demo" as const,
        pollingActive: false,
        effectivePollIntervalMs: 0,
        activeAgentCount: demoDatasetAgents.filter((a) => !a.disabled).length,
        detectedAgentCount: demoDatasetAgents.length,
        disabledAgentCount: disabledCount,
        lastScanAt: serverCapabilities?.lastScanAt ?? null,
        indexDbConnected: false,
        totalSessions: sessions.length,
        totalUsageRecords: 0,
      };
    }
    if (serverCapabilities?.connected === true) {
      const effectivePollIntervalMs = serverCapabilities.pollIntervalMs ?? pollIntervalMs;
      return {
        mode: "live" as const,
        pollingActive: effectivePollIntervalMs > 0,
        effectivePollIntervalMs,
        activeAgentCount: demoDatasetAgents.filter((a) => !a.disabled).length,
        detectedAgentCount: demoDatasetAgents.length,
        disabledAgentCount: disabledCount,
        lastScanAt: serverCapabilities.lastScanAt ?? null,
        indexDbConnected: false,
        totalSessions: sessions.length,
        totalUsageRecords: 0,
      };
    }
    return {
      mode: "offline" as const,
      pollingActive: false,
      effectivePollIntervalMs: 0,
      activeAgentCount: demoDatasetAgents.filter((a) => !a.disabled).length,
      detectedAgentCount: demoDatasetAgents.length,
      disabledAgentCount: disabledCount,
      lastScanAt: null as string | null,
      indexDbConnected: false,
      totalSessions: sessions.length,
      totalUsageRecords: 0,
    };
  }, [
    remote,
    settingsData,
    disabledAgents,
    demoMode,
    demoDatasetAgents,
    sessions.length,
    serverCapabilities,
    pollIntervalMs,
  ]);

  async function applyServerPatch(key: string, patch: SettingsPatch): Promise<boolean> {
    setBusy(key);
    setError(null);
    try {
      const next = await patchServerSettings(patch);
      onServerSettingsChange(next);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function updateTracking(patch: SettingsPatch, refresh = true): Promise<boolean> {
    if (remote) {
      const ok = await applyServerPatch("tracking", patch);
      if (ok && refresh) onDataChanged();
      return ok;
    }
    const next = updateOfflineSettings({
      ...(patch.disabledAgents !== undefined ? { disabledAgents: patch.disabledAgents } : {}),
      ...(patch.pollIntervalMs !== undefined ? { pollIntervalMs: patch.pollIntervalMs } : {}),
      ...(patch.pricingOverrides !== undefined ? { pricingOverrides: patch.pricingOverrides } : {}),
    });
    onOfflineSettingsChange(next);
    return true;
  }

  async function updatePricingOverrides(nextOverrides: Record<string, PricingOverride>): Promise<boolean> {
    if (remote) {
      const ok = await applyServerPatch("pricing", { pricingOverrides: nextOverrides });
      if (ok) onDataChanged();
      return ok;
    }
    const next = updateOfflineSettings({ pricingOverrides: nextOverrides });
    onOfflineSettingsChange(next);
    return true;
  }

  async function handleToggleAgent(agent: AgentTrackingStatus, enabled: boolean): Promise<void> {
    const next = enabled
      ? disabledAgents.filter((id) => id !== agent.id)
      : [...new Set([...disabledAgents, agent.id])];
    await updateTracking({ disabledAgents: next });
  }

  async function handlePollChange(value: number): Promise<void> {
    await updateTracking({ pollIntervalMs: value });
  }

  async function handleRescan(): Promise<void> {
    if (rescanning) return;
    setRescanning(true);
    setRescanFeedback(null);
    setError(null);
    let canReachServer = serverConnected;
    if (!canReachServer) {
      const caps = await loadServerCapabilities({ refresh: true }).catch(() => null);
      canReachServer = caps?.connected === true;
    }
    if (!canReachServer) {
      setRescanning(false);
      setRescanFeedback({
        kind: "error",
        text: demoMode
          ? "Demo mode — no live local sources are scanned."
          : "Rescan requires the local TokenLens server.",
      });
      return;
    }
    try {
      const result: RescanResponse = await rescanServer();
      if (result.demo || result.demoMode) {
        setRescanFeedback({
          kind: "ok",
          text: "Demo mode — bundled dataset active, no local logs scanned.",
        });
      } else {
        const sessionsCount = result.count ?? result.sessionCount ?? result.totalSessions ?? 0;
        const detections = result.detections ?? [];
        const activeCount = detections.filter((d) => d.status === "active" && !d.disabled).length;
        setRescanFeedback({
          kind: "ok",
          text: `Rescan complete · ${formatNumber(sessionsCount)} sessions · ${activeCount} active ${activeCount === 1 ? "agent" : "agents"}`,
        });
      }
      const fresh = await onRefreshSettings();
      if (fresh) onServerSettingsChange(fresh);
      onDataChanged();
    } catch (e) {
      setRescanFeedback({
        kind: "error",
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setRescanning(false);
    }
  }

  async function handleResetAll(): Promise<void> {
    setBusy("reset-all");
    setError(null);
    try {
      const defaults = resetPreferences();
      onAppearanceChange(defaults);
      if (remote) {
        const next = await resetServerSettings("all");
        onServerSettingsChange(next);
        onOfflineSettingsChange(resetOfflineSettings("all"));
        onDataChanged();
      } else {
        onOfflineSettingsChange(resetOfflineSettings("all"));
      }
      setResetDialogOpen(false);
      setNotice("Preferences reset to defaults. Usage history was not modified.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  async function handleResetPricing(): Promise<void> {
    setBusy("reset-pricing");
    setError(null);
    try {
      if (remote) {
        const next = await resetServerSettings("pricing");
        onServerSettingsChange(next);
        onDataChanged();
      } else {
        onOfflineSettingsChange(resetOfflineSettings("pricing"));
      }
      setPricingResetOpen(false);
      setPricingDrafts({});
      setNotice("Pricing overrides reset to the built-in local table.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  const filteredPricingModels = useMemo(() => {
    const q = pricingQuery.trim().toLowerCase();
    return MODEL_PRICING_TABLE.filter((rule) => {
      if (pricingCategory !== "all" && rule.category !== pricingCategory) return false;
      if (!q) return true;
      return (
        rule.model.toLowerCase().includes(q) ||
        rule.provider.toLowerCase().includes(q) ||
        providerDisplayName(rule.provider).toLowerCase().includes(q)
      );
    });
  }, [pricingQuery, pricingCategory]);

  const hasInvalidPricingDraft = useMemo(
    () =>
      Object.values(pricingDrafts).some(
        (draft) =>
          parseRateInput(draft.input) === null ||
          parseRateInput(draft.output) === null ||
          parseRateInput(draft.cacheRead) === null,
      ),
    [pricingDrafts],
  );

  function clearPricingDraft(model: string): void {
    setPricingDrafts((current) => {
      if (!(model in current)) return current;
      const next = { ...current };
      delete next[model];
      return next;
    });
  }

  function clearPricingDraftIfMatches(model: string, committed: PricingDraft): void {
    setPricingDrafts((current) => {
      const latest = current[model];
      if (
        !latest ||
        latest.input !== committed.input ||
        latest.output !== committed.output ||
        latest.cacheRead !== committed.cacheRead
      ) {
        return current;
      }
      const next = { ...current };
      delete next[model];
      return next;
    });
  }

  async function persistPricingOverrides(
    next: Record<string, PricingOverride>,
    message?: string,
  ): Promise<boolean> {
    pricingOverridesRef.current = next;
    pricingPendingSavesRef.current += 1;
    let ok = false;
    const run = pricingSaveChainRef.current.then(async () => {
      ok = await updatePricingOverrides(next);
    });
    pricingSaveChainRef.current = run.catch(() => undefined);
    try {
      await run;
    } finally {
      pricingPendingSavesRef.current = Math.max(0, pricingPendingSavesRef.current - 1);
      if (!ok && pricingPendingSavesRef.current === 0) {
        pricingOverridesRef.current = pricingOverridesPropRef.current;
      }
    }
    if (ok && message) setNotice(message);
    return ok;
  }

  function handlePricingDraftChange(
    rule: PricingRule,
    field: PricingRateField,
    value: string,
  ): void {
    setPricingDrafts((current) => {
      const base = current[rule.model] ?? draftFromRule(rule, pricingOverridesRef.current[rule.model]);
      return { ...current, [rule.model]: { ...base, [field]: value } };
    });
  }

  function restorePricingDraft(rule: PricingRule): void {
    clearPricingDraft(rule.model);
  }

  async function commitPricingDraft(rule: PricingRule): Promise<void> {
    const draft = pricingDrafts[rule.model];
    if (!draft) return;
    const input = parseRateInput(draft.input);
    const output = parseRateInput(draft.output);
    const cacheRead = parseRateInput(draft.cacheRead);
    if (input === null || output === null || cacheRead === null) return;

    const currentOverrides = pricingOverridesRef.current;
    const existing = currentOverrides[rule.model];
    const cacheWrite = existing?.cacheWritePerMillion ?? rule.cacheWrite;
    const matchesBase =
      input === rule.input &&
      output === rule.output &&
      cacheRead === rule.cacheRead &&
      cacheWrite === rule.cacheWrite;

    let next: Record<string, PricingOverride> | null = null;
    let successMessage: string | undefined;

    if (matchesBase) {
      if (existing) {
        next = { ...currentOverrides };
        delete next[rule.model];
        successMessage = `Restored built-in pricing for ${rule.model}.`;
      }
    } else {
      const unchangedFromExisting =
        existing !== undefined &&
        input === existing.inputPerMillion &&
        output === existing.outputPerMillion &&
        cacheRead === (existing.cacheReadPerMillion ?? rule.cacheRead) &&
        cacheWrite === (existing.cacheWritePerMillion ?? rule.cacheWrite);
      if (!unchangedFromExisting) {
        next = {
          ...currentOverrides,
          [rule.model]: {
            inputPerMillion: input,
            outputPerMillion: output,
            cacheReadPerMillion: cacheRead,
            cacheWritePerMillion: cacheWrite,
          },
        };
        successMessage = `Saved custom pricing for ${rule.model}.`;
      }
    }

    if (!next) {
      clearPricingDraft(rule.model);
      return;
    }

    const committedDraft = draft;
    const ok = await persistPricingOverrides(next, successMessage);
    if (ok) clearPricingDraftIfMatches(rule.model, committedDraft);
  }

  async function clearPricingModel(model: string): Promise<void> {
    const currentOverrides = pricingOverridesRef.current;
    if (!(model in currentOverrides)) {
      clearPricingDraft(model);
      return;
    }
    const next = { ...currentOverrides };
    delete next[model];
    const ok = await persistPricingOverrides(next, `Restored built-in pricing for ${model}.`);
    if (ok) clearPricingDraft(model);
  }

  const githubLink = SOCIAL_LINKS.find((link) => link.platform === "GitHub" && !link.isPlaceholder);
  const pollOptions = buildPollOptions(pollIntervalMs);

  return (
    <main className="mx-auto w-full max-w-5xl px-3 py-[var(--tl-page-pad-y)] sm:px-4">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[15px] font-semibold leading-5 tracking-[-0.01em] text-primary-text">
            Settings
          </h1>
          <p className="mt-0.5 text-xs leading-4 text-muted-text">
            Local preferences · stored on this machine only
          </p>
        </div>
        <button
          type="button"
          onClick={() => setResetDialogOpen(true)}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-well px-2.5 text-xs text-secondary-text transition-colors duration-150 hover:border-line-strong hover:bg-hover hover:text-primary-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-line-strong"
        >
          <RotateCcw size={13} strokeWidth={1.5} aria-hidden="true" />
          Reset preferences
        </button>
      </div>

      {(error || notice) && (
        <div
          role={error ? "alert" : "status"}
          className={`mb-3 flex items-start justify-between gap-3 rounded-lg border px-3 py-2 text-xs leading-4 ${
            error
              ? "border-err/40 bg-err/10 text-err"
              : "border-accent-border bg-accent-soft text-secondary-text"
          }`}
        >
          <span className="min-w-0 break-words">{error ?? notice}</span>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setNotice(null);
            }}
            aria-label="Dismiss message"
            className="shrink-0 text-muted-text hover:text-primary-text"
          >
            <X size={13} strokeWidth={1.5} />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-5 md:grid-cols-[200px_minmax(0,1fr)] md:items-start">
        <nav
          aria-label="Settings categories"
          className="-mx-1 flex flex-wrap gap-1 px-1 md:mx-0 md:flex-col md:flex-nowrap md:rounded-xl md:border md:border-line md:bg-card md:p-1.5"
        >
          {CATEGORIES.map((item) => {
            const active = category === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setCategory(item.id)}
                aria-current={active ? "page" : undefined}
                className={`inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border px-2.5 py-1.5 text-left text-xs leading-4 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-line-strong md:w-full ${
                  active
                    ? "border-accent-border bg-accent-soft font-medium text-primary-text"
                    : "border-transparent text-secondary-text hover:bg-hover hover:text-primary-text"
                }`}
              >
                <span className={active ? "text-accent" : "text-muted-text"}>{item.icon}</span>
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="min-w-0 space-y-[var(--tl-section-gap)]">
          {checkingServer && category === "tracking" && (
            <div className="flex items-center gap-2 rounded-lg border border-line bg-well px-3 py-2 text-xs text-muted-text">
              <Loader2 size={13} strokeWidth={1.5} className="animate-spin" />
              Checking local server settings…
            </div>
          )}

          {category === "appearance" && (
            <SettingsCard>
              <div className="pb-3">
                <h2 className="text-sm font-medium text-primary-text">Appearance</h2>
                <p className="mt-0.5 text-xs leading-4 text-muted-text">
                  Theme, accent, and density apply immediately across TokenLens.
                </p>
              </div>
              <Divider />
              <Row label="Theme" hint="Dark preserves the Obsidian palette; System follows your OS.">
                <SegmentedControl
                  ariaLabel="Theme"
                  value={appearance.theme}
                  options={[
                    { value: "dark", label: "Dark", icon: <Moon size={13} strokeWidth={1.5} /> },
                    { value: "light", label: "Light", icon: <Sun size={13} strokeWidth={1.5} /> },
                    { value: "system", label: "System", icon: <Monitor size={13} strokeWidth={1.5} /> },
                  ]}
                  onChange={(theme) => onAppearanceChange({ ...appearance, theme })}
                />
              </Row>
              <Divider />
              <Row
                label="Accent Color"
                hint="Highlights navigation, toggles, and primary charts. Agent colors stay fixed."
              >
                <div
                  role="radiogroup"
                  aria-label="Accent color"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {ACCENT_PRESETS.map((preset) => {
                    const active = appearance.accent === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        aria-label={preset.label}
                        title={preset.label}
                        onClick={() =>
                          onAppearanceChange({ ...appearance, accent: preset.id })
                        }
                        className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2 text-xs transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-line-strong ${
                          active
                            ? "border-accent-border bg-accent-soft font-medium text-primary-text"
                            : "border-line bg-well text-secondary-text hover:bg-hover hover:text-primary-text"
                        }`}
                      >
                        <span
                          className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full"
                          style={{ backgroundColor: preset.color }}
                          aria-hidden="true"
                        >
                          {active && (
                            <Check size={10} strokeWidth={2.5} className="text-[#09090B]" />
                          )}
                        </span>
                        <span>{preset.label}</span>
                      </button>
                    );
                  })}
                </div>
              </Row>
              <Divider />
              <Row label="Interface Density" hint="Compact keeps more on screen; Comfortable adds room.">
                <SegmentedControl
                  ariaLabel="Interface density"
                  value={appearance.density}
                  options={[
                    { value: "compact", label: "Compact" },
                    { value: "comfortable", label: "Comfortable" },
                  ]}
                  onChange={(density) => onAppearanceChange({ ...appearance, density })}
                />
              </Row>
            </SettingsCard>
          )}

          {category === "tracking" && (
            <>
              <SettingsCard>
                <div className="pb-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-medium text-primary-text">Tracking</h2>
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] leading-4 ${
                        trackingSummary.mode === "live"
                          ? "border-accent-border bg-accent-soft text-primary-text"
                          : "border-line bg-well text-secondary-text"
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          trackingSummary.mode === "live" ? "bg-accent" : "bg-muted-text"
                        }`}
                        aria-hidden="true"
                      />
                      {trackingSummary.mode === "live"
                        ? trackingSummary.pollingActive
                          ? `Live · polling ${pollLabel(trackingSummary.effectivePollIntervalMs)}`
                          : "Live · manual only"
                        : trackingSummary.mode === "demo"
                          ? "Demo mode"
                          : checkingServer
                            ? "Checking…"
                            : "Offline"}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs leading-4 text-muted-text">
                    Local discovery is read-only. Disabling an agent stops future scans without touching its files or history.
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-2 border-t border-line pt-3 sm:grid-cols-4">
                  <div className="rounded-lg border border-line bg-well px-2.5 py-2">
                    <div className="text-[10px] uppercase tracking-[0.06em] text-muted-text">Active</div>
                    <div className="mt-0.5 font-mono text-sm font-medium text-primary-text tabular-nums">
                      {trackingSummary.activeAgentCount}
                    </div>
                  </div>
                  <div className="rounded-lg border border-line bg-well px-2.5 py-2">
                    <div className="text-[10px] uppercase tracking-[0.06em] text-muted-text">Detected</div>
                    <div className="mt-0.5 font-mono text-sm font-medium text-primary-text tabular-nums">
                      {trackingSummary.detectedAgentCount}
                    </div>
                  </div>
                  <div className="rounded-lg border border-line bg-well px-2.5 py-2">
                    <div className="text-[10px] uppercase tracking-[0.06em] text-muted-text">Disabled</div>
                    <div className="mt-0.5 font-mono text-sm font-medium text-primary-text tabular-nums">
                      {trackingSummary.disabledAgentCount}
                    </div>
                  </div>
                  <div className="rounded-lg border border-line bg-well px-2.5 py-2">
                    <div className="text-[10px] uppercase tracking-[0.06em] text-muted-text">Last scan</div>
                    <div
                      className="mt-0.5 truncate font-mono text-[11px] leading-5 text-secondary-text tabular-nums"
                      title={trackingSummary.lastScanAt ?? "Never scanned"}
                    >
                      {formatTimestamp(trackingSummary.lastScanAt)}
                    </div>
                  </div>
                </div>

                <div className="mt-3 border-t border-line pt-1">
                  <Row
                    label="Refresh / Polling Interval"
                    hint="Applies immediately and persists across restarts. Manual only pauses background polling."
                  >
                    <div className="flex items-center gap-2">
                      <select
                        aria-label="Polling interval"
                        value={String(pollIntervalMs)}
                        disabled={busy === "tracking"}
                        onChange={(event) => void handlePollChange(Number(event.target.value))}
                        className="h-8 rounded-md border border-line bg-well px-2 text-xs text-primary-text outline-none transition-colors duration-150 focus:border-line-strong disabled:opacity-60"
                      >
                        {pollOptions.map((option) => (
                          <option key={option.value} value={String(option.value)}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                      {busy === "tracking" && (
                        <Loader2 size={13} strokeWidth={1.5} className="animate-spin text-muted-text" />
                      )}
                    </div>
                  </Row>
                </div>
              </SettingsCard>

              <SettingsCard>
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
                  <div>
                    <h2 className="text-sm font-medium text-primary-text">Agent Trackers</h2>
                    <p className="mt-0.5 text-xs leading-4 text-muted-text">
                      {demoMode
                        ? "Demo dataset agents — toggles apply to the sample sessions."
                        : "Detected local agents. Unavailable agents are read-only."}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRescan()}
                    disabled={rescanning || busy !== null}
                    title={serverConnected ? "Rescan local agent logs (read-only)" : "Rescan requires the local TokenLens server"}
                    className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-line bg-well px-2.5 text-xs text-secondary-text transition-colors duration-150 hover:border-line-strong hover:bg-hover hover:text-primary-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-line-strong disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <RefreshCw
                      size={13}
                      strokeWidth={1.5}
                      className={rescanning ? "animate-spin" : undefined}
                      aria-hidden="true"
                    />
                    {rescanning ? "Rescanning…" : "Rescan now"}
                  </button>
                </div>
                {rescanFeedback && (
                  <div
                    role="status"
                    className={`mb-2 rounded-md border px-2.5 py-1.5 text-xs leading-4 ${
                      rescanFeedback.kind === "error"
                        ? "border-err/40 bg-err/10 text-err"
                        : "border-line bg-well text-secondary-text"
                    }`}
                  >
                    {rescanFeedback.text}
                  </div>
                )}
                {agentsForList.length === 0 ? (
                  <div className="border-t border-line py-5 text-center text-xs text-muted-text">
                    {demoMode
                      ? "No demo agents available."
                      : "No local agents detected yet. Run a coding agent locally, then rescan."}
                  </div>
                ) : (
                  <ul className="divide-y divide-line border-t border-line">
                    {agentsForList.map((agent) => {
                      const unavailable = agent.status === "detected-no-usage";
                      const canToggle = !unavailable || agent.disabled;
                      const enabled = !agent.disabled;
                      return (
                        <li
                          key={agent.id}
                          className="flex items-center justify-between gap-3 py-[var(--tl-row-pad)]"
                        >
                          <span className="flex min-w-0 items-center gap-2.5">
                            <AgentDot agent={agent.id} />
                            <span className="min-w-0">
                              <span className="flex flex-wrap items-center gap-1.5">
                                <span className="truncate text-[13px] font-medium text-primary-text">
                                  {agent.name}
                                </span>
                                {agent.disabled ? (
                                  <span className="rounded border border-line bg-well px-1.5 py-0.5 text-[10px] leading-3 text-muted-text">
                                    Disabled
                                  </span>
                                ) : unavailable ? (
                                  <span className="rounded border border-line bg-well px-1.5 py-0.5 text-[10px] leading-3 text-muted-text">
                                    Detected — usage unavailable
                                  </span>
                                ) : (
                                  <span className="rounded border border-accent-border bg-accent-soft px-1.5 py-0.5 text-[10px] leading-3 text-primary-text">
                                    Enabled
                                  </span>
                                )}
                              </span>
                              <span className="mt-0.5 block truncate font-mono text-[11px] leading-4 text-muted-text">
                                {agent.adapter} · {formatNumber(agent.sessionCount)} sessions
                                {unavailable && agent.reason ? ` · ${agent.reason}` : ""}
                              </span>
                            </span>
                          </span>
                          {canToggle ? (
                            <button
                              type="button"
                              role="switch"
                              aria-checked={enabled}
                              aria-label={`${enabled ? "Disable" : "Enable"} tracking for ${agent.name}`}
                              disabled={busy === "tracking"}
                              onClick={() => void handleToggleAgent(agent, !enabled)}
                              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-line-strong disabled:cursor-not-allowed disabled:opacity-60 ${
                                enabled
                                  ? "border-accent-border bg-accent"
                                  : "border-line-strong bg-well"
                              }`}
                            >
                              <span
                                className={`inline-block h-3.5 w-3.5 rounded-full transition-transform duration-150 ${
                                  enabled
                                    ? "translate-x-[17px] bg-[var(--tl-accent-fg)]"
                                    : "translate-x-[2px] bg-muted-text"
                                }`}
                                aria-hidden="true"
                              />
                            </button>
                          ) : (
                            <span
                              className="shrink-0 rounded border border-line bg-well px-2 py-1 text-[11px] text-muted-text"
                              title={agent.reason ?? "Usage unavailable from local storage"}
                            >
                              Read-only
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </SettingsCard>
            </>
          )}

          {category === "pricing" && (
            <SettingsCard>
              <div className="flex flex-wrap items-start justify-between gap-3 pb-3">
                <div className="min-w-0">
                  <h2 className="text-sm font-medium text-primary-text">Local Pricing</h2>
                  <p className="mt-0.5 max-w-[520px] text-xs leading-4 text-muted-text">
                    All costs are local estimates based on token counts and local pricing rates — never billed amounts.
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-text tabular-nums">
                    <span className="rounded-md border border-line bg-well px-2 py-0.5">
                      {MODEL_PRICING_TABLE.length} models
                    </span>
                    <span className="rounded-md border border-line bg-well px-2 py-0.5">
                      {overridesCount} active {overridesCount === 1 ? "override" : "overrides"}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setPricingResetOpen(true)}
                  disabled={overridesCount === 0 || busy !== null}
                  title={
                    overridesCount === 0
                      ? "No custom pricing overrides to reset"
                      : "Restore built-in local pricing rates"
                  }
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-line bg-well px-2.5 text-xs text-secondary-text transition-colors duration-150 hover:border-line-strong hover:bg-hover hover:text-primary-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-line-strong disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <RotateCcw size={13} strokeWidth={1.5} aria-hidden="true" />
                  Reset pricing overrides
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
                <div className="relative w-full sm:w-[240px]">
                  <Search
                    size={13}
                    strokeWidth={1.5}
                    className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-text"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    value={pricingQuery}
                    onChange={(event) => setPricingQuery(event.target.value)}
                    placeholder="Search model or provider..."
                    aria-label="Search pricing models or providers"
                    className="h-8 w-full rounded-md border border-line bg-well pl-8 pr-2.5 text-xs text-primary-text placeholder:text-muted-text focus:border-line-strong focus:outline-none"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <SegmentedControl
                    ariaLabel="Pricing category"
                    value={pricingCategory}
                    options={PRICING_CATEGORY_FILTERS}
                    onChange={setPricingCategory}
                  />
                  <span className="font-mono text-[11px] text-muted-text tabular-nums">
                    {filteredPricingModels.length} of {MODEL_PRICING_TABLE.length}
                  </span>
                </div>
              </div>

              {hasInvalidPricingDraft && (
                <p role="alert" className="mt-2 text-xs text-err">
                  Rates must be non-negative finite numbers.
                </p>
              )}

              <div className="scroll-thin mt-3 max-h-[420px] overflow-y-auto rounded-lg border border-line">
                <table className="w-full min-w-[560px] border-collapse text-left text-xs">
                  <thead className="sticky top-0 z-10 bg-well text-[10px] uppercase tracking-[0.06em] text-muted-text">
                    <tr>
                      <th scope="col" className="px-2.5 py-2 font-medium">Model</th>
                      <th scope="col" className="px-2 py-2 text-right font-medium">Input $/1M</th>
                      <th scope="col" className="px-2 py-2 text-right font-medium">Output $/1M</th>
                      <th scope="col" className="px-2 py-2 text-right font-medium">Cache Read $/1M</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {filteredPricingModels.map((rule) => {
                      const override = pricingOverrides[rule.model];
                      const draft = pricingDrafts[rule.model] ?? draftFromRule(rule, override);
                      const locked = isFreeModel(rule.model);
                      const inputValue = parseRateInput(draft.input);
                      const outputValue = parseRateInput(draft.output);
                      const cacheReadValue = parseRateInput(draft.cacheRead);
                      const draftModified =
                        (inputValue !== null && inputValue !== rule.input) ||
                        (outputValue !== null && outputValue !== rule.output) ||
                        (cacheReadValue !== null && cacheReadValue !== rule.cacheRead);
                      const showOverridden = Boolean(override) || draftModified;
                      return (
                        <tr key={rule.model} className={override ? "bg-accent-soft" : undefined}>
                          <td className="px-2.5 py-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono text-[11px] text-primary-text">{rule.model}</span>
                              {showOverridden && (
                                <span className="rounded border border-accent-border bg-accent-soft px-1.5 py-0.5 text-[10px] leading-3 text-primary-text">
                                  Overridden
                                </span>
                              )}
                              {override && (
                                <button
                                  type="button"
                                  onClick={() => void clearPricingModel(rule.model)}
                                  disabled={busy === "pricing"}
                                  aria-label={`Reset pricing for ${rule.model}`}
                                  title="Restore built-in rate"
                                  className="inline-flex h-4 w-4 items-center justify-center rounded text-muted-text transition-colors hover:text-primary-text disabled:opacity-50"
                                >
                                  <RotateCcw size={10} strokeWidth={1.5} aria-hidden="true" />
                                </button>
                              )}
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] leading-3 text-muted-text">
                              <span>{providerDisplayName(rule.provider)}</span>
                              <span className="rounded border border-line bg-well px-1.5 py-0.5">
                                {PRICING_CATEGORY_LABELS[rule.category]}
                              </span>
                            </div>
                          </td>
                          {(["input", "output", "cacheRead"] as const).map((field) => {
                            const value = draft[field];
                            const invalid = parseRateInput(value) === null;
                            const fieldLabel = field === "cacheRead" ? "cache read" : field;
                            return (
                              <td key={field} className="px-2 py-1.5 text-right">
                                <input
                                  type="number"
                                  min="0"
                                  step="0.001"
                                  inputMode="decimal"
                                  value={value}
                                  disabled={locked}
                                  title={
                                    locked
                                      ? "Free-tier models always estimate at $0"
                                      : invalid
                                        ? "Enter a non-negative number"
                                        : undefined
                                  }
                                  aria-label={`${rule.model} ${fieldLabel} rate`}
                                  aria-invalid={invalid || undefined}
                                  onChange={(event) =>
                                    handlePricingDraftChange(rule, field, event.target.value)
                                  }
                                  onBlur={() => void commitPricingDraft(rule)}
                                  onKeyDown={(event) => {
                                    if (event.key === "Enter") {
                                      event.preventDefault();
                                      event.currentTarget.blur();
                                    } else if (event.key === "Escape") {
                                      event.preventDefault();
                                      restorePricingDraft(rule);
                                    }
                                  }}
                                  className={`h-7 w-[78px] rounded border bg-well px-1.5 text-right font-mono text-[11px] tabular-nums outline-none transition-colors focus:border-accent-border ${
                                    invalid
                                      ? "border-err text-err"
                                      : "border-line text-primary-text"
                                  } disabled:cursor-not-allowed disabled:opacity-60`}
                                />
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                    {filteredPricingModels.length === 0 && (
                      <tr>
                        <td colSpan={4} className="px-3 py-6 text-center text-xs text-muted-text">
                          {pricingQuery.trim()
                            ? `No models match “${pricingQuery.trim()}”.`
                            : "No models in this category."}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </SettingsCard>
          )}

          {category === "about" && (
            <SettingsCard>
              <div className="flex items-start gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line bg-well text-primary-text">
                  <LogoMark className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-[15px] font-semibold leading-5 text-primary-text">TokenLens</h2>
                    <span className="rounded-md border border-line bg-well px-1.5 py-0.5 font-mono text-[10px] leading-3 text-secondary-text">
                      v{resolvedVersion}
                    </span>
                  </div>
                  <p className="mt-1 text-xs leading-4 text-secondary-text">
                    100% local-first, zero-telemetry observability for AI coding agents.
                  </p>
                </div>
              </div>

              <div className="mt-4 divide-y divide-line border-t border-line">
                {githubLink && (
                  <div className="flex items-center justify-between gap-3 py-[var(--tl-row-pad)]">
                    <span className="text-xs text-muted-text">GitHub Repository</span>
                    <a
                      href={githubLink.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 font-mono text-[11px] text-secondary-text transition-colors hover:text-primary-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-line-strong"
                      aria-label="GitHub Repository (opens in a new tab)"
                    >
                      {githubLink.href.replace(/^https?:\/\//, "")}
                      <ExternalLink size={12} strokeWidth={1.5} aria-hidden="true" />
                    </a>
                  </div>
                )}
                <div className="flex items-center justify-between gap-3 py-[var(--tl-row-pad)]">
                  <span className="text-xs text-muted-text">License</span>
                  <span className="text-xs text-secondary-text">MIT License</span>
                </div>
                <div className="flex items-center justify-between gap-3 py-[var(--tl-row-pad)]">
                  <span className="text-xs text-muted-text">Privacy</span>
                  <span className="text-xs text-secondary-text">Local-only · No accounts · No telemetry</span>
                </div>
              </div>

              <p className="mt-3 border-t border-line pt-3 text-[11px] leading-4 text-muted-text">
                Built with React, Vite, Tailwind CSS, Recharts, Lucide, and Node's built-in SQLite. Source agent databases and logs remain strictly read-only.
              </p>
            </SettingsCard>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={resetDialogOpen}
        title="Reset preferences?"
        description="Resets appearance, tracking, and pricing preferences to defaults. Your tracked usage history is never deleted."
        confirmLabel="Reset preferences"
        busy={busy === "reset-all"}
        onCancel={() => {
          if (busy !== "reset-all") setResetDialogOpen(false);
        }}
        onConfirm={() => void handleResetAll()}
      />
      <ConfirmDialog
        open={pricingResetOpen}
        title="Reset pricing overrides?"
        description="Restores the exact built-in local pricing table for every model. Your usage history and estimated totals will recalculate; no indexed sessions or usage records are deleted."
        confirmLabel="Reset overrides"
        busy={busy === "reset-pricing"}
        onCancel={() => {
          if (busy !== "reset-pricing") setPricingResetOpen(false);
        }}
        onConfirm={() => void handleResetPricing()}
      />
    </main>
  );
}
