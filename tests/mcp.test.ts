import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js";
import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readDeck, setNotes } from "../src/shared/deck";
import {
  acceptProposal,
  listProposals,
  rejectProposal,
} from "../src/shared/proposals";
import { askAgent, listRequests } from "../src/shared/requests";
import { mcpRouter } from "../src/server/mcp";
import {
  callJson,
  CLAUDE,
  connectAgent,
  memoryDecks,
  SAM,
  saved,
  startMcpOnly,
} from "./helpers";

interface Box {
  id: string;
  text: string;
  version: string;
}
interface ReadDeck {
  slideCount: number;
  slides: { number: number; id: string; notes: string; boxes: Box[] }[];
}

// Each test uses its own deck id, so tests can run alone or in any order.
describe("MCP server on its own", () => {
  const decks = memoryDecks();
  const openDeck = (deckId: string) => decks.withDeck(deckId, (doc) => doc);
  let mcp: Awaited<ReturnType<typeof startMcpOnly>>;

  beforeAll(async () => {
    mcp = await startMcpOnly(decks);
  });
  afterAll(() => mcp.close());

  it("refuses a missing, wrong or badly written token", async () => {
    const post = (authorization?: string) =>
      fetch(mcp.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          ...(authorization ? { Authorization: authorization } : {}),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: LATEST_PROTOCOL_VERSION,
            capabilities: {},
            clientInfo: { name: "test", version: "1.0.0" },
          },
        }),
      });

    for (const authorization of [
      undefined,
      "Bearer rl_wrong",
      `Basic ${CLAUDE.token}`,
      `Bearer ${CLAUDE.token}x`,
    ]) {
      const res = await post(authorization);
      expect(res.status, authorization).toBe(401);
      expect(await res.json()).toMatchObject({ error: { code: -32001 } });
    }

    const ok = await post(`Bearer ${CLAUDE.token}`);
    expect(ok.status).toBe(200);
    // The scheme's case doesn't matter in HTTP.
    expect((await post(`bearer ${CLAUDE.token}`)).status).toBe(200);
    expect(await ok.text()).toContain('"redline"');
    expect((await fetch(mcp.url)).status).toBe(405);
  });

  it("exposes exactly these tools", async () => {
    const client = await connectAgent(mcp.url);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "claim_request",
      "finish_request",
      "lint_deck",
      "list_animations",
      "list_decks",
      "list_proposals",
      "list_requests",
      "list_transitions",
      "measure_text",
      "preview_proposal",
      "propose_add_box",
      "propose_add_slide",
      "propose_change_set",
      "propose_delete_box",
      "propose_slide_animations",
      "propose_slide_background",
      "propose_slide_transition",
      "propose_update_box",
      "read_deck",
      "read_tables",
      "render_motion_frames",
      "render_slide",
      "wait_for_decision",
      "wait_for_request",
    ]);
    await client.close();
  });

  it("reads the deck, tables, a render and lint results", async () => {
    // The only test on the default deck, "demo".
    const client = await connectAgent(mcp.url);
    const deck = await callJson<ReadDeck>(client, "read_deck");
    expect(deck.slides).toHaveLength(3);
    expect(deck.slides[0].boxes[0].version).toMatch(/^[0-9a-f]{8}$/);

    const tables = await callJson<{ name: string }[]>(client, "read_tables");
    expect(tables[0].name).toBe("Financials");

    const render = await client.callTool({
      name: "render_slide",
      arguments: { slide: 2 },
    });
    const svg = (render.content as { text: string }[])[0].text;
    expect(svg).toContain("<svg");
    expect(svg).toContain("$4.6M revenue");

    expect(await callJson(client, "lint_deck")).toEqual([]);
    await client.close();
  });

  it("reads one slide on its own", async () => {
    const client = await connectAgent(mcp.url);
    const deck = "one-slide";
    const all = await callJson<ReadDeck>(client, "read_deck", { deck });
    const one = await callJson<ReadDeck>(client, "read_deck", {
      deck,
      slide: 2,
    });
    expect(one).toEqual({ slideCount: 3, slides: [all.slides[1]] });

    const missing = await client.callTool({
      name: "read_deck",
      arguments: { deck, slide: 9 },
    });
    expect(missing.isError).toBe(true);
    expect(JSON.stringify(missing.content)).toContain("no slide 9");
    await client.close();
  });

  it("queues proposals in the agent's name without touching the deck", async () => {
    const client = await connectAgent(mcp.url);
    const deck = "queue";
    const doc = await openDeck(deck);
    const before = JSON.stringify(readDeck(doc));

    const { slides } = await callJson<ReadDeck>(client, "read_deck", { deck });
    const title = slides[0].boxes[0];
    const result = await callJson<{ proposalId: string; status: string }>(
      client,
      "propose_update_box",
      {
        deck,
        summary: "Shorter title",
        boxId: title.id,
        baseVersion: title.version,
        changes: { text: "FY2026 Review" },
      },
    );
    expect(result.status).toBe("pending");
    await callJson(client, "propose_add_box", {
      deck,
      summary: "Add a note",
      slideId: slides[1].id,
      type: "text",
      text: "Source: finance",
    });
    await callJson(client, "propose_delete_box", {
      deck,
      summary: "Drop the subtitle",
      boxId: slides[0].boxes[1].id,
      baseVersion: slides[0].boxes[1].version,
    });
    await callJson(client, "propose_add_slide", {
      deck,
      summary: "Add an appendix",
    });

    expect(JSON.stringify(readDeck(doc))).toBe(before);
    const queued = listProposals(doc);
    expect(queued).toHaveLength(4);
    expect(queued.every((p) => p.agent.name === CLAUDE.name)).toBe(true);
    expect(queued.every((p) => p.status === "pending")).toBe(true);

    const listed = await callJson<{ id: string }[]>(client, "list_proposals", {
      deck,
    });
    expect(listed.map((p) => p.id)).toContain(result.proposalId);
    await client.close();
  });

  it("refuses an edit based on an old version of the box", async () => {
    const client = await connectAgent(mcp.url);
    const deck = "stale";
    const { slides } = await callJson<ReadDeck>(client, "read_deck", { deck });
    await expect(
      callJson(client, "propose_update_box", {
        deck,
        summary: "Edit",
        boxId: slides[0].boxes[0].id,
        baseVersion: "00000000",
        changes: { text: "x" },
      }),
    ).rejects.toThrow(/changed the box/);
    expect(listProposals(await openDeck(deck))).toEqual([]);
    await client.close();
  });

  it("lets agents suggest fonts, alignment, borders and corners, and nothing else", async () => {
    const client = await connectAgent(mcp.url);
    const deck = "styles";
    const { slides } = await callJson<ReadDeck>(client, "read_deck", { deck });
    const box = slides[1].boxes[0];
    const changes = {
      font: "Georgia",
      bold: true,
      italic: true,
      align: "right",
      valign: "bottom",
      stroke: "#111827",
      strokeWidth: 3,
      radius: 12,
    };
    await callJson(client, "propose_update_box", {
      deck,
      summary: "Restyle",
      boxId: box.id,
      baseVersion: box.version,
      changes,
    });
    const [proposal] = listProposals(await openDeck(deck));
    expect(proposal.op).toMatchObject({ kind: "updateElement", changes });
    await expect(
      callJson(client, "propose_update_box", {
        deck,
        summary: "Bad",
        boxId: box.id,
        baseVersion: box.version,
        changes: { align: "justify" },
      }),
    ).rejects.toThrow(/align/);
    await client.close();
  });

  it("drops ids, types and links from what agents send", async () => {
    const client = await connectAgent(mcp.url);
    const deck = "strip";
    const doc = await openDeck(deck);
    const { slides } = await callJson<ReadDeck>(client, "read_deck", { deck });
    const box = slides[1].boxes[0];
    const notAllowed = {
      // An id already in the deck, so an accepted add would duplicate it.
      id: box.id,
      links: [{ tableId: "t", row: 0, col: 0, format: "plain" }],
    };
    await callJson(client, "propose_update_box", {
      deck,
      summary: "Swap it",
      boxId: box.id,
      baseVersion: box.version,
      changes: { text: "x", type: "image", ...notAllowed },
    });
    await callJson(client, "propose_add_box", {
      deck,
      summary: "Add one",
      slideId: slides[1].id,
      type: "text",
      text: "y",
      ...notAllowed,
    });

    const [update, add] = listProposals(doc);
    expect(update.op).toEqual({
      kind: "updateElement",
      elementId: box.id,
      baseVersion: box.version,
      changes: { text: "x" },
    });
    expect(add.op).toEqual({
      kind: "addElement",
      slideId: slides[1].id,
      element: { type: "text", text: "y" },
    });

    expect(acceptProposal(doc, add.id, "Jordan").ok).toBe(true);
    const ids = readDeck(doc).slides.flatMap((s) => [
      s.id,
      ...s.elements.map((el) => el.id),
    ]);
    expect(new Set(ids).size).toBe(ids.length);
    await client.close();
  });

  it("lets agents suggest lists, spacing, rotation, lines and shapes, and see notes", async () => {
    const client = await connectAgent(mcp.url);
    const deck = "lists";
    const doc = await openDeck(deck);
    setNotes(doc, readDeck(doc).slides[0].id, "Lead with growth");
    const { slides } = await callJson<ReadDeck>(client, "read_deck", { deck });
    expect(slides[0].notes).toBe("Lead with growth");
    expect(slides[1].notes).toBe("");

    const box = slides[1].boxes[0];
    const changes = {
      list: "bullet",
      text: "One\n\tTwo",
      lineSpacing: 1.5,
      underline: true,
      strike: false,
      rotation: 45,
      flipH: true,
      flipV: false,
      opacity: 0.5,
    };
    await callJson(client, "propose_update_box", {
      deck,
      summary: "Make it a list",
      boxId: box.id,
      baseVersion: box.version,
      changes,
    });
    await callJson(client, "propose_add_box", {
      deck,
      summary: "Point at it",
      slideId: slides[1].id,
      type: "arrow",
      w: 200,
      h: 0,
      stroke: "#dc2626",
    });
    const [update, add] = listProposals(doc);
    expect(update.op).toMatchObject({ kind: "updateElement", changes });
    expect(add.op).toMatchObject({
      kind: "addElement",
      element: { type: "arrow", h: 0 },
    });
    // The deck itself is untouched until a person accepts.
    expect(readDeck(doc).slides[1].elements).toHaveLength(
      slides[1].boxes.length,
    );
    await expect(
      callJson(client, "propose_update_box", {
        deck,
        summary: "Bad",
        boxId: box.id,
        baseVersion: box.version,
        changes: { rotation: 400 },
      }),
    ).rejects.toThrow(/rotation/);
    await client.close();
  });

  it("keeps decks apart", async () => {
    const client = await connectAgent(mcp.url);
    await callJson(client, "propose_add_slide", {
      deck: "apart-a",
      summary: "New slide",
    });
    expect(listProposals(await openDeck("apart-a"))).toHaveLength(1);
    expect(listProposals(await openDeck("apart-b"))).toHaveLength(0);
    await client.close();
  });

  it("shows rejection notes so an agent can send a revised version", async () => {
    const client = await connectAgent(mcp.url);
    const sam = await connectAgent(mcp.url, SAM.token);
    const { slides } = await callJson<ReadDeck>(client, "read_deck", {
      deck: "revise",
    });
    const title = slides[0].boxes[0];
    const propose = (agent: typeof client, text: string, revises?: string) =>
      callJson<{ proposalId: string; version?: number }>(
        agent,
        "propose_update_box",
        {
          deck: "revise",
          summary: text,
          boxId: title.id,
          baseVersion: title.version,
          changes: { text },
          ...(revises ? { revises } : {}),
        },
      );
    const v1 = await propose(client, "A very long title for the review");
    const unrelated = await propose(client, "Rejected without a word");
    const doc = await openDeck("revise");
    rejectProposal(doc, v1.proposalId, "Jordan", "too wordy");
    rejectProposal(doc, unrelated.proposalId, "Jordan");

    type Listed = {
      id: string;
      note: string | null;
      version: number;
      revises: string | null;
      revisedBy: string | null;
      op?: { changes: { text: string } };
    };
    const todo = await callJson<Listed[]>(client, "list_proposals", {
      deck: "revise",
      needsRevision: true,
    });
    expect(todo).toHaveLength(1);
    expect(todo[0]).toMatchObject({
      id: v1.proposalId,
      note: "too wordy",
      version: 1,
      op: { changes: { text: "A very long title for the review" } },
    });
    // Another agent has nothing to revise, and can't take this one over.
    expect(
      await callJson(sam, "list_proposals", {
        deck: "revise",
        needsRevision: true,
      }),
    ).toEqual([]);
    await expect(propose(sam, "Mine", v1.proposalId)).rejects.toThrow(
      /Only Claude can revise/,
    );

    const v2 = await propose(client, "FY26 review", v1.proposalId);
    expect(v2.version).toBe(2);
    expect(
      await callJson(client, "list_proposals", {
        deck: "revise",
        needsRevision: true,
      }),
    ).toEqual([]);
    const all = await callJson<Listed[]>(client, "list_proposals", {
      deck: "revise",
    });
    expect(all.find((p) => p.id === v1.proposalId)).toMatchObject({
      revisedBy: v2.proposalId,
      note: "too wordy",
    });
    expect(all.find((p) => p.id === v2.proposalId)).toMatchObject({
      revises: v1.proposalId,
      version: 2,
      note: null,
    });
    // Revising the pending v2 replaces it rather than queueing a rival.
    const v3 = await propose(client, "FY26", v2.proposalId);
    expect(v3.version).toBe(3);
    const statuses = listProposals(doc).map((p) => p.status);
    expect(statuses).toEqual(["rejected", "rejected", "superseded", "pending"]);
    await client.close();
    await sam.close();
  });
});

