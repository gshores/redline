import { Hocuspocus } from "@hocuspocus/server";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import type { IncomingMessage, Server } from "node:http";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import * as Y from "yjs";
import { addSlide, setDeckTitle } from "../shared/deck";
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
// How soon to try again when a deck couldn't be saved, like when the disk
// was full. It stays in memory until it is.
const SAVE_RETRY_MS = 5000;

// Each deck is one Yjs document, saved to its own file.
export function createSync(
  dataDir: string,
  maxDecks = MAX_DECKS,
  retryMs = SAVE_RETRY_MS,
) {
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
  // When each deck loaded since the server started last changed. Others
  // last changed when their file was written.
  const changedAt = new Map<string, number>();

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
        changedAt.set(documentName, Date.now());
      }
      known.add(documentName);
      document.on("update", () => {
        changed.add(document);
        changedAt.set(documentName, Date.now());
      });
      watchAccepts(document);
      return document;
    },
    async onStoreDocument(payload) {
      try {
        save(payload.documentName, payload.document);
      } catch (error) {
        // Hocuspocus won't store the deck again until it changes again.
        setTimeout(
          () => void hocuspocus.storeDocumentHooks(payload.document, payload),
          retryMs,
        ).unref();
        throw error;
      }
    },
    // Hocuspocus unloads a deck once nobody has it open, even when storing
    // it failed. Saving first means only a saved deck is let go.
    async beforeUnloadDocument({ document, documentName }) {
      save(documentName, document);
    },
  });

  function save(name: string, document: Y.Doc) {
    if (!changed.has(document)) return;
    changed.delete(document);
    try {
      // A deck file cut short can't be loaded at all, so the deck would be
      // lost rather than missing its last edits.
      writeFileAtomically(fileFor(name), Y.encodeStateAsUpdate(document));
    } catch (error) {
      changed.add(document);
      throw error;
    }
  }

  // Edits wait up to maxDebounce to be stored, so stopping the server
  // without this loses them, along with suggestions agents were told went in.
  // One deck that can't be saved doesn't stop the rest.
  function saveAll() {
    for (const [name, document] of hocuspocus.documents)
      try {
        save(name, document);
      } catch (error) {
        console.error(`Couldn't save the deck "${name}":`, error);
      }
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

  // A new deck with one blank slide. Its id comes from its name, so links
  // to it read well. Null when there are already too many decks.
  function createDeck(title: string): string | null {
    if (known.size >= maxDecks) return null;
    const base =
      title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .slice(0, 48)
        .replace(/^-+|-+$/g, "") || "deck";
    let id = base;
    for (let n = 2; reachable(id); n++) id = `${base}-${n}`;
    const doc = new Y.Doc();
    doc.transact(() => {
      setDeckTitle(doc, title);
      addSlide(doc);
    });
    writeFileAtomically(fileFor(id), Y.encodeStateAsUpdate(doc));
    known.add(id);
    return id;
  }

  // For agents and export, which may only reach decks people have opened.
  // People make decks: with New deck, or by opening a new ?deck=.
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
    has(deckId) {
      return DECK_ID.test(deckId) && reachable(deckId);
    },
    people(deckId) {
      const states = hocuspocus.documents.get(deckId)?.awareness.getStates();
      const names = [...(states?.values() ?? [])]
        .filter((s) => !s.agent && typeof s.user?.name === "string")
        .map((s) => s.user.name as string);
      return [...new Set(names)].sort();
    },
    changedAt(deckId) {
      return changedAt.get(deckId) ?? statSync(fileFor(deckId)).mtimeMs;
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

  return { hocuspocus, decks, attach, saveAll, forgetAgent, createDeck };
}
