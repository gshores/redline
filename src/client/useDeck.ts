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
// presence changes.
export function useDeck(deckId: string) {
  const [connection, setConnection] = useState<Connection | null>(null);
  const [synced, setSynced] = useState(false);
  const [, rerender] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    const doc = new Y.Doc();
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const provider = new HocuspocusProvider({
      url: `${protocol}//${location.host}/collab`,
      name: deckId,
      document: doc,
      onSynced: () => setSynced(true),
    });
    doc.on("update", rerender);
    provider.on("awarenessChange", rerender);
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
  return { connection: synced ? connection : null, peers };
}
