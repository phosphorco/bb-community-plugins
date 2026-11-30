import type { PluginSidebarFooterActionContext } from '@get-bb/plugin-sdk';

/** This action only toggles its overlay; any dependence on focused UI is a bug. */
export function unusedFooterContext(): PluginSidebarFooterActionContext {
  return {
    openSettings() { throw new Error('Guide toggle must not open settings'); },
    get sdk(): never { throw new Error('Guide toggle must not access SDK'); },
    get navigate(): never { throw new Error('Guide toggle must not navigate'); },
    get panel(): never { throw new Error('Guide toggle must not change panels'); },
    composer: null,
    get threadRequests(): never { throw new Error('Guide toggle must not change threads'); },
  };
}
