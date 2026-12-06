import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { readDeck, setNotes } from "../src/shared/deck";
import { listProposals } from "../src/shared/proposals";
import { askAgent, listRequests } from "../src/shared/requests";
import {
  callJson,
  CLAUDE,
  connectAgent,
  memoryDecks,
  SAM,
  startMcpOnly,
} from "./helpers";

interface Box {
  id: string;
  text: string;
  version: string;
}
interface ReadDeck {
  slideCount: number;
  slides: { number: number; id: string; boxes: Box[] }[];
}

describe("MCP server on its own", () => {
  const decks = memoryDecks();
  let mcp: Awaited<ReturnType<typeof startMcpOnly>>;

  beforeAll(async () => {
    mcp = await startMcpOnly(decks);
  });
  afterAll(() => mcp.close());

  it("refuses a missing or unknown token", async () => {
    await expect(connectAgent(mcp.url, "")).rejects.toThrow();
    await expect(connectAgent(mcp.url, "rl_wrong")).rejects.toThrow();
  });

  it("lists the agent tools and none of them edit the deck", async () => {
    const client = await connectAgent(mcp.url);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "claim_request",
      "finish_request",
      "lint_deck",
      "list_proposals",
      "list_requests",
      "propose_add_box",
      "propose_add_slide",
      "propose_delete_box",
      "propose_update_box",
      "read_deck",
      "read_tables",
      "render_slide",
      "wait_for_request",
    ]);
    await client.close();
  });

  it("reads the deck, tables, a render and lint results", async () => {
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
    const all = await callJson<ReadDeck>(client, "read_deck");
    const one = await callJson<ReadDeck>(client, "read_deck", { slide: 2 });
    expect(one).toEqual({ slideCount: 3, slides: [all.slides[1]] });

    const missing = await client.callTool({
      name: "read_deck",
      arguments: { slide: 9 },
    });
    expect(missing.isError).toBe(true);
    expect(JSON.stringify(missing.content)).toContain("no slide 9");
    await client.close();
  });

  it("queues proposals in the agent's name without touching the deck", async () => {
    const client = await connectAgent(mcp.url);
    const doc = decks.docs.get("demo") as Y.Doc;
    const before = JSON.stringify(readDeck(doc));

    const { slides } = await callJson<ReadDeck>(client, "read_deck");
    const title = slides[0].boxes[0];
    const result = await callJson<{ proposalId: string; status: string }>(
      client,
      "propose_update_box",
      {
        summary: "Shorter title",
        boxId: title.id,
        baseVersion: title.version,
        changes: { text: "FY2026 Review" },
      },
    );
    expect(result.status).toBe("pending");
    await callJson(client, "propose_add_box", {
      summary: "Add a note",
      slideId: slides[1].id,
      type: "text",
      text: "Source: finance",
    });
    await callJson(client, "propose_delete_box", {
      summary: "Drop the subtitle",
      boxId: slides[0].boxes[1].id,
      baseVersion: slides[0].boxes[1].version,
    });
    await callJson(client, "propose_add_slide", { summary: "Add an appendix" });

    expect(JSON.stringify(readDeck(doc))).toBe(before);
    const queued = listProposals(doc);
    expect(queued).toHaveLength(4);
    expect(queued.every((p) => p.agent.name === CLAUDE.name)).toBe(true);
    expect(queued.every((p) => p.status === "pending")).toBe(true);

    const listed = await callJson<{ id: string }[]>(client, "list_proposals");
    expect(listed.map((p) => p.id)).toContain(result.proposalId);
    await client.close();
  });

  it("refuses an edit based on an old version of the box", async () => {
    const client = await connectAgent(mcp.url);
    const { slides } = await callJson<ReadDeck>(client, "read_deck");
    await expect(
      callJson(client, "propose_update_box", {
        summary: "Edit",
        boxId: slides[0].boxes[0].id,
        baseVersion: "00000000",
        changes: { text: "x" },
      }),
    ).rejects.toThrow(/changed the box/);
    await client.close();
  });

  it("lets agents suggest fonts, alignment, borders and corners, and nothing else", async () => {
    const client = await connectAgent(mcp.url);
    const { slides } = await callJson<ReadDeck>(client, "read_deck", {
      deck: "styles",
    });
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
      deck: "styles",
      summary: "Restyle",
      boxId: box.id,
      baseVersion: box.version,
      changes,
    });
    const doc = decks.docs.get("styles") as Y.Doc;
    const [proposal] = listProposals(doc);
    expect(proposal.op).toMatchObject({ kind: "updateElement", changes });
    // A picture's source isn't something an agent can set.
    await callJson(client, "propose_update_box", {
      deck: "styles",
      summary: "Swap picture",
      boxId: box.id,
      baseVersion: box.version,
      changes: { text: "x", src: "/api/images/evil.png" },
    });
    expect(JSON.stringify(listProposals(doc)[1].op)).not.toContain("evil");
    await expect(
      callJson(client, "propose_update_box", {
        deck: "styles",
        summary: "Bad",
        boxId: box.id,
        baseVersion: box.version,
        changes: { align: "justify" },
      }),
    ).rejects.toThrow();
    await client.close();
  });

  it("lets agents suggest lists, spacing, rotation, lines and shapes, and see notes", async () => {
    const client = await connectAgent(mcp.url);
    const doc = decks.docs.get("demo") as Y.Doc;
    setNotes(doc, readDeck(doc).slides[0].id, "Lead with growth");
    const { slides } = await callJson<
      ReadDeck & { slides: { notes: string }[] }
    >(client, "read_deck", { deck: "lists" });
    expect(slides[0].notes).toBe("");
    const demoDeck = await callJson<{ slides: { notes: string }[] }>(
      client,
      "read_deck",
    );
    expect(demoDeck.slides[0].notes).toBe("Lead with growth");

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
      deck: "lists",
      summary: "Make it a list",
      boxId: box.id,
      baseVersion: box.version,
      changes,
    });
    await callJson(client, "propose_add_box", {
      deck: "lists",
      summary: "Point at it",
      slideId: slides[1].id,
      type: "arrow",
      w: 200,
      h: 0,
      stroke: "#dc2626",
    });
    const lists = decks.docs.get("lists") as Y.Doc;
    const [update, add] = listProposals(lists);
    expect(update.op).toMatchObject({ kind: "updateElement", changes });
    expect(add.op).toMatchObject({
      kind: "addElement",
      element: { type: "arrow", h: 0 },
    });
    // The deck itself is untouched until a person accepts.
    expect(readDeck(lists).slides[1].elements).toHaveLength(
      slides[1].boxes.length,
    );
    await expect(
      callJson(client, "propose_update_box", {
        deck: "lists",
        summary: "Bad",
        boxId: box.id,
        baseVersion: box.version,
        changes: { rotation: 400 },
      }),
    ).rejects.toThrow();
    await client.close();
  });

  it("keeps decks apart", async () => {
    const client = await connectAgent(mcp.url);
    await callJson(client, "propose_add_slide", {
      deck: "other",
      summary: "New slide",
    });
    expect(listProposals(decks.docs.get("other") as Y.Doc)).toHaveLength(1);
    await client.close();
  });
});

interface Request {
  id: string;
  text: string;
  askedBy: string;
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
    const doc = decks.docs.get("ask") as Y.Doc;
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
    const doc = decks.docs.get("wait") as Y.Doc;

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

  it("keeps a second agent off a request another agent claimed", async () => {
    const claude = await connectAgent(mcp.url);
    const sam = await connectAgent(mcp.url, SAM.token);
    await callJson(claude, "read_deck", { deck: "claims" });
    const doc = decks.docs.get("claims") as Y.Doc;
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
});
