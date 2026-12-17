import { TOKENLENS_VERSION } from "./version.ts";

/**
 * TokenLens live terminal UI (Neofetch-inspired, two-column layout).
 *
 * Pure rendering helpers are exported for testing and deterministic output.
 * `TokenLensTui` owns the interactive terminal lifecycle: alternate screen,
 * hidden cursor, raw keyboard shortcuts (o = open, r = rescan, Ctrl+C = stop),
 * resize-aware repainting, and guaranteed terminal restoration on exit/crash.
 */

export type TuiColorMode = "none" | "ansi16" | "ansi256" | "truecolor";

export type TuiPhase = "initializing" | "starting" | "running" | "stopping" | "stopped";

export interface TerminalCapabilities {
  color: TuiColorMode;
  unicode: boolean;
  columns: number;
  isTTY: boolean;
}

export interface TuiRenderState {
  phase?: TuiPhase | undefined;
  status?: string | undefined;
  url?: string | undefined;
  localAddress?: string | undefined;
  networkUrl?: string | undefined;
  networkLabel?: string | undefined;
  totalTokens?: number | undefined;
  totalSessions?: number | undefined;
  activeAgents?: number | undefined;
  version?: string | undefined;
  startedAtMs?: number | undefined;
  nowMs?: number | undefined;
  uptimeMs?: number | undefined;
}

export type TuiStyle =
  | "plain"
  | "cream"
  | "boldCream"
  | "green"
  | "greenBold"
  | "muted"
  | "mutedBold"
  | "divider";

interface Segment {
  text: string;
  style: TuiStyle;
}

type StyledLine = Segment[];

export interface TerminalCapabilityOptions {
  env?: Record<string, string | undefined> | undefined;
  isTTY?: boolean | undefined;
  columns?: number | undefined;
  platform?: NodeJS.Platform | undefined;
  forceColor?: boolean | undefined;
}

const DEFAULT_COLUMNS = 100;
const TWO_COLUMN_MIN_COLUMNS = 76;
const MAX_FRAME_WIDTH = 120;
const LEFT_COLUMN_WIDTH = 32;
const RIGHT_COLUMN_MIN_WIDTH = 36;
const DIVIDER_WIDTH = 3;
const EMBLEM_WIDTH = 29;
const LABEL_WIDTH = 15;

const ANSI_RESET = "\x1b[0m";

const TRUECOLOR = {
  cream: "38;2;240;239;233",
  green: "38;2;74;222;128",
  greenAlt: "38;2;52;211;153",
  muted: "38;2;138;138;142",
};

const ANSI256 = {
  cream: "38;5;230",
  green: "38;5;114",
  greenAlt: "38;5;79",
  muted: "38;5;245",
};

const ANSI16 = {
  cream: "97",
  green: "92",
  greenAlt: "92",
  muted: "90",
};

