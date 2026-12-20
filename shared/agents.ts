/**
 * Canonical TokenLens agent registry — recognition catalog, NOT a claim
 * that every tool stores local token records. Runtime honesty is reported
 * per-agent via DetectionResult status (see types.ts).
 */
export const SUPPORTED_AGENTS = [
  // Terminal-native coding agents
  { id: "claude-code", name: "Claude Code", category: "terminal", adapter: "claude-jsonl" },
  { id: "codex-cli", name: "OpenAI Codex CLI", category: "terminal", adapter: "codex-jsonl" },
  { id: "codex-desktop", name: "OpenAI Codex Desktop", category: "desktop", adapter: "codex-jsonl" },
  { id: "gemini-cli", name: "Gemini CLI", category: "terminal", adapter: "gemini-sessions" },
  { id: "antigravity-cli", name: "Antigravity CLI", category: "terminal", adapter: "antigravity-sqlite" },
  { id: "opencode", name: "OpenCode", category: "terminal", adapter: "opencode-sqlite" },
  { id: "aider", name: "Aider", category: "terminal", adapter: "aider" },
  { id: "goose", name: "Goose", category: "terminal", adapter: "goose-sqlite" },
  { id: "pi", name: "Pi Coding Agent", category: "terminal", adapter: "pi-sessions" },
  { id: "qwen-code", name: "Qwen Code", category: "terminal", adapter: "qwen-sessions" },
  { id: "kimi-cli", name: "Kimi CLI", category: "terminal", adapter: "kimi-sessions" },
  { id: "kimi-code", name: "Kimi Code", category: "terminal", adapter: "kimi-sessions" },
  { id: "crush", name: "Crush", category: "terminal", adapter: "crush-sqlite" },
  { id: "plandex", name: "Plandex", category: "terminal", adapter: "plandex" },
  { id: "amp", name: "Amp", category: "terminal", adapter: "amp-sessions" },
  { id: "warp-oz", name: "Warp / Oz", category: "terminal", adapter: "warp" },
  { id: "copilot-cli", name: "GitHub Copilot CLI", category: "terminal", adapter: "copilot" },
  { id: "hermes", name: "Hermes Agent", category: "terminal", adapter: "hermes" },
  { id: "openclaw", name: "OpenClaw", category: "terminal", adapter: "openclaw" },

  // IDE and editor agents
  { id: "cline", name: "Cline", category: "ide", adapter: "cline-task-json" },
  { id: "roo-code", name: "Roo Code", category: "ide", adapter: "roo-task-json" },
  { id: "kilo-code", name: "Kilo Code", category: "ide", adapter: "kilo-task-json" },
  { id: "kilo-cli", name: "Kilo CLI", category: "terminal", adapter: "kilo-sqlite" },
  { id: "continue", name: "Continue", category: "ide", adapter: "continue" },
  { id: "cursor", name: "Cursor", category: "ide", adapter: "cursor" },
  { id: "windsurf", name: "Windsurf Cascade", category: "ide", adapter: "windsurf" },
  { id: "zed", name: "Zed AI", category: "ide", adapter: "zed-sqlite" },
  { id: "junie", name: "JetBrains Junie", category: "ide", adapter: "junie" },
  { id: "amazon-q", name: "Amazon Q Developer", category: "ide", adapter: "amazon-q" },
  { id: "kiro", name: "Kiro", category: "ide", adapter: "kiro" },
  { id: "trae", name: "Trae", category: "ide", adapter: "trae" },
  { id: "tabby", name: "Tabby", category: "ide", adapter: "tabby" },
  { id: "sourcegraph-cody", name: "Sourcegraph Cody", category: "ide", adapter: "cody" },
  { id: "antigravity-ide", name: "Google Antigravity IDE", category: "ide", adapter: "antigravity-ide" },
  { id: "copilot-ide", name: "GitHub Copilot IDE", category: "ide", adapter: "copilot" },
  { id: "factory-droid", name: "Factory Droid", category: "ide", adapter: "factory-sessions" },

  // Autonomous and cloud coding agents
  { id: "openhands", name: "OpenHands", category: "autonomous", adapter: "openhands" },
  { id: "devin", name: "Devin", category: "autonomous", adapter: "devin" },
  { id: "devin-cli", name: "Devin CLI", category: "terminal", adapter: "devin" },
  { id: "jules", name: "Google Jules", category: "autonomous", adapter: "jules" },
  { id: "swe-agent", name: "SWE-agent", category: "autonomous", adapter: "swe-agent" },
  { id: "mini-swe-agent", name: "mini-SWE-agent", category: "autonomous", adapter: "mini-swe-agent" },
  { id: "replit-agent", name: "Replit Agent", category: "cloud", adapter: "replit" },
  { id: "bolt", name: "Bolt.new", category: "cloud", adapter: "bolt" },
  { id: "lovable", name: "Lovable", category: "cloud", adapter: "lovable" },
  { id: "v0", name: "Vercel v0", category: "cloud", adapter: "v0" },
  { id: "base44", name: "Base44", category: "cloud", adapter: "base44" },
  { id: "codebuff", name: "Codebuff / Freebuff", category: "terminal", adapter: "codebuff" },

  // Other popular AI development tools
  { id: "gpt-pilot", name: "GPT Pilot", category: "autonomous", adapter: "gpt-pilot" },
  { id: "gpt-engineer", name: "GPT Engineer", category: "autonomous", adapter: "gpt-engineer" },
  { id: "pythagora", name: "Pythagora", category: "autonomous", adapter: "pythagora" },
  { id: "open-interpreter", name: "Open Interpreter", category: "terminal", adapter: "open-interpreter" },
  { id: "meta-gpt", name: "MetaGPT", category: "framework", adapter: "metagpt" },
] as const;

