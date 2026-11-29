// Bounded request coalescing. Invalidated in-flight work cannot restore a stale
// cache entry, and callers retry the new generation after success OR failure.
// One caller can await at most two generations. A continuously changing thread
// must not turn a single RPC into an unlimited history reconstruction loop.
export function createCache<T>(load: (key: string) => Promise<T>, ttlMs = 2_000, limit = 32, concurrency = 2) {
  let active = 0;
  const waiting: (() => void)[] = [];
  async function limitedLoad(run: () => Promise<{ value: T; generation: number }>) {
    if (active < concurrency) active++;
    else await new Promise<void>(resolve => waiting.push(resolve));
    try { return await run(); }
    finally {
      const next = waiting.shift();
      if (next) next(); // Transfer the occupied slot directly to the next load.
      else active--;
    }
  }
  const entries = new Map<string, { value?: T; expires: number; generation: number; pending?: { generation: number; promise: Promise<{ value: T; generation: number }> } }>();
  function entry(key: string) {
    let value = entries.get(key);
    if (!value) {
      value = { expires: 0, generation: 0 };
      entries.set(key, value);
      // Evict settled entries only. In-flight entries are bounded by callers;
      // rejecting new unique work avoids repeated eviction/retry churn.
      if (entries.size > limit) {
        const victim = [...entries].find(([other, item]) => other !== key && !item.pending);
        if (victim) entries.delete(victim[0]);
        else { entries.delete(key); throw new Error("Too many timestamp requests; try again."); }
      }
    }
    return value;
  }
  return {
    invalidate(key: string) {
      const current = entries.get(key);
      if (!current) return;
      current.generation++;
      delete current.value;
      current.expires = 0;
      // Keep the old request occupying its slot until it settles. Deleting it
      // would allow overlapping work for the same key on every invalidation.
    },
    async get(key: string): Promise<T> {
      for (let attempt = 0; attempt < 2; attempt++) {
        const current = entry(key);
        if (current.value !== undefined && current.expires > Date.now()) return current.value;
        if (!current.pending) {
          const generation = current.generation;
          const promise = limitedLoad(async () => {
            // A queued reservation has not read anything. Fence successful
            // data at actual FIFO admission, immediately before the load.
            const readGeneration = current.generation;
            return { value: await load(key), generation: readGeneration };
          }).then(result => {
            if (entries.get(key) === current && current.generation === result.generation) {
              current.value = result.value; current.expires = Date.now() + ttlMs;
            }
            return result;
          }).finally(() => { delete current.pending; });
          // Keep the original observation for failures: queued invalidation
          // must not remove the existing failure retry opportunity.
          current.pending = { generation, promise };
        }
        const pending = current.pending;
        try {
          const result = await pending.promise;
          if (entries.get(key) === current && result.generation === current.generation) return result.value;
        } catch (error) {
          if (entries.get(key) === current && pending.generation === current.generation) throw error;
        }
      }
      throw new Error("Thread timing history changed repeatedly; retry when the thread settles.");
    },
  };
}
