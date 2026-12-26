import { afterEach, describe, expect, test, vi } from "bun:test";
import { activeClockCount, clockSnapshot, subscribeClock } from "../app/src/components/use-now.ts";
import { modUrl } from "../app/src/workspace/env.ts";
import { createKeyedListeners } from "../core/listeners.ts";

describe("createKeyedListeners", () => {
  test("notifies only matching key subscribers and cleans up empty keys on unsubscribe", () => {
    const listeners = createKeyedListeners();
    const seen: string[] = [];
    const offA = listeners.subscribe("a", () => seen.push("a1"));
    const offB = listeners.subscribe("b", () => seen.push("b1"));
    expect(listeners.size()).toBe(2);

    listeners.emit("a");
    expect(seen).toEqual(["a1"]);

    listeners.emitAll();
    expect(seen).toEqual(["a1", "a1", "b1"]);

    offA();
    expect(listeners.size()).toBe(1);
    listeners.emit("a");
    expect(seen).toEqual(["a1", "a1", "b1"]);

    offB();
    expect(listeners.size()).toBe(0);
  });
});

describe("modUrl", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("builds URLs with query params and token when available", () => {
    vi.stubGlobal("window", { __LOKI__: { token: "tok123" } });
    vi.stubGlobal("localStorage", { getItem: () => null });
    expect(modUrl("/uploads")).toBe("http://127.0.0.1:41414/uploads?t=tok123");
    expect(modUrl("/outside-files/abc", { download: "1" })).toBe("http://127.0.0.1:41414/outside-files/abc?download=1&t=tok123");
  });

  test("omits token safely when storage throws or has no token", () => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
    });
    expect(modUrl("/uploads", { path: "x" })).toBe("http://127.0.0.1:41414/uploads?path=x");
  });
});

describe("shared useNow clock", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("shares one interval per cadence and clears it when the last subscriber leaves", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    let ticksA = 0;
    let ticksB = 0;
    const offA = subscribeClock(5_000, () => {
      ticksA += 1;
    });
    const offB = subscribeClock(5_000, () => {
      ticksB += 1;
    });
    expect(activeClockCount()).toBe(1);
    expect(clockSnapshot(5_000)).toBe(1_000);

    vi.advanceTimersByTime(5_000);
    expect(ticksA).toBe(1);
    expect(ticksB).toBe(1);
    expect(clockSnapshot(5_000)).toBe(6_000);

    offA();
    expect(activeClockCount()).toBe(1);
    vi.advanceTimersByTime(5_000);
    expect(ticksA).toBe(1);
    expect(ticksB).toBe(2);

    offB();
    expect(activeClockCount()).toBe(0);
    vi.advanceTimersByTime(10_000);
    expect(ticksB).toBe(2);
  });
});