function parseColumns(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/** Detect terminal color/Unicode/width capabilities from the environment. */
export function detectTerminalCapabilities(
  options: TerminalCapabilityOptions = {},
): TerminalCapabilities {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const isTTY = options.isTTY ?? Boolean(process.stdout.isTTY);
  const columns =
    options.columns ??
    (typeof process.stdout.columns === "number" && process.stdout.columns > 0
      ? process.stdout.columns
      : undefined) ??
    parseColumns(env.COLUMNS) ??
    DEFAULT_COLUMNS;

  const noColor =
    (env.NO_COLOR !== undefined && env.NO_COLOR !== "") ||
    env.FORCE_COLOR === "0" ||
    env.TERM === "dumb";
  const forceColor =
    options.forceColor ||
    (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== "" && env.FORCE_COLOR !== "0");

  let color: TuiColorMode = "none";
  if (!noColor && (isTTY || forceColor)) {
    const colorterm = (env.COLORTERM ?? "").toLowerCase();
    const term = (env.TERM ?? "").toLowerCase();
    if (
      colorterm.includes("truecolor") ||
      colorterm.includes("24bit") ||
      term.includes("truecolor") ||
      term.includes("24bit") ||
      term.includes("direct")
    ) {
      color = "truecolor";
    } else if (
      term.includes("256") ||
      colorterm !== "" ||
      env.TERM_PROGRAM ||
      env.WT_SESSION
    ) {
      color = "ansi256";
    } else {
      color = "ansi16";
    }
  }

  let unicode = true;
  if (env.TOKENLENS_ASCII === "1" || env.TERM === "dumb") {
    unicode = false;
  } else {
    const locale = env.LC_ALL || env.LC_CTYPE || env.LANG || "";
    if (locale) {
      unicode = /utf-?8/i.test(locale);
    } else if (platform === "win32") {
      unicode = Boolean(env.WT_SESSION || env.TERM_PROGRAM || env.COLORTERM);
    }
    if (platform === "win32" && !env.WT_SESSION && !env.TERM_PROGRAM && /^cp\d+$/i.test(locale)) {
      unicode = false;
    }
  }

  return { color, unicode, columns: Math.max(1, Math.floor(columns)), isTTY };
}

/** Strip ANSI SGR/cursor control sequences from rendered output. */
export function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * Human-readable token total with no artificial cap:
 *   0 -> "0", 999 -> "999", 24,800 -> "24.8k", 942,400,000 -> "942.4M",
 *   1,500,000,000 -> "1.5B", 12,400,000,000,000 -> "12.4T".
 */
export function formatTokenCount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  const units = ["", "k", "M", "B", "T", "P", "E"];
  let scaled = value;
  let unit = 0;
  while (scaled >= 1000 && unit < units.length - 1) {
    scaled /= 1000;
    unit += 1;
  }
  let text = scaled.toFixed(2).replace(/\.?0+$/, "");
  if (unit < units.length - 1 && Number(text) >= 1000) {
    scaled = Number(text) / 1000;
    unit += 1;
    text = scaled.toFixed(2).replace(/\.?0+$/, "");
  }
  return `${text}${units[unit]}`;
}

/** Live ticking uptime: "0h 00m 00s" or "1d 02h 15m 04s". */
export function formatUptime(ms: number): string {
  const totalSeconds = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  if (days > 0) return `${days}d ${pad2(hours)}h ${pad2(minutes)}m ${pad2(seconds)}s`;
  return `${hours}h ${pad2(minutes)}m ${pad2(seconds)}s`;
}

export function defaultStatusForPhase(phase: TuiPhase): string {
  switch (phase) {
    case "initializing":
      return "Initializing TokenLens...";
    case "starting":
      return "Starting local server...";
    case "running":
      return "TokenLens is running...";
    case "stopping":
      return "Stopping TokenLens...";
    case "stopped":
      return "TokenLens stopped cleanly.";
  }
}

function paletteFor(mode: TuiColorMode): { cream: string; green: string; greenAlt: string; muted: string } | null {
  if (mode === "none") return null;
  if (mode === "truecolor") return TRUECOLOR;
  if (mode === "ansi256") return ANSI256;
  return ANSI16;
}

function styleOpen(style: TuiStyle, mode: TuiColorMode): string {
  const palette = paletteFor(mode);
  if (!palette) return "";
  switch (style) {
    case "plain":
      return "";
    case "cream":
      return `\x1b[${palette.cream}m`;
    case "boldCream":
      return `\x1b[1m\x1b[${palette.cream}m`;
    case "green":
      return `\x1b[${palette.green}m`;
    case "greenBold":
      return `\x1b[1m\x1b[${palette.green}m`;
    case "muted":
      return `\x1b[${palette.muted}m`;
    case "mutedBold":
      return `\x1b[2m\x1b[${palette.muted}m`;
    case "divider":
      return `\x1b[${palette.muted}m`;
  }
}

function renderStyledLine(line: StyledLine, mode: TuiColorMode): string {
  if (mode === "none") return line.map((segment) => segment.text).join("");
  return line
    .map((segment) => {
      if (!segment.text) return "";
      const open = styleOpen(segment.style, mode);
      return open ? `${open}${segment.text}${ANSI_RESET}` : segment.text;
    })
    .join("");
}

