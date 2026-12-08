import { HocuspocusProvider } from "@hocuspocus/provider";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { createAgentPresence } from "../src/server/presence";
import { createSync } from "../src/server/sync";
import { elementVersion, readDeck } from "../src/shared/deck";
import {
  AGENT_IDLE_MS,
  AGENT_LISTEN_MS,
  agentDoing,
  LISTEN_REFRESH_MS,
  REVISE_MS,
} from "../src/shared/presence";
import { rejectProposal } from "../src/shared/proposals";
import { askAgent } from "../src/shared/requests";
import {
  callJson,
  CLAUDE,
  saved,
  connectAgent,
  memoryDecks,
  SAM,
  startMcpOnly,
  until,
} from "./helpers";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const CLAUDE_USER = { name: CLAUDE.name, color: CLAUDE.color };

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

describe("an agent waiting for asks and working on one", () => {
  it("shows it listening for as long as it waits, then the ask it's on", async () => {
    // Only the clock is faked, so the wait can be moved along while the
    // network still runs.
    vi.useFakeTimers({ toFake: ["Date"] });
    const decks = memoryDecks();
    const mcp = await startMcpOnly(decks);
    cleanups.push(mcp.close);
    const client = await connectAgent(mcp.url);
    cleanups.push(() => client.close());
    const doc = await decks.withDeck("demo", (d) => d);
    const listening = () =>
      decks.shown.filter((s) => s.look.activity === "listening").length;

    const before = Y.encodeStateVector(doc);
    const waiting = callJson<{ request: { id: string } }>(
      client,
      "wait_for_request",
      { seconds: 55 },
    );
    await until(() => listening() === 1);
    vi.setSystemTime(Date.now() + LISTEN_REFRESH_MS - 1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(listening()).toBe(1);
    vi.setSystemTime(Date.now() + 1);
    await until(() => listening() === 2);
    // Waiting is never a deck change.
    expect(Y.encodeStateVector(doc)).toEqual(before);
    expect(decks.shown.at(-1)).toEqual({
      deckId: "demo",
      agent: "Claude",
      look: { activity: "listening" },
    });

    const slide = readDeck(doc).slides[1];
    const box = slide.elements[0];
    const asked = askAgent(
      doc,
      "Make the chart title shorter",
      { slideId: slide.id, boxIds: [box.id] },
      "Gabe",
    );
    expect((await waiting).request.id).toBe(asked.id);
    const request = {
      id: asked.id,
      askedBy: "Gabe",
      text: "Make the chart title shorter",
    };

    await callJson(client, "claim_request", { requestId: asked.id });
    expect(decks.shown.at(-1)?.look).toEqual({
      activity: "reading",
      slideId: slide.id,
      elementIds: [box.id],
      request,
    });
    await callJson(client, "read_deck");
    expect(decks.shown.at(-1)?.look).toEqual({ activity: "reading", request });
    await callJson(client, "propose_update_box", {
      summary: "Shorter",
      boxId: box.id,
      baseVersion: elementVersion(box),
      changes: { text: "Short" },
      requestId: asked.id,
    });
    expect(decks.shown.at(-1)?.look).toEqual({
      activity: "proposing",
      slideId: slide.id,
      elementIds: [box.id],
      request,
    });

    // Another agent isn't shown on Claude's ask.
    const sam = await connectAgent(mcp.url, SAM.token);
    cleanups.push(() => sam.close());
    await callJson(sam, "read_deck");
    expect(decks.shown.at(-1)).toEqual({
      deckId: "demo",
      agent: SAM.name,
      look: { activity: "reading" },
    });

    // Once it's done, it's on no ask.
    await callJson(client, "finish_request", { requestId: asked.id });
    await callJson(client, "lint_deck");
    expect(decks.shown.at(-1)?.look).toEqual({ activity: "checking" });
  });

  it("names the open ask an agent proposes for before it's claimed", async () => {
    const decks = memoryDecks();
    const mcp = await startMcpOnly(decks);
    cleanups.push(mcp.close);
    const client = await connectAgent(mcp.url);
    cleanups.push(() => client.close());
    const doc = await decks.withDeck("demo", (d) => d);
    const asked = askAgent(doc, "Add a closing slide", {}, "Sam");

    await callJson(client, "propose_add_slide", {
      summary: "Closing slide",
      requestId: asked.id,
    });
    expect(decks.shown.at(-1)?.look).toEqual({
      activity: "proposing",
      request: { id: asked.id, askedBy: "Sam", text: "Add a closing slide" },
    });
  });

  it("doesn't show an agent on the ask of another with the same name", async () => {
    const decks = memoryDecks();
    const twin = { token: "rl_test_twin", name: CLAUDE.name, color: "#123456" };
    const { url, close } = await startMcpOnly(decks, () => [
      ...saved(CLAUDE),
      { ...saved(twin)[0], id: "twin" },
    ]);
    cleanups.push(close);
    const doc = await decks.withDeck("demo", (d) => d);
    const asked = askAgent(doc, "Add a closing slide", {}, "Sam");

    const other = await connectAgent(url, twin.token);
    cleanups.push(() => other.close());
    await callJson(other, "claim_request", { requestId: asked.id });
    const client = await connectAgent(url);
    cleanups.push(() => client.close());
    await callJson(client, "read_deck");
    expect(decks.shown.at(-1)?.look).toEqual({ activity: "reading" });
  });
});

describe("an agent waiting for people to decide", () => {
  it("shows it waiting, with how many, for as long as it waits", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const decks = memoryDecks();
    const mcp = await startMcpOnly(decks);
    cleanups.push(mcp.close);
    const client = await connectAgent(mcp.url);
    cleanups.push(() => client.close());
    const doc = await decks.withDeck("demo", (d) => d);
    const ids = [];
    for (const summary of ["One", "Two", "Three"]) {
      const { proposalId } = await callJson<{ proposalId: string }>(
        client,
        "propose_add_slide",
        { summary },
      );
      ids.push(proposalId);
    }
    const waits = () =>
      decks.shown.filter((s) => s.look.activity === "waiting");

    const before = Y.encodeStateVector(doc);
    const waiting = callJson(client, "wait_for_decision", { seconds: 55 });
    await until(() => waits().length === 1);
    expect(waits()[0].look).toEqual({ activity: "waiting", waitingOn: 3 });
    // Shown again before it would fade.
    vi.setSystemTime(Date.now() + LISTEN_REFRESH_MS);
    await until(() => waits().length === 2);
    // Waiting is never a deck change.
    expect(Y.encodeStateVector(doc)).toEqual(before);
    rejectProposal(doc, ids[0], "Gabe");
    await waiting;
  });

  it("reads as what it's waiting for", () => {
    expect(agentDoing({ activity: "waiting", waitingOn: 3 })).toBe(
      "waiting for your decision on 3 suggestions",
    );
    expect(agentDoing({ activity: "waiting", waitingOn: 1 })).toBe(
      "waiting for your decision on 1 suggestion",
    );
    expect(
      agentDoing({
        activity: "waiting",
        waitingOn: 1,
        about: [{ id: "p1", summary: "Shorter title" }],
      }),
    ).toBe("waiting for your decision on “Shorter title”");
  });
});

