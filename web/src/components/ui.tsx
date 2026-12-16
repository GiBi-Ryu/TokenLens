import type { AgentName } from "@tokenlens/shared";
import { AGENT_COLORS, AGENT_LABELS } from "../lib/data";

export function LogoMark({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.25" />
      <circle cx="8" cy="8" r="2.5" stroke="currentColor" strokeWidth="1.25" />
      <path d="M8 1.5V4M8 12v2.5M1.5 8H4M12 8h2.5" stroke="currentColor" strokeLinecap="round" strokeWidth="1.25" />
    </svg>
  );
}

/** 6px agent dot — always rendered inside a neutral bordered pill by its parents. */
export function AgentDot({ agent, className = "" }: { agent: AgentName; className?: string }) {
  return (
    <span
      className={`inline-block h-[6px] w-[6px] shrink-0 rounded-full ${className}`}
      style={{ backgroundColor: AGENT_COLORS[agent] }}
      aria-hidden="true"
    />
  );
}

export function AgentPill({ agent, long = true }: { agent: AgentName; long?: boolean }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-line bg-card px-2 py-0.5 text-[12px] leading-4 text-primary-text">
      <AgentDot agent={agent} />
      <span>{long ? AGENT_LABELS[agent] : agent}</span>
    </span>
  );
}

export function Kbd({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <kbd
      className={`inline-flex items-center gap-0.5 rounded border border-line bg-well px-1.5 py-0.5 font-mono text-[11px] leading-none text-secondary-text ${className}`}
    >
      {children}
    </kbd>
  );
}

export function SpikeDot({ title }: { title?: string }) {
  return (
    <span
      className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-warn"
      style={{ backgroundColor: "#F59E0B" }}
      title={title ?? "Context spike"}
      aria-label={title ?? "Context spike"}
    />
  );
}