function seg(text: string, style: TuiStyle = "plain"): Segment {
  return { text, style };
}

function lineLength(line: StyledLine): number {
  let total = 0;
  for (const segment of line) total += segment.text.length;
  return total;
}

function fitSegments(line: StyledLine, width: number): StyledLine {
  if (width <= 0) return [];
  let remaining = width;
  const out: StyledLine = [];
  for (const segment of line) {
    if (remaining <= 0) break;
    if (segment.text.length <= remaining) {
      out.push(segment);
      remaining -= segment.text.length;
    } else {
      out.push({ text: segment.text.slice(0, remaining), style: segment.style });
      remaining = 0;
      break;
    }
  }
  return out;
}

function trimTrailingSpaces(line: StyledLine): StyledLine {
  const out = line.map((segment) => ({ ...segment }));
  while (out.length > 0) {
    const last = out[out.length - 1];
    if (!last) break;
    const trimmed = last.text.replace(/ +$/, "");
    if (trimmed.length === last.text.length) {
      if (trimmed.length === 0) {
        out.pop();
        continue;
      }
      break;
    }
    last.text = trimmed;
    if (last.text.length === 0) out.pop();
  }
  return out;
}

function padLine(line: StyledLine, width: number, align: "left" | "center" = "left"): StyledLine {
  const fitted = fitSegments(line, width);
  const pad = Math.max(0, width - lineLength(fitted));
  if (pad === 0) return fitted;
  if (align === "center") {
    const left = Math.floor(pad / 2);
    const right = pad - left;
    return [...(left > 0 ? [seg(" ".repeat(left))] : []), ...fitted, ...(right > 0 ? [seg(" ".repeat(right))] : [])];
  }
  return [...fitted, seg(" ".repeat(pad))];
}

interface Piece {
  col: number;
  text: string;
  style: TuiStyle;
}

function composeRow(width: number, pieces: Piece[]): StyledLine {
  const chars = Array.from({ length: width }, (_, index) => ({ ch: " ", style: "plain" as TuiStyle }));
  for (const piece of pieces) {
    const charsInPiece = Array.from(piece.text);
    for (let i = 0; i < charsInPiece.length; i += 1) {
      const index = piece.col + i;
      if (index >= 0 && index < width) {
        chars[index] = { ch: charsInPiece[i] ?? " ", style: piece.style };
      }
    }
  }
  const out: StyledLine = [];
  for (const cell of chars) {
    const last = out[out.length - 1];
    if (last && last.style === cell.style) last.text += cell.ch;
    else out.push({ text: cell.ch, style: cell.style });
  }
  return out;
}

