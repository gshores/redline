import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { exportPptx } from "../src/server/export";
import { addSlide, readDeck, setTransition } from "../src/shared/deck";
import { readPptx } from "../src/shared/importPptx";
import { listProposals } from "../src/shared/proposals";
import {
  describeTransition,
  MAX_SOURCE,
  transitionWithDefaults,
} from "../src/shared/transitions";
import { transitionXml } from "../src/shared/transitionXml";
import { callJson, connectAgent, memoryDecks, startMcpOnly } from "./helpers";

const fakeSave = async () => "/api/images/x.png";

// Code with everything XML and JSON make awkward: markup, quotes, an
// ampersand, "]]>", tabs and line breaks.
const SOURCE = `function frame(t, scene) {
\tconst g = (scene.g ??= scene.canvas.getContext("2d"));
\tif (t < 1 && 2 > 1 && "a" !== 'b') g.fillText("<b>&]]></b>", 0, 0);
\tg.drawImage(scene.to, 0, 0);
}`;

describe("transitions written as code", () => {
  it("keeps the code, a name and a fallback, and drops what can't be stored", () => {
    const t = transitionWithDefaults({
      type: "code",
      duration: 2500,
      code: {
        name: "Crumple\u0007 into letters",
        source: `${SOURCE}\u0000`,
        fallback: "crush",
      },
    });
    expect(t).toEqual({
      type: "code",
      option: "",
      duration: 2500,
      code: { name: "Crumple into letters", source: SOURCE, fallback: "crush" },
    });
    expect(describeTransition(t)).toBe(
      'From code "Crumple into letters", 2.5 s, plays as Crush in PowerPoint',
    );
    const long = transitionWithDefaults({
      type: "code",
      code: { source: "x".repeat(MAX_SOURCE + 5), fallback: "code" },
    });
    expect(long.code!.source).toHaveLength(MAX_SOURCE);
    expect(long.code!.fallback).toBe("fade");
  });

  it("exports as its fallback, and Redline reads the code back exactly", async () => {
    const t = transitionWithDefaults({
      type: "code",
      duration: 3700,
      code: { name: 'A "B" & <C>', source: SOURCE, fallback: "vortex" },
    });
    const xml = transitionXml(t);
    expect(xml).toContain("<p14:vortex/><p:extLst>");
    expect(xml).toContain("&lt;b&gt;&amp;]]&gt;&lt;/b&gt;");
    const doc = new Y.Doc();
    setTransition(doc, addSlide(doc), t);
    setTransition(
      doc,
      addSlide(doc),
      transitionWithDefaults({ type: "code", code: {} }),
    );
    const back = await readPptx(await exportPptx(readDeck(doc)), fakeSave);
    expect(back.slides.map((s) => s.transition)).toEqual(
      readDeck(doc).slides.map((s) => s.transition),
    );
  });
});

describe("agents writing transitions", () => {
  const decks = memoryDecks();
  let mcp: Awaited<ReturnType<typeof startMcpOnly>>;
  beforeAll(async () => {
    mcp = await startMcpOnly(decks);
  });
  afterAll(() => mcp.close());

  type ReadDeck = { slides: { id: string }[] };

  it("proposes code, which changes nothing until a person accepts", async () => {
    const client = await connectAgent(mcp.url);
    const deck = "code-propose";
    const { slides } = await callJson<ReadDeck>(client, "read_deck", { deck });
    await callJson(client, "propose_slide_transition", {
      deck,
      summary: "A transition of my own",
      slideId: slides[1].id,
      type: "code",
      duration: 1800,
      code: { name: "Mine", source: SOURCE, fallback: "crush" },
    });
    const doc = decks.docs.get(deck)!;
    expect(readDeck(doc).slides[1].transition.type).toBe("none");
    expect(listProposals(doc)[0].op).toMatchObject({
      kind: "setTransition",
      transition: {
        type: "code",
        duration: 1800,
        code: { name: "Mine", source: SOURCE, fallback: "crush" },
      },
    });
  });

  it("refuses code that doesn't parse or has no frame function, without running it", async () => {
    const client = await connectAgent(mcp.url);
    const deck = "code-refuse";
    const { slides } = await callJson<ReadDeck>(client, "read_deck", { deck });
    const refused = async (args: Record<string, unknown>) => {
      const result = await client.callTool({
        name: "propose_slide_transition",
        arguments: { deck, summary: "x", slideId: slides[0].id, ...args },
      });
      expect(result.isError).toBe(true);
      return JSON.stringify(result.content);
    };
    expect(
      await refused({
        type: "code",
        code: { name: "Broken", source: "function frame(t {" },
      }),
    ).toContain("doesn't parse");
    // Would throw if it ran on the server.
    expect(
      await refused({
        type: "code",
        code: { name: "No frame", source: 'throw new Error("ran")' },
      }),
    ).toContain("must define function frame");
    expect(await refused({ type: "code" })).toContain("needs `code`");
    expect(
      await refused({ type: "fade", code: { name: "x", source: SOURCE } }),
    ).toContain("Only code takes `code`.");
  });

  it("gives worked examples, a code one among them, that each make a proposal", async () => {
    const client = await connectAgent(mcp.url);
    const deck = "code-examples";
    const { slides } = await callJson<ReadDeck>(client, "read_deck", { deck });
    const listed = await callJson<{
      examples: { does: string; args: Record<string, unknown> }[];
      code: string;
    }>(client, "list_transitions");
    expect(listed.code).toContain("function frame(t, scene)");
    expect(listed.examples.some((e) => e.args.type === "code")).toBe(true);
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
