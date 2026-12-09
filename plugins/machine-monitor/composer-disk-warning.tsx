import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { experimental_useEnvironment, useBbNavigate, useComposer, useRealtime, useRealtimeConnectionState, useRpc } from "@get-bb/plugin-sdk/app";
import type { ComposerSelection, PluginComposerScope } from "@get-bb/plugin-sdk";
import { FLEET_CONTRACT_VERSION, type FleetOverviewResult } from "./fleet-contract.ts";
import type { rpcContract } from "./rpc-contract.ts";

type Machine = FleetOverviewResult["machines"][number];
// Match the fleet overview's two core collection intervals.
const FRESH_FOR_MS = 60_000;

/** An explicit native host id only; never guess from labels or provider inputs. */
export function selectedDiskHost(selection: ComposerSelection | null, scope: PluginComposerScope, environmentHostId: string | null): string | null {
  if (scope.kind === "thread") return environmentHostId;
  const environment = selection?.environment;
  if (environment?.type === "host") return environment.hostId ?? null;
  if (environment?.type === "provider") return environment.machine?.type === "existing" ? environment.machine.hostId : null;
  return environment?.type === "reuse" ? environmentHostId : null;
}

export function diskObservation(machine: Machine | undefined, nowMs: number) {
  const metric = (id: string) => {
    const item = machine?.latestMetrics.find((value) => value.metricId === id);
    return item?.availability.state === "available" && item.value != null && Number.isFinite(item.value) && item.value >= 0 ? item.value : null;
  };
  const total = metric("disk.root.total.bytes");
  const used = metric("disk.root.used.bytes");
  const available = total != null && total > 0 && used != null && used <= total ? total - used : null;
  const collectedAt = machine?.latestCollectedAtMs ?? null;
  const staleAt = collectedAt == null ? null : collectedAt + FRESH_FOR_MS + 1;
  const stale = machine?.freshness === "stale" || machine?.connection === "disconnected"
    || (staleAt != null && nowMs >= staleAt);
  const warning = machine?.warnings.find((warning) => warning.kind === "metric-threshold" && warning.metricId === "disk.root.used.bytes");
  const status = available == null ? "Disk observation unavailable" : stale ? "Stale disk observation" : collectedAt == null || machine?.freshness === "unknown" ? "Disk observation freshness unknown" : null;
  return { available, collectedAt, stale, staleAt, warning, status };
}