function buildEmblem(unicode: boolean): StyledLine[] {
  const rows: Piece[][] = Array.from({ length: 10 }, () => []);
  const add = (row: number, col: number, text: string, style: TuiStyle): void => {
    rows[row]?.push({ col, text, style });
  };
  const outline = (): TuiStyle => "muted";
  const cream = (): TuiStyle => "boldCream";
  const green: TuiStyle = "greenBold";

  if (unicode) {
    // Outer geometric diamond/hexagon shield (29 columns).
    add(0, 5, "╭" + "─".repeat(17) + "╮", outline());
    add(1, 4, "╱", outline());
    add(1, 24, "╲", outline());
    add(2, 3, "╱", outline());
    add(2, 25, "╲", outline());
    add(3, 2, "╱", outline());
    add(3, 26, "╲", outline());
    add(4, 1, "╱", outline());
    add(4, 27, "╲", outline());
    add(5, 1, "╲", outline());
    add(5, 27, "╱", outline());
    add(6, 2, "╲", outline());
    add(6, 26, "╱", outline());
    add(7, 3, "╲", outline());
    add(7, 25, "╱", outline());
    add(8, 4, "╲", outline());
    add(8, 24, "╱", outline());
    add(9, 5, "╰" + "─".repeat(17) + "╯", outline());

    // Stylized cream T on the left half.
    add(3, 6, "███████", cream());
    add(4, 8, "██", cream());
    add(5, 8, "██", cream());
    add(6, 8, "██", cream());
    add(7, 8, "██", cream());

    // Green hexagonal lens ring on the right half with a centered lens dot.
    add(3, 15, "╭───╮", green);
    add(4, 14, "╱", green);
    add(4, 20, "╲", green);
    add(5, 14, "│", green);
    add(5, 17, "◉", "boldCream");
    add(5, 20, "│", green);
    add(6, 14, "╲", green);
    add(6, 20, "╱", green);
    add(7, 15, "╰───╯", green);
  } else {
    add(0, 5, "+" + "-".repeat(17) + "+", outline());
    add(1, 4, "/", outline());
    add(1, 24, "\\", outline());
    add(2, 3, "/", outline());
    add(2, 25, "\\", outline());
    add(3, 2, "/", outline());
    add(3, 26, "\\", outline());
    add(4, 1, "/", outline());
    add(4, 27, "\\", outline());
    add(5, 1, "\\", outline());
    add(5, 27, "/", outline());
    add(6, 2, "\\", outline());
    add(6, 26, "/", outline());
    add(7, 3, "\\", outline());
    add(7, 25, "/", outline());
    add(8, 4, "\\", outline());
    add(8, 24, "/", outline());
    add(9, 5, "+" + "-".repeat(17) + "+", outline());

    add(3, 6, "#######", cream());
    add(4, 8, "##", cream());
    add(5, 8, "##", cream());
    add(6, 8, "##", cream());
    add(7, 8, "##", cream());

    add(3, 15, "+---+", green);
    add(4, 14, "/", green);
    add(4, 20, "\\", green);
    add(5, 14, "|", green);
    add(5, 17, "o", "boldCream");
    add(5, 20, "|", green);
    add(6, 14, "\\", green);
    add(6, 20, "/", green);
    add(7, 15, "+---+", green);
  }

  return rows.map((pieces) => composeRow(EMBLEM_WIDTH, pieces));
}

function buildLeftLines(unicode: boolean): StyledLine[] {
  const bullet = unicode ? "•" : "*";
  const lines: StyledLine[] = [
    ...buildEmblem(unicode),
    [],
    [seg("Token", "boldCream"), seg("Lens", "greenBold")],
    [],
    [seg(`Visualize ${bullet} Monitor ${bullet} Optimize`, "muted")],
  ];
  return lines;
}

function ruleLine(width: number, unicode: boolean): StyledLine {
  return [seg((unicode ? "─" : "-").repeat(Math.max(0, width)), "divider")];
}

function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function metaRow(
  label: string,
  value: string,
  valueStyle: TuiStyle,
  width: number,
): StyledLine[] {
  const labelText = label.length >= LABEL_WIDTH ? `${label} ` : label.padEnd(LABEL_WIDTH, " ");
  const oneLineLength = labelText.length + value.length;
  if (oneLineLength <= width) {
    return [[seg(labelText, "muted"), seg(value, valueStyle)]];
  }
  const lines: StyledLine[] = [[seg(label, "muted")]];
  const indent = width >= LABEL_WIDTH + 10 ? LABEL_WIDTH : 2;
  const fitted = fitSegments([seg(value, valueStyle)], Math.max(1, width - indent));
  if (fitted.length > 0) {
    lines.push([seg(" ".repeat(indent)), ...fitted]);
  }
  return lines;
}

interface RightRenderState extends TuiRenderState {
  totalTokens: number;
  totalSessions: number;
  activeAgents: number;
  version: string;
}

