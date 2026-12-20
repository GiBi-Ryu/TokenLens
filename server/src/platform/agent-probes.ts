import { readdirSync } from "node:fs";
import type { AgentId } from "@tokenlens/shared";
import {
  appDataDir,
  localAppDataDir,
  macAppSupport,
  platformJoin,
  userProfileDir,
  wslUserDirs,
  xdgConfigHome,
  xdgDataHome,
  type DiscoveryContext,
} from "./paths.ts";

/**
 * Executable / desktop-install recognition metadata for the 53-agent catalog.
 * Detection is strictly filesystem based (no shell spawning, no package
 * manager invocation), so it is safe to run from GUI-launched processes with
 * a trimmed PATH.
 */
export interface AgentInstallProbe {
  /** CLI executable basenames (without PATHEXT / extension). */
  binaries: string[];
  /** Extra directories that commonly contain the agent's binary/shim. */
  extraBinDirs?: (ctx: DiscoveryContext) => string[];
  /** macOS .app / Windows Programs folder / Linux desktop names. */
  desktopApps?: string[];
  /** True for cloud/web products that have no local install at all. */
  cloudOnly?: boolean;
}

function home(ctx: DiscoveryContext, ...parts: string[]): string {
  return platformJoin(ctx, ctx.homedir, ...parts);
}

function windowsAppBinDirs(ctx: DiscoveryContext, appFolder: string): string[] {
  return [
    platformJoin(ctx, localAppDataDir(ctx), "Programs", appFolder, "bin"),
    platformJoin(ctx, localAppDataDir(ctx), "Programs", appFolder),
    platformJoin(ctx, localAppDataDir(ctx), appFolder, "bin"),
    platformJoin(ctx, appDataDir(ctx), appFolder, "bin"),
    ...(ctx.isWsl
      ? [
          ...wslUserDirs(ctx, ["AppData", "Local", "Programs", appFolder, "bin"]),
          ...wslUserDirs(ctx, ["AppData", "Local", "Programs", appFolder]),
          ...wslUserDirs(ctx, ["AppData", "Local", appFolder, "bin"]),
          ...wslUserDirs(ctx, ["AppData", "Roaming", appFolder, "bin"]),
        ]
      : []),
  ];
}

const OPENCODE_DESKTOP_BIN = (ctx: DiscoveryContext): string[] => [
  ...windowsAppBinDirs(ctx, "OpenCode"),
  ...windowsAppBinDirs(ctx, "ai.opencode.desktop"),
  ...opencodeDesktopCliVersionDirs(ctx),
];

const FREEBUFF_BIN = (ctx: DiscoveryContext): string[] => [
  home(ctx, ".config", "manicode"),
  home(ctx, ".config", "freebuff-desktop"),
  home(ctx, ".local", "bin"),
  platformJoin(ctx, appDataDir(ctx), "manicode"),
  platformJoin(ctx, localAppDataDir(ctx), "manicode"),
  platformJoin(ctx, appDataDir(ctx), "Freebuff"),
  platformJoin(ctx, localAppDataDir(ctx), "Freebuff"),
  ...windowsAppBinDirs(ctx, "Freebuff"),
  ...windowsAppBinDirs(ctx, "Codebuff"),
  ...(ctx.isWsl
    ? [
        ...wslUserDirs(ctx, [".config", "manicode"]),
        ...wslUserDirs(ctx, [".config", "freebuff-desktop"]),
        ...wslUserDirs(ctx, ["AppData", "Roaming", "manicode"]),
        ...wslUserDirs(ctx, ["AppData", "Local", "manicode"]),
        ...wslUserDirs(ctx, ["AppData", "Roaming", "Freebuff"]),
        ...wslUserDirs(ctx, ["AppData", "Local", "Freebuff"]),
        ...wslUserDirs(ctx, ["AppData", "Local", "Programs", "Freebuff"]),
        ...wslUserDirs(ctx, ["AppData", "Local", "Programs", "Codebuff"]),
      ]
    : []),
];

function opencodeDesktopCliVersionDirs(ctx: DiscoveryContext): string[] {
  const roots = [
    platformJoin(ctx, appDataDir(ctx), "ai.opencode.desktop", "cli"),
    platformJoin(ctx, localAppDataDir(ctx), "ai.opencode.desktop", "cli"),
    ...(ctx.isWsl
      ? [
          ...wslUserDirs(ctx, ["AppData", "Roaming", "ai.opencode.desktop", "cli"]),
          ...wslUserDirs(ctx, ["AppData", "Local", "ai.opencode.desktop", "cli"]),
        ]
      : []),
  ];
  const out: string[] = [];
  for (const root of roots) {
    try {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (entry.isDirectory()) out.push(platformJoin(ctx, root, entry.name));
      }
    } catch { /* missing */ }
  }
  return out;
}

