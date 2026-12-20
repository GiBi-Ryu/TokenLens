import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TokenLensTui,
  defaultStatusForPhase,
  detectTerminalCapabilities,
  formatTokenCount,
  formatUptime,
  renderTuiFrame,
  renderTuiLines,
  stripAnsi,
  type TuiReadable,
  type TuiWritable,
} from "./tui.ts";

class MockOut extends EventEmitter implements TuiWritable {
  isTTY = true;
  columns = 100;
  rows = 30;
  chunks: string[] = [];
  write(chunk: string): boolean {
    this.chunks.push(String(chunk));
    return true;
  }
  text(): string {
    return this.chunks.join("");
  }
  last(): string {
    return stripAnsi(this.chunks[this.chunks.length - 1] ?? "");
  }
}

class MockIn extends EventEmitter implements TuiReadable {
  isTTY = true;
  rawModes: boolean[] = [];
  resumed = false;
  paused = false;
  setRawMode(mode: boolean): void {
    this.rawModes.push(mode);
  }
  resume(): void {
    this.resumed = true;
  }
  pause(): void {
    this.paused = true;
  }
}

const tuiInstances: TokenLensTui[] = [];

afterEach(() => {
  for (const tui of tuiInstances.splice(0)) {
    try { tui.dispose(); } catch { /* ignore */ }
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const runningState = {
  phase: "running" as const,
  status: "TokenLens is running...",
  url: "http://localhost:4173",
  totalTokens: 24_800,
  totalSessions: 41,
  activeAgents: 4,
  version: "9.9.9-test",
  uptimeMs: 0,
};

const plainCaps = { color: "none" as const, unicode: true, columns: 100, isTTY: true };

describe("formatTokenCount", () => {
  it("formats arbitrarily large real totals without any cap", () => {
    expect(formatTokenCount(0)).toBe("0");
    expect(formatTokenCount(999)).toBe("999");
    expect(formatTokenCount(24_800)).toBe("24.8k");
    expect(formatTokenCount(942_400_000)).toBe("942.4M");
    expect(formatTokenCount(1_500_000_000)).toBe("1.5B");
    expect(formatTokenCount(1_240_000_000)).toBe("1.24B");
    expect(formatTokenCount(12_400_000_000_000)).toBe("12.4T");
    expect(formatTokenCount(Number.NaN)).toBe("0");
    expect(formatTokenCount(-42)).toBe("0");
  });
});

describe("formatUptime", () => {
  it("tracks seconds, hours, and multi-day uptime", () => {
    expect(formatUptime(0)).toBe("0h 00m 00s");
    expect(formatUptime(1_000)).toBe("0h 00m 01s");
    expect(formatUptime(3_661_000)).toBe("1h 01m 01s");
    expect(formatUptime(94_504_000)).toBe("1d 02h 15m 04s");
    expect(formatUptime(-50)).toBe("0h 00m 00s");
  });
});

describe("detectTerminalCapabilities", () => {
  it("honors NO_COLOR, truecolor, 256-color, and basic ANSI", () => {
    expect(
      detectTerminalCapabilities({
        env: { NO_COLOR: "1", COLORTERM: "truecolor" },
        isTTY: true,
        columns: 90,
      }).color,
    ).toBe("none");
    expect(
      detectTerminalCapabilities({
        env: { COLORTERM: "truecolor" },
        isTTY: true,
        columns: 90,
      }).color,
    ).toBe("truecolor");
    expect(
      detectTerminalCapabilities({
        env: { TERM: "xterm-256color" },
        isTTY: true,
        columns: 90,
      }).color,
    ).toBe("ansi256");
    expect(
      detectTerminalCapabilities({
        env: { TERM: "xterm" },
        isTTY: true,
        columns: 90,
      }).color,
    ).toBe("ansi16");
    expect(
      detectTerminalCapabilities({ env: {}, isTTY: false, columns: 90 }).color,
    ).toBe("none");
    expect(
      detectTerminalCapabilities({ env: { TERM: "dumb" }, isTTY: true, columns: 90 }).color,
    ).toBe("none");
  });

  it("detects Unicode vs ASCII fallback and columns", () => {
    expect(
      detectTerminalCapabilities({
        env: { LANG: "en_US.UTF-8" },
        isTTY: true,
        columns: 76,
        platform: "linux",
      }),
    ).toMatchObject({ unicode: true, columns: 76, isTTY: true });
    expect(
      detectTerminalCapabilities({
        env: { TOKENLENS_ASCII: "1", LANG: "en_US.UTF-8" },
        isTTY: true,
        columns: 76,
        platform: "linux",
      }).unicode,
    ).toBe(false);
    expect(
      detectTerminalCapabilities({ env: {}, isTTY: true, columns: 76, platform: "win32" }).unicode,
    ).toBe(false);
    expect(
      detectTerminalCapabilities({
        env: { WT_SESSION: "abc" },
        isTTY: true,
        columns: 76,
        platform: "win32",
      }).unicode,
    ).toBe(true);
  });
});

describe("renderTuiFrame", () => {
  it("renders the Neofetch layout with real live values and no artificial cap", () => {
    const frame = renderTuiFrame(runningState, plainCaps);
    expect(frame).toContain("TokenLens");
    expect(frame).toContain("Token");
    expect(frame).toContain("Lens");
    expect(frame).toContain("Visualize • Monitor • Optimize");
    expect(frame).toContain("● Running on http://localhost:4173");
    expect(frame).toContain("Press Ctrl+C to stop");
    expect(frame).toContain("o open");
    expect(frame).toContain("r rescan");
    expect(frame).toContain("Token Usage");
    expect(frame).toContain("24.8k tokens");
    expect(frame).toContain("41 sessions · 4 active agents");
    expect(frame).toContain("Local Address");
    expect(frame).toContain("http://localhost:4173");
    expect(frame).toContain("Network Access");
    expect(frame).toContain("Local only (127.0.0.1)");
    expect(frame).toContain("Uptime");
    expect(frame).toContain("0h 00m 00s");
    expect(frame).toContain("⚡ TokenLens v9.9.9-test");
    expect(frame).toContain("> TokenLens is running... ▌");
    expect(frame).toContain("│");
    expect(frame).toContain("─");
  });

  it("never renders a quota cap, percentage, or progress bar in Token Usage", () => {
    const lines = renderTuiLines(runningState, plainCaps);
    const usageStart = lines.findIndex((line) => line.includes("Token Usage"));
    expect(usageStart).toBeGreaterThanOrEqual(0);
    const rightBand = lines
      .slice(usageStart, usageStart + 3)
      .map((line) => (line.includes("│") ? line.slice(line.lastIndexOf("│") + 1) : line))
      .join("\n");
    expect(rightBand).toContain("24.8k tokens");
    expect(rightBand).not.toMatch(/%/);
    expect(rightBand).not.toMatch(/\/\s*1M/i);
    expect(rightBand).not.toMatch(/[█▓▒░━]/);
  });

  it("shows large totals honestly and displays a LAN URL only when provided", () => {
    const big = renderTuiFrame(
      { ...runningState, totalTokens: 942_400_000, networkUrl: "http://192.168.1.50:4173" },
      plainCaps,
    );
    expect(big).toContain("942.4M tokens");
    expect(big).toContain("http://192.168.1.50:4173");
    expect(big).not.toContain("Local only (127.0.0.1)");
    const zero = renderTuiFrame({ ...runningState, totalTokens: 0, totalSessions: 0, activeAgents: 0 }, plainCaps);
    expect(zero).toContain("0 tokens");
    expect(zero).toContain("0 sessions · 0 active agents");
  });

  it("adapts to narrow, standard, and ultrawide terminal widths without overflow", () => {
    for (const columns of [60, 75, 76, 80, 100, 140]) {
      const frame = renderTuiFrame(runningState, { ...plainCaps, columns });
      const lines = frame.split("\n");
      expect(lines.length).toBeGreaterThan(10);
      for (const line of lines) {
        expect(stripAnsi(line).length).toBeLessThanOrEqual(columns);
      }
      const runningLine = lines.find((line) => line.includes("Running on")) ?? "";
      if (columns < 76) expect(runningLine).not.toContain("│");
      else expect(runningLine).toContain("│");
    }
  });

  it("supports an ASCII fallback on legacy terminals", () => {
    const frame = renderTuiFrame(runningState, { color: "none", unicode: false, columns: 100, isTTY: true });
    expect(frame).toContain("TokenLens");
    expect(frame).toContain("+");
    expect(frame).toContain("Visualize * Monitor * Optimize");
    expect(frame).toContain("* Running on http://localhost:4173");
    expect(frame).toContain("* TokenLens v9.9.9-test");
    expect(frame).not.toContain("●");
    expect(frame).not.toContain("│");
  });

  it("strips all ANSI when NO_COLOR is set and emits truecolor codes otherwise", () => {
    const noColor = detectTerminalCapabilities({
      env: { NO_COLOR: "1", COLORTERM: "truecolor" },
      isTTY: true,
      columns: 100,
    });
    const plain = renderTuiFrame(runningState, noColor);
    expect(plain).not.toContain("\x1b[");
    const colored = renderTuiFrame(runningState, {
      color: "truecolor",
      unicode: true,
      columns: 100,
      isTTY: true,
    });
    expect(colored).toContain("\x1b[38;2;");
    expect(stripAnsi(colored)).toContain("24.8k tokens");
  });

  it("renders every lifecycle status and web shutdown message", () => {
    expect(defaultStatusForPhase("initializing")).toBe("Initializing TokenLens...");
    expect(renderTuiFrame({ phase: "initializing", version: "1.0.0" }, plainCaps)).toContain(
      "> Initializing TokenLens...",
    );
    expect(renderTuiFrame({ phase: "starting", version: "1.0.0" }, plainCaps)).toContain(
      "> Starting local server...",
    );
    expect(renderTuiFrame({ phase: "stopping", version: "1.0.0" }, plainCaps)).toContain(
      "> Stopping TokenLens...",
    );
    expect(
      renderTuiFrame(
        { phase: "stopping", status: "Stop requested from web dashboard. Shutting down...", version: "1.0.0" },
        plainCaps,
      ),
    ).toContain("> Stop requested from web dashboard. Shutting down...");
    expect(renderTuiFrame({ phase: "stopped", version: "1.0.0" }, plainCaps)).toContain(
      "> TokenLens stopped cleanly.",
    );
  });
});

describe("TokenLensTui lifecycle", () => {
  it("hides/restores the cursor and raw mode, repaints, resizes, and handles keys", async () => {
    const out = new MockOut();
    const input = new MockIn();
    const onOpen = vi.fn(() => true);
    const onRescan = vi.fn(async () => undefined);
    const onQuit = vi.fn();
    const tui = new TokenLensTui({
      stdout: out,
      stdin: input,
      capabilities: { color: "none", unicode: true, columns: 100, isTTY: true },
      state: { phase: "initializing", version: "1.2.3", startedAtMs: Date.now() },
      onOpen,
      onRescan,
      onQuit,
      tickMs: 0,
      flashMs: 50,
    });
    tuiInstances.push(tui);

    tui.start();
    expect(out.text()).toContain("\x1b[?1049h");
    expect(out.text()).toContain("\x1b[?25l");
    expect(out.last()).toContain("Initializing TokenLens...");
    expect(input.rawModes).toEqual([true]);

    tui.setPhase("starting");
    expect(out.last()).toContain("Starting local server...");

    tui.update({
      phase: "running",
      status: "TokenLens is running...",
      url: "http://localhost:4173",
      totalTokens: 1_500_000_000,
      totalSessions: 12,
      activeAgents: 3,
    });
    expect(out.last()).toContain("Running on http://localhost:4173");
    expect(out.last()).toContain("1.5B tokens");
    expect(out.last()).toContain("12 sessions · 3 active agents");
    expect(out.last()).toContain("TokenLens is running...");

    // Resize to a narrow layout and re-render.
    out.columns = 60;
    out.emit("resize");
    expect(out.last().split("\r\n").find((line) => line.includes("Running on")) ?? "").not.toContain("│");
    for (const line of out.last().split("\r\n")) {
      expect(line.length).toBeLessThanOrEqual(60);
    }

    // Keyboard shortcuts: o and r flash statuses, Ctrl+C requests shutdown once.
    input.emit("data", "o");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(out.last()).toContain("Opened dashboard in browser");

    input.emit("data", "r");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onRescan).toHaveBeenCalledTimes(1);
    expect(out.last()).toContain("Rescanned local agents");

    input.emit("data", "\x03");
    input.emit("data", "\x03");
    expect(onQuit).toHaveBeenCalledTimes(1);

    const before = out.text();
    tui.finish();
    expect(input.rawModes[input.rawModes.length - 1]).toBe(false);
    expect(out.text()).toContain("\x1b[?25h");
    expect(out.text()).toContain("\x1b[?1049l");
    expect(out.text().slice(before.length)).toContain("TokenLens stopped cleanly.");
  });

  it("reverts a flash message after its duration and reports rescan failures", async () => {
    const out = new MockOut();
    const input = new MockIn();
    const tui = new TokenLensTui({
      stdout: out,
      stdin: input,
      capabilities: { color: "none", unicode: true, columns: 100, isTTY: true },
      state: {
        phase: "running",
        status: "TokenLens is running...",
        url: "http://localhost:4173",
        version: "1.0.0",
      },
      onRescan: async () => {
        throw new Error("scan failed");
      },
      tickMs: 0,
      flashMs: 20,
    });
    tuiInstances.push(tui);
    tui.start();

    tui.flashStatus("Opened dashboard in browser", 20);
    expect(out.last()).toContain("Opened dashboard in browser");
    await vi.waitFor(() => {
      expect(out.last()).toContain("TokenLens is running...");
    }, { timeout: 3000 });

    input.emit("data", "r");
    await vi.waitFor(() => {
      expect(out.last()).toContain("Rescan failed");
    }, { timeout: 3000, interval: 5 });
  });
});
