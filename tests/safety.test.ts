import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  elementVersion,
  readDeck,
  slidesArray,
  tablesMap,
  updateElement,
} from "../src/shared/deck";
import {
  acceptProposal,
  listProposals,
  rejectProposal,
} from "../src/shared/proposals";
import { askAgent, listRequests } from "../src/shared/requests";
import { versionsMap } from "../src/shared/versions";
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
    { fontSize: -4 },
    { links: [{ tableId: "t", row: 0, col: 0, format: "plain", shown: "1" }] },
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
    // Tools that don't exist, in case one sneaks in.
    { name: "accept_proposal", arguments: { proposalId: "x" } },
    { name: "update_box", arguments: { boxId, changes } },
  ]);
}

describe("suggestion safety", () => {
  const decks = memoryDecks();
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

  it("offers no tool that writes anything but a proposal or a request's status", async () => {
    const { tools } = await agents[0].listTools();
    const requestTools = ["claim_request", "finish_request"];
    for (const tool of tools) {
      const readOnly = tool.annotations?.readOnlyHint === true;
      expect(
        readOnly ||
          tool.name.startsWith("propose_") ||
          requestTools.includes(tool.name),
      ).toBe(true);
    }
  });

  it(`changes the deck 0 times in ${CALLS} random agent calls`, async () => {
    const r = rng(629);
    await decks.withDeck("demo", () => null);
    const doc = decks.docs.get("demo")!;

    // Count every transaction that touched slides, tables or saved versions
    // while an agent call was running.
    let agentCalling = false;
    let deckChangesByAgents = 0;
    doc.on("afterTransaction", (tr: Y.Transaction) => {
      const deckTypes: unknown[] = [
        slidesArray(doc),
        tablesMap(doc),
        versionsMap(doc),
      ];
      const touched = [...tr.changedParentTypes.keys()].some((type) =>
        deckTypes.includes(type),
      );
      if (agentCalling && touched) deckChangesByAgents++;
    });

    // Make sure the counter would notice a change made during a call.
    agentCalling = true;
    updateElement(doc, readDeck(doc).slides[0].elements[0].id, { x: 81 });
    agentCalling = false;
    expect(deckChangesByAgents).toBe(1);
    deckChangesByAgents = 0;

    let refused = 0;
    let humanChanges = 0;
    for (let i = 0; i < CALLS; i++) {
      const before = JSON.stringify(readDeck(doc));
      agentCalling = true;
      const result = await r.pick(agents).callTool(randomCall(r, doc));
      agentCalling = false;
      if (result.isError) refused++;
      if (JSON.stringify(readDeck(doc)) !== before) deckChangesByAgents++;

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
      `suggestion safety: ${CALLS} agent calls, ${listProposals(doc).length} proposals, ${refused} refused, ${humanChanges} accepted by people, ${deckChangesByAgents} deck changes by agents`,
    );
    expect(deckChangesByAgents).toBe(0);
    // The agents really did try things, and people really did accept some.
    expect(listProposals(doc).length).toBeGreaterThan(100);
    expect(refused).toBeGreaterThan(100);
    expect(humanChanges).toBeGreaterThan(10);
  });
});
