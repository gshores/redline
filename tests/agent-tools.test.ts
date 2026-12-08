import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import JSZip from "jszip";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { exportPptx } from "../src/server/export";
import { MAX_EDITS } from "../src/server/mcp";
import {
  addElement,
  type Deck,
  deleteSlide,
  elementVersion,
  readDeck,
  setBackground,
  updateElement,
} from "../src/shared/deck";
import {
  acceptProposal,
  addProposal,
  type ChangeSet,
  listProposals,
  rejectProposal,
  staleReason,
} from "../src/shared/proposals";
import { previewSlide, proposedDeck } from "../src/shared/preview";
import { askAgent, claimRequest } from "../src/shared/requests";
import { seedDemoDeck } from "../src/shared/seed";
import { createUndoManager } from "../src/shared/undo";
import {
  callJson,
  connectAgent,
  memoryDecks,
  SAM,
  startMcpOnly,
} from "./helpers";

const claude = { name: "Claude", color: "#f97316" };
const PICTURE = `/api/images/${"a".repeat(64)}.png`;
const OTHER_PICTURE = `/api/images/${"b".repeat(64)}.jpg`;

function seeded() {
  const doc = new Y.Doc();
  seedDemoDeck(doc);
  return doc;
}

// A deck with what a person can't see in it, ids of new boxes and slides,
// taken out, so a preview and a real accept can be compared.
function shape(deck: Deck) {
  return deck.slides.map((s) => ({
    background: s.background,
    notes: s.notes,
    elements: s.elements.map((el) => ({
      ...el,
      id: el.id.startsWith("__preview") ? "new" : el.id,
    })),
  }));
}

function withNewIds(deck: Deck, before: Deck) {
  const old = new Set(
    before.slides.flatMap((s) => s.elements.map((e) => e.id)),
  );
  return {
    ...deck,
    slides: deck.slides.map((s) => ({
      ...s,
      elements: s.elements.map((el) =>
        old.has(el.id) ? el : { ...el, id: "__preview" },
      ),
    })),
  };
}

describe("the deck a proposal would make", () => {
  it("is what accepting it makes, without touching the deck", () => {
    const doc = seeded();
    const before = readDeck(doc);
    const [first, second] = before.slides;
    const set: ChangeSet = {
      kind: "changeSet",
      ops: [
        {
          kind: "updateElement",
          elementId: first.elements[0].id,
          baseVersion: elementVersion(first.elements[0]),
          changes: { text: "New title", fill: "#111827" },
        },
        {
          kind: "deleteElement",
          elementId: second.elements[1].id,
          baseVersion: elementVersion(second.elements[1]),
        },
        { kind: "addSlide", index: 1, ref: "agenda" },
        { kind: "setBackground", slideId: "agenda", color: "#0f172a" },
        {
          kind: "addElement",
          slideId: "agenda",
          element: { type: "text", text: "Agenda", color: "#ffffff" },
        },
        { kind: "setBackground", slideId: second.id, color: "#fef3c7" },
      ],
    };
    const updates: unknown[] = [];
    doc.on("update", (u) => updates.push(u));
    const preview = proposedDeck(before, set);
    expect(updates).toEqual([]);
    expect(readDeck(doc)).toEqual(before);

    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
    const { id } = addProposal(copy, claude, "Restyle", set);
    expect(acceptProposal(copy, id, "Jordan").ok).toBe(true);
    const accepted = withNewIds(readDeck(copy), before);
    expect(shape(preview)).toEqual(shape(accepted));
    expect(preview.slides[1].background).toBe("#0f172a");
    expect(preview.slides[2].background).toBe("#fef3c7");
    expect(preview.slides[2].elements).toHaveLength(second.elements.length - 1);
  });
});