export const AGENT_INSTALL_PROBES: Record<AgentId, AgentInstallProbe> = {
  "claude-code": { binaries: ["claude"] },
  "codex-cli": {
    binaries: ["codex"],
    extraBinDirs: (ctx) => [
      home(ctx, ".local", "bin"),
      platformJoin(ctx, localAppDataDir(ctx), "Programs", "Codex", "bin"),
      platformJoin(ctx, localAppDataDir(ctx), "Programs", "OpenAI Codex", "bin"),
    ],
  },
  "codex-desktop": { binaries: [], desktopApps: ["Codex", "Codex Desktop", "OpenAI Codex"] },
  "gemini-cli": {
    binaries: ["gemini"],
    extraBinDirs: (ctx) => [
      home(ctx, ".local", "bin"),
      home(ctx, ".gemini", "bin"),
      platformJoin(ctx, localAppDataDir(ctx), "Programs", "Gemini", "bin"),
    ],
    desktopApps: ["Gemini", "Gemini CLI"],
  },
  "antigravity-cli": {
    binaries: ["antigravity", "agy", "agy-node"],
    extraBinDirs: (ctx) => [
      platformJoin(ctx, appDataDir(ctx), "Antigravity", "bin"),
      platformJoin(ctx, ctx.homedir, ".gemini", "antigravity", "bin"),
      platformJoin(ctx, localAppDataDir(ctx), "Programs", "Antigravity IDE", "bin"),
    ],
  },
  opencode: {
    binaries: ["opencode", "opencode-cli", "opencode2"],
    extraBinDirs: OPENCODE_DESKTOP_BIN,
    desktopApps: ["OpenCode", "ai.opencode.desktop"],
  },
  aider: { binaries: ["aider"], extraBinDirs: (ctx) => [home(ctx, ".local", "bin")] },
  goose: {
    binaries: ["goose"],
    extraBinDirs: (ctx) => [
      home(ctx, ".local", "bin"),
      platformJoin(ctx, localAppDataDir(ctx), "Block", "goose", "bin"),
      platformJoin(ctx, localAppDataDir(ctx), "Programs", "goose", "bin"),
      platformJoin(ctx, localAppDataDir(ctx), "Programs", "Goose", "bin"),
    ],
  },
  pi: { binaries: ["pi"], extraBinDirs: (ctx) => [home(ctx, ".pi", "agent", "bin")] },
  "qwen-code": {
    binaries: ["qwen", "qwen-code"],
    extraBinDirs: (ctx) => [
      platformJoin(ctx, localAppDataDir(ctx), "qwen-code", "bin"),
      platformJoin(ctx, localAppDataDir(ctx), "qwen-code", "qwen-code", "bin"),
      home(ctx, ".qwen", "bin"),
      home(ctx, ".local", "bin"),
    ],
  },
  "kimi-cli": {
    binaries: ["kimi", "kimi-cli"],
    extraBinDirs: (ctx) => [home(ctx, ".kimi-code", "bin"), home(ctx, ".kimi", "bin"), home(ctx, ".local", "bin")],
  },
  "kimi-code": {
    binaries: ["kimi", "kimi-code"],
    extraBinDirs: (ctx) => [home(ctx, ".kimi-code", "bin"), home(ctx, ".kimi", "bin"), home(ctx, ".local", "bin")],
    desktopApps: ["Kimi Code", "Kimi", "Kimi Desktop"],
  },
  crush: {
    binaries: ["crush"],
    extraBinDirs: (ctx) => [
      home(ctx, ".crush", "bin"),
      home(ctx, ".local", "bin"),
      platformJoin(ctx, localAppDataDir(ctx), "crush", "bin"),
      platformJoin(ctx, localAppDataDir(ctx), "Programs", "Crush", "bin"),
    ],
  },
  plandex: {
    binaries: ["plandex"],
    extraBinDirs: (ctx) => [home(ctx, ".plandex", "bin"), home(ctx, ".local", "bin")],
  },
  amp: {
    binaries: ["amp"],
    extraBinDirs: (ctx) => [
      home(ctx, ".amp", "bin"),
      home(ctx, ".local", "share", "amp", "bin"),
      ...(ctx.platform === "darwin" ? [platformJoin(ctx, macAppSupport(ctx), "amp", "bin")] : []),
    ],
  },
  "warp-oz": { binaries: ["warp", "oz"], desktopApps: ["Warp"] },
  "copilot-cli": {
    binaries: ["copilot", "github-copilot-cli"],
    extraBinDirs: (ctx) => [home(ctx, ".local", "bin"), home(ctx, ".copilot", "bin")],
  },
  hermes: {
    binaries: ["hermes"],
    extraBinDirs: (ctx) => [
      home(ctx, ".hermes", "bin"),
      home(ctx, ".local", "bin"),
      platformJoin(ctx, localAppDataDir(ctx), "hermes", "bin"),
      platformJoin(ctx, localAppDataDir(ctx), "Programs", "Hermes", "bin"),
    ],
    desktopApps: ["Hermes", "Hermes Agent"],
  },
  openclaw: {
    binaries: ["openclaw"],
    extraBinDirs: (ctx) => [
      home(ctx, ".openclaw", "bin"),
      home(ctx, ".local", "bin"),
      platformJoin(ctx, localAppDataDir(ctx), "Programs", "OpenClaw", "bin"),
      platformJoin(ctx, appDataDir(ctx), "openclaw", "bin"),
    ],
    desktopApps: ["OpenClaw"],
  },
  cline: { binaries: ["cline"], extraBinDirs: (ctx) => [home(ctx, ".local", "bin")] },
  "roo-code": { binaries: [] },
  "kilo-code": {
    binaries: ["kilo", "kilocode"],
    extraBinDirs: (ctx) => [
      home(ctx, ".local", "share", "kilo", "bin"),
      home(ctx, ".kilo", "bin"),
      platformJoin(ctx, localAppDataDir(ctx), "Kilo", "bin"),
      platformJoin(ctx, appDataDir(ctx), "Kilo", "bin"),
    ],
    desktopApps: ["Kilo Code", "Kilo", "Kilo Code Desktop"],
  },
  "kilo-cli": {
    binaries: ["kilo", "kilocode", "kilo-cli"],
    extraBinDirs: (ctx) => [
      home(ctx, ".local", "share", "kilo", "bin"),
      home(ctx, ".kilo", "bin"),
      platformJoin(ctx, localAppDataDir(ctx), "Kilo", "bin"),
      platformJoin(ctx, appDataDir(ctx), "Kilo", "bin"),
    ],
  },
  continue: {
    binaries: ["continue"],
    extraBinDirs: (ctx) => [home(ctx, ".continue", "bin"), home(ctx, ".local", "bin")],
  },
  cursor: {
    binaries: ["cursor"],
    extraBinDirs: (ctx) => [
      "/usr/share/cursor/bin",
      home(ctx, ".local", "bin"),
      platformJoin(ctx, localAppDataDir(ctx), "Programs", "Cursor", "resources", "app", "bin"),
      ...(ctx.platform === "darwin" ? [home(ctx, "Applications", "Cursor.app", "Contents", "Resources", "app", "bin")] : []),
    ],
    desktopApps: ["Cursor"],
  },
  windsurf: {
    binaries: ["windsurf"],
    extraBinDirs: (ctx) => [
      "/usr/share/windsurf/bin",
      home(ctx, ".local", "bin"),
      platformJoin(ctx, localAppDataDir(ctx), "Programs", "Windsurf", "bin"),
      ...(ctx.platform === "darwin" ? [home(ctx, "Applications", "Windsurf.app", "Contents", "Resources", "app", "bin")] : []),
    ],
    desktopApps: ["Windsurf"],
  },
  zed: {
    binaries: ["zed"],
    extraBinDirs: (ctx) => [
      home(ctx, ".local", "bin"),
      platformJoin(ctx, localAppDataDir(ctx), "Zed", "bin"),
      platformJoin(ctx, localAppDataDir(ctx), "Programs", "Zed", "bin"),
    ],
    desktopApps: ["Zed"],
  },
  junie: { binaries: ["junie"], extraBinDirs: (ctx) => [home(ctx, ".local", "bin")] },
  "amazon-q": {
    binaries: ["q", "amazon-q", "q-cli"],
    desktopApps: ["Amazon Q", "Amazon Q Developer"],
  },
  kiro: {
    binaries: ["kiro", "kiro-cli"],
    extraBinDirs: (ctx) => [
      home(ctx, ".kiro", "bin"),
      home(ctx, ".local", "bin"),
      platformJoin(ctx, localAppDataDir(ctx), "Programs", "Kiro", "bin"),
    ],
    desktopApps: ["Kiro", "Kiro IDE"],
  },
  trae: {
    binaries: ["trae", "trae-cli"],
    extraBinDirs: (ctx) => [home(ctx, ".trae", "bin"), home(ctx, ".local", "bin")],
    desktopApps: ["Trae", "Trae CN", "Trae IDE"],
  },
  tabby: { binaries: ["tabby"], desktopApps: ["Tabby"] },
  "sourcegraph-cody": {
    binaries: ["cody", "cody-cli"],
    extraBinDirs: (ctx) => [home(ctx, ".cody", "bin"), home(ctx, ".local", "bin")],
  },
  "antigravity-ide": {
    binaries: ["antigravity-ide"],
    extraBinDirs: (ctx) => [
      platformJoin(ctx, localAppDataDir(ctx), "Programs", "Antigravity IDE", "bin"),
      platformJoin(ctx, ctx.homedir, ".gemini", "antigravity", "bin"),
    ],
    desktopApps: ["Antigravity IDE", "Antigravity"],
  },
  "copilot-ide": { binaries: [] },
  "factory-droid": {
    binaries: ["droid", "factory"],
    extraBinDirs: (ctx) => [home(ctx, ".factory", "bin"), home(ctx, ".local", "bin")],
  },
  openhands: { binaries: ["openhands"], extraBinDirs: (ctx) => [home(ctx, ".openhands", "bin"), home(ctx, ".local", "bin")] },
  devin: { binaries: [], cloudOnly: true },
  "devin-cli": {
    binaries: ["devin"],
    extraBinDirs: (ctx) => [home(ctx, ".devin", "bin"), home(ctx, ".local", "bin")],
  },
  // Optional local CLI shim recognition only; Jules remains cloud-only (0 local tokens).
  jules: { binaries: ["jules"] },
  "swe-agent": { binaries: ["sweagent", "swe-agent"], extraBinDirs: (ctx) => [home(ctx, ".local", "bin")] },
  "mini-swe-agent": { binaries: ["mini-swe-agent", "mini"], extraBinDirs: (ctx) => [home(ctx, ".local", "bin")] },
  "replit-agent": { binaries: [], cloudOnly: true },
  bolt: { binaries: [], cloudOnly: true },
  lovable: { binaries: [], cloudOnly: true },
  v0: { binaries: [], cloudOnly: true },
  base44: { binaries: [], cloudOnly: true },
  codebuff: {
    binaries: ["codebuff", "freebuff", "cb"],
    extraBinDirs: FREEBUFF_BIN,
    desktopApps: ["Freebuff", "Codebuff", "@codebufffreebuff-desktop"],
  },
  "gpt-pilot": { binaries: ["gpt-pilot"], extraBinDirs: (ctx) => [home(ctx, ".local", "bin")] },
  "gpt-engineer": { binaries: ["gpt-engineer"], extraBinDirs: (ctx) => [home(ctx, ".local", "bin")] },
  pythagora: { binaries: ["pythagora"], extraBinDirs: (ctx) => [home(ctx, ".local", "bin")] },
  "open-interpreter": { binaries: ["interpreter", "open-interpreter"], extraBinDirs: (ctx) => [home(ctx, ".local", "bin")] },
  "meta-gpt": { binaries: ["metagpt", "meta-gpt"], extraBinDirs: (ctx) => [home(ctx, ".local", "bin")] },
};

export function getAgentInstallProbe(agentId: AgentId): AgentInstallProbe {
  return AGENT_INSTALL_PROBES[agentId] ?? { binaries: [] };
}

export function agentConfigRootCandidates(ctx: DiscoveryContext, folder: string): string[] {
  return [
    platformJoin(ctx, xdgConfigHome(ctx), folder),
    platformJoin(ctx, home(ctx, ".config"), folder),
    platformJoin(ctx, appDataDir(ctx), folder),
    ...(ctx.platform === "darwin" ? [platformJoin(ctx, macAppSupport(ctx), folder)] : []),
  ];
}

export function agentDataRootCandidates(ctx: DiscoveryContext, folder: string): string[] {
  return [
    platformJoin(ctx, xdgDataHome(ctx), folder),
    platformJoin(ctx, home(ctx, ".local", "share"), folder),
    ...(ctx.platform === "darwin" ? [platformJoin(ctx, macAppSupport(ctx), folder)] : []),
    ...(ctx.platform === "win32"
      ? [
          platformJoin(ctx, appDataDir(ctx), folder),
          platformJoin(ctx, localAppDataDir(ctx), folder),
          platformJoin(ctx, userProfileDir(ctx), ".local", "share", folder),
        ]
      : []),
  ];
}