export type AgentId = (typeof SUPPORTED_AGENTS)[number]["id"];
export type AgentSpec = (typeof SUPPORTED_AGENTS)[number];
export type AgentCategory = AgentSpec["category"];

export const AGENT_CATEGORIES: AgentCategory[] = [
  "terminal", "ide", "desktop", "autonomous", "cloud", "framework",
];

const BY_ID = new Map<string, AgentSpec>(SUPPORTED_AGENTS.map((a) => [a.id, a]));

export const LEGACY_AGENT_ALIASES: Record<string, AgentId> = {
  claude: "claude-code",
  codex: "codex-cli",
  gemini: "gemini-cli",
  freebuff: "codebuff",
};

export function normalizeLegacyAgentId(id: string | null | undefined): AgentId | null {
  if (!id) return null;
  const clean = id.trim().toLowerCase();
  if (!clean || clean === "all") return null;
  const aliased = LEGACY_AGENT_ALIASES[clean];
  if (aliased) return aliased;
  return BY_ID.has(clean) ? (clean as AgentId) : null;
}

/**
 * Cloud/browser products that expose no trustworthy local token ledger.
 * Kept in one shared registry so server detection and web fallbacks agree
 * (for example, Devin web stays cloud-only while Devin CLI is local terminal).
 */
export const CLOUD_ONLY_AGENT_IDS = [
  "devin",
  "jules",
  "replit-agent",
  "bolt",
  "lovable",
  "v0",
  "base44",
] as const;

export type CloudOnlyAgentId = (typeof CLOUD_ONLY_AGENT_IDS)[number];

const CLOUD_ONLY_AGENT_SET = new Set<string>(CLOUD_ONLY_AGENT_IDS);

export function isCloudOnlyAgent(id: string | null | undefined): boolean {
  const normalized = normalizeLegacyAgentId(id);
  return normalized !== null && CLOUD_ONLY_AGENT_SET.has(normalized);
}

export const CLOUD_ONLY_DEFAULT_DETAIL =
  "Runs in browser/cloud — no local token file on disk";

export const JULES_SUNSET_NOTICE =
  "Google Jules is sunsetting December 31, 2026 (read-only export mode)";

/** Concise, honest explanation shown in the Agents registry for cloud-only products. */
export function cloudOnlyAgentDetail(id: string | null | undefined): string {
  const normalized = normalizeLegacyAgentId(id);
  if (normalized === "jules") {
    return `Runs in Google cloud — ${JULES_SUNSET_NOTICE}; no local token file on disk`;
  }
  return CLOUD_ONLY_DEFAULT_DETAIL;
}

export function isAgentId(value: unknown): value is AgentId {
  return typeof value === "string" && BY_ID.has(value);
}

export function getAgentSpec(id: string | null | undefined): AgentSpec | undefined {
  const normalized = normalizeLegacyAgentId(id);
  return normalized ? BY_ID.get(normalized) : undefined;
}

export function getAgentName(id: string | null | undefined): string {
  return getAgentSpec(id)?.name ?? (id ?? "Unknown");
}

export function agentsByCategory(category: AgentCategory): AgentSpec[] {
  return SUPPORTED_AGENTS.filter((a) => a.category === category);
}
