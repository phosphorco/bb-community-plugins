// @vitest-environment jsdom
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import type { FleetOverviewResult } from "../fleet-contract.ts";
import { ComposerDiskWarning, diskObservation, selectedDiskHost } from "../composer-disk-warning.tsx";

afterEach(cleanup);
const scope = { kind: "new-thread" as const, projectId: "project-test" };
const selected = { environment: { type: "host" as const, hostId: "host-alpha", workspace: { type: "personal" as const } } };
const gib = 1024 ** 3;
type Machine = FleetOverviewResult["machines"][number];
function machine(id = "host-alpha", available = 0, total = 1000): Machine {
  return {
    machine: { source: "enrolled-host", machineId: id }, label: id, connection: "connected", freshness: "fresh",
    latestCollectedAtMs: Date.now(), lastError: null, capabilities: [], generation: { dataRevision: 1, settingsRevision: 1 },
    latestMetrics: [
      { metricId: "disk.root.used.bytes", value: total - available, availability: { state: "available", reason: null } },
      { metricId: "disk.root.total.bytes", value: total, availability: { state: "available", reason: null } },
    ],
    warnings: [{ kind: "metric-threshold", metricId: "disk.root.used.bytes", message: "Root disk 100% (threshold 90%)" }],
  };
}
function overview(machines: Machine[]): FleetOverviewResult {
  return { contractVersion: 1, generatedAtMs: Date.now(), generation: { dataRevision: 1, settingsRevision: 1 }, machines, attachments: { scope: "fleet", snapshot: { sourceRevision: 0, targets: [], status: { state: "synced", sourceRevision: 0, desiredRevision: 0, lastAckedRevision: 0, pending: false, inFlight: false, attempts: 0, nextAttemptAt: null, lastError: null, errorKind: null } } } };
}
function mount(read: () => FleetOverviewResult | Promise<FleetOverviewResult>, options = {}) {
  return renderSlot({ component: ComposerDiskWarning }, {}, {
    pluginId: "machine-monitor", composer: { scope, selection: selected }, rpc: { fleetOverview: read }, ...options,
  });
}

test("registers the native additive warning before new-thread and thread submission", async () => {
  const app = await loadPluginApp(() => import("../app.tsx"));
  const registration = app.composerCustomizations.find((item) => item.id === "machine-monitor-disk-warning");
  expect(registration?.scopes).toEqual(["new-thread", "thread"]);
  expect(registration?.banners?.[0]?.component).toBe(ComposerDiskWarning);
  expect(registration?.banners?.[0]?.chrome).toBe("bare");
});

test("binds explicit host/provider/reuse targets without guessing a new or default machine", () => {
  expect(selectedDiskHost(selected, scope, null)).toBe("host-alpha");
  expect(selectedDiskHost({ environment: { type: "provider", environmentProviderId: "worktree", machine: { type: "existing", hostId: "host-bravo" }, inputs: null } }, scope, null)).toBe("host-bravo");
  expect(selectedDiskHost({ environment: { type: "reuse", environmentId: "env-a" } }, scope, "host-alpha")).toBe("host-alpha");
  expect(selectedDiskHost({ environment: { type: "provider", environmentProviderId: "worktree", machine: { type: "new", machineProviderId: "cloud", inputs: null }, inputs: null } }, scope, "host-alpha")).toBeNull();
  expect(selectedDiskHost({ environment: { type: "project-default" } }, scope, "host-alpha")).toBeNull();
  expect(selectedDiskHost(null, scope, null)).toBeNull();
});

test("zero is a real low-space observation; invalid or unavailable metrics stay unknown", () => {
  const row = machine();
  expect(diskObservation(row, Date.now()).available).toBe(0);
  row.latestMetrics[0]!.value = 1001;
  expect(diskObservation(row, Date.now()).available).toBeNull();
  row.latestMetrics[0] = { metricId: "disk.root.used.bytes", value: null, availability: { state: "unavailable", reason: "not measured" } };
  expect(diskObservation(row, Date.now()).status).toBe("Disk observation unavailable");
});

