import { closeSync, existsSync, openSync, readSync, statSync, watch, type FSWatcher } from "node:fs";
import { canonicalPathKey, type DiscoveryContext } from "../platform/paths.ts";
import type { ScanCursor } from "../adapters/types.ts";

export interface IncrementalReadResult {
  lines: string[];
  cursor: ScanCursor;
  reset: boolean;
}

/** Incremental JSONL read: only bytes after cursor.byteOffset, remainder prepended, partial trailing line held. */
export function readIncrementalLines(filePath: string, previous?: ScanCursor | null): IncrementalReadResult {
  const canonical = canonicalPathKey(filePath);
  let st;
  try { st = statSync(filePath); } catch {
    return { lines: [], cursor: { canonicalPath: canonical, mtimeMs: 0, size: 0, byteOffset: 0, remainder: "" }, reset: false };
  }
  const size = st.size; const mtimeMs = st.mtimeMs;
  let offset = 0; let prefix = ""; let reset = false;
  if (previous) {
    if (size < (previous.size ?? 0) || (previous.byteOffset ?? 0) > size) reset = true;
    else { offset = previous.byteOffset ?? 0; prefix = previous.remainder ?? ""; }
  }
  let text = prefix;
  if (size > offset) {
    const len = size - offset;
    const buf = Buffer.alloc(len);
    let fd: number | null = null;
    try {
      fd = openSync(filePath, "r");
      let read = 0;
      while (read < len) {
        const n = readSync(fd, buf, read, len - read, offset + read);
        if (n === 0) break; read += n;
      }
      text += buf.subarray(0, read).toString("utf8");
    } catch { /* return prefix-only */ } finally { if (fd !== null) { try { closeSync(fd); } catch { /* ignore */ } } }
  }
  const parts = text.split("\n");
  const remainder = parts.pop() ?? "";
  const lines = parts.map((l) => l.replace(/\r$/, "")).filter((l) => l.trim().length > 0);
  return { lines, cursor: { canonicalPath: canonical, mtimeMs, size, byteOffset: size, remainder }, reset };
}

export function cursorForFile(filePath: string, byteOffset?: number, remainder?: string): ScanCursor {
  let mtimeMs = 0, size = 0;
  try { const st = statSync(filePath); mtimeMs = st.mtimeMs; size = st.size; } catch { /* ignore */ }
  let walMtimeMs: number | undefined; let walSize: number | undefined;
  try { const st = statSync(`${filePath}-wal`); walMtimeMs = st.mtimeMs; walSize = st.size; } catch { /* ignore */ }
  return {
    canonicalPath: canonicalPathKey(filePath), mtimeMs, size,
    ...(walMtimeMs !== undefined ? { walMtimeMs } : {}),
    ...(walSize !== undefined ? { walSize } : {}),
    ...(byteOffset !== undefined ? { byteOffset } : {}),
    ...(remainder !== undefined ? { remainder } : {}),
  };
}

export function shouldRescanSqlite(filePath: string, previous?: ScanCursor | null): boolean {
  if (!previous) return true;
  const cur = cursorForFile(filePath);
  return cur.mtimeMs !== previous.mtimeMs || cur.size !== previous.size ||
    (cur.walMtimeMs ?? 0) !== (previous.walMtimeMs ?? 0) || (cur.walSize ?? 0) !== (previous.walSize ?? 0);
}

export type ScanFn = (full: boolean) => Promise<{ changed: boolean; totalUsageRecords: number; totalSessions: number }>;

export interface WatcherOptions {
  scan: ScanFn;
  pollMs?: number;
  debounceMs?: number;
  watchDirs?: string[];
  onUpdate?: (info: { totalUsageRecords: number; totalSessions: number; at: string }) => void;
}

/** Hybrid fs.watch (debounced) + periodic poll (10s default, 0 disables). Single-flight. */
export class BackgroundWatcher {
  private timer: ReturnType<typeof setInterval> | null = null;
  private debounce: ReturnType<typeof setTimeout> | null = null;
  private watchers: FSWatcher[] = [];
  private running: Promise<unknown> | null = null;
  private stopped = false;
  private started = false;
  private pollMs: number;
  revision = 0;
  lastScanAt = "";
  constructor(private opts: WatcherOptions) {
    this.pollMs = this.normalizePollMs(opts.pollMs ?? 10_000);
  }

  private normalizePollMs(value: number): number {
    return typeof value === "number" && Number.isFinite(value) && value >= 0
      ? Math.floor(value)
      : 0;
  }

  private schedulePoll(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (!this.started || this.stopped || this.pollMs <= 0) return;
    this.timer = setInterval(() => {
      void this.scanOnce(false).catch(() => undefined);
    }, this.pollMs);
    if (typeof this.timer === "object" && this.timer && "unref" in this.timer) {
      (this.timer as { unref: () => void }).unref();
    }
  }

  /** Dynamically reschedule (or pause, when 0) background polling. */
  setPollMs(pollMs: number): void {
    const next = this.normalizePollMs(pollMs);
    if (next === this.pollMs) return;
    this.pollMs = next;
    if (this.started && !this.stopped) this.schedulePoll();
  }

  getPollMs(): number {
    return this.pollMs;
  }

  async scanOnce(full = false): Promise<{ changed: boolean; totalUsageRecords: number; totalSessions: number }> {
    if (this.running) return this.running as Promise<{ changed: boolean; totalUsageRecords: number; totalSessions: number }>;
    const p = (async () => {
      const before = this.revision;
      void before;
      const result = await this.opts.scan(full);
      this.lastScanAt = new Date().toISOString();
      if (result.changed) {
        this.revision += 1;
        this.opts.onUpdate?.({ totalUsageRecords: result.totalUsageRecords, totalSessions: result.totalSessions, at: this.lastScanAt });
      }
      return result;
    })();
    this.running = p;
    try { return await p; } finally { this.running = null; }
  }

  start(): void {
    this.stopped = false;
    this.started = true;
    this.schedulePoll();
    for (const dir of this.opts.watchDirs ?? []) {
      if (!existsSync(dir)) continue;
      try {
        const w = watch(dir, { recursive: true }, () => {
          if (this.stopped) return;
          if (this.debounce) clearTimeout(this.debounce);
          this.debounce = setTimeout(() => { void this.scanOnce(false).catch(() => undefined); }, this.opts.debounceMs ?? 800);
          if (this.debounce && "unref" in this.debounce) (this.debounce as { unref: () => void }).unref();
        });
        w.on("error", () => undefined);
        this.watchers.push(w);
      } catch { /* poll fallback covers it */ }
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.started = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = null;
    for (const w of this.watchers) { try { w.close(); } catch { /* ignore */ } }
    this.watchers = [];
    if (this.running) { try { await this.running; } catch { /* ignore */ } }
  }
}

export function createWatcherFromContext(ctx: DiscoveryContext, opts: WatcherOptions): BackgroundWatcher {
  void ctx;
  return new BackgroundWatcher(opts);
}