interface Request {
  id: string;
  text: string;
  askedBy: string;
  forAgent: string | null;
  status: string;
  claimedBy: string | null;
  note: string | null;
  scope:
    "whole deck" | { slide: number | null; slideId: string; boxIds: string[] };
  proposals: { id: string; summary: string; status: string }[];
}

describe("requests from the editor over MCP", () => {
  const decks = memoryDecks();
  let mcp: Awaited<ReturnType<typeof startMcpOnly>>;

  beforeAll(async () => {
    mcp = await startMcpOnly(decks);
  });
  afterAll(() => mcp.close());

  it("lets an agent pick up a request, answer it with proposals and finish it", async () => {
    const client = await connectAgent(mcp.url);
    const { slides } = await callJson<ReadDeck>(client, "read_deck", {
      deck: "ask",
    });
    const doc = decks.docs.get("ask")!;
    const before = JSON.stringify(readDeck(doc));
    const title = slides[2].boxes[0];
    askAgent(
      doc,
      "Make slide 3 punchier",
      { slideId: slides[2].id, boxIds: [title.id] },
      "Jordan",
    );

    const { request } = await callJson<{ request: Request }>(
      client,
      "wait_for_request",
      { deck: "ask", seconds: 0 },
    );
    expect(request).toMatchObject({
      text: "Make slide 3 punchier",
      askedBy: "Jordan",
      status: "open",
      scope: { slide: 3, slideId: slides[2].id, boxIds: [title.id] },
      proposals: [],
    });

    const claimed = await callJson<Request>(client, "claim_request", {
      deck: "ask",
      requestId: request.id,
    });
    expect(claimed).toMatchObject({ status: "claimed", claimedBy: "Claude" });

    await callJson(client, "propose_update_box", {
      deck: "ask",
      summary: "Punchier title",
      boxId: title.id,
      baseVersion: title.version,
      changes: { text: "We beat the plan", bold: true },
      requestId: request.id,
    });
    await callJson(client, "propose_add_box", {
      deck: "ask",
      summary: "Add a kicker",
      slideId: slides[2].id,
      type: "text",
      text: "And we're not done",
      requestId: request.id,
    });

    const finished = await callJson<Request>(client, "finish_request", {
      deck: "ask",
      requestId: request.id,
      note: "Bolder title and a kicker.",
    });
    expect(finished).toMatchObject({
      status: "done",
      note: "Bolder title and a kicker.",
    });
    expect(finished.proposals.map((p) => p.summary)).toEqual([
      "Punchier title",
      "Add a kicker",
    ]);
    expect(listProposals(doc).every((p) => p.requestId === request.id)).toBe(
      true,
    );
    // Only proposals; the deck waits for a person.
    expect(JSON.stringify(readDeck(doc))).toBe(before);

    // Done requests drop out of the list unless asked for.
    expect(await callJson(client, "list_requests", { deck: "ask" })).toEqual(
      [],
    );
    const all = await callJson<Request[]>(client, "list_requests", {
      deck: "ask",
      includeDone: true,
    });
    expect(all.map((r) => r.status)).toEqual(["done"]);
    await expect(
      callJson(client, "propose_add_slide", {
        deck: "ask",
        summary: "Late",
        requestId: request.id,
      }),
    ).rejects.toThrow(/already done/);
    await client.close();
  });

  it("waits for a request someone asks while it waits", async () => {
    const client = await connectAgent(mcp.url);
    await callJson(client, "read_deck", { deck: "wait" });
    const doc = decks.docs.get("wait")!;

    const none = await callJson<{ request: null }>(client, "wait_for_request", {
      deck: "wait",
      seconds: 0,
    });
    expect(none.request).toBeNull();

    const started = Date.now();
    const waiting = callJson<{ request: Request }>(client, "wait_for_request", {
      deck: "wait",
      seconds: 10,
    });
    setTimeout(() => askAgent(doc, "Add a closing slide", {}, "Riley"), 300);
    const { request } = await waiting;
    expect(request).toMatchObject({
      text: "Add a closing slide",
      scope: "whole deck",
    });
    expect(Date.now() - started).toBeLessThan(5000);
    await client.close();
  });

  it("stops a wait the moment its token is revoked", async () => {
    let tokens = saved(CLAUDE);
    const app = express();
    app.use(mcpRouter(() => tokens, decks));
    const server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    const client = await connectAgent(url);
    await callJson(client, "propose_add_slide", {
      deck: "revoked",
      summary: "One more",
    });
    const doc = decks.docs.get("revoked")!;

    for (const [tool, args] of [
      ["wait_for_request", { deck: "revoked", seconds: 10 }],
      ["wait_for_decision", { deck: "revoked", seconds: 10 }],
    ] as const) {
      tokens = saved(CLAUDE);
      const started = Date.now();
      const waiting = client.callTool({ name: tool, arguments: args });
      setTimeout(() => {
        tokens = [];
        askAgent(doc, "Anything", {}, "Riley");
      }, 300);
      const result = await waiting;
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain("revoked");
      expect(Date.now() - started).toBeLessThan(5000);
    }
    await client.close();
    await new Promise((r) => server.close(r));
  });

  it("keeps a second agent off a request another agent claimed", async () => {
    const claude = await connectAgent(mcp.url);
    const sam = await connectAgent(mcp.url, SAM.token);
    await callJson(claude, "read_deck", { deck: "claims" });
    const doc = decks.docs.get("claims")!;
    const { id } = askAgent(doc, "Fix the numbers", {}, "Jordan");

    // Proposing for an open request claims it.
    await callJson(claude, "propose_add_slide", {
      deck: "claims",
      summary: "Numbers slide",
      requestId: id,
    });
    expect(listRequests(doc)[0]).toMatchObject({
      status: "claimed",
      claimedBy: { name: "Claude" },
    });

    for (const [tool, args] of [
      ["claim_request", {}],
      ["finish_request", {}],
      ["propose_add_slide", { summary: "Mine" }],
    ] as const)
      await expect(
        callJson(sam, tool, { deck: "claims", requestId: id, ...args }),
      ).rejects.toThrow(/Claude is already working on it/);
    await expect(
      callJson(claude, "claim_request", { deck: "claims", requestId: "nope" }),
    ).rejects.toThrow(/No such request/);
    expect(listProposals(doc)).toHaveLength(1);
    await claude.close();
    await sam.close();
  });

  it("only hands an agent requests for it or for anyone", async () => {
    const claude = await connectAgent(mcp.url);
    const sam = await connectAgent(mcp.url, SAM.token);
    await callJson(claude, "read_deck", { deck: "addressed" });
    const doc = decks.docs.get("addressed")!;
    const forSam = askAgent(doc, "Sam's slide", {}, "Sam", SAM.name);
    // Requests go oldest first, so make Sam's the older one.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const forAnyone = askAgent(doc, "Anyone", {}, "Jordan");

    // Claude never sees Sam's request, though it's older.
    const listed = await callJson<Request[]>(claude, "list_requests", {
      deck: "addressed",
    });
    expect(listed.map((r) => r.text)).toEqual(["Anyone"]);
    const waited = await callJson<{ request: Request }>(
      claude,
      "wait_for_request",
      { deck: "addressed", seconds: 0 },
    );
    expect(waited.request).toMatchObject({ id: forAnyone.id, forAgent: null });

    // And can't take it by its id.
    for (const [tool, args] of [
      ["claim_request", {}],
      ["finish_request", {}],
      ["propose_add_slide", { summary: "Mine now" }],
    ] as const)
      await expect(
        callJson(claude, tool, {
          deck: "addressed",
          requestId: forSam.id,
          ...args,
        }),
      ).rejects.toThrow("That request is for Claude (Sam), not Claude.");
    expect(listProposals(doc)).toEqual([]);

    // Sam's Claude gets it first, and can still take the one for anyone.
    const samWaited = await callJson<{ request: Request }>(
      sam,
      "wait_for_request",
      { deck: "addressed", seconds: 0 },
    );
    expect(samWaited.request).toMatchObject({
      id: forSam.id,
      forAgent: "Claude (Sam)",
    });
    expect(
      (
        await callJson<Request[]>(sam, "list_requests", { deck: "addressed" })
      ).map((r) => r.text),
    ).toEqual(["Sam's slide", "Anyone"]);
    await callJson(sam, "claim_request", {
      deck: "addressed",
      requestId: forSam.id,
    });

    // Once nothing open is for Claude, it waits for nothing.
    await callJson(claude, "claim_request", {
      deck: "addressed",
      requestId: forAnyone.id,
    });
    const none = await callJson<{ request: null }>(claude, "wait_for_request", {
      deck: "addressed",
      seconds: 0,
    });
    expect(none.request).toBeNull();
    await claude.close();
    await sam.close();
  });
});
