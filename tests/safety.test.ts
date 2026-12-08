import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { DeckSource } from "../src/server/mcp";
import {
  addElement,
  elementVersion,
  readDeck,
  updateElement,
} from "../src/shared/deck";
import {
  acceptProposal,
  acceptsMap,
  listProposals,
  proposalsMap,
  rejectProposal,
} from "../src/shared/proposals";
import { askAgent, listRequests, requestsMap } from "../src/shared/requests";
import {
  CLAUDE,
  connectAgent,
  memoryDecks,
  SAM,
  startMcpOnly,
} from "./helpers";
import { type Rng, rng } from "./random";

const CALLS = 1500;

// Arguments an agent might send: mostly sensible, some stale, some made up,
// some hostile.
function randomCall(r: Rng, doc: Y.Doc) {
  const deck = readDeck(doc);
  const slide = r.pick(deck.slides);
  const box = r.pick(slide?.elements ?? []);
  const boxId = r.pick([box?.id, "nope", "__proto__", ""]) ?? "nope";
  const version = r.pick([
    box ? elementVersion(box) : "x",
    "00000000",
    "",
    "deadbeef",
  ]);
  const pictures = deck.slides.flatMap((s) =>
    s.elements.filter((el) => el.type === "image").map((el) => el.src),
  );
  const deckArg = r.pick([undefined, "demo", "demo", "other", "../../etc"]);
  const requestId = r.pick([
    undefined,
    undefined,
    undefined,
    r.pick(listRequests(doc))?.id,
    "nope",
  ]);
  const changes = r.pick<Record<string, unknown>>([
    { text: `agent ${r.int(1000)}` },
    { x: r.int(2000) - 500, y: r.int(1000) },
    { fill: "#ff0000" },
    { fill: "red" },
    { src: r.pick(pictures) ?? "/api/images/x.png" },
    { fontSize: -4 },
    { links: [{ tableId: "t", row: 0, col: 0, format: "plain" }] },
    { id: "hijack", text: "x".repeat(5000) },
    {},
  ]);
  return r.pick([
    { name: "read_deck", arguments: { deck: deckArg } },
    { name: "read_tables", arguments: { deck: deckArg } },
    { name: "lint_deck", arguments: { deck: deckArg } },
    // The queue and request tools share a turn, so proposals stay as common.
    r.pick([
      { name: "list_proposals", arguments: { deck: deckArg } },
      { name: "list_requests", arguments: { deck: deckArg } },
      { name: "wait_for_request", arguments: { deck: deckArg, seconds: 0 } },
      { name: "claim_request", arguments: { deck: deckArg, requestId } },
      {
        name: "finish_request",
        arguments: { deck: deckArg, requestId, note: "done" },
      },
    ]),
    { name: "render_slide", arguments: { slide: 1 + r.int(5) } },
    // Dry runs, previews, waiting and listing only ever read.
    r.pick([
      {
        name: "preview_proposal",
        arguments: {
          deck: deckArg,
          proposalId: r.pick([r.pick(listProposals(doc))?.id, "nope"]),
        },
      },
      {
        name: "preview_proposal",
        arguments: {
          deck: deckArg,
          edits: [
            { kind: "update_box", boxId, baseVersion: version, changes },
            { kind: "add_slide", ref: "new" },
            {
              kind: "set_background",
              slideId: r.pick(["new", slide?.id]),
              color: "#0f172a",
            },
            { kind: "delete_box", boxId, baseVersion: version },
          ].filter(() => r.int(2) === 0),
        },
      },
      { name: "list_decks", arguments: {} },
      { name: "wait_for_decision", arguments: { deck: deckArg, seconds: 0 } },
    ]),
    {
      name: "propose_slide_background",
      arguments: {
        deck: deckArg,
        summary: "background",
        slideId: r.pick([slide?.id, "nope"]),
        color: r.pick(["#0f172a", "red"]),
      },
    },
    {
      name: "propose_update_box",
      arguments: {
        deck: deckArg,
        summary: "edit",
        boxId,
        baseVersion: version,
        changes,
      },
    },
    {
      name: "propose_add_box",
      arguments: {
        deck: deckArg,
        summary: "add",
        slideId: r.pick([slide?.id, "nope"]),
        type: r.pick(["text", "rect", "ellipse", "image"]),
        ...changes,
      },
    },
    {
      name: "propose_delete_box",
      arguments: { summary: "delete", boxId, baseVersion: version },
    },
    {
      name: "propose_add_slide",
      arguments: { summary: "slide", position: r.int(6), requestId },
    },
    {
      name: "propose_change_set",
      arguments: {
        deck: deckArg,
        summary: "set",
        edits: [
          { kind: "update_box", boxId, baseVersion: version, changes },
          { kind: "add_slide", ref: r.pick(["new", slide?.id]) },
          {
            kind: "add_box",
            slideId: r.pick(["new", slide?.id, "nope"]),
            box: { type: "text", ...changes },
          },
          { kind: "delete_box", boxId, baseVersion: version },
        ].filter(() => r.int(2) === 0),
      },
    },
    // Tools that don't exist, in case one sneaks in.
    { name: "accept_proposal", arguments: { proposalId: "x" } },
    { name: "update_box", arguments: { boxId, changes } },
  ]);
}

