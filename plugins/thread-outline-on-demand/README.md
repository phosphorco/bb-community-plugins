# Outline on demand

Navigate messages already loaded in an open thread, and request a full conversation outline when you need older history. This plugin replaces only the outline in BB's thread rail through the public SDK207 exclusive slot. BB keeps the surrounding rail and message navigation.

The **Conversation outline** control is always available in a visible rail, including when no messages have loaded. Opening it or switching between **User** and **Assistant** shows available messages without requesting whole-thread history. The panel explicitly says **Loaded messages only**; the disabled native hook's `loading` value does not imply a running read. Select **Load full outline** for that role to enable BB's native whole-thread hook. Loading and errors keep available messages navigable. A later successful hook result clears an error, including unchanged content. **Use loaded messages** ends full-read demand; selecting it and loading again requests another attempt after an error.

Switching roles or threads, or closing the outline, ends the previous full-read demand. Hidden panes do not enable reads; revealing the same pane resumes a still-open role’s previous explicit full-read demand. Closing the panel clears that intent. Closing does not promise to cancel a native operation already dispatched. An explicit full read stays enabled while that role's panel remains open, so native updates continue. The provider does not cache, project, truncate, collect or store history. A shared native cache may already supply older items in loaded-only mode; the label conservatively makes no claim of complete coverage.

Each entry uses BB's message ID/sequence and `navigate.toThread` contract. Current viewport messages are marked. At most 100 entries render on a page; **Previous**, **Next** and **Current message** navigate the complete available list without another history request. Previews are plain navigation labels, not interpreted markup. Buttons use normal keyboard activation; Escape inside the outline returns to its trigger, while outside pointer interaction closes without moving outside focus. Content updates never reopen a closed panel or deliberately move focus.

## Adoption and limits

This is a source candidate, not an installed or activated provider. It needs BB0.50.1/SDK207 and a separately qualified matching native build. The repository build command supports `BB_TOOLCHAIN_CLI` for the selected compiler; its generic default is not certification of a native SDK207 artifact. No install/build/provider preference change is part of source validation.

The native exclusive preference is `threadRail.outlineProvider`; BB also offers `__builtin__` to retain its outline. Installing a provider while that preference is automatic can select it, so installation/selection is an explicit adoption decision. A plugin crash falls back to BB's outline and can resume its eager reads. This candidate does not change that host policy.

The accepted tradeoff is that unloaded older-message ticks require explicit full-history demand. Requested history can still cause the native multi-second synchronous operation. Other callers can still request it. Avoiding unrequested outline work is separate from bounding requested work, proving its original client, live CPU/latency benefit, or fixing native header focus.

## Source verification

Focused tests mount the actual app through SDK207's validating slot collector and use its navigation recorder with real React/DOM events. Controlled native-contract snapshots supply loaded/full items, errors and updates: SDK207's stock testing hook drops disabled loaded items and cannot represent those transitions, unlike its documented production contract. The tests verify useful loaded/full navigation, IDs, pagination, recovery and local/outside focus before checking the plugin's enabled-hook admissions. Those admissions are not HTTP call counts or native request execution. No new query engine is simulated.

Leaf TypeScript checks public SDK types. These source fixtures do not certify actual provider selection, visual placement/clipping, palette contrast, browser layout, native-hook cancellation, whole-service latency, or the pre-existing header-focus failure. Full repository/build/runtime qualification remains separate. No runtime backend, collector, timer, database or persisted state is added.
