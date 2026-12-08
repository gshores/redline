import { Hocuspocus } from "@hocuspocus/server";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import type { IncomingMessage, Server } from "node:http";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import * as Y from "yjs";
import { watchAccepts } from "../shared/proposals";
import { seedDemoDeck } from "../shared/seed";
import { writeFileAtomically } from "./files";
import type { DeckSource } from "./mcp";
import { createAgentPresence } from "./presence";

export const DECK_ID = /^[a-z0-9-]{1,64}$/;

// Opening any ?deck= makes a deck, so without a cap one person could fill the
// disk with them.
const MAX_DECKS = 500;
// Far bigger than any edit, even pasting in a whole imported deck, and small
// enough that one message can't run the server out of memory.
export const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;

// Each deck is one Yjs document, saved to its own file.
export function createSync(dataDir: string, maxDecks = MAX_DECKS) {
  const deckDir = join(dataDir, "decks");
  mkdirSync(deckDir, { recursive: true });
  const known = new Set(
    readdirSync(deckDir)
      .filter((f) => f.endsWith(".ydoc"))
      .map((f) => f.slice(0, -".ydoc".length)),
  );
  const fileFor = (name: string) => {
    if (!DECK_ID.test(name)) throw new Error(`Bad deck id: ${name}`);
    return join(deckDir, `${name}.ydoc`);
  };
  const reachable = (name: string) =>
    existsSync(fileFor(name)) || hocuspocus.documents.has(name);
  // Hocuspocus stores a deck every time an agent's call lets go of it, even
  // when the call only read it, so without this list_decks would rewrite
  // every deck file and each wait would rewrite one twice a second.
  const changed = new WeakSet<Y.Doc>();

  const hocuspocus = new Hocuspocus({
    quiet: true,
    debounce: 500,
    maxDebounce: 5000,
    async onLoadDocument({ document, documentName }) {
      const file = fileFor(documentName);
      if (existsSync(file)) Y.applyUpdate(document, readFileSync(file));
      else if (known.size >= maxDecks)
        throw new Error(`There are already ${maxDecks} decks.`);
      else {
        seedDemoDeck(document);
        changed.add(document);
      }
      known.add(documentName);
      document.on("update", () => changed.add(document));
      watchAccepts(document);
      return document;
    },
    async onStoreDocument({ document, documentName }) {
      save(documentName, document);
    },
  });

  function save(name: string, document: Y.Doc) {
    if (!changed.has(document)) return;
    changed.delete(document);
    // A deck file cut short can't be loaded at all, so the deck would be
    // lost rather than missing its last edits.
    writeFileAtomically(fileFor(name), Y.encodeStateAsUpdate(document));
  }

  // Edits wait up to maxDebounce to be stored, so stopping the server
  // without this loses them, along with suggestions agents were told went in.
  function saveAll() {
    for (const [name, document] of hocuspocus.documents) save(name, document);
  }

  const presence = createAgentPresence();
  // Token ids are never reused, so a revoked one is never shown again, not
  // even by a wait that was midway through when it was revoked.
  const revoked = new Set<string>();

  // Takes a revoked agent out of every open deck at once, rather than
  // leaving it listening there until it fades.
  function forgetAgent(tokenId: string) {
    revoked.add(tokenId);
    for (const document of hocuspocus.documents.values())
      presence.hide(document.awareness, tokenId);
  }

  // For agents and export, which may only reach decks people have opened.
  // Opening a new ?deck= in the editor is how a deck gets made.
  const decks: DeckSource = {
    async withDeck(deckId, fn) {
      if (!reachable(deckId))
        throw new Error(`There is no deck called "${deckId}".`);
      const connection = await hocuspocus.openDirectConnection(deckId);
      try {
        let result!: ReturnType<typeof fn>;
        await connection.transact((doc) => {
          result = fn(doc);
        });
        return result;
      } finally {
        // Kept loaded until calls stop for a moment, as for editors. Else
        // with nobody in the editor, every call (and each wait, twice a
        // second) would read the whole deck from disk again.
        await connection.disconnect({ unloadImmediately: false });
      }
    },
    deckIds() {
      return [...known].filter(reachable).sort();
    },
    showAgent(deckId, tokenId, agent, look) {
      const document = hocuspocus.documents.get(deckId);
      // With no editor open there is nobody to show it to.
      if (
        document &&
        document.getConnections().length > 0 &&
        !revoked.has(tokenId)
      )
        presence.show(document.awareness, tokenId, agent, look);
    },
  };

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_MESSAGE_BYTES,
  });
  wss.on("connection", (ws, req: IncomingMessage) => {
    const request = new Request(`http://localhost${req.url ?? "/"}`, {
      headers: req.headers as Record<string, string>,
    });
    const connection = hocuspocus.handleConnection(ws, request);
    ws.on("message", (data: Buffer) =>
      connection.handleMessage(new Uint8Array(data)),
    );
    ws.on("close", (code, reason) =>
      connection.handleClose({ code, reason: reason.toString() }),
    );
    ws.on("pong", () => connection.touch());
    // ws closes the connection itself after a bad message, like one over
    // maxPayload. Left unhandled, the error would stop the whole server.
    ws.on("error", () => {});
    const ping = setInterval(() => ws.ping(), 20_000);
    ws.on("close", () => clearInterval(ping));
  });

  const refuse = (socket: Duplex, status: string) =>
    socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);

  // Editors connect over WebSocket at /collab on the app's own HTTP server.
  const attach = (
    httpServer: Server,
    allowed: (req: IncomingMessage) => boolean = () => true,
  ) =>
    httpServer.on("upgrade", (req, socket, head) => {
      // Node gives a socket being upgraded no error handler of its own, so
      // anyone resetting the connection would otherwise stop the server.
      socket.on("error", () => socket.destroy());
      if (!req.url?.startsWith("/collab")) {
        // `npm run dev` adds Vite's own WebSocket for reloading. Anything
        // else would hang open, unanswered.
        if (httpServer.listenerCount("upgrade") === 1)
          refuse(socket, "404 Not Found");
        return;
      }
      if (!allowed(req)) {
        refuse(socket, "401 Unauthorized");
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) =>
        wss.emit("connection", ws, req),
      );
    });

  return { hocuspocus, decks, attach, saveAll, forgetAgent };
}
