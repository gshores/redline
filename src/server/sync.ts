import { Hocuspocus } from "@hocuspocus/server";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage, Server } from "node:http";
import { join } from "node:path";
import { WebSocketServer } from "ws";
import * as Y from "yjs";
import { seedDemoDeck } from "../shared/seed";
import type { DeckSource } from "./mcp";

export const DECK_ID = /^[a-z0-9-]{1,64}$/;

// Each deck is one Yjs document, saved to its own file.
export function createSync(dataDir: string) {
  const deckDir = join(dataDir, "decks");
  mkdirSync(deckDir, { recursive: true });
  const fileFor = (name: string) => {
    if (!DECK_ID.test(name)) throw new Error(`Bad deck id: ${name}`);
    return join(deckDir, `${name}.ydoc`);
  };

  const hocuspocus = new Hocuspocus({
    quiet: true,
    debounce: 500,
    maxDebounce: 5000,
    async onLoadDocument({ document, documentName }) {
      const file = fileFor(documentName);
      if (existsSync(file)) Y.applyUpdate(document, readFileSync(file));
      else seedDemoDeck(document);
      return document;
    },
    async onStoreDocument({ document, documentName }) {
      writeFileSync(fileFor(documentName), Y.encodeStateAsUpdate(document));
    },
  });

  // For agents and export, which may only reach decks people have opened.
  // Opening a new ?deck= in the editor is how a deck gets made.
  const decks: DeckSource = {
    async withDeck(deckId, fn) {
      if (!existsSync(fileFor(deckId)) && !hocuspocus.documents.has(deckId))
        throw new Error(`There is no deck called "${deckId}".`);
      const connection = await hocuspocus.openDirectConnection(deckId);
      try {
        let result!: ReturnType<typeof fn>;
        await connection.transact((doc) => {
          result = fn(doc);
        });
        return result;
      } finally {
        await connection.disconnect();
      }
    },
  };

  const wss = new WebSocketServer({ noServer: true });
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
    const ping = setInterval(() => ws.ping(), 20_000);
    ws.on("close", () => clearInterval(ping));
  });

  // Editors connect over WebSocket at /collab on the app's own HTTP server.
  const attach = (
    httpServer: Server,
    allowed: (req: IncomingMessage) => boolean = () => true,
  ) =>
    httpServer.on("upgrade", (req, socket, head) => {
      if (!req.url?.startsWith("/collab")) return;
      if (!allowed(req)) {
        socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) =>
        wss.emit("connection", ws, req),
      );
    });

  return { hocuspocus, decks, attach };
}