describe("a proposed slide background", () => {
  // Jordan's editor and the server, as in undo.test.ts.
  function pair() {
    const server = seeded();
    const jordan = new Y.Doc();
    Y.applyUpdate(jordan, Y.encodeStateAsUpdate(server), "remote");
    server.on("update", (u: Uint8Array, origin: unknown) => {
      if (origin !== "remote") Y.applyUpdate(jordan, u, "remote");
    });
    jordan.on("update", (u: Uint8Array, origin: unknown) => {
      if (origin !== "remote") Y.applyUpdate(server, u, "remote");
    });
    return { server, jordan, undo: createUndoManager(jordan) };
  }

  it("is applied on accept, undone with undo, and exported", async () => {
    const { server, jordan, undo } = pair();
    const slide = readDeck(server).slides[1];
    const { id } = addProposal(server, claude, "Dark slide", {
      kind: "setBackground",
      slideId: slide.id,
      color: "#0f172a",
    });
    expect(previewSlide(slide, listProposals(jordan)[0].op)?.background).toBe(
      "#0f172a",
    );

    expect(acceptProposal(jordan, id, "Jordan").ok).toBe(true);
    expect(readDeck(server).slides[1].background).toBe("#0f172a");
    const zip = await JSZip.loadAsync(await exportPptx(readDeck(server)));
    const xml = await zip.file("ppt/slides/slide2.xml")!.async("string");
    expect(xml).toMatch(/<p:bg>[\s\S]*val="0F172A"/);

    undo.undo();
    expect(readDeck(server).slides[1].background).toBe("#ffffff");
    expect(listProposals(server)[0].status).toBe("pending");
  });

  it("previews a color that isn't text the way accepting it reads", () => {
    const doc = seeded();
    const slide = readDeck(doc).slides[1];
    setBackground(doc, slide.id, "#0f172a");
    const dark = readDeck(doc).slides[1];
    // Only someone writing to the shared document directly can send this.
    const op = { kind: "setBackground", slideId: slide.id, color: 7 };
    const { id } = addProposal(doc, claude, "Odd", op as never);
    const previewed = previewSlide(dark, listProposals(doc)[0].op);
    expect(acceptProposal(doc, id, "Jordan").ok).toBe(true);
    expect(previewed?.background).toBe(readDeck(doc).slides[1].background);
  });

  it("reaches a slide its change set adds, and is held once its slide is gone", () => {
    const doc = seeded();
    const slide = readDeck(doc).slides[0];
    const { id } = addProposal(doc, claude, "Closing", {
      kind: "changeSet",
      ops: [
        { kind: "addSlide", ref: "end" },
        { kind: "setBackground", slideId: "end", color: "#14532d" },
      ],
    });
    expect(acceptProposal(doc, id, "Jordan").ok).toBe(true);
    expect(readDeck(doc).slides.at(-1)!.background).toBe("#14532d");

    const op = {
      kind: "setBackground" as const,
      slideId: slide.id,
      color: "#000000",
    };
    deleteSlide(doc, slide.id);
    expect(staleReason(doc, op)).toMatch(/slide was deleted/);
  });
});

interface Preview {
  summary: {
    stale?: string | null;
    lint: { added: Issue[]; fixed: Issue[] };
    slides: { number: number; isNew: boolean }[];
  };
  svgs: string[];
}
interface Issue {
  slide: number;
  boxId?: string;
  addedByEdit?: number;
  kind: string;
  message: string;
}
interface Decisions {
  decided: {
    id: string;
    status: string;
    decidedBy: string | null;
    note: string | null;
  }[];
  pending: string[];
}

async function preview(
  client: Client,
  args: Record<string, unknown>,
): Promise<Preview> {
  const result = await client.callTool({
    name: "preview_proposal",
    arguments: args,
  });
  const content = result.content as { text: string }[];
  if (result.isError) throw new Error(content[0].text);
  return {
    summary: JSON.parse(content[0].text),
    svgs: content.slice(1).map((c) => c.text),
  };
}

// Text that can't fit a box 40 px tall.
const tooLong = {
  type: "text",
  x: 100,
  y: 300,
  w: 200,
  h: 40,
  text: "This sentence wraps onto far more lines than the box has room for",
};

