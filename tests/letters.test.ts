import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  gridFor,
  letterColors,
  particlesFor,
  poseAt,
  tileCenter,
} from "../src/client/letters";
import { exportPptx } from "../src/server/export";
import {
  addElement,
  addSlide,
  readDeck,
  setTransition,
} from "../src/shared/deck";
import { readPptx } from "../src/shared/importPptx";
import { listProposals } from "../src/shared/proposals";
import {
  DEFAULT_LETTERS,
  deckWord,
  describeTransition,
  transitionWithDefaults,
} from "../src/shared/transitions";
import { transitionXml } from "../src/shared/transitionXml";
import { callJson, connectAgent, memoryDecks, startMcpOnly } from "./helpers";

const fakeSave = async () => "/api/images/x.png";

describe("the letters transition", () => {
  it("exports as Crush unless it names another, and says so", () => {
    const t = transitionWithDefaults({ type: "letters" });
    expect(transitionXml(t)).toContain('<p15:prstTrans prst="crush"/>');
    expect(describeTransition(t)).toBe(
      "3D letters, 3.7 s, plays as Crush in PowerPoint",
    );
    expect(
      describeTransition(
        transitionWithDefaults({ type: "letters", letters: { text: "GABE" } }),
      ),
    ).toBe('3D letters "GABE", 3.7 s, plays as Crush in PowerPoint');
  });

  it("comes back from a PowerPoint file with every setting", async () => {
    const doc = new Y.Doc();
    const t = transitionWithDefaults({
      type: "letters",
      letters: {
        text: 'A&B"<',
        colors: ["#fb7185", "#60a5fa", "#34d399"],
        depth: 120,
        tile: 40,
        crumple: 800,
        hold: 0,
        expand: 2500,
        fallback: "fracture",
      },
    });
    setTransition(doc, addSlide(doc), t);
    setTransition(
      doc,
      addSlide(doc),
      transitionWithDefaults({ type: "letters" }),
    );
    const back = await readPptx(await exportPptx(readDeck(doc)), fakeSave);
    expect(back.slides.map((s) => s.transition)).toEqual([
      t,
      transitionWithDefaults({ type: "letters" }),
    ]);
    expect(t.duration).toBe(3300);
  });

  it("spells the first word of the deck's title when it names no word", () => {
    const doc = new Y.Doc();
    const id = addSlide(doc);
    expect(deckWord(readDeck(doc).slides)).toBe("REDLINE");
    addElement(doc, id, { type: "text", text: "  “Gabe’s” quarterly review" });
    expect(deckWord(readDeck(doc).slides)).toBe("Gabe’s");
  });

  it("takes the slides' boldest colors, never grays", () => {
    const doc = new Y.Doc();
    const id = addSlide(doc, { background: "#ffffff" });
    addElement(doc, id, { type: "rect", fill: "#888888" });
    addElement(doc, id, { type: "rect", fill: "#dc2626" });
    addElement(doc, id, { type: "text", text: "x", color: "#2563eb" });
    const slide = readDeck(doc).slides[0];
    expect(letterColors(DEFAULT_LETTERS, null, slide).sort()).toEqual([
      "#2563eb",
      "#dc2626",
    ]);
    expect(
      letterColors({ ...DEFAULT_LETTERS, colors: ["#000001"] }, null, slide),
    ).toEqual(["#000001"]);
  });

  it("starts as the old slide, holds as solid letters, ends as the new slide", () => {
    const grid = gridFor(40);
    // A 2 by 2 block letter in the middle of the slide.
    const letterOf = Array.from({ length: grid.cols * grid.rows }, () => -1);
    for (const [col, row] of [
      [10, 6],
      [11, 6],
      [10, 7],
      [11, 7],
    ])
      letterOf[row * grid.cols + col] = 0;
    const letters = { ...DEFAULT_LETTERS, depth: 40, tile: 40 };
    const particles = particlesFor(grid, { letterOf }, letters.depth, 7);
    // Every tile is used, and every cell has a face, a back and edges.
    expect(new Set(particles.map((p) => p.tile)).size).toBe(
      grid.cols * grid.rows,
    );
    const end = letters.crumple + letters.hold + letters.expand;
    for (const p of particles) {
      for (const [ms, slide] of [
        [0, "from"],
        [end, "to"],
      ] as const) {
        const pose = poseAt(p, grid, letters, ms);
        expect(pose.slide).toBe(slide);
        expect(pose.paint).toBe(0);
        pose.at.forEach((v, i) =>
          expect(v).toBeCloseTo(tileCenter(grid, p.tile)[i]),
        );
        expect(pose.u[0]).toBeCloseTo(grid.w / 2);
        expect(pose.v[1]).toBeCloseTo(grid.h / 2);
      }
      const held = poseAt(p, grid, letters, letters.crumple);
      expect(held.paint).toBe(1);
      expect(held.at).toEqual(p.voxel.at);
    }
    const depths = new Set(particles.map((p) => p.voxel.at[2]));
    expect([...depths].sort((a, b) => a - b)).toEqual([-20, 0, 20]);
  });
});

describe("agents and the letters transition", () => {
  const decks = memoryDecks();
  let mcp: Awaited<ReturnType<typeof startMcpOnly>>;
  beforeAll(async () => {
    mcp = await startMcpOnly(decks);
  });
  afterAll(() => mcp.close());

  type ReadDeck = { slides: { id: string }[] };

  it("proposes letters with its settings, and refuses them elsewhere", async () => {
    const client = await connectAgent(mcp.url);
    const deck = "letters-propose";
    const { slides } = await callJson<ReadDeck>(client, "read_deck", { deck });
    await callJson(client, "propose_slide_transition", {
      deck,
      summary: "Crumple into GABE",
      slideId: slides[1].id,
      type: "letters",
      letters: { text: "GABE", hold: 1500, fallback: "vortex" },
    });
    const [proposal] = listProposals(decks.docs.get(deck)!);
    expect(proposal.op).toMatchObject({
      kind: "setTransition",
      transition: {
        type: "letters",
        duration: 1400 + 1500 + 1400,
        letters: { text: "GABE", hold: 1500, fallback: "vortex" },
      },
    });
    const refused = async (args: Record<string, unknown>) => {
      const result = await client.callTool({
        name: "propose_slide_transition",
        arguments: { deck, summary: "x", slideId: slides[0].id, ...args },
      });
      expect(result.isError).toBe(true);
      return JSON.stringify(result.content);
    };
    expect(await refused({ type: "fade", letters: { text: "A" } })).toContain(
      "Only letters takes `letters`.",
    );
    expect(
      await refused({ type: "letters", letters: { text: "THIRTEEN CHARS" } }),
    ).toContain("up to 12 characters");
    await refused({ type: "letters", letters: { fallback: "letters" } });
  });

  it("gives worked examples that each make a proposal", async () => {
    const client = await connectAgent(mcp.url);
    const deck = "letters-examples";
    const { slides } = await callJson<ReadDeck>(client, "read_deck", { deck });
    const listed = await callJson<{
      examples: { does: string; args: Record<string, unknown> }[];
      letters: string;
    }>(client, "list_transitions");
    expect(listed.letters).toContain("crush unless you say");
    expect(listed.examples.some((e) => e.args.type === "letters")).toBe(true);
    for (const { does, args } of listed.examples)
      await callJson(client, "propose_slide_transition", {
        deck,
        summary: does,
        slideId: slides[0].id,
        ...args,
      });
    expect(listProposals(decks.docs.get(deck)!)).toHaveLength(
      listed.examples.length,
    );
  });
});
