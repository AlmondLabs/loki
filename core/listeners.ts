export class Listeners<A extends unknown[] = []> {
  private readonly fns = new Set<(...args: A) => void>();

  add(fn: (...args: A) => void): () => void {
    this.fns.add(fn);
    return () => void this.fns.delete(fn);
  }

  emit(...args: A): void {
    for (const fn of this.fns) fn(...args);
  }

  get size(): number {
    return this.fns.size;
  }

  clear(): void {
    this.fns.clear();
  }
}

export interface KeyedListeners<K = string> {
  subscribe: (key: K, fn: () => void) => () => void;
  emit: (key: K) => void;
  emitAll: () => void;
  size: () => number;
}

export function createKeyedListeners<K = string>(): KeyedListeners<K> {
  const subs = new Map<K, Set<() => void>>();

  const emit = (key: K) => {
    subs.get(key)?.forEach((fn) => fn());
  };

  return {
    subscribe(key: K, fn: () => void): () => void {
      let set = subs.get(key);
      if (!set) subs.set(key, (set = new Set()));
      set.add(fn);
      return () => {
        set.delete(fn);
        if (set.size === 0 && subs.get(key) === set) subs.delete(key);
      };
    },
    emit,
    emitAll() {
      for (const key of [...subs.keys()]) emit(key);
    },
    size: () => subs.size,
  };
}