describe("agent tools", () => {
  const decks = memoryDecks();
  const openDeck = (id: string) => decks.withDeck(id, (doc) => doc);
  let mcp: Awaited<ReturnType<typeof startMcpOnly>>;
  let client: Client;

  beforeAll(async () => {
    mcp = await startMcpOnly(decks);
    client = await connectAgent(mcp.url);
  });
  afterAll(async () => {
    await client.close();
    await mcp.close();
  });

  it("previews a dry run with its lint warnings, and changes nothing", async () => {
    const deck = "dry-run";
    const doc = await openDeck(deck);
    const slide = readDeck(doc).slides[1];
    const before = readDeck(doc);
    let changes = 0;
    doc.on("afterTransaction", (tr: Y.Transaction) => {
      if (tr.changed.size > 0) changes++;
    });

    const { summary, svgs } = await preview(client, {
      deck,
      edits: [{ kind: "add_box", slideId: slide.id, box: tooLong }],
    });
    expect(summary.lint.added).toEqual([
      {
        slide: 2,
        addedByEdit: 1,
        kind: "layout",
        message: "Text doesn't fit in its box.",
      },
    ]);
    expect(summary.slides).toEqual([{ number: 2, isNew: false }]);
    expect(svgs).toHaveLength(1);
    expect(svgs[0]).toMatch(/^<svg/);
    expect(svgs[0]).toContain("This sentence");

    // A change set adding a slide previews both slides, the new one too.
    const set = await preview(client, {
      deck,
      edits: [
        { kind: "add_slide", position: 1, ref: "intro" },
        { kind: "set_background", slideId: "intro", color: "#0f172a" },
        { kind: "set_background", slideId: slide.id, color: "#fef3c7" },
      ],
    });
    expect(set.summary.slides).toEqual([
      { number: 1, isNew: true },
      { number: 2, isNew: false },
    ]);
    expect(set.svgs[0]).toContain('fill="#0f172a"');
    expect(set.svgs[1]).toContain('fill="#fef3c7"');

    // The same checks as proposing, and nothing to preview without edits.
    await expect(
      preview(client, {
        deck,
        edits: [{ kind: "add_box", slideId: "gone", box: { type: "text" } }],
      }),
    ).rejects.toThrow(/no slide "gone"/);
    // One edit is checked like a set of one, as propose_change_set would.
    await expect(
      preview(client, {
        deck,
        edits: [{ kind: "add_slide", ref: slide.id }],
      }),
    ).rejects.toThrow(/taken/);
    await expect(preview(client, { deck })).rejects.toThrow(/either/);

    expect(changes).toBe(0);
    expect(listProposals(doc)).toEqual([]);
    expect(readDeck(doc)).toEqual(before);
  });

  it("returns the lint warnings a proposal would add, and previews it by id", async () => {
    const deck = "lint-on-propose";
    const doc = await openDeck(deck);
    const slide = readDeck(doc).slides[1];
    const card = slide.elements[1];

    const clean = await callJson<{ lint: Issue[] }>(client, "propose_add_box", {
      deck,
      summary: "A short label",
      slideId: slide.id,
      type: "text",
      text: "Hi",
      y: 400,
    });
    expect(clean.lint).toEqual([]);

    const sent = await callJson<{
      proposalId: string;
      lint: Issue[];
      note: string;
    }>(client, "propose_update_box", {
      deck,
      summary: "Spell it out",
      boxId: card.id,
      baseVersion: elementVersion(card),
      changes: { text: `${card.text} ${tooLong.text}`.repeat(2) },
    });
    expect(sent.lint).toEqual([
      expect.objectContaining({ boxId: card.id, kind: "layout", slide: 2 }),
    ]);
    expect(sent.note).toContain(`revises: "${sent.proposalId}"`);

    const { summary, svgs } = await preview(client, {
      deck,
      proposalId: sent.proposalId,
    });
    expect(summary.stale).toBeNull();
    expect(summary.lint.added).toEqual(sent.lint);
    expect(svgs[0]).toContain("wraps onto");

    // A deleted box is gone from the preview, where the editor marks it.
    const deleted = await callJson<{ proposalId: string }>(
      client,
      "propose_delete_box",
      {
        deck,
        summary: "Drop it",
        boxId: card.id,
        baseVersion: elementVersion(card),
      },
    );
    const gone = await preview(client, {
      deck,
      proposalId: deleted.proposalId,
    });
    expect(gone.svgs[0]).not.toContain(`data-id="${card.id}"`);

    rejectProposal(doc, deleted.proposalId, "Jordan");
    await expect(
      preview(client, { deck, proposalId: deleted.proposalId }),
    ).rejects.toThrow(/rejected/);
    await expect(preview(client, { deck, proposalId: "nope" })).rejects.toThrow(
      /No such/,
    );
  });

  it("lists the decks it can reach, with what's waiting on each", async () => {
    const doc = await openDeck("busy");
    await openDeck("quiet");
    askAgent(doc, "Tighten slide 2", {}, "Riley");
    // Not for this agent, and already taken: list_requests shows neither.
    askAgent(doc, "Only for Sam", {}, "Riley", SAM.name);
    claimRequest(doc, askAgent(doc, "Taken", {}, "Riley").id, SAM);
    const sam = await connectAgent(mcp.url, SAM.token);
    for (const agent of [client, sam])
      await callJson(agent, "propose_add_slide", {
        deck: "busy",
        summary: "One more",
      });
    await sam.close();

    const found = await callJson<{ deck: string }[]>(client, "list_decks");
    expect(found.find((d) => d.deck === "busy")).toEqual({
      deck: "busy",
      title: "busy",
      slides: 3,
      people: [],
      changedAt: new Date(0).toISOString(),
      openRequests: 1,
      pendingProposals: 2,
      yourPendingProposals: 1,
    });
    expect(found.find((d) => d.deck === "quiet")).toMatchObject({
      openRequests: 0,
      pendingProposals: 0,
    });
    expect(found.find((d) => d.deck === "demo")).toMatchObject({
      people: ["Pat"],
    });
  });

  it("waits for a person to accept or reject its proposals", async () => {
    const deck = "decisions";
    const doc = await openDeck(deck);
    const propose = async (summary: string) =>
      (
        await callJson<{ proposalId: string }>(client, "propose_add_slide", {
          deck,
          summary,
        })
      ).proposalId;
    const wait = (args: Record<string, unknown>) =>
      callJson<Decisions>(client, "wait_for_decision", { deck, ...args });

    const first = await propose("First");
    const second = await propose("Second");
    const none = await wait({ seconds: 0 });
    expect(none).toEqual({ decided: [], pending: [first, second], stale: [] });

    let started = Date.now();
    setTimeout(() => acceptProposal(doc, first, "Jordan"), 300);
    const accepted = await wait({ seconds: 10 });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(accepted).toEqual({
      decided: [
        expect.objectContaining({
          id: first,
          status: "accepted",
          decidedBy: "Jordan",
        }),
      ],
      pending: [second],
      stale: [],
    });

    started = Date.now();
    setTimeout(() => rejectProposal(doc, second, "Riley", "Too plain"), 300);
    const rejected = await wait({ seconds: 10 });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(rejected.decided).toEqual([
      expect.objectContaining({
        id: second,
        status: "rejected",
        note: "Too plain",
      }),
    ]);

    // Named proposals decided before the call still count, so nothing is
    // missed between calls.
    expect((await wait({ proposalIds: [first], seconds: 10 })).decided).toEqual(
      [expect.objectContaining({ id: first, status: "accepted" })],
    );
    // With nothing of its own waiting, it doesn't wait.
    started = Date.now();
    expect(await wait({ seconds: 10 })).toEqual({
      decided: [],
      pending: [],
      stale: [],
    });
    expect(Date.now() - started).toBeLessThan(2000);

    const sam = await connectAgent(mcp.url, SAM.token);
    const theirs = await callJson<{ proposalId: string }>(
      sam,
      "propose_add_slide",
      { deck, summary: "Sam's" },
    );
    await sam.close();
    await expect(
      wait({ proposalIds: [theirs.proposalId], seconds: 0 }),
    ).rejects.toThrow(/not yours/);
    await expect(wait({ proposalIds: ["nope"], seconds: 0 })).rejects.toThrow(
      /no proposal/,
    );
  });

  it("tells a waiting agent when its proposal goes stale", async () => {
    const deck = "goes-stale";
    const doc = await openDeck(deck);
    const box = readDeck(doc).slides[0].elements[0];
    const { proposalId } = await callJson<{ proposalId: string }>(
      client,
      "propose_update_box",
      {
        deck,
        summary: "Shorter",
        boxId: box.id,
        baseVersion: elementVersion(box),
        changes: { text: "Short" },
      },
    );
    const started = Date.now();
    setTimeout(() => updateElement(doc, box.id, { text: "Mine now" }), 300);
    const found = await callJson<Decisions & { stale: unknown[] }>(
      client,
      "wait_for_decision",
      { deck, seconds: 10 },
    );
    expect(Date.now() - started).toBeLessThan(5000);
    expect(found).toEqual({
      decided: [],
      pending: [proposalId],
      stale: [{ id: proposalId, reason: expect.any(String) }],
    });
    // Naming it many times checks it once.
    expect(
      (
        await callJson<Decisions>(client, "wait_for_decision", {
          deck,
          proposalIds: Array(50).fill(proposalId),
          seconds: 0,
        })
      ).pending,
    ).toEqual([proposalId]);
    // Already stale, so the next wait lists it but waits for a decision.
    const again = await callJson<Decisions & { stale: unknown[] }>(
      client,
      "wait_for_decision",
      { deck, seconds: 1 },
    );
    expect(again.stale).toHaveLength(1);
    expect(Date.now() - started).toBeGreaterThan(1000);
  });

  it("uses only pictures already in the deck", async () => {
    const deck = "pictures";
    const doc = await openDeck(deck);
    const slide = readDeck(doc).slides[0];
    addElement(doc, slide.id, { type: "image", src: PICTURE });
    addElement(doc, slide.id, { type: "image", src: OTHER_PICTURE, x: 400 });
    // Anyone can write anything into the document; this isn't a stored
    // picture, so agents can't copy it.
    addElement(doc, slide.id, {
      type: "image",
      src: "https://example.com/x.png",
    });
    const [title, , picture] = readDeck(doc).slides[0].elements;
    const add = (src: string | undefined, type = "image") =>
      callJson(client, "propose_add_box", {
        deck,
        summary: "Picture",
        slideId: slide.id,
        type,
        ...(src === undefined ? {} : { src }),
        x: 600,
        y: 300,
        w: 200,
        h: 150,
      });

    await add(PICTURE);
    await callJson(client, "propose_update_box", {
      deck,
      summary: "Swap the picture",
      boxId: picture.id,
      baseVersion: elementVersion(picture),
      changes: { src: OTHER_PICTURE },
    });
    for (const p of listProposals(doc))
      expect(acceptProposal(doc, p.id, "Jordan").ok).toBe(true);
    const after = readDeck(doc).slides[0].elements;
    expect(after.find((el) => el.id === picture.id)!.src).toBe(OTHER_PICTURE);
    expect(after.at(-1)).toMatchObject({ type: "image", src: PICTURE });

    for (const src of [
      "https://example.com/x.png",
      `/api/images/${"c".repeat(64)}.png`,
      "javascript:alert(1)",
    ])
      await expect(add(src)).rejects.toThrow(/isn't a picture in this deck/);
    await expect(add(undefined)).rejects.toThrow(/needs the src/);
    await expect(add(PICTURE, "text")).rejects.toThrow(/Only picture boxes/);
    await expect(
      callJson(client, "propose_update_box", {
        deck,
        summary: "Picture in a title",
        boxId: title.id,
        baseVersion: elementVersion(title),
        changes: { src: PICTURE },
      }),
    ).rejects.toThrow(/Only picture boxes/);
    expect(listProposals(doc).every((p) => p.status === "accepted")).toBe(true);
  });

  it("proposes slide backgrounds alone and in a change set", async () => {
    const deck = "backgrounds";
    const doc = await openDeck(deck);
    const slide = readDeck(doc).slides[2];
    const { slides } = await callJson<{
      slides: { background: string }[];
    }>(client, "read_deck", { deck });
    expect(slides[0].background).toBe("#ffffff");

    await callJson(client, "propose_slide_background", {
      deck,
      summary: "Dark closing slide",
      slideId: slide.id,
      color: "#0f172a",
    });
    await callJson(client, "propose_change_set", {
      deck,
      summary: "Section divider",
      edits: [
        { kind: "add_slide", position: 2, ref: "divider" },
        { kind: "set_background", slideId: "divider", color: "#4f7cff" },
        {
          kind: "add_box",
          slideId: "divider",
          box: { type: "text", text: "Part two", color: "#ffffff" },
        },
      ],
    });
    await expect(
      callJson(client, "propose_slide_background", {
        deck,
        summary: "Bad color",
        slideId: slide.id,
        color: "red",
      }),
    ).rejects.toThrow(/color/);
    for (const p of listProposals(doc))
      expect(acceptProposal(doc, p.id, "Jordan").ok).toBe(true);
    const after = readDeck(doc).slides;
    expect(after.map((s) => s.background)).toEqual([
      "#ffffff",
      "#4f7cff",
      "#ffffff",
      "#0f172a",
    ]);
    expect(after[1].elements[0].text).toBe("Part two");
  });

  it(`takes change sets of up to ${MAX_EDITS} edits`, async () => {
    const deck = "big-set";
    const doc = await openDeck(deck);
    const box = readDeck(doc).slides[0].elements[0];
    const edits = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        kind: "add_box",
        slideId: readDeck(doc).slides[0].id,
        box: { type: "rect", x: i % 900, y: 400, w: 10, h: 10 },
      }));
    expect(MAX_EDITS).toBeGreaterThanOrEqual(76 * 4);

    const { proposalId } = await callJson<{ proposalId: string }>(
      client,
      "propose_change_set",
      { deck, summary: "Restyle", edits: edits(MAX_EDITS) },
    );
    await expect(
      callJson(client, "propose_change_set", {
        deck,
        summary: "Too much",
        edits: edits(MAX_EDITS + 1),
      }),
    ).rejects.toThrow(new RegExp(`${MAX_EDITS}`));
    expect(acceptProposal(doc, proposalId, "Jordan").ok).toBe(true);
    expect(readDeck(doc).slides[0].elements).toHaveLength(MAX_EDITS + 2);
    expect(readDeck(doc).slides[0].elements[0]).toEqual(box);
  });
});
