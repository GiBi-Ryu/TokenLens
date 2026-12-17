import { useEffect, useMemo, useRef, useState } from "react";
import { CornerDownLeft, FileText, Search, SearchX, Terminal, X } from "lucide-react";
import type { AgentName, AgentSession } from "@tokenlens/shared";
import {
  AGENT_SHORT_LABELS,
  getAnchorIso,
  turnNumberForMessage,
} from "../lib/data";
import { formatCompact, formatRelativeTime } from "../lib/format";
import { AgentDot, Kbd } from "./ui";

type Scope = "all" | "sessions" | "commands" | "files";
const SCOPES: Scope[] = ["all", "sessions", "commands", "files"];

interface PaletteItem {
  id: string;
  kind: "sessions" | "commands" | "files";
  sessionId: string;
  messageId?: string;
  toolCallId?: string;
  title: string;
  subtitle: string;
  agent: AgentName;
  meta: string;
  status?: "ok" | "error";
}

interface CommandPaletteProps {
  sessions: AgentSession[];
  onClose: () => void;
  onOpenSession: (sessionId: string, messageId?: string, toolCallId?: string) => void;
}

function Highlight({ text, query }: { text: string; query: string }) {
  const q = query.trim();
  if (!q) return <>{text}</>;
  const lower = text.toLowerCase();
  const needle = q.toLowerCase();
  const parts: React.ReactNode[] = [];
  let start = 0;
  let key = 0;
  for (;;) {
    const idx = lower.indexOf(needle, start);
    if (idx === -1) break;
    if (idx > start) parts.push(<span key={key++}>{text.slice(start, idx)}</span>);
    parts.push(
      <strong key={key++} className="font-semibold text-primary-text">
        {text.slice(idx, idx + needle.length)}
      </strong>,
    );
    start = idx + needle.length;
    if (start >= text.length) break;
  }
  if (start < text.length) parts.push(<span key={key++}>{text.slice(start)}</span>);
  return <>{parts}</>;
}

function buildResults(query: string, sessions: AgentSession[], anchorIso: string) {
  const q = query.trim().toLowerCase();
  const sessionItems: PaletteItem[] = [];
  const commandItems: PaletteItem[] = [];
  const fileMap = new Map<string, PaletteItem & { sessionIds: Set<string> }>();

  if (!q) {
    for (const session of sessions.slice(0, 8)) {
      sessionItems.push({
        id: `session:${session.id}`,
        kind: "sessions",
        sessionId: session.id,
        title: session.title,
        subtitle: session.title,
        agent: session.agent,
        meta: `${formatCompact(session.totalTokens.total)} tok · ${formatRelativeTime(session.updatedAt, anchorIso)}`,
      });
    }
    return { sessions: sessionItems, commands: commandItems, files: [] as PaletteItem[] };
  }

  for (const session of sessions) {
    const titleMatch = session.title.toLowerCase().includes(q);
    const promptMessage = session.messages.find(
      (m) => m.role === "user" && m.text.toLowerCase().includes(q),
    );
    if (titleMatch || promptMessage) {
      const item: PaletteItem = {
        id: `session:${session.id}`,
        kind: "sessions",
        sessionId: session.id,
        title: session.title,
        subtitle: session.title,
        agent: session.agent,
        meta: `${formatCompact(session.totalTokens.total)} tok · ${formatRelativeTime(session.updatedAt, anchorIso)}`,
      };
      if (promptMessage && !titleMatch) item.messageId = promptMessage.id;
      if (promptMessage) item.messageId = promptMessage.id;
      sessionItems.push(item);
    }

    for (const message of session.messages) {
      for (const call of message.toolCalls) {
        const display = call.filePath ?? call.inputPreview;
        const haystack = `${call.name} ${call.filePath ?? ""} ${call.inputPreview} ${call.outputPreview}`.toLowerCase();
        if (!haystack.includes(q)) continue;
        const turn = turnNumberForMessage(session, message.id);
        commandItems.push({
          id: `command:${call.id}`,
          kind: "commands",
          sessionId: session.id,
          messageId: message.id,
          toolCallId: call.id,
          title: display || call.name,
          subtitle: display || call.name,
          agent: session.agent,
          meta: `${AGENT_SHORT_LABELS[session.agent]} · Turn ${turn ?? "?"}`,
          status: call.status,
        });
        if (commandItems.length >= 40) break;
      }
      if (commandItems.length >= 40) break;
    }

    for (const file of session.filesTouched) {
      if (!file.path.toLowerCase().includes(q)) continue;
      const existing = fileMap.get(file.path);
      if (existing) {
        existing.sessionIds.add(session.id);
      } else {
        const firstCall = session.messages
          .flatMap((m) => m.toolCalls.map((c) => ({ message: m, call: c })))
          .find((entry) => entry.call.filePath === file.path);
        const item: PaletteItem & { sessionIds: Set<string> } = {
          id: `file:${file.path}`,
          kind: "files",
          sessionId: session.id,
          title: file.path,
          subtitle: file.path,
          agent: session.agent,
          meta: "",
          sessionIds: new Set([session.id]),
        };
        if (firstCall) {
          item.messageId = firstCall.message.id;
          item.toolCallId = firstCall.call.id;
        }
        fileMap.set(file.path, item);
      }
    }
  }

  const fileItems = [...fileMap.values()].map((item) => ({
    ...item,
    meta:
      item.sessionIds.size === 1
        ? `${AGENT_SHORT_LABELS[item.agent]} session`
        : `${item.sessionIds.size} sessions`,
  }));
  // Drop the helper set from the public item shape.
  const files: PaletteItem[] = fileItems.map(({ sessionIds: _ignored, ...rest }) => rest);
  return { sessions: sessionItems, commands: commandItems, files };
}

