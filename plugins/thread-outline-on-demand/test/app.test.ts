import assert from "node:assert/strict";
import { after, test } from "node:test";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { act, createElement, useSyncExternalStore } from "react";
import ts from "typescript";
import { JSDOM } from "jsdom";
import type { ExperimentalConversationOutline, ExperimentalConversationOutlineItem, ExperimentalThreadRailOutlineProps } from "@get-bb/plugin-sdk";
const dom = new JSDOM('<body><button id="outside">Outside</button></body>', { pretendToBeVisual: true });
const previous = new Map<string, PropertyDescriptor | undefined>();
for (const [name, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true })) {
 previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name)); Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}
const entry = new URL("../app.tsx", import.meta.url).href;
const loader = registerHooks({ load(url, context, next) {
 if (url === entry) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX } }).outputText };
 if (url === new URL("../app.css", import.meta.url).href) return { format: "module", shortCircuit: true, source: "export {};" }; return next(url, context);
} });
const { loadPluginApp, renderSlot } = await import("@get-bb/plugin-sdk/testing/app");
const app = await loadPluginApp(() => import("../app.tsx")); loader.deregister();
const registration = app.threadRailOutlines[0]!;
assert.equal(app.threadRailOutlines.length, 1); assert.equal(registration.id, "outline");
const item = (id: string, messageSeq: number, role: "user" | "assistant" = "user"): ExperimentalConversationOutlineItem => ({ id, messageSeq, role, preview: `Message ${id}`, senderThreadId: null, attachmentSummary: null });
function fixture(threadId = "thread", initial = [item("loaded", 42)]) {
 let version = 0, loaded = initial;
 let full: ExperimentalConversationOutline = { status: "loading", items: initial };
 const listeners = new Set<() => void>(); const calls: { threadId: string; role: string; enabled: boolean }[] = [];
 const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; }; const snapshot = () => version;
 const hostOutline = (id: string, role: "user" | "assistant", options?: { enabled?: boolean }): ExperimentalConversationOutline => {
  useSyncExternalStore(subscribe, snapshot); const enabled = options?.enabled !== false; calls.push({ threadId: id, role, enabled });
  // Controlled documented host inputs, not a simulated network/query engine.
  // SDK207's stock testing hook omits disabled loaded items and cannot drive errors.
  return enabled ? { ...full, items: full.items.filter(row => row.role === role) } : { status: "loading", items: loaded.filter(row => row.role === role) };
 };
 function Host(props: ExperimentalThreadRailOutlineProps) {
  const host = globalThis as unknown as { __bbPluginRuntime: { pluginSdkApp: Record<string, unknown> } };
  host.__bbPluginRuntime.pluginSdkApp = { ...host.__bbPluginRuntime.pluginSdkApp, experimental_useConversationOutline: hostOutline };
  return createElement(registration.component, props);
 }
 const slot = renderSlot({ component: Host }, { threadId, visible: true, projectId: "project", environment: null }, { pluginId: "thread-outline-on-demand", timelineViewport: { visibleMessageIds: ["loaded"], atLatest: true } });
 const button = (name: string) => slot.getByRole("button", { name }) as HTMLButtonElement;
 const click = async (name: string) => { await act(async () => button(name).click()); };
 const update = async (nextLoaded: ExperimentalConversationOutlineItem[], nextFull = full) => { await act(async () => { loaded = nextLoaded; full = nextFull; version++; for (const listener of listeners) listener(); }); };
 const props = async (id: string, visible = true) => { await act(async () => slot.rerender(createElement(Host, { threadId: id, visible, projectId: "project", environment: null }))); };
 return { slot, calls, click, button, update, props };
}
after(() => { dom.window.close(); for (const [name, value] of previous) if (value) Object.defineProperty(globalThis, name, value); else Reflect.deleteProperty(globalThis, name); });
const navigation = (threadId: string, messageSeq: number) => ({ method: "toThread", threadId, options: { messageSeq } });

