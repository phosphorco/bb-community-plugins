import assert from "node:assert/strict";
import { test } from "node:test";
import { createCache } from "../cache.ts";

test("coalesces clients and caches bounded settled results", async () => {
  let calls = 0;
  const cache = createCache(async key => { calls++; return key; }, 60_000, 2);
  assert.deepEqual(await Promise.all([cache.get("a"), cache.get("a")]), ["a", "a"]);
  assert.equal(calls, 1);
  await cache.get("a"); assert.equal(calls, 1);
  await cache.get("b"); await cache.get("c"); await cache.get("a");
  assert.equal(calls, 4);
});
for (const fail of [false, true]) test(`invalidation during ${fail ? "failed" : "successful"} request retries current generation`, async () => {
  let settle!: () => void;
  let calls = 0;
  const cache = createCache(async () => {
    if (++calls === 1) { await new Promise<void>((resolve, reject) => { settle = () => fail ? reject(new Error("old request")) : resolve(); }); return "old"; }
    return "new";
  });
  const request = cache.get("t");
  cache.invalidate("t"); settle();
  assert.equal(await request, "new");
  assert.equal(await cache.get("t"), "new");
  assert.equal(calls, 2);
});

test("invalidation keeps one in-flight request per key and respects the global limit", async () => {
  let settle!: () => void;
  let calls = 0;
  const cache = createCache(async () => {
    calls++;
    if (calls === 1) await new Promise<void>(resolve => { settle = resolve; });
    return calls;
  }, 60_000, 1);
  const before = cache.get("a");
  cache.invalidate("a");
  const after = cache.get("a");
  assert.equal(calls, 1);
  await assert.rejects(cache.get("b"), /Too many/);
  settle();
  assert.deepEqual(await Promise.all([before, after]), [2, 2]);
  assert.equal(calls, 2);
});

test("many unique clients queue behind two global load slots", async () => {
  let active = 0; let maximum = 0;
  const release: (() => void)[] = [];
  const cache = createCache(async key => {
    active++; maximum = Math.max(maximum, active);
    await new Promise<void>(resolve => release.push(resolve));
    active--; return key;
  });
  const requests = ["a", "b", "c", "d"].map(key => cache.get(key));
  assert.equal(active, 2);
  for (let i = 0; i < 4; i++) {
    release.shift()!();
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  assert.deepEqual(await Promise.all(requests), ["a", "b", "c", "d"]);
  assert.equal(maximum, 2);
});

for (const fail of [false, true]) test(`continuous invalidation during ${fail ? "failed" : "successful"} loads ends one request without returning stale data`, async () => {
  let calls = 0;
  let changing = true;
  const cache = createCache(async key => {
    const value = ++calls;
    await new Promise<void>(resolve => setImmediate(resolve));
    // The fixture stops changing after ten passes so the pre-fix check also
    // terminates. Real activity need not ever become quiet.
    if (changing && value < 10) {
      cache.invalidate(key);
      if (fail) throw new Error("obsolete failure");
    }
    return value;
  }, 60_000, 2, 1);
  const results = await Promise.allSettled(Array.from({ length: 8 }, () => cache.get("a")));
  assert.ok(results.every(result => result.status === "rejected" && /changed repeatedly/.test(String(result.reason))),
    "obsolete generations must end with a retryable error, never stale output or unlimited reconstruction");
  assert.equal(calls, 2, "concurrent clients share both attempts");
  changing = false;
  assert.equal(await cache.get("a"), 3, "a later request can recover with current data");
  assert.equal(await cache.get("b"), 4, "the load slot is released after the bounded failure");
});

test("an invalidated key retries behind an already queued different key", async () => {
  let release!: () => void;
  const order: string[] = [];
  const cache = createCache(async key => {
    order.push(key);
    if (order.length === 1) await new Promise<void>(resolve => { release = resolve; });
    return key;
  }, 60_000, 2, 1);
  const a = cache.get("a");
  const b = cache.get("b");
  cache.invalidate("a");
  release();
  assert.deepEqual(await Promise.all([a, b]), ["a", "b"]);
  assert.deepEqual(order, ["a", "b", "a"]);
});
