import assert from "node:assert/strict";
import { after, test } from "node:test";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { JSDOM } from "jsdom";
import { act } from "react";
import type { ExperimentalThreadHeaderRowProps } from "@get-bb/plugin-sdk/app";
import { rpcContract } from "../rpc-contract.ts";

const dom = new JSDOM('<body data-split-pane-id="fixture"></body>', { pretendToBeVisual: true });
const previous = new Map<string, PropertyDescriptor | undefined>();
for (const [name, value] of Object.entries({
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
  MutationObserver: dom.window.MutationObserver, IS_REACT_ACT_ENVIRONMENT: true,
})) {
  previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}
// Node's normal test command strips .ts but not JSX/CSS. Compile only the actual
// app entry with its declared TypeScript dependency; SDK/React remain genuine.
const entry = new URL("../app.tsx", import.meta.url).href;
const hooks = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(process.env.MESSAGE_TIMINGS_APP_SOURCE ?? new URL(url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
  }).outputText };
  if (url === new URL("../app.css", import.meta.url).href) return { format: "module", shortCircuit: true, source: "export {};" };
  return next(url, context);
} });
const { loadPluginApp, renderSlot } = await import("@get-bb/plugin-sdk/testing/app");
const app = await loadPluginApp(() => import("../app.tsx"));
hooks.deregister();
const registration = app.threadHeaderRows[0]!;
const reply = { truncated: true, coveredIds: ["row"], historyStartId: null,
  stamps: [{ rowId: "row", kind: "user" as const, at: 1000, previousUserAt: null,
    previousFinishAt: null, nextUserAt: null, latest: true, status: null }],
  turns: [{ from: 1000, to: 2000 }] };
function nativePane() {
  dom.window.document.body.innerHTML = '<div data-timeline-row-id="row">Native message</div><section data-app-composer-role="primary"><div data-follow-up-composer-anchor><div data-follow-up-composer><input aria-label="Message"></div></div></section>';
}
after(() => {
  dom.window.close();
  for (const [name, value] of previous) {
    if (value) Object.defineProperty(globalThis, name, value); else Reflect.deleteProperty(globalThis, name);
  }
});

test("rapid thread mounts do not start obsolete history reads; the surviving pane receives the full result", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] }); nativePane();
  const calls: string[] = [];
  const rpc = { timings: async (input: { threadId: string }) => { calls.push(input.threadId); return reply; } };
  let slot: ReturnType<typeof renderSlot> | undefined;
  try {
    for (let i = 0; i < 10; i++) {
      slot = renderSlot<ExperimentalThreadHeaderRowProps, typeof rpcContract>(registration, { projectId: "project", environment: null, threadId: `discarded-${i}` }, { pluginId: "message-timings-nerd", experimental_rpcContract: rpcContract, rpc });
      slot.lifecycle.unmount(); slot = undefined;
    }
    await act(async () => { t.mock.timers.tick(2100); });
    const discardedCalls = [...calls];
    slot = renderSlot<ExperimentalThreadHeaderRowProps, typeof rpcContract>(registration, { projectId: "project", environment: null, threadId: "survivor" }, { pluginId: "message-timings-nerd", experimental_rpcContract: rpcContract, rpc });
    const activity = document.querySelector(".message-timings-nerd__activity")!;
    assert.match(activity.textContent!, /Loading activity/);
    const input = document.querySelector("input")!; input.focus();
    await act(async () => { t.mock.timers.tick(2099); });
    const beforeDeadlineCalls = [...calls];
    await act(async () => { t.mock.timers.tick(1); });
    assert.equal(document.querySelector(".message-timings-nerd__activity"), activity);
    assert.match(activity.getAttribute("aria-label")!, /loaded history only/);
    assert.ok(document.querySelector('[data-timeline-row-id="row"] [data-message-timings-nerd]'));
    assert.equal(document.activeElement, input);
    // Establish the useful final result before comparing avoided inputs.
    assert.deepEqual(discardedCalls, [], "discarded mounts must not reconstruct history");
    assert.deepEqual(beforeDeadlineCalls, []);
    assert.deepEqual(calls, ["survivor"]);
  } finally { slot?.lifecycle.unmount(); t.mock.timers.reset(); }
});

test("lifecycle bursts share the initial fixed deadline and transient failure still retries once", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] }); nativePane();
  let calls = 0;
  const slot = renderSlot<ExperimentalThreadHeaderRowProps, typeof rpcContract>(registration, { projectId: "project", environment: null, threadId: "thread" }, { pluginId: "message-timings-nerd", experimental_rpcContract: rpcContract, rpc: {
    timings: async () => { if (++calls === 1) throw Error("temporary"); return reply; },
  } });
  try {
    for (let i = 0; i < 3; i++) {
      await slot.behavior.emitRealtime("timings-changed", { threadId: "thread" });
      await act(async () => { t.mock.timers.tick(700); });
    }
    assert.equal(calls, 1, "bursts must not postpone the original deadline");
    assert.match(document.querySelector(".message-timings-nerd__activity")!.textContent!, /Activity unavailable/);
    await act(async () => { t.mock.timers.tick(2099); }); assert.equal(calls, 1);
    await act(async () => { t.mock.timers.tick(1); }); assert.equal(calls, 2);
    assert.doesNotMatch(document.querySelector(".message-timings-nerd__activity")!.textContent!, /unavailable/);
    assert.ok(document.querySelector('[data-timeline-row-id="row"] [data-message-timings-nerd]'));
  } finally { slot.lifecycle.unmount(); t.mock.timers.reset(); }
});