test("loaded user/assistant navigation works before asserting no unopened full-read admissions", async () => {
 const f = fixture("thread", [item("loaded", 42), item("reply", 43, "assistant")]);
 try {
  await f.click("Conversation outline"); assert.match(f.slot.container.textContent!, /Loaded messages only/); assert.doesNotMatch(f.slot.container.textContent!, /Loading full outline/); assert.ok(f.button("Load full outline"));
  await f.click("Message loaded"); assert.deepEqual(f.slot.inspection.navigateCalls.at(-1), navigation("thread", 42)); assert.equal(f.button("Message loaded").getAttribute("aria-current"), "location");
  await f.click("Assistant"); await f.click("Message reply"); assert.deepEqual(f.slot.inspection.navigateCalls.at(-1), navigation("thread", 43));
  assert.equal(f.calls.filter(call => call.enabled).length, 0);
 } finally { f.slot.unmount(); }
});
test("explicit full read keeps useful rows through loading/error and clears failure on unchanged success", async () => {
 const f = fixture();
 try {
  await f.click("Conversation outline"); await f.click("Load full outline"); assert.match(f.slot.container.textContent!, /Loading full outline/); await f.click("Message loaded"); assert.deepEqual(f.slot.inspection.navigateCalls.at(-1), navigation("thread", 42));
  const outside = document.getElementById("outside") as HTMLButtonElement; outside.focus();
  await f.update([item("loaded", 42)], { status: "error", items: [item("loaded", 42)] }); assert.match(f.slot.container.textContent!, /Full outline unavailable/); assert.equal(document.activeElement, outside);
  const complete = [item("older", 1), item("loaded", 42)];
  await f.update([item("loaded", 42)], { status: "ready", items: complete }); assert.match(f.slot.container.textContent!, /Full outline loaded/); assert.doesNotMatch(f.slot.container.textContent!, /unavailable/);
  await f.click("Message older"); assert.deepEqual(f.slot.inspection.navigateCalls.at(-1), navigation("thread", 1));
  await f.update([item("loaded", 42)], { status: "error", items: complete }); await f.update([item("loaded", 42)], { status: "ready", items: complete }); assert.doesNotMatch(f.slot.container.textContent!, /unavailable/);
  assert.ok(f.calls.some(call => call.enabled && call.role === "user")); assert.ok(f.calls.every(call => !call.enabled || call.role === "user"));
 } finally { f.slot.unmount(); }
});
test("tabs, closing, thread changes and hidden panes do not inherit full-read demand", async () => {
 const f = fixture("first", [item("loaded", 42), item("reply", 43, "assistant")]);
 try {
  await f.click("Conversation outline"); await f.click("Load full outline"); let mark = f.calls.length;
  await f.click("Assistant"); await f.click("Message reply"); assert.equal(f.calls.slice(mark).filter(call => call.enabled).length, 0);
  await f.click("Load full outline"); assert.ok(f.calls.some(call => call.enabled && call.role === "assistant")); mark = f.calls.length;
  await f.click("Close"); await f.click("Conversation outline"); assert.match(f.slot.container.textContent!, /Loaded messages only/); assert.equal(f.calls.slice(mark).filter(call => call.enabled).length, 0);
  await f.click("Load full outline"); mark = f.calls.length; await f.props("second"); await f.click("Conversation outline"); await f.click("Message loaded"); assert.deepEqual(f.slot.inspection.navigateCalls.at(-1), navigation("second", 42)); assert.equal(f.calls.slice(mark).filter(call => call.enabled).length, 0);
  await f.click("Load full outline"); mark = f.calls.length; await f.props("second", false); assert.equal(f.slot.container.textContent, ""); assert.equal(f.calls.slice(mark).filter(call => call.enabled).length, 0);
 } finally { f.slot.unmount(); }
});
test("stable IDs retain focus through updates; pagination keeps every available message reachable", async () => {
 const messages = Array.from({ length: 205 }, (_, i) => item(i === 150 ? "loaded" : String(i), i)); const f = fixture("thread", messages);
 try {
  await f.click("Conversation outline"); assert.equal(f.slot.container.querySelectorAll("[data-message-id]").length, 100); await f.click("Current message"); const current = f.button("Message loaded"); current.focus();
  await f.update(messages.map(row => row.id === "loaded" ? { ...row, preview: "Updated current" } : row)); assert.equal(f.button("Updated current"), current); assert.equal(document.activeElement, current); assert.equal(current.getAttribute("aria-current"), "location");
  await f.click("Next"); await f.click("Message 204"); assert.deepEqual(f.slot.inspection.navigateCalls.at(-1), navigation("thread", 204)); await f.click("Previous"); await f.click("Previous"); await f.click("Message 0"); assert.deepEqual(f.slot.inspection.navigateCalls.at(-1), navigation("thread", 0)); assert.equal(f.calls.filter(call => call.enabled).length, 0);
 } finally { f.slot.unmount(); }
});
test("local Escape, outside focus, and late content respect user closure", async () => {
 const f = fixture();
 try {
  await f.click("Conversation outline"); f.button("Message loaded").focus(); await act(async () => document.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }))); assert.equal(f.button("Conversation outline").getAttribute("aria-expanded"), "false"); assert.equal(document.activeElement, f.button("Conversation outline"));
  await f.click("Conversation outline"); await f.click("Load full outline"); const outside = document.getElementById("outside") as HTMLButtonElement; outside.focus(); await act(async () => outside.dispatchEvent(new dom.window.MouseEvent("pointerdown", { bubbles: true }))); await f.update([item("loaded", 42)], { status: "ready", items: [item("late", 99)] }); assert.equal(document.activeElement, outside); assert.equal(f.button("Conversation outline").getAttribute("aria-expanded"), "false"); assert.equal(f.slot.queryByRole("button", { name: "Message late" }), null);
 } finally { f.slot.unmount(); }
});
test("empty loaded history retains full-history action without a false running read", async () => {
 const f = fixture("empty", []);
 try {
  await f.click("Conversation outline"); assert.ok(f.button("Load full outline")); assert.match(f.slot.container.textContent!, /No available messages yet/); assert.doesNotMatch(f.slot.container.textContent!, /Loading full outline|Full outline loaded/);
  await f.click("Load full outline"); await f.update([], { status: "ready", items: [] }); assert.match(f.slot.container.textContent!, /No messages in this outline/); assert.match(f.slot.container.textContent!, /Full outline loaded/);
 } finally { f.slot.unmount(); }
});