function buildRightLines(
  state: RightRenderState,
  caps: TerminalCapabilities,
  width: number,
  uptimeMs: number,
): StyledLine[] {
  const unicode = caps.unicode;
  const bullet = unicode ? "•" : "*";
  const dot = unicode ? "●" : "*";
  const dash = unicode ? "─" : "-";
  const lines: StyledLine[] = [];

  // Band 1 — live status & hint.
  const address = state.localAddress ?? state.url;
  if (address) {
    lines.push([seg(dot, "green"), seg(" Running on ", "cream"), seg(address, "green")]);
  } else {
    lines.push([seg(dot, "green"), seg(" Starting local server...", "cream")]);
  }
  const fullHint = `Press Ctrl+C to stop  ${bullet}  o open  ${bullet}  r rescan`;
  const compactHint = `Press Ctrl+C to stop ${bullet} o open ${bullet} r rescan`;
  const hint = fullHint.length <= width ? fullHint : compactHint;
  lines.push([seg(hint, "muted")]);
  lines.push(ruleLine(width, unicode));

  // Band 2 — real live token usage (never a capped quota, percentage, or bar).
  lines.push([seg("Token Usage", "muted")]);
  lines.push([seg(`${formatTokenCount(state.totalTokens)} tokens`, "boldCream")]);
  lines.push([
    seg(
      `${pluralize(state.totalSessions, "session")} ${unicode ? "·" : "|"} ${pluralize(state.activeAgents, "active agent")}`,
      "muted",
    ),
  ]);
  lines.push(ruleLine(width, unicode));

  // Band 3 — connection & runtime metadata.
  lines.push(
    ...metaRow("Local Address", address ?? "starting...", address ? "cream" : "muted", width),
  );
  const networkValue = state.networkUrl ?? state.networkLabel ?? "Local only (127.0.0.1)";
  lines.push(
    ...metaRow(
      "Network Access",
      networkValue,
      networkValue.startsWith("http://") || networkValue.startsWith("https://") ? "green" : "muted",
      width,
    ),
  );
  lines.push(...metaRow("Uptime", formatUptime(uptimeMs), "cream", width));
  lines.push(ruleLine(width, unicode));

  // Band 4 — version footer.
  lines.push([
    seg(unicode ? "⚡ " : "* ", "greenBold"),
    seg("TokenLens ", "boldCream"),
    seg(`v${state.version}`, "muted"),
  ]);

  // Ensure every line fits the right column; rules already match width.
  return lines.map((line) => fitSegments(line, width));
}

function effectiveState(state: TuiRenderState): {
  phase: TuiPhase;
  status: string;
  version: string;
  totalTokens: number;
  totalSessions: number;
  activeAgents: number;
  uptimeMs: number;
} {
  const phase: TuiPhase = state.phase ?? (state.url ? "running" : "starting");
  const status = state.status?.trim() || defaultStatusForPhase(phase);
  const now = state.nowMs ?? Date.now();
  const started = state.startedAtMs ?? now;
  const uptimeMs =
    state.uptimeMs !== undefined
      ? Math.max(0, state.uptimeMs)
      : Math.max(0, now - started);
  return {
    phase,
    status,
    version: state.version?.trim() || TOKENLENS_VERSION,
    totalTokens: Math.max(0, Math.floor(state.totalTokens ?? 0)),
    totalSessions: Math.max(0, Math.floor(state.totalSessions ?? 0)),
    activeAgents: Math.max(0, Math.floor(state.activeAgents ?? 0)),
    uptimeMs,
  };
}

/**
 * Render the complete TUI frame as styled lines. All lines are bounded to
 * the terminal width; widths below 76 columns use a stacked single-column
 * layout so lines never wrap into garbled art.
 */
