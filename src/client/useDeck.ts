import { HocuspocusProvider, WebSocketStatus } from "@hocuspocus/provider";
import { useEffect, useReducer, useState } from "react";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { type AgentPresence, agentDoing } from "../shared/presence";

export interface Person {
  name: string;
  color: string;
}

// What each open editor tells the others about itself. The server adds
// agents too, with the fields of an AgentPresence.
export interface Presence extends Partial<Omit<AgentPresence, "user">> {
  clientId: number;
  user?: Person;
  slideId?: string;
  selectedId?: string | null;
  pointer?: { x: number; y: number } | null;
}

// "Claude · proposing" for an agent, just the name for a person.
export function presenceLabel(p: Presence, slideNumber = 0): string {
  const name = p.user?.name ?? "";
  return p.agent && p.activity
    ? `${name} · ${agentDoing({ ...p, activity: p.activity }, slideNumber)}`
    : name;
}

export interface Connection {
  doc: Y.Doc;
  provider: HocuspocusProvider;
}

// Calls onChange when anyone else's presence changes. The provider says when
// this editor's own changes too, on every move of its pointer, and nothing
// shows that, so re-rendering the whole editor for it made big decks crawl.
// Others' pointers move many times a second too, and only the slide canvas
// draws them, so with skipPointers a change to nothing but pointers is left
// for the canvas to follow on its own.
export function onOthersPresence(
  awareness: Awareness,
  onChange: () => void,
  skipPointers = false,
): () => void {
  // Each client's presence apart from its pointer, as last seen.
  const seen = new Map<number, string>();
  const listener = (
    {
      added,
      updated,
      removed,
    }: Record<"added" | "updated" | "removed", number[]>,
    origin: unknown,
  ) => {
    if (origin === "local") return;
    if (!skipPointers) return onChange();
    let changed = removed.length > 0;
    for (const id of removed) seen.delete(id);
    for (const id of [...added, ...updated]) {
      const shown = JSON.stringify({
        ...awareness.getStates().get(id),
        pointer: null,
      });
      if (seen.get(id) !== shown) changed = true;
      seen.set(id, shown);
    }
    if (changed) onChange();
  };
  awareness.on("change", listener);
  return () => awareness.off("change", listener);
}

// Opens the deck's Yjs document and re-renders whenever it or anyone else's
// presence changes. `revision` goes up only when the document changes.
export function useDeck(deckId: string) {
  const [connection, setConnection] = useState<Connection | null>(null);
  const [synced, setSynced] = useState(false);
  const [online, setOnline] = useState(true);
  // Counted apart, so the editor can skip re-reading the deck when only
  // someone's presence changed, such as their pointer moving.
  const [revision, onDocChange] = useReducer((n: number) => n + 1, 0);
  const [, onPresenceChange] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    const doc = new Y.Doc();
    // The provider counts its first sync as an unsent change, so before it
    // finishes there is nothing of the person's to lose.
    let ready = false;
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const provider = new HocuspocusProvider({
      url: `${protocol}//${location.host}/collab`,
      name: deckId,
      document: doc,
      onSynced: () => {
        ready = true;
        setSynced(true);
      },
    });
    doc.on("update", onDocChange);
    const stopPresence = provider.awareness
      ? onOthersPresence(provider.awareness, onPresenceChange, true)
      : () => {};
    provider.on("status", ({ status }: { status: WebSocketStatus }) =>
      setOnline(status === WebSocketStatus.Connected),
    );
    // Edits made while offline live only in this tab until it reconnects.
    const onLeave = (e: BeforeUnloadEvent) => {
      if (ready && provider.hasUnsyncedChanges) e.preventDefault();
    };
    window.addEventListener("beforeunload", onLeave);
    setConnection({ doc, provider });
    return () => {
      window.removeEventListener("beforeunload", onLeave);
      stopPresence();
      setSynced(false);
      provider.destroy();
      doc.destroy();
    };
  }, [deckId]);

  const peers: Presence[] = [];
  if (connection?.provider.awareness) {
    for (const [clientId, state] of connection.provider.awareness.getStates()) {
      if (clientId !== connection.doc.clientID && state.user)
        peers.push({ clientId, ...state });
    }
  }
  return {
    connection: synced ? connection : null,
    peers,
    revision,
    online,
  };
}