test("an initially hidden pane waits for visibility and still coalesces its first read", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] }); nativePane();
  Object.defineProperty(document, "hidden", { configurable: true, value: true });
  let calls = 0;
  const slot = renderSlot<ExperimentalThreadHeaderRowProps, typeof rpcContract>(registration, { projectId: "project", environment: null, threadId: "thread" }, { pluginId: "message-timings-nerd", experimental_rpcContract: rpcContract, rpc: {
    timings: async () => { calls++; return reply; },
  } });
  try {
    await act(async () => { t.mock.timers.tick(10000); }); assert.equal(calls, 0);
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    await act(async () => { document.dispatchEvent(new dom.window.Event("visibilitychange")); });
    await act(async () => { t.mock.timers.tick(2099); }); assert.equal(calls, 0);
    await act(async () => { t.mock.timers.tick(1); }); assert.equal(calls, 1);
    assert.match(document.querySelector(".message-timings-nerd__activity")!.getAttribute("aria-label")!, /loaded history only/);
  } finally { slot.lifecycle.unmount(); Reflect.deleteProperty(document, "hidden"); t.mock.timers.reset(); }
});

test("already-dispatched reads are not cancelled or painted into a replacement pane", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] }); nativePane();
  let resolve!: (value: typeof reply) => void; const first = new Promise<typeof reply>(done => { resolve = done; });
  const calls: string[] = [];
  const rpc = { timings: (input: { threadId: string }) => {
    calls.push(input.threadId); return input.threadId === "previous" ? first : Promise.resolve(reply);
  } };
  let slot = renderSlot<ExperimentalThreadHeaderRowProps, typeof rpcContract>(registration, { projectId: "project", environment: null, threadId: "previous" }, { pluginId: "message-timings-nerd", experimental_rpcContract: rpcContract, rpc });
  try {
    await act(async () => { t.mock.timers.tick(2100); }); assert.deepEqual(calls, ["previous"]);
    slot.lifecycle.unmount();
    slot = renderSlot<ExperimentalThreadHeaderRowProps, typeof rpcContract>(registration, { projectId: "project", environment: null, threadId: "current" }, { pluginId: "message-timings-nerd", experimental_rpcContract: rpcContract, rpc });
    await act(async () => { resolve(reply); });
    assert.equal(document.querySelector('[data-timeline-row-id="row"] [data-message-timings-nerd]'), null);
    assert.match(document.querySelector(".message-timings-nerd__activity")!.textContent!, /Loading activity/);
    await act(async () => { t.mock.timers.tick(2100); }); assert.deepEqual(calls, ["previous", "current"]);
    assert.ok(document.querySelector('[data-timeline-row-id="row"] [data-message-timings-nerd]'));
  } finally { slot.lifecycle.unmount(); t.mock.timers.reset(); }
});


test("a persistent pane applies later timing updates and coalesces signals received while busy", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] }); nativePane();
  const changed = { ...reply, stamps: [{ ...reply.stamps[0]!, at: 3_601_000 }] };
  let release!: (value: typeof reply) => void;
  const update = new Promise<typeof reply>(done => { release = done; });
  let calls = 0;
  const slot = renderSlot<ExperimentalThreadHeaderRowProps, typeof rpcContract>(registration,
    { projectId: "project", environment: null, threadId: "thread" },
    { pluginId: "message-timings-nerd", experimental_rpcContract: rpcContract, rpc: {
      timings: async () => ++calls === 1 ? reply : calls === 2 ? update : changed,
    } });
  try {
    await act(async () => { t.mock.timers.tick(2100); }); assert.equal(calls, 1);
    const footer = document.querySelector<HTMLElement>('[data-timeline-row-id="row"] [data-message-timings-nerd]')!;
    const originalTitle = footer.title;
    await slot.behavior.emitRealtime("timings-changed", { threadId: "thread" });
    await act(async () => { t.mock.timers.tick(2100); }); assert.equal(calls, 2);
    await slot.behavior.setRealtimeConnectionState("reconnecting");
    await slot.behavior.setRealtimeConnectionState("connected");
    await slot.behavior.emitRealtime("timings-changed", { threadId: "thread" });
    await act(async () => { t.mock.timers.tick(2100); }); assert.equal(calls, 2, "busy signals must not overlap history reads");
    await act(async () => { release(changed); });
    assert.equal(document.querySelector('[data-timeline-row-id="row"] [data-message-timings-nerd]'), footer);
    assert.notEqual(footer.title, originalTitle, "the successful update must replace the old timestamp");
    await act(async () => { t.mock.timers.tick(2099); }); assert.equal(calls, 2);
    await act(async () => { t.mock.timers.tick(1); }); assert.equal(calls, 3, "pending busy/reconnect signals share one follow-up");
    assert.match(document.querySelector(".message-timings-nerd__activity")!.getAttribute("aria-label")!, /loaded history only/);
  } finally { slot.lifecycle.unmount(); t.mock.timers.reset(); }
});