export function renderTuiLines(
  state: TuiRenderState = {},
  capabilities?: Partial<TerminalCapabilities> | undefined,
): string[] {
  const base = detectTerminalCapabilities();
  const caps: TerminalCapabilities = { ...base, ...capabilities };
  const terminalColumns = Math.max(1, Math.floor(caps.columns || DEFAULT_COLUMNS));
  const frameWidth = Math.min(terminalColumns, MAX_FRAME_WIDTH);
  const info = effectiveState(state);
  const unicode = caps.unicode;
  const leftLines = buildLeftLines(unicode);
  const bottomPrompt = [
    seg("> ", "greenBold"),
    seg(info.status, "cream"),
    seg(unicode ? " ▌" : " _", "greenBold"),
  ];

  let styledLines: StyledLine[];

  if (terminalColumns < TWO_COLUMN_MIN_COLUMNS) {
    // Compact stacked layout for narrow terminals.
    styledLines = [];
    for (const line of leftLines) styledLines.push(padLine(line, frameWidth, "center"));
    styledLines.push(ruleLine(frameWidth, unicode));
    const rightLines = buildRightLines(
      { ...state, ...info },
      caps,
      frameWidth,
      info.uptimeMs,
    );
    for (const line of rightLines) styledLines.push(padLine(line, frameWidth));
    styledLines.push(ruleLine(frameWidth, unicode));
    styledLines.push(padLine(bottomPrompt, frameWidth));
  } else {
    const maxLeft = Math.max(24, frameWidth - RIGHT_COLUMN_MIN_WIDTH - DIVIDER_WIDTH);
    const leftWidth = Math.max(24, Math.min(LEFT_COLUMN_WIDTH, maxLeft));
    const rightWidth = Math.max(1, frameWidth - leftWidth - DIVIDER_WIDTH);
    const sep = unicode ? " │ " : " | ";
    const rightLines = buildRightLines(
      { ...state, ...info },
      caps,
      rightWidth,
      info.uptimeMs,
    );
    const rows = Math.max(leftLines.length, rightLines.length);
    styledLines = [];
    for (let i = 0; i < rows; i += 1) {
      const leftCell = padLine(leftLines[i] ?? [], leftWidth, "center");
      const rightCell = fitSegments(rightLines[i] ?? [], rightWidth);
      styledLines.push(trimTrailingSpaces([...leftCell, seg(sep, "divider"), ...rightCell]));
    }
    styledLines.push(ruleLine(frameWidth, unicode));
    styledLines.push(padLine(bottomPrompt, frameWidth));
  }

  return styledLines.map((line) => renderStyledLine(trimTrailingSpaces(fitSegments(line, frameWidth)), caps.color));
}

/** Render the complete TUI frame as a single newline-joined string. */
export function renderTuiFrame(
  state: TuiRenderState = {},
  capabilities?: Partial<TerminalCapabilities> | undefined,
): string {
  return renderTuiLines(state, capabilities).join("\n");
}

// ---------------------------------------------------------------------------
// Interactive terminal controller
// ---------------------------------------------------------------------------

export interface TuiWritable {
  isTTY?: boolean | undefined;
  columns?: number | undefined;
  rows?: number | undefined;
  write(chunk: string): unknown;
  on?(event: "resize", listener: () => void): unknown;
  off?(event: "resize", listener: () => void): unknown;
  removeListener?(event: "resize", listener: () => void): unknown;
}

export interface TuiReadable {
  isTTY?: boolean | undefined;
  setRawMode?(mode: boolean): unknown;
  resume?(): unknown;
  pause?(): unknown;
  on?(event: "data", listener: (chunk: Buffer | string) => void): unknown;
  off?(event: "data", listener: (chunk: Buffer | string) => void): unknown;
  removeListener?(event: "data", listener: (chunk: Buffer | string) => void): unknown;
}

export interface TokenLensTuiOptions {
  stdout?: TuiWritable | undefined;
  stdin?: TuiReadable | undefined;
  state?: TuiRenderState | undefined;
  capabilities?: Partial<TerminalCapabilities> | undefined;
  onOpen?: (() => void | boolean | Promise<void | boolean>) | undefined;
  onRescan?: (() => void | Promise<void>) | undefined;
  onQuit?: (() => void) | undefined;
  onRefresh?: (() => void) | undefined;
  tickMs?: number | undefined;
  flashMs?: number | undefined;
  altScreen?: boolean | undefined;
  rawMode?: boolean | undefined;
}

function unrefTimer(timer: unknown): void {
  if (timer && typeof timer === "object" && "unref" in timer) {
    try {
      (timer as { unref: () => void }).unref();
    } catch {
      /* ignore */
    }
  }
}