test("matches the server freshness boundary and handles disconnected and unknown sources", () => {
  const row = machine(); const now = Date.now();
  row.latestCollectedAtMs = now - 60_001;
  expect(diskObservation(row, now).stale).toBe(true);
  row.latestCollectedAtMs = now + 1;
  expect(diskObservation(row, now).stale).toBe(false);
  row.latestCollectedAtMs = now; row.connection = "disconnected";
  expect(diskObservation(row, now).stale).toBe(true);
  row.connection = "connected"; row.freshness = "unknown";
  expect(diskObservation(row, now).status).toBe("Disk observation freshness unknown");
});

test("does not invent a global free-space threshold or claim admission from missing warnings", () => {
  const row = machine("host-alpha", 1); row.warnings = [];
  expect(diskObservation(row, Date.now()).warning).toBeUndefined();
  expect(diskObservation(row, Date.now()).status).toBeNull();
});

test("collapses low space to a summary with available GiB and hostname", async () => {
  const row = machine("host-alpha", 24_919_101_440, 500 * gib);
  row.label = "bb-machine";
  const slot = mount(() => overview([row]));
  const summary = (await slot.findByText("Low root disk space (23.21 GiB)")).closest("summary")!;
  expect(summary.contains(slot.getByText("bb-machine"))).toBe(true);
  expect(summary.parentElement?.hasAttribute("open")).toBe(false);
  fireEvent.click(summary);
  expect(summary.parentElement?.hasAttribute("open")).toBe(true);
  expect(slot.getByText(/Root \/ available:/).textContent).toContain("24,919,101,440 bytes");
  expect(slot.getByText(/Monitor last collected:/).textContent).toContain(new Date(row.latestCollectedAtMs!).toISOString());
  expect(slot.getByText(/threshold 90%/)).toBeTruthy();
  expect(slot.getByText(/You can still submit/)).toBeTruthy();
  fireEvent.click(slot.getByRole("button", { name: "Open Machine Monitor" }));
  expect(slot.navigateCalls.at(-1)).toMatchObject({ method: "toPluginPanel", path: "machine-monitor" });
  expect(slot.composer.inputLocked).toBe(false);
  expect(slot.composer.inputLockCalls).toEqual([]);
  expect(slot.composer.submits).toEqual([]);
  expect(slot.composer.selections).toEqual([]);
  expect(slot.rpcCalls.map((call) => call.method)).toEqual(["fleetOverview"]);
});

test("renders nothing for a healthy target, an unresolved target, or missing disk data", async () => {
  const healthy = machine("host-alpha", 3290 * gib, 4000 * gib);
  healthy.warnings = [];
  const healthySlot = mount(() => overview([healthy, machine("another-host")]));
  await healthySlot.behavior.emitRealtime("machine-monitor-fleet", {});
  expect(healthySlot.container.firstChild).toBeNull();

  const slot = mount(() => overview([machine()]), { composer: { scope, selection: { environment: { type: "project-default" } } } });
  await slot.behavior.emitRealtime("machine-monitor-fleet", {});
  expect(slot.container.firstChild).toBeNull();

  const missingDisk = machine();
  missingDisk.latestMetrics = [];
  const missingSlot = mount(() => overview([missingDisk]));
  await missingSlot.behavior.emitRealtime("machine-monitor-fleet", {});
  expect(missingSlot.container.firstChild).toBeNull();
});

test("clears a read error on unchanged data and restores focus when a recheck clears the warning", async () => {
  const row = machine(); row.latestCollectedAtMs = Date.now() - 90_000;
  let fails = false;
  const slot = mount(() => fails ? Promise.reject(new Error("offline")) : overview([row]));
  const summary = await slot.findByText("Last reported low root disk space (0.00 GiB)");
  fireEvent.click(summary);
  await slot.findByText("Stale disk observation");
  fails = true;
  fireEvent.click(slot.getByRole("button", { name: "Recheck stored observation" }));
  await slot.findByText("Monitor read unavailable");
  expect(slot.getByText(/Root \/ available:/).textContent).toContain("0 bytes");
  fails = false;
  await slot.behavior.emitRealtime("machine-monitor-fleet", {});
  expect(slot.queryByText("Monitor read unavailable")).toBeNull();
  expect(slot.getByText("Stale disk observation")).toBeTruthy();

  row.warnings = [];
  const recheck = slot.getByRole("button", { name: "Recheck stored observation" });
  recheck.focus();
  fireEvent.click(recheck);
  await waitFor(() => expect(slot.container.firstChild).toBeNull());
  expect(slot.composer.focusCount).toBe(1);
});