export function CommandPalette({ sessions, onClose, onOpenSession }: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<Scope>("all");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const allSessions = sessions;
  const anchorIso = useMemo(() => getAnchorIso(allSessions), [allSessions]);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const results = useMemo(
    () => buildResults(query, allSessions, anchorIso),
    [query, allSessions, anchorIso],
  );

  const visibleItems = useMemo<PaletteItem[]>(() => {
    if (scope === "sessions") return results.sessions;
    if (scope === "commands") return results.commands;
    if (scope === "files") return results.files;
    return [...results.sessions, ...results.commands, ...results.files];
  }, [results, scope]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, scope]);

  useEffect(() => {
    if (visibleItems.length === 0) return;
    if (activeIndex >= visibleItems.length) setActiveIndex(0);
  }, [visibleItems.length, activeIndex]);

  useEffect(() => {
    const active = visibleItems[activeIndex];
    if (!active) return;
    document
      .getElementById(`palette-row-${active.id}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, visibleItems]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const activate = (item: PaletteItem | undefined) => {
    if (!item) return;
    onOpenSession(item.sessionId, item.messageId, item.toolCallId);
    onClose();
  };

  const cycleScope = (direction: 1 | -1) => {
    setScope((current) => {
      const idx = SCOPES.indexOf(current);
      const next = SCOPES[(idx + direction + SCOPES.length) % SCOPES.length] ?? "all";
      return next;
    });
  };

  const onInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (visibleItems.length > 0) setActiveIndex((i) => (i + 1) % visibleItems.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (visibleItems.length > 0)
        setActiveIndex((i) => (i - 1 + visibleItems.length) % visibleItems.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      activate(visibleItems[activeIndex]);
    } else if (e.key === "Tab") {
      e.preventDefault();
      cycleScope(e.shiftKey ? -1 : 1);
    }
  };

  const counts: Record<Scope, number> = {
    all: results.sessions.length + results.commands.length + results.files.length,
    sessions: results.sessions.length,
    commands: results.commands.length,
    files: results.files.length,
  };

  const scopeLabels: Record<Scope, string> = {
    all: "All",
    sessions: "Sessions",
    commands: "Tool Commands",
    files: "Files",
  };

  const groups: Array<{ kind: PaletteItem["kind"]; title: string; items: PaletteItem[] }> = [
    { kind: "sessions", title: "Sessions", items: results.sessions },
    { kind: "commands", title: "Tool Commands", items: results.commands },
    { kind: "files", title: "Files Touched", items: results.files },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-[var(--tl-overlay)] px-4 pt-[72px] backdrop-blur-[4px] sm:pt-[128px]"
      role="dialog"
      aria-modal="true"
      aria-label="Global Command Palette"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[min(560px,calc(100vh-120px))] w-full max-w-[640px] flex-col overflow-hidden rounded-[10px] border border-line-strong bg-card shadow-[var(--tl-shadow-popover)]">
        <div className="flex h-[52px] shrink-0 items-center gap-3 border-b border-line px-4">
          <Search size={18} strokeWidth={1.5} className="shrink-0 text-muted-text" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onInputKeyDown}
            placeholder="Search sessions, tool commands, and files..."
            aria-label="Search sessions, tool commands, and files"
            className="min-w-0 flex-1 bg-transparent text-[15px] leading-6 text-primary-text outline-none placeholder:text-muted-text"
          />
          {query.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                inputRef.current?.focus();
              }}
              title="Clear query"
              aria-label="Clear query"
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-text transition-colors hover:bg-hover hover:text-primary-text"
            >
              <X size={15} strokeWidth={1.5} />
            </button>
          )}
          <Kbd>ESC</Kbd>
        </div>

        <div className="scroll-thin flex h-[36px] shrink-0 items-center gap-1.5 overflow-x-auto border-b border-line bg-well px-4">
          {SCOPES.map((option) => {
            const active = scope === option;
            return (
              <button
                key={option}
                type="button"
                onClick={() => setScope(option)}
                aria-pressed={active}
                className={`shrink-0 whitespace-nowrap rounded border px-2.5 py-0.5 text-[12px] leading-4 transition-colors duration-150 tabular-nums ${
                  active
                    ? "border-line-strong bg-hover font-medium text-primary-text"
                    : "border-transparent text-secondary-text hover:bg-hover hover:text-primary-text"
                }`}
              >
                {scopeLabels[option]} ({counts[option]})
              </button>
            );
          })}
        </div>

        <div className="scroll-thin flex-1 overflow-y-auto py-2" role="listbox" aria-label="Search results">
          {visibleItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
              <SearchX size={22} strokeWidth={1.5} className="text-muted-text" />
              <p className="text-[13px] leading-5 text-secondary-text">
                No results for “{query.trim()}”
              </p>
              <p className="text-[12px] leading-4 text-muted-text">
                Try a session title, a prompt phrase, a command, or a file path.
              </p>
            </div>
          ) : (
            groups
              .filter((group) => scope === "all" || scope === group.kind)
              .filter((group) => group.items.length > 0)
              .map((group) => (
                <div key={group.kind} className="mb-1.5 last:mb-0">
                  <div className="px-4 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-[0.06em] text-muted-text">
                    {group.title}
                  </div>
                  {group.items.map((item) => {
                    const flatIndex = visibleItems.indexOf(item);
                    const active = flatIndex === activeIndex;
                    return (
                      <button
                        key={item.id}
                        id={`palette-row-${item.id}`}
                        type="button"
                        role="option"
                        aria-selected={active}
                        onMouseEnter={() => {
                          if (flatIndex >= 0) setActiveIndex(flatIndex);
                        }}
                        onClick={() => activate(item)}
                        className={`flex h-12 w-full items-center justify-between gap-3 px-4 text-left transition-colors duration-150 ${
                          active ? "bg-hover" : "hover:bg-hover"
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          {item.kind === "sessions" && <AgentDot agent={item.agent} />}
                          {item.kind === "commands" && (
                            <Terminal size={15} strokeWidth={1.5} className="shrink-0 text-muted-text" />
                          )}
                          {item.kind === "files" && (
                            <FileText size={15} strokeWidth={1.5} className="shrink-0 text-muted-text" />
                          )}
                          <span
                            className={`truncate leading-4 text-secondary-text ${item.kind === "sessions" ? "text-[13px]" : "font-mono text-[12px]"}`}
                            title={item.title}
                          >
                            <Highlight text={item.title} query={query} />
                          </span>
                          {item.kind === "commands" && item.status && (
                            <span
                              className={`inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] leading-3 tabular-nums ${
                                item.status === "error"
                                  ? "border-err/40 bg-err/10 text-err"
                                  : "border-ok/30 bg-ok/10 text-ok"
                              }`}
                            >
                              <span
                                className="h-1 w-1 rounded-full"
                                style={{ backgroundColor: item.status === "error" ? "var(--tl-err)" : "var(--tl-accent)" }}
                              />
                              {item.status === "error" ? "error" : "ok"}
                            </span>
                          )}
                        </span>
                        <span className="flex shrink-0 items-center gap-2.5">
                          <span className="hidden font-mono text-[11px] leading-4 text-muted-text tabular-nums sm:inline">
                            {item.meta}
                          </span>
                          <span
                            className={`inline-flex items-center justify-center rounded border border-line-strong bg-well px-1.5 py-0.5 font-mono text-[11px] leading-3 text-primary-text ${
                              active ? "opacity-100" : "opacity-0"
                            }`}
                            aria-hidden="true"
                          >
                            <CornerDownLeft size={11} strokeWidth={1.5} />
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))
          )}
        </div>

        <div className="flex h-[36px] shrink-0 items-center justify-between gap-4 border-t border-line bg-well px-4">
          <div className="flex items-center gap-4 text-[12px] leading-4 text-muted-text">
            <span className="inline-flex items-center gap-1.5">
              <Kbd className="px-1">↑↓</Kbd>
              <span>Navigate</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Kbd className="px-1">↵</Kbd>
              <span>Open turn</span>
            </span>
            <span className="hidden items-center gap-1.5 sm:inline-flex">
              <Kbd>Tab</Kbd>
              <span>Switch filter</span>
            </span>
          </div>
          <span className="hidden font-mono text-[11px] leading-4 text-muted-text tabular-nums sm:inline">
            100% Local · 4 agents indexed
          </span>
        </div>
      </div>
    </div>
  );
}
