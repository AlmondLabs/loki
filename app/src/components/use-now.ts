import { useCallback, useSyncExternalStore } from "react";

interface SharedClock {
  now: number;
  subs: Set<() => void>;
  timer: ReturnType<typeof setInterval> | null;
}

const clocks = new Map<number, SharedClock>();

export function subscribeClock(everyMs: number, fn: () => void): () => void {
  let clock = clocks.get(everyMs);
  if (!clock) {
    clock = { now: Date.now(), subs: new Set(), timer: null };
    clocks.set(everyMs, clock);
  }
  clock.subs.add(fn);
  if (clock.timer === null) {
    const active = clock;
    active.timer = setInterval(() => {
      active.now = Date.now();
      active.subs.forEach((sub) => sub());
    }, everyMs);
  }
  return () => {
    const current = clocks.get(everyMs);
    if (!current) return;
    current.subs.delete(fn);
    if (current.subs.size === 0) {
      if (current.timer !== null) clearInterval(current.timer);
      clocks.delete(everyMs);
    }
  };
}

export function clockSnapshot(everyMs: number): number {
  return clocks.get(everyMs)?.now ?? Date.now();
}

export function activeClockCount(): number {
  return clocks.size;
}

// Outside (React Compiler): a label that read Date.now() while rendering would freeze once the compiler memoised it,
// so the clock is an external store shared across all consumers with the same interval.
export function useNow(everyMs = 30_000): number {
  const subscribe = useCallback((fn: () => void) => subscribeClock(everyMs, fn), [everyMs]);
  const getSnapshot = useCallback(() => clockSnapshot(everyMs), [everyMs]);
  return useSyncExternalStore(subscribe, getSnapshot, Date.now);
}