test("explicit retry toggle clears demand; hidden-pane reveal resumes only previous explicit intent", async () => {
 const f = fixture();
 try {
  await f.click("Conversation outline"); await f.click("Load full outline");
  await f.update([item("loaded", 42)], { status: "error", items: [item("loaded", 42)] });
  await f.click("Use loaded messages");
  assert.match(f.slot.container.textContent!, /Loaded messages only/);
  assert.doesNotMatch(f.slot.container.textContent!, /has not been requested|unavailable/);
  await f.click("Message loaded"); assert.deepEqual(f.slot.inspection.navigateCalls.at(-1), navigation("thread", 42));
  const mark = f.calls.length; await f.click("Load full outline");
  assert.ok(f.calls.slice(mark).some(call => call.enabled && call.role === "user"));
  await f.update([item("loaded", 42)], { status: "ready", items: [item("loaded", 42)] });
  assert.match(f.slot.container.textContent!, /Full outline loaded/);
  await f.props("thread", false); const hidden = f.calls.length; await f.props("thread", true);
  assert.match(f.slot.container.textContent!, /Full outline loaded/);
  assert.ok(f.calls.slice(hidden).some(call => call.enabled));
  await f.click("Close"); const closed = f.calls.length; await f.props("thread", false); await f.props("thread", true);
  assert.equal(f.button("Conversation outline").getAttribute("aria-expanded"), "false");
  assert.equal(f.calls.slice(closed).filter(call => call.enabled).length, 0);
 } finally { f.slot.unmount(); }
});