describe("an agent working from a note on its rejected suggestion", () => {
  async function setUp() {
    const decks = memoryDecks();
    const mcp = await startMcpOnly(decks);
    cleanups.push(mcp.close);
    const client = await connectAgent(mcp.url);
    cleanups.push(() => client.close());
    const doc = await decks.withDeck("demo", (d) => d);
    const { slides } = readDeck(doc);
    const box = slides[1].elements[0];
    const { proposalId } = await callJson<{ proposalId: string }>(
      client,
      "propose_update_box",
      {
        summary: "Shout the title",
        boxId: box.id,
        baseVersion: elementVersion(box),
        changes: { text: "LOUD" },
      },
    );
    const last = () => decks.shown.at(-1)!.look;
    const about = [{ id: proposalId, summary: "Shout the title" }];
    return { decks, client, doc, slides, box, proposalId, last, about };
  }

  it("shows it revising from when it gets the note until it sends the revision", async () => {
    const { decks, client, doc, slides, box, proposalId, last, about } =
      await setUp();
    const waiting = callJson(client, "wait_for_decision", { seconds: 55 });
    await until(() => decks.shown.some((s) => s.look.activity === "waiting"));
    expect(last()).toEqual({ activity: "waiting", waitingOn: 1, about });

    rejectProposal(doc, proposalId, "Gabe", "Too loud");
    const before = Y.encodeStateVector(doc);
    await waiting;
    // On the box the note is about.
    expect(last()).toEqual({
      activity: "revising",
      slideId: slides[1].id,
      elementIds: [box.id],
      about,
    });
    // Still revising while it reads to work the revision out.
    await callJson(client, "read_deck", { slides: [3] });
    expect(last()).toEqual({
      activity: "revising",
      slideId: slides[2].id,
      about,
    });
    // Showing it is never a deck change.
    expect(Y.encodeStateVector(doc)).toEqual(before);

    await callJson(client, "propose_update_box", {
      summary: "Calmer title",
      boxId: box.id,
      baseVersion: elementVersion(box),
      changes: { text: "Calm" },
      revises: proposalId,
    });
    expect(last().activity).toBe("proposing");
    await callJson(client, "read_deck");
    expect(last()).toEqual({ activity: "reading" });
  });

  it("stops once it waits again or goes quiet, and not for a bare rejection", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { client, doc, proposalId, last, about } = await setUp();
    rejectProposal(doc, proposalId, "Gabe", "Too loud");

    await callJson(client, "list_proposals", { needsRevision: true });
    expect(last()).toMatchObject({ activity: "revising", about });
    await callJson(client, "wait_for_request", { seconds: 0 });
    await callJson(client, "read_deck");
    expect(last()).toEqual({ activity: "reading" });

    await callJson(client, "list_proposals", { needsRevision: true });
    vi.setSystemTime(Date.now() + REVISE_MS);
    await callJson(client, "read_deck");
    expect(last()).toEqual({ activity: "reading" });

    const { proposalId: other } = await callJson<{ proposalId: string }>(
      client,
      "propose_add_slide",
      { summary: "Another slide" },
    );
    rejectProposal(doc, other, "Gabe");
    await callJson(client, "wait_for_decision", { proposalIds: [other] });
    await callJson(client, "read_deck");
    expect(last()).toEqual({ activity: "reading" });
  });

  it("reads as the note it's working from", () => {
    const one = [{ id: "p1", summary: "Shorter title" }];
    expect(agentDoing({ activity: "revising", about: one }, 4)).toBe(
      "got your note · revising “Shorter title” on slide 4",
    );
    expect(
      agentDoing({
        activity: "revising",
        about: [...one, { id: "p2", summary: "Bigger chart" }],
      }),
    ).toBe("got 2 notes · revising");
    expect(
      agentDoing({
        activity: "revising",
        about: [
          { id: "p2", summary: "A much longer summary than fits in a chip" },
        ],
      }),
    ).toBe(
      "got your note · revising “A much longer summary than fits in a ch…”",
    );
  });
});

