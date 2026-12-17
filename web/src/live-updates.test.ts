import { afterEach, describe, expect, it, vi } from "vitest";
import { subscribeLiveUpdates } from "./lib/data";

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }
  close(): void {
    this.closed = true;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  FakeEventSource.instances = [];
});

describe("subscribeLiveUpdates", () => {
  it("handles scan-complete updates and closes on server shutdown without reconnecting", () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const onUpdate = vi.fn();
    const onShutdown = vi.fn();
    const unsubscribe = subscribeLiveUpdates(onUpdate, onShutdown);
    const source = FakeEventSource.instances[0];
    expect(source?.url).toBe("/api/events");

    source?.onmessage?.({ data: JSON.stringify({ type: "connected" }) });
    expect(onUpdate).not.toHaveBeenCalled();
    source?.onmessage?.({ data: JSON.stringify({ type: "scan-complete" }) });
    expect(onUpdate).toHaveBeenCalledTimes(1);

    source?.onmessage?.({ data: JSON.stringify({ type: "shutdown", reason: "POST /api/shutdown" }) });
    expect(onShutdown).toHaveBeenCalledTimes(1);
    expect(source?.closed).toBe(true);

    // Errors after our own close must not trigger any retry logic.
    source?.onerror?.();
    expect(onShutdown).toHaveBeenCalledTimes(1);
    unsubscribe();
  });
});