export class TokenLensTui {
  readonly stdout: TuiWritable;
  readonly stdin: TuiReadable | undefined;
  private readonly options: TokenLensTuiOptions;
  private caps: TerminalCapabilities;
  private state: TuiRenderState;
  private baseStatus: string | undefined;
  private flash: { text: string; until: number } | null = null;
  private started = false;
  private disposed = false;
  private rawEnabled = false;
  private altScreenEntered = false;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private flashTimer: ReturnType<typeof setTimeout> | null = null;
  private quitRequested = false;
  private readonly onResize = (): void => {
    this.refreshColumns();
    this.render();
  };
  private readonly onData = (chunk: Buffer | string): void => {
    const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
    for (const ch of text) this.handleKey(ch);
  };
  private readonly onProcessExit = (): void => {
    if (!this.disposed) this.restoreTerminal();
  };

  constructor(options: TokenLensTuiOptions = {}) {
    this.options = options;
    this.stdout = options.stdout ?? (process.stdout as unknown as TuiWritable);
    this.stdin = options.stdin ?? (process.stdin as unknown as TuiReadable);
    const detected = detectTerminalCapabilities({
      isTTY:
        options.capabilities?.isTTY ??
        Boolean((options.stdout ?? process.stdout).isTTY ?? process.stdout.isTTY),
      columns:
        options.capabilities?.columns ??
        ((options.stdout ?? process.stdout).columns as number | undefined) ??
        undefined,
    });
    this.caps = { ...detected, ...options.capabilities };
    this.state = {
      phase: "initializing",
      startedAtMs: Date.now(),
      version: TOKENLENS_VERSION,
      totalTokens: 0,
      totalSessions: 0,
      activeAgents: 0,
      ...options.state,
    };
    this.baseStatus = options.state?.status;
  }

  getState(): TuiRenderState {
    return { ...this.state };
  }

  getCapabilities(): TerminalCapabilities {
    return { ...this.caps };
  }

  private refreshColumns(): void {
    const columns =
      typeof this.stdout.columns === "number" && this.stdout.columns > 0
        ? this.stdout.columns
        : this.caps.columns;
    this.caps = { ...this.caps, columns };
  }

  private currentStatus(): string {
    if (this.flash && Date.now() < this.flash.until) return this.flash.text;
    if (this.flash && Date.now() >= this.flash.until) this.flash = null;
    const phase = this.state.phase ?? "starting";
    return this.baseStatus?.trim() || defaultStatusForPhase(phase);
  }

  private renderState(): TuiRenderState {
    return { ...this.state, status: this.currentStatus(), nowMs: Date.now() };
  }

  private write(text: string): void {
    try {
      this.stdout.write(text);
    } catch {
      /* stream may be closed during exit */
    }
  }

  start(): void {
    if (this.started || this.disposed) return;
    this.started = true;
    this.refreshColumns();
    const interactive = Boolean(this.caps.isTTY);
    if (interactive && this.options.altScreen !== false) {
      this.altScreenEntered = true;
      this.write("\x1b[?1049h\x1b[?25l\x1b[2J\x1b[H");
    } else if (interactive || this.options.altScreen === true) {
      this.altScreenEntered = true;
      this.write("\x1b[?1049h\x1b[?25l\x1b[2J\x1b[H");
    }

    const stdin = this.stdin;
    if (stdin?.on) {
      if (interactive && this.options.rawMode !== false && stdin.isTTY && stdin.setRawMode) {
        try {
          stdin.setRawMode(true);
          stdin.resume?.();
          this.rawEnabled = true;
        } catch {
          this.rawEnabled = false;
        }
      }
      stdin.on("data", this.onData);
    }
    this.stdout.on?.("resize", this.onResize);
    process.once?.("exit", this.onProcessExit);

    const tickMs = this.options.tickMs ?? 1000;
    if (tickMs > 0) {
      this.tickTimer = setInterval(() => {
        if (this.disposed) return;
        if (this.flash && Date.now() >= this.flash.until) this.flash = null;
        try {
          this.options.onRefresh?.();
        } catch {
          /* refresh must never break the UI */
        }
        this.render();
      }, tickMs);
      unrefTimer(this.tickTimer);
    }
    this.render();
  }