/** Reads stored Monitor data. Freshness expires locally without polling. */
export function ComposerDiskWarning() {
  const composer = useComposer();
  const selection = composer.selection;
  const reuseId = composer.scope.kind === "thread" ? composer.scope.environmentId
    : selection?.environment?.type === "reuse" ? selection.environment.environmentId : null;
  const environment = experimental_useEnvironment(reuseId ?? "");
  const hostId = selectedDiskHost(selection, composer.scope, environment.status === "ready" && environment.environment.id === reuseId ? environment.environment.hostId : null);
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const connection = useRealtimeConnectionState();
  const [snapshot, setSnapshot] = useState<{ overview: FleetOverviewResult | null; error: boolean; checkedAt: number | null; receivedAt: number }>({ overview: null, error: false, checkedAt: null, receivedAt: 0 });
  const [, expire] = useState(0);
  const connectionEpoch = useRef(0);
  const warningHadFocus = useRef(false);
  const refreshRef = useRef<() => void>(() => {});
  const refresh = useCallback(() => refreshRef.current(), []);
  useEffect(() => {
    let active = true;
    let running = false;
    let again = false;
    const read = async () => {
      if (!active) return;
      if (running) { again = true; return; }
      running = true;
      const epoch = connectionEpoch.current;
      try {
        const overview = await rpc.call("fleetOverview", { contractVersion: FLEET_CONTRACT_VERSION });
        if (active && epoch === connectionEpoch.current) {
          setSnapshot({ overview, error: false, checkedAt: Date.now(), receivedAt: performance.now() });
        }
      } catch {
        if (active && epoch === connectionEpoch.current) setSnapshot((previous) => ({ ...previous, error: true }));
      } finally {
        running = false;
        if (active && again) { again = false; void read(); }
      }
    };
    refreshRef.current = () => { void read(); };
    void read();
    return () => { active = false; refreshRef.current = () => {}; };
  }, [rpc]);
  useRealtime("machine-monitor-fleet", refresh);
  const priorConnection = useRef(connection);
  useLayoutEffect(() => {
    if (connection === priorConnection.current) return;
    priorConnection.current = connection;
    connectionEpoch.current++;
    // Retain the previous observation until a read on this connection succeeds.
    setSnapshot((previous) => previous.error || previous.overview == null ? previous : { ...previous, error: true });
    if (connection === "connected") refresh();
  }, [connection, refresh]);

  // Local-server telemetry has a synthetic identity: do not bind it to a host by name.
  const machine = hostId == null ? undefined : snapshot.overview?.machines.find((item) => item.machine.source === "enrolled-host" && item.machine.machineId === hostId);
  const serverTimeOffset = (snapshot.overview?.generatedAtMs ?? 0) - snapshot.receivedAt;
  const observation = diskObservation(machine, serverTimeOffset + performance.now());
  const readUnavailable = snapshot.error || connection !== "connected";
  const status = readUnavailable ? "Monitor read unavailable" : observation.status;
  const visible = machine != null && observation.warning != null && observation.available != null;
  const expiry = visible && status == null && observation.staleAt != null ? observation.staleAt - serverTimeOffset : null;
  useEffect(() => {
    if (expiry == null) return;
    const timer = window.setTimeout(() => expire((count) => count + 1), Math.max(0, Math.ceil(expiry - performance.now())));
    return () => window.clearTimeout(timer);
  }, [expiry]);

  useLayoutEffect(() => {
    if (visible || !warningHadFocus.current) return;
    warningHadFocus.current = false;
    if (document.activeElement === document.body) composer.focus();
  }, [visible, composer]);

  if (!machine || !observation.warning || observation.available == null) return null;
  const availableGiB = `${(observation.available / 1024 ** 3).toFixed(2)} GiB`;
  const machineId = machine.machine.machineId;
  return <details key={machineId} className="machine-monitor-disk-warning"
    onFocus={() => { warningHadFocus.current = true; }}
    onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) warningHadFocus.current = false;
    }}>
    <summary>
      <span className="machine-monitor-disk-warning__chevron" aria-hidden="true" />
      <span className="machine-monitor-disk-warning__label">{status ? "Last reported low root disk space" : "Low root disk space"} ({availableGiB})</span>
      <span className="machine-monitor-disk-warning__host" title={machine.label}>{machine.label}</span>
    </summary>
    <div className="machine-monitor-disk-warning__details">
      {status && <p>{status}</p>}
      <p>Target: {machine.label} ({machineId}). Root / available: {availableGiB} ({observation.available.toLocaleString("en-US")} bytes).</p>
      <p>Monitor last collected: {observation.collectedAt == null ? "unknown" : new Date(observation.collectedAt).toISOString()}. Last successful read: {snapshot.checkedAt == null ? "unknown" : new Date(snapshot.checkedAt).toISOString()}.</p>
      <p>{observation.warning.message}. You can still submit.</p>
      {machine.lastError && <p>Collector error: {machine.lastError}</p>}
      <p>This estimate covers the root filesystem. Other filesystem pools, quota, inodes, writable state, boot identity, concurrency, reservations and future growth are unknown. The collection time is for the machine overall.</p>
      <div className="machine-monitor-disk-warning__actions">
        <button type="button" onClick={refresh}>Recheck stored observation</button>
        <button type="button" onClick={() => navigate.toPluginPanel("machine-monitor", { subPath: `machine/${encodeURIComponent(`enrolled-host:${machineId}`)}` })}>Open Machine Monitor</button>
      </div>
    </div>
  </details>;
}