describe("agent presence in a deck's awareness", () => {
  it("shows each agent apart and fades after it goes quiet", () => {
    vi.useFakeTimers();
    const deck = new Awareness(new Y.Doc());
    cleanups.push(() => deck.destroy());
    const { show: showAgent } = createAgentPresence();

    showAgent(deck, "t-claude", CLAUDE, { activity: "reading", slideId: "s1" });
    showAgent(deck, "t-sam", SAM, { activity: "checking" });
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
    showAgent(deck, "t-claude", CLAUDE, {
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
    showAgent(deck, "t-claude", CLAUDE, { activity: "reading" });
    expect(othersIn(deck)).toHaveLength(1);
  });

  it("shows two agents with the same name apart", () => {
    vi.useFakeTimers();
    const deck = new Awareness(new Y.Doc());
    cleanups.push(() => deck.destroy());
    const { show: showAgent } = createAgentPresence();
    const other = { name: CLAUDE.name, color: SAM.color };

    showAgent(deck, "t-claude", CLAUDE, { activity: "reading" });
    showAgent(deck, "t-other", other, { activity: "listening" });
    expect(othersIn(deck)).toEqual([
      expect.objectContaining({ user: CLAUDE_USER, activity: "reading" }),
      expect.objectContaining({ user: other, activity: "listening" }),
    ]);
  });

  it("lets a listening agent go soon after its wait ends", () => {
    vi.useFakeTimers();
    const deck = new Awareness(new Y.Doc());
    cleanups.push(() => deck.destroy());
    const { show: showAgent } = createAgentPresence();

    for (const activity of ["listening", "waiting"] as const) {
      showAgent(deck, "t-claude", CLAUDE, { activity });
      showAgent(deck, "t-sam", SAM, { activity: "reading" });
      // Refreshed while it waits, it stays.
      vi.advanceTimersByTime(AGENT_LISTEN_MS - 1000);
      showAgent(deck, "t-claude", CLAUDE, { activity });
      vi.advanceTimersByTime(AGENT_LISTEN_MS - 1000);
      expect(othersIn(deck)).toHaveLength(2);
      // Its wait ended, and it goes well before an agent that was working.
      vi.advanceTimersByTime(1000);
      expect(othersIn(deck)).toEqual([
        expect.objectContaining({ user: { name: SAM.name, color: SAM.color } }),
      ]);
      vi.advanceTimersByTime(AGENT_IDLE_MS);
    }
    expect(AGENT_LISTEN_MS).toBeLessThan(AGENT_IDLE_MS);
    expect(LISTEN_REFRESH_MS).toBeLessThan(AGENT_LISTEN_MS);
  });

  it("keeps an agent revising in view while it thinks, past awareness's own timeout", () => {
    vi.useFakeTimers();
    const deck = new Awareness(new Y.Doc());
    cleanups.push(() => deck.destroy());
    const { show: showAgent } = createAgentPresence();
    const about = [{ id: "p1", summary: "Shout the title" }];

    showAgent(deck, "t-claude", CLAUDE, { activity: "revising", about });
    const at = Date.now();
    // Well past both an idle agent's fade and the 30 s awareness drops a
    // state it hears nothing more of in.
    vi.advanceTimersByTime(REVISE_MS - 1000);
    expect(othersIn(deck)).toEqual([
      expect.objectContaining({ activity: "revising", about, at }),
    ]);
    vi.advanceTimersByTime(1000);
    expect(othersIn(deck)).toEqual([]);
  });

  it("takes an agent away at once when asked, as on a revoke", () => {
    vi.useFakeTimers();
    const deck = new Awareness(new Y.Doc());
    cleanups.push(() => deck.destroy());
    const presence = createAgentPresence();

    presence.show(deck, "t-claude", CLAUDE, { activity: "listening" });
    presence.show(deck, "t-sam", SAM, { activity: "reading" });
    presence.hide(deck, "t-claude");
    expect(othersIn(deck)).toEqual([
      expect.objectContaining({ user: { name: SAM.name, color: SAM.color } }),
    ]);
    // Its fade timer is gone too, and hiding it again does nothing.
    presence.hide(deck, "t-claude");
    vi.advanceTimersByTime(AGENT_IDLE_MS);
    expect(othersIn(deck)).toEqual([]);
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

    const mcp = await startMcpOnly(sync.decks);
    cleanups.push(mcp.close);
    const agent = await connectAgent(mcp.url);
    cleanups.push(() => agent.close());

    const before = Y.encodeStateVector(doc);
    await agent.callTool({ name: "render_slide", arguments: { slide: 2 } });

    const awareness = editor.awareness!;
    await until(() => othersIn(awareness).length > 0);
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