  update(partial: Partial<TuiRenderState>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...partial };
    if ("status" in partial) {
      this.baseStatus = partial.status;
      this.flash = null;
    }
    if (this.started) this.render();
  }

  setPhase(phase: TuiPhase, status?: string | undefined): void {
    if (this.disposed) return;
    this.state = { ...this.state, phase };
    if (status !== undefined) {
      this.baseStatus = status;
      this.flash = null;
    } else if (!this.flash) {
      this.baseStatus = undefined;
    }
    if (this.started) this.render();
  }

  setStatus(status: string): void {
    this.baseStatus = status;
    this.flash = null;
    if (this.started && !this.disposed) this.render();
  }

  flashStatus(text: string, durationMs = this.options.flashMs ?? 2200): void {
    if (this.disposed) return;
    this.flash = { text, until: Date.now() + Math.max(1, durationMs) };
    if (this.flashTimer) clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => {
      this.flashTimer = null;
      if (this.flash && Date.now() >= this.flash.until) this.flash = null;
      if (!this.disposed) this.render();
    }, Math.max(1, durationMs));
    unrefTimer(this.flashTimer);
    if (this.started) this.render();
  }

  private handleKey(ch: string): void {
    if (this.disposed) return;
    if (ch === "\x03") {
      this.requestQuit();
      return;
    }
    if (ch === "o" || ch === "O") {
      const cb = this.options.onOpen;
      if (!cb) return;
      Promise.resolve()
        .then(() => cb())
        .then((result) => {
          if (result === false) this.flashStatus("Could not open browser (see launcher.log)");
          else this.flashStatus("Opened dashboard in browser");
        })
        .catch(() => {
          this.flashStatus("Could not open browser (see launcher.log)");
        });
      return;
    }
    if (ch === "r" || ch === "R") {
      const cb = this.options.onRescan;
      if (!cb) return;
      Promise.resolve()
        .then(() => cb())
        .then(() => {
          this.flashStatus("Rescanned local agents");
        })
        .catch(() => {
          this.flashStatus("Rescan failed (see launcher.log)");
        });
    }
  }

  private requestQuit(): void {
    if (this.quitRequested) return;
    this.quitRequested = true;
    try {
      this.options.onQuit?.();
    } catch {
      /* launcher handles errors */
    }
  }

  render(): void {
    if (!this.started || this.disposed) return;
    this.refreshColumns();
    const lines = renderTuiLines(this.renderState(), this.caps);
    if (this.altScreenEntered) {
      const payload = `\x1b[H${lines.map((line) => `${line}\x1b[K`).join("\r\n")}\x1b[J`;
      this.write(payload);
    } else {
      this.write(`${lines.join("\n")}\n`);
    }
  }

  private restoreTerminal(): void {
    if (this.altScreenEntered) {
      this.write("\x1b[0m\x1b[?25h\x1b[?1049l");
      this.altScreenEntered = false;
    } else if (this.caps.isTTY) {
      this.write("\x1b[0m\x1b[?25h");
    }
    if (this.rawEnabled && this.stdin?.setRawMode) {
      try {
        this.stdin.setRawMode(false);
      } catch {
        /* ignore */
      }
      this.rawEnabled = false;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = null;
    if (this.flashTimer) clearTimeout(this.flashTimer);
    this.flashTimer = null;
    this.stdout.off?.("resize", this.onResize);
    this.stdout.removeListener?.("resize", this.onResize);
    this.stdin?.off?.("data", this.onData);
    this.stdin?.removeListener?.("data", this.onData);
    try {
      this.stdin?.pause?.();
    } catch {
      /* ignore */
    }
    process.off?.("exit", this.onProcessExit);
    this.restoreTerminal();
  }

  /** Restore the terminal and print the final plain status line. */
  finish(message = "TokenLens stopped cleanly."): void {
    if (this.disposed) return;
    this.dispose();
    const styleMode = this.caps.color;
    const finalLine = renderStyledLine(
      [seg("> ", "greenBold"), seg(message, "cream")],
      styleMode,
    );
    this.write(`${finalLine}\n`);
  }
}

export function createTui(options: TokenLensTuiOptions = {}): TokenLensTui {
  return new TokenLensTui(options);
}
