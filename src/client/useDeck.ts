import { HocuspocusProvider } from "@hocuspocus/provider";
import { useEffect, useReducer, useState } from "react";
import * as Y from "yjs";

export interface Person {
  name: string;
  color: string;
}

// What each open editor tells the others about itself.
export interface Presence {
  clientId: number;
  user?: Person;
  slideId?: string;
  selectedId?: string | null;
  pointer?: { x: number; y: number } | null;
}

export interface Connection {
  doc: Y.Doc;
  provider: HocuspocusProvider;
}

// Opens the deck's Yjs document and re-renders whenever it or anyone's
// presence changes. `revision` goes up only when the document changes.
export function useDeck(deckId: string) {
  const [connection, setConnection] = useState<Connection | null>(null);
  const [synced, setSynced] = useState(false);
  // Counted apart, so the editor can skip re-reading the deck when only
  // someone's presence changed, such as their pointer moving.
  const [revision, onDocChange] = useReducer((n: number) => n + 1, 0);
  const [, onPresenceChange] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    const doc = new Y.Doc();
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const provider = new HocuspocusProvider({
      url: `${protocol}//${location.host}/collab`,
      name: deckId,
      document: doc,
      onSynced: () => setSynced(true),
    });
    doc.on("update", onDocChange);
    provider.on("awarenessChange", onPresenceChange);
    setConnection({ doc, provider });
    return () => {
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
  return { connection: synced ? connection : null, peers, revision };
}
