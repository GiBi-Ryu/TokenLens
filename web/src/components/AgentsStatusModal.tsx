import { useMemo, useState } from "react";
import { X } from "lucide-react";
import { cloudOnlyAgentDetail, JULES_SUNSET_NOTICE } from "@tokenlens/shared";
import type { AgentRegistryEntry } from "../lib/data";
import { agentColor } from "../lib/data";
import { formatCompact, formatNumber, formatUsd } from "../lib/format";
import { AgentDot } from "./ui";

interface Props {
  agents: AgentRegistryEntry[];
  onClose: () => void;
  onSelectAgent?: (agentId: string) => void;
}

const GROUPS: Array<{ key: string; label: string; match: (a: AgentRegistryEntry) => boolean }> = [
  { key: "active", label: "Active", match: (a) => a.status === "active" },
  { key: "detected", label: "Detected — usage unavailable", match: (a) => a.status === "detected-no-usage" },
  { key: "not-installed", label: "Not installed", match: (a) => a.status === "not-installed" },
  { key: "cloud-only", label: "Cloud / Detection-only", match: (a) => a.status === "cloud-only" },
];

function statusDetail(agent: AgentRegistryEntry): string {
  if (agent.status === "cloud-only") {
    if (agent.id === "jules") {
      return agent.installed
        ? `installed (cloud-backed) · ${JULES_SUNSET_NOTICE}`
        : `Runs in Google cloud — ${JULES_SUNSET_NOTICE}; no local token file on disk`;
    }
    return agent.reason || cloudOnlyAgentDetail(agent.id);
  }
  if (agent.status === "detected-no-usage") {
    return agent.reason ?? "Installed locally; no trustworthy local token ledger found";
  }
  if (agent.status === "not-installed") {
    return "No local install or session data found";
  }
  return "";
}

function StatusBadge({ agent }: { agent: AgentRegistryEntry }) {
  if (agent.status === "active") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-ok/30 bg-ok/10 px-2 py-0.5 text-[10px] font-medium leading-3 text-primary-text">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-ok" aria-hidden="true" />
        Active
      </span>
    );
  }
  if (agent.status === "cloud-only") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-well px-2 py-0.5 text-[10px] font-medium leading-3 text-muted-text">
        <span
          className="inline-block h-1.5 w-1.5 rounded-full"
          style={{ backgroundColor: "var(--tl-agent-cloud)" }}
          aria-hidden="true"
        />
        Cloud-only
      </span>
    );
  }
  if (agent.status === "detected-no-usage") {
    return (
      <span className="inline-flex items-center rounded-full border border-line bg-well px-2 py-0.5 text-[10px] leading-3 text-muted-text">
        Detected · usage unavailable
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-full border border-line bg-well px-2 py-0.5 text-[10px] leading-3 text-muted-text">
      Not installed
    </span>
  );
}

export function AgentsStatusModal({ agents, onClose, onSelectAgent }: Props) {
  const [group, setGroup] = useState<string>("active");
  const grouped = useMemo(() => {
    const map = new Map<string, AgentRegistryEntry[]>();
    for (const g of GROUPS) map.set(g.key, agents.filter(g.match));
    return map;
  }, [agents]);
  const visible = grouped.get(group) ?? [];
  const activeCount = grouped.get("active")?.length ?? 0;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-[var(--tl-overlay)] px-4 py-10" role="dialog" aria-modal="true" aria-label="Agents registry" onClick={onClose}>
      <div className="flex flex-col max-h-[82vh] overflow-hidden w-full max-w-[760px] rounded-lg border border-line-strong bg-card shadow-[var(--tl-shadow-popover)]" onClick={(e) => e.stopPropagation()}>
        <div className="flex shrink-0 items-center justify-between border-b border-line px-4 py-3">
          <div>
            <h2 className="text-[15px] font-medium text-primary-text">Agents registry</h2>
            <p className="text-[12px] text-muted-text tabular-nums">{activeCount} active / 53 recognized · local-first, read-only</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close agents registry" className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-line bg-well text-secondary-text hover:bg-hover hover:text-primary-text">
            <X size={15} strokeWidth={1.5} />
          </button>
        </div>
        <div className="scroll-thin flex shrink-0 gap-1 overflow-x-auto overflow-y-hidden border-b border-line bg-well px-3 py-2" role="tablist" aria-label="Agent status groups">
          {GROUPS.map((g) => {
            const count = grouped.get(g.key)?.length ?? 0;
            const active = group === g.key;
            return (
              <button key={g.key} type="button" role="tab" aria-selected={active} onClick={() => setGroup(g.key)} className={`shrink-0 whitespace-nowrap rounded px-3 py-2 text-[12px] leading-4 ${active ? "bg-hover font-medium text-primary-text" : "text-secondary-text hover:text-primary-text"}`}>
                {g.label} <span className="text-muted-text tabular-nums">({count})</span>
              </button>
            );
          })}
        </div>
        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto p-3">
          {visible.length === 0 ? (
            <p className="px-2 py-8 text-center text-[13px] text-muted-text">No agents in this group.</p>
          ) : (
            <ul className="space-y-1">
              {visible.map((a) => (
                <li key={a.id}>
                  <button type="button" onClick={() => { if (a.status === "active") { onSelectAgent?.(a.id); onClose(); } }} disabled={a.status !== "active"} className={`flex w-full items-start justify-between gap-3 rounded px-3 py-2 text-left ${a.status === "active" ? "hover:bg-hover" : "cursor-default"}`} title={a.reason ?? a.id}>
                    <span className="flex min-w-0 items-center gap-2">
                      <AgentDot agent={a.id} />
                      <span className="min-w-0">
                        <span className="block truncate text-[13px] font-medium text-primary-text">{a.name}</span>
                        <span className="block truncate font-mono text-[11px] text-muted-text">{a.id} · {a.category} · {a.capability}</span>
                      </span>
                    </span>
                    <span className="flex max-w-[340px] shrink-0 flex-col items-end gap-1 text-right">
                      <span className="flex items-center gap-2">
                        <StatusBadge agent={a} />
                        {a.status === "active" && (
                          <span className="font-mono text-[12px] text-primary-text tabular-nums">{formatCompact(a.totalTokens)} tok · {formatUsd(a.costUsd)}</span>
                        )}
                      </span>
                      <span className="line-clamp-2 text-[11px] leading-4 text-muted-text" title={statusDetail(a)}>
                        {statusDetail(a)}
                      </span>
                      {a.status === "cloud-only" ? (
                        <span className="block font-mono text-[11px] text-muted-text tabular-nums">0 local tokens</span>
                      ) : (
                        <span className="block font-mono text-[11px] text-muted-text tabular-nums">{formatNumber(a.sessionCount)} sessions</span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="shrink-0 border-t border-line px-4 py-2.5 text-[11px] text-muted-text">
          Detected–unavailable agents are installed locally but expose no trustworthy local token ledger. Cloud-only agents run in the browser/cloud and stay at 0 local tokens — TokenLens never fabricates counts or scrapes cloud accounts or cookies. Dot: <span className="inline-block h-2 w-2 rounded-full align-middle" style={{ backgroundColor: agentColor("opencode") }} aria-hidden="true" /> category color (see DESIGN.md).
        </div>
      </div>
    </div>
  );
}
