import { useEffect } from "react";
import { useSdk } from "@get-bb/plugin-sdk/app";
import { TEMPLATES_CONFIG_EVENTS } from "../events.ts";

/** Public native events wake mounted reads; no scan, timer or synthetic channel. */
export function useConfigurationEvents(
  refresh: () => void,
  currentHost?: () => string | null | undefined,
) {
  const sdk = useSdk();
  useEffect(() => {
    const stops = TEMPLATES_CONFIG_EVENTS.map((event) =>
      sdk.subscribe({
        event,
        callback: (change?: { id?: string; changes: readonly string[] }) => {
          // A refresh revokes launch readiness immediately. Keep unknown changes
          // and mixed batches, but skip activity unrelated to the destination.
          const targetHostId = currentHost?.();
          const irrelevant = (kind: string) =>
            kind === "app-update-changed" ||
            kind === "work-status-changed" ||
            kind === "git-refs-changed" ||
            kind === "git-branches-changed" ||
            (kind === "provider-model-catalog-changed" &&
              !!targetHostId &&
              !!change?.id &&
              change.id !== targetHostId);
          if (!change?.changes.length || !change.changes.every(irrelevant))
            refresh();
        },
      }),
    );
    return () => {
      for (const stop of stops) stop();
    };
  }, [sdk, refresh, currentHost]);
}
