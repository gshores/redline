import { HocuspocusProvider } from "@hocuspocus/provider";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { mcpRouter } from "../src/server/mcp";
import { createAgentPresence } from "../src/server/presence";
import { createSync } from "../src/server/sync";
import { elementVersion, readDeck } from "../src/shared/deck";
import { AGENT_IDLE_MS } from "../src/shared/presence";
import {
  callJson,
  CLAUDE,
  saved,
  connectAgent,
  memoryDecks,
  SAM,
  startMcpOnly,
} from "./helpers";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function othersIn(awareness: Awareness) {
  return [...awareness.getStates()]
    .filter(([id]) => id !== awareness.clientID)
    .map(([, state]) => state);
}

describe("where the MCP tools say an agent is looking", () => {
  it("covers the deck, a slide, and the box an edit is for", async () => {
    const decks = memoryDecks();
    const mcp = await startMcpOnly(decks);
    cleanups.push(mcp.close);
    const client = await connectAgent(mcp.url);
    cleanups.push(() => client.close());
    const { slides } = readDeck(await decks.withDeck("demo", (doc) => doc));
    const box = slides[1].elements[0];
    await callJson(client, "read_deck");
    await client.callTool({ name: "render_slide", arguments: { slide: 3 } });
    await callJson(client, "lint_deck");
    await callJson(client, "propose_update_box", {
      summary: "Shorter title",
      boxId: box.id,
      baseVersion: elementVersion(box),
      changes: { text: "Shorter" },
    });
    await callJson(client, "propose_add_box", {
      summary: "Add a note",
      slideId: slides[0].id,
      type: "text",
      text: "Note",
    });

    expect(decks.shown).toEqual([
      { deckId: "demo", agent: "Claude", look: { activity: "reading" } },
      {
        deckId: "demo",
        agent: "Claude",
        look: { activity: "reading", slideId: slides[2].id },
      },
      { deckId: "demo", agent: "Claude", look: { activity: "checking" } },
      {
        deckId: "demo",
        agent: "Claude",
        look: {
          activity: "proposing",
          slideId: slides[1].id,
          elementIds: [box.id],
        },
      },
      {
        deckId: "demo",
        agent: "Claude",
        look: { activity: "proposing", slideId: slides[0].id },
      },
    ]);
  });
});

describe("agent presence in a deck's awareness", () => {
  it("shows each agent apart and fades after it goes quiet", () => {
    vi.useFakeTimers();
    const deck = new Awareness(new Y.Doc());
    cleanups.push(() => deck.destroy());
    const showAgent = createAgentPresence();

    showAgent(deck, CLAUDE, { activity: "reading", slideId: "s1" });
    showAgent(deck, SAM, { activity: "checking" });
    expect(othersIn(deck)).toEqual([
      {
        user: { name: "Claude", color: CLAUDE.color },
        agent: true,
        activity: "reading",
        slideId: "s1",
        at: Date.now(),
      },
      {
        user: { name: "Claude (Sam)", color: SAM.color },
        agent: true,
        activity: "checking",
        at: Date.now(),
      },
    ]);

    // Claude moves on, keeping its place in the awareness and its clock.
    vi.advanceTimersByTime(AGENT_IDLE_MS - 1000);
    showAgent(deck, CLAUDE, {
      activity: "proposing",
      slideId: "s2",
      elementIds: ["b1"],
    });
    expect(othersIn(deck)).toHaveLength(2);

    // Sam has been quiet for the whole idle time, Claude hasn't.
    vi.advanceTimersByTime(1000);
    expect(othersIn(deck)).toEqual([
      expect.objectContaining({
        user: { name: "Claude", color: CLAUDE.color },
        slideId: "s2",
        elementIds: ["b1"],
      }),
    ]);

    vi.advanceTimersByTime(AGENT_IDLE_MS);
    expect(othersIn(deck)).toEqual([]);

    // And comes back when it does something again.
    showAgent(deck, CLAUDE, { activity: "reading" });
    expect(othersIn(deck)).toHaveLength(1);
  });

  it("reaches an open editor without touching the deck", async () => {
    const dir = mkdtempSync(join(tmpdir(), "redline-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const sync = createSync(dir);
    const server = createServer();
    sync.attach(server);
    server.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
    const port = (server.address() as AddressInfo).port;

    const doc = new Y.Doc();
    const editor = new HocuspocusProvider({
      url: `ws://127.0.0.1:${port}/collab`,
      name: "demo",
      document: doc,
    });
    cleanups.push(() => editor.destroy());
    await new Promise<void>((resolve) => editor.on("synced", () => resolve()));

    const app = express();
    app.use(mcpRouter(() => saved(CLAUDE), sync.decks));
    const mcpServer = app.listen(0);
    cleanups.push(() => new Promise<void>((r) => mcpServer.close(() => r())));
    await new Promise((resolve) => mcpServer.once("listening", resolve));
    const agent = await connectAgent(
      `http://127.0.0.1:${(mcpServer.address() as AddressInfo).port}/mcp`,
    );
    cleanups.push(() => agent.close());

    const before = Y.encodeStateVector(doc);
    await agent.callTool({ name: "render_slide", arguments: { slide: 2 } });

    const awareness = editor.awareness!;
    for (let i = 0; i < 200 && othersIn(awareness).length === 0; i++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    expect(othersIn(awareness)).toEqual([
      expect.objectContaining({
        user: { name: "Claude", color: CLAUDE.color },
        agent: true,
        activity: "reading",
        slideId: readDeck(doc).slides[1].id,
      }),
    ]);
    expect(Y.encodeStateVector(doc)).toEqual(before);
  });
});
