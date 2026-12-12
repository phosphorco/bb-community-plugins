import { useCallback, useEffect, useRef, useState } from "react";
import type { ExperimentalThreadRailOutlineProps } from "@get-bb/plugin-sdk";
import {
  definePluginApp,
  experimental_Icon as Icon,
  experimental_useConversationOutline as useConversationOutline,
  experimental_useTimelineViewport as useTimelineViewport,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import "./app.css";

const PAGE_SIZE = 100;

function ThreadOutline(props: ExperimentalThreadRailOutlineProps) {
  // The host can reuse a slot while navigating. Demand belongs to one thread.
  return <Outline key={props.threadId} {...props} />;
}

function Outline({ threadId, visible }: ExperimentalThreadRailOutlineProps) {
  const [open, setOpen] = useState(false);
  const [role, setRole] = useState<"user" | "assistant">("user");
  const [full, setFull] = useState(false);
  const [page, setPage] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const navigate = useBbNavigate();
  const viewport = useTimelineViewport();
  const user = useConversationOutline(threadId, "user", {
    enabled: visible && open && full && role === "user",
  });
  const assistant = useConversationOutline(threadId, "assistant", {
    enabled: visible && open && full && role === "assistant",
  });
  const outline = role === "user" ? user : assistant;
  const items = outline.items;
  const lastPage = Math.max(0, Math.ceil(items.length / PAGE_SIZE) - 1);
  const currentPage = Math.min(page, lastPage);
  const start = currentPage * PAGE_SIZE;
  const visibleIds = new Set(viewport?.visibleMessageIds ?? []);
  const close = useCallback(() => {
    setOpen(false);
    setFull(false);
  }, []);

  useEffect(() => {
    if (!open || !visible) return;
    const document = root.current?.ownerDocument;
    if (!document) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !root.current?.contains(document.activeElement)) return;
      event.preventDefault();
      close();
      // Only a deliberate Escape inside this surface restores its trigger.
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open, visible, close]);

  if (!visible) return null;
  return <div className="demand-outline" ref={root}>
    <button ref={trigger} type="button" className="demand-outline-trigger" aria-label="Conversation outline"
      aria-expanded={open} onClick={() => open ? close() : setOpen(true)} title="Conversation outline">
      <Icon name="ListTree" className="demand-outline-icon" />
    </button>
    {open && <section className="demand-outline-panel" aria-label="Conversation outline">
      <div className="demand-outline-actions">
        <button type="button" aria-pressed={role === "user"} onClick={() => { setRole("user"); setFull(false); setPage(0); }}>User</button>
        <button type="button" aria-pressed={role === "assistant"} onClick={() => { setRole("assistant"); setFull(false); setPage(0); }}>Assistant</button>
        <button type="button" onClick={() => {
          const ownedFocus = root.current?.contains(root.current.ownerDocument.activeElement);
          close();
          if (ownedFocus) trigger.current?.focus();
        }}>Close</button>
      </div>
      <p role="status">{!full ? "Loaded messages only. Select Load full outline to request full history."
        : outline.status === "ready" ? "Full outline loaded."
        : outline.status === "error" ? "Full outline unavailable. Showing available messages."
        : "Loading full outline. Available messages remain usable."}</p>
      {full
        ? <button type="button" onClick={() => setFull(false)}>Use loaded messages</button>
        : <button type="button" onClick={() => setFull(true)}>Load full outline</button>}
      {full && outline.status === "error" && <p>To retry, use loaded messages, then load the full outline again.</p>}
      {items.length === 0 ? <p>{full && outline.status === "ready" ? "No messages in this outline." : "No available messages yet."}</p>
        : <ol className="demand-outline-messages" start={start + 1}>
          {items.slice(start, start + PAGE_SIZE).map((item) => <li key={item.id}>
            <button type="button" aria-current={visibleIds.has(item.id) ? "location" : undefined}
              data-message-id={item.id} onClick={() => navigate.toThread(threadId, { messageSeq: item.messageSeq })}>
              {item.preview || (item.attachmentSummary
                ? `${item.attachmentSummary.imageCount + item.attachmentSummary.fileCount} attachments` : "Message")}
            </button>
          </li>)}
        </ol>}
      {items.length > PAGE_SIZE && <nav aria-label="Outline pages" className="demand-outline-actions">
        <button type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous</button>
        <span>{start + 1}–{Math.min(start + PAGE_SIZE, items.length)} of {items.length}</span>
        <button type="button" disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}>Next</button>
        <button type="button" onClick={() => {
          const index = items.findIndex(item => visibleIds.has(item.id));
          if (index >= 0) setPage(Math.floor(index / PAGE_SIZE));
        }}>Current message</button>
      </nav>}
    </section>}
  </div>;
}

export default definePluginApp(app => {
  app.slots.experimental_threadRailOutline({ id: "outline", component: ThreadOutline });
});