test.each([-3_600_000, 3_600_000])("expires locally with browser clock offset %d", async (offset) => {
  const row = machine();
  const snapshot = overview([row]);
  snapshot.generatedAtMs = row.latestCollectedAtMs! + 59_000;
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
  try {
    vi.setSystemTime(snapshot.generatedAtMs + offset);
    const slot = mount(() => snapshot);
    await act(async () => {});
    expect(slot.getByText("Low root disk space (0.00 GiB)")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_001); });
    expect(slot.getByText("Last reported low root disk space (0.00 GiB)")).toBeTruthy();
    expect(slot.rpcCalls).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

test("a read started before reconnect cannot clear a retained warning", async () => {
  const low = machine();
  const healthy = { ...low, warnings: [] };
  let resolveOld!: (value: FleetOverviewResult) => void;
  let rejectNew!: (reason: Error) => void;
  let reads = 0;
  const slot = mount(() => {
    reads++;
    if (reads === 1) return overview([low]);
    if (reads === 2) return new Promise((resolve) => { resolveOld = resolve; });
    return new Promise((_resolve, reject) => { rejectNew = reject; });
  });
  await slot.findByText("Low root disk space (0.00 GiB)");
  await slot.behavior.emitRealtime("machine-monitor-fleet", {});
  await slot.behavior.setRealtimeConnectionState("reconnecting");
  await slot.behavior.setRealtimeConnectionState("connected");
  await act(async () => resolveOld(overview([healthy])));
  expect(reads).toBe(3);
  expect(slot.getByText("Last reported low root disk space (0.00 GiB)")).toBeTruthy();
  await act(async () => rejectNew(new Error("offline")));
  expect(slot.getByText("Last reported low root disk space (0.00 GiB)")).toBeTruthy();
});

test("thread target changes cannot retain the previous target's observation", async () => {
  const options = { composer: { scope: { kind: "thread", threadId: "thr-a", projectId: "project-test", environmentId: "env-a" } }, environments: {
    "env-a": { status: "ready", environment: { id: "env-a", hostId: "host-alpha" } },
    "env-b": { status: "ready", environment: { id: "env-b", hostId: "host-bravo" } },
  } } as any;
  const slot = mount(() => overview([machine("host-alpha"), machine("host-bravo", 500)]), options);
  const firstSummary = await slot.findByText("host-alpha");
  fireEvent.click(firstSummary);
  await slot.behavior.setComposerScope({ kind: "thread", threadId: "thr-b", projectId: "project-test", environmentId: "env-b" });
  const nextSummary = await slot.findByText("host-bravo");
  expect(nextSummary.closest("details")?.hasAttribute("open")).toBe(false);
  expect(slot.getByText(/Root \/ available:/).textContent).toContain("500 bytes");
  expect(slot.queryByText(/Target: host-alpha/)).toBeNull();
});

test("coalesces stored read invalidations, and a late response cannot update an unmounted banner", async () => {
  let resolve!: (value: FleetOverviewResult) => void; let reads = 0;
  const slot = mount(() => { reads++; return new Promise((done) => { resolve = done; }); });
  await slot.behavior.emitRealtime("machine-monitor-fleet", {});
  await slot.behavior.emitRealtime("machine-monitor-fleet", {});
  expect(reads).toBe(1);
  slot.lifecycle.unmount();
  resolve(overview([machine()]));
  await Promise.resolve();
  expect(reads).toBe(1);
});

test("an invalidation during a read triggers one follow-up so newer committed values are not lost", async () => {
  let resolve!: (value: FleetOverviewResult) => void; let reads = 0;
  const slot = mount(() => {
    reads++;
    return reads === 1 ? new Promise((done) => { resolve = done; }) : overview([machine("host-alpha", 500)]);
  });
  await slot.behavior.emitRealtime("machine-monitor-fleet", {});
  await slot.behavior.emitRealtime("machine-monitor-fleet", {});
  resolve(overview([machine()]));
  await waitFor(() => expect(slot.getByText(/Root \/ available:/).textContent).toContain("500 bytes"));
  expect(reads).toBe(2);
});