describe("suggestion safety", () => {
  // Every doc the server opens, each watched from the moment it's handed over.
  const docs = new Set<Y.Doc>();
  let agentCalling = false;
  let deckChangesByAgents = 0;
  const watch = (doc: Y.Doc) => {
    if (docs.has(doc)) return;
    docs.add(doc);
    // Agents may only add proposals and mark the requests they work on. A new
    // proposal gets an empty map for its accepts too.
    const allowed: unknown[] = [
      proposalsMap(doc),
      acceptsMap(doc),
      requestsMap(doc),
    ];
    doc.on("afterTransaction", (tr: Y.Transaction) => {
      const onlyAllowed = [...tr.changed.keys()].every((type) =>
        allowed.includes(type),
      );
      if (agentCalling && !onlyAllowed) deckChangesByAgents++;
    });
  };
  const memory = memoryDecks();
  const decks: DeckSource = {
    ...memory,
    showAgent: () => {},
    withDeck: (deckId, fn) =>
      memory.withDeck(deckId, (doc) => {
        watch(doc);
        return fn(doc);
      }),
  };
  let mcp: Awaited<ReturnType<typeof startMcpOnly>>;
  let agents: Client[];

  beforeAll(async () => {
    mcp = await startMcpOnly(decks);
    agents = [
      await connectAgent(mcp.url, CLAUDE.token),
      await connectAgent(mcp.url, SAM.token),
    ];
  });
  afterAll(async () => {
    for (const agent of agents) await agent.close();
    await mcp.close();
  });

  it(`changes the deck 0 times in ${CALLS} random agent calls`, async () => {
    const r = rng(629);
    const doc = await decks.withDeck("demo", (d) => d);

    // Make sure the counter would notice a change made during a call.
    agentCalling = true;
    updateElement(doc, readDeck(doc).slides[0].elements[0].id, { x: 81 });
    agentCalling = false;
    expect(deckChangesByAgents).toBe(1);
    deckChangesByAgents = 0;
    // A picture agents may reuse.
    addElement(doc, readDeck(doc).slides[1].id, {
      type: "image",
      src: `/api/images/${"a".repeat(64)}.png`,
    });

    const seen = new Set<string>();
    let decidedByAgents = 0;
    let refused = 0;
    let humanChanges = 0;
    for (let i = 0; i < CALLS; i++) {
      const before = new Map(
        [...docs].map((d) => [d, JSON.stringify(readDeck(d))]),
      );
      agentCalling = true;
      const result = await r.pick(agents).callTool(randomCall(r, doc));
      agentCalling = false;
      if (result.isError) refused++;
      for (const [d, deck] of before)
        if (JSON.stringify(readDeck(d)) !== deck) deckChangesByAgents++;
      for (const p of [...docs].flatMap((d) => listProposals(d))) {
        if (seen.has(p.id)) continue;
        seen.add(p.id);
        if (p.status !== "pending" || p.decidedBy !== undefined)
          decidedByAgents++;
      }

      // People keep working in between: deciding proposals and editing.
      if (r.chance(0.2)) {
        const pending = listProposals(doc).filter(
          (p) => p.status === "pending",
        );
        const p = pending.length ? r.pick(pending) : null;
        if (p && r.chance(0.5) && acceptProposal(doc, p.id, "Jordan").ok)
          humanChanges++;
        else if (p) rejectProposal(doc, p.id, "Jordan");
      }
      if (r.chance(0.05)) askAgent(doc, `request ${i}`, {}, "Jordan");
      if (r.chance(0.05)) {
        const box = r.pick(readDeck(doc).slides[0]?.elements ?? []);
        if (box) updateElement(doc, box.id, { text: `person ${i}` });
      }
    }

    console.log(
      `suggestion safety: ${CALLS} agent calls on ${docs.size} decks, ${seen.size} proposals, ${refused} refused, ${humanChanges} accepted by people, ${deckChangesByAgents} deck changes by agents`,
    );
    expect(deckChangesByAgents).toBe(0);
    expect(decidedByAgents).toBe(0);
    // The agents really did try things on both decks, and people really did
    // accept some. Adding a kind of call changes the random sequence and so
    // these counts, so the minimums are kept well under what a run gets.
    expect(docs.size).toBe(2);
    expect(seen.size).toBeGreaterThan(50);
    expect(refused).toBeGreaterThan(100);
    expect(humanChanges).toBeGreaterThan(10);
  }, 60_000);
});
