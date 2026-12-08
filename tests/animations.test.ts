import JSZip from "jszip";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { exportPptx } from "../src/server/export";
import { lintAnimations } from "../src/shared/animationLint";
import {
  type AnimationStep,
  animationsWithDefaults,
  clickNumbers,
  defaultStep,
  EFFECT_TYPES,
  EFFECTS,
  timeline,
} from "../src/shared/animations";
import { timingXml } from "../src/shared/animationXml";
import {
  addElement,
  addSlide,
  duplicateSlide,
  findSlide,
  readDeck,
  setAnimations,
  setNotes,
  type Slide,
} from "../src/shared/deck";
import { readPptx } from "../src/shared/importPptx";
import { slideAtStart, slideMotion } from "../src/shared/motion";
import { listProposals } from "../src/shared/proposals";
import { callJson, connectAgent, memoryDecks, startMcpOnly } from "./helpers";

const fakeSave = async () => "/api/images/x.png";

const step = (
  elementId: string,
  effect: AnimationStep["effect"],
  fields: Partial<AnimationStep> = {},
): AnimationStep => ({
  ...defaultStep(`s-${elementId}-${effect}`, elementId, effect),
  ...fields,
});

// A slide with a filled box, a three-paragraph text box and the steps.
function slideWith(animations: (ids: string[]) => AnimationStep[]) {
  const doc = new Y.Doc();
  const slideId = addSlide(doc);
  const ids = [
    addElement(doc, slideId, { type: "rect", x: 100, y: 100 })!,
    addElement(doc, slideId, {
      type: "text",
      x: 400,
      y: 300,
      w: 400,
      h: 150,
      text: "One\nTwo\nThree",
    })!,
  ];
  setAnimations(doc, slideId, animations(ids));
  return { doc, slideId, ids, slide: readDeck(doc).slides[0] };
}

describe("animations in the deck", () => {
  it("reads a slide made before animations as having none", () => {
    const doc = new Y.Doc();
    const id = addSlide(doc);
    expect(findSlide(doc, id)!.slide.has("animations")).toBe(false);
    expect(readDeck(doc).slides[0].animations).toEqual([]);
  });

  it("sets them in one transaction and reads them back", () => {
    const doc = new Y.Doc();
    const slideId = addSlide(doc);
    const box = addElement(doc, slideId, { type: "rect" })!;
    let transactions = 0;
    doc.on("afterTransaction", () => transactions++);
    const steps = [
      step(box, "flyIn", { option: "left", trigger: "afterPrevious" }),
    ];
    setAnimations(doc, slideId, steps);
    expect(transactions).toBe(1);
    expect(readDeck(doc).slides[0].animations).toEqual(steps);
  });

  it("drops what isn't a step and gives bad fields the effect's defaults", () => {
    expect(
      animationsWithDefaults([
        { id: "a", elementId: "box", effect: "teleport" },
        { id: "b", effect: "fade" },
        {
          id: "c",
          elementId: "box",
          effect: "flyIn",
          option: "sideways",
          trigger: "sometime",
          delay: -5,
          duration: 1e9,
        },
        { id: "c", elementId: "box", effect: "lines", byParagraph: true },
      ]),
    ).toEqual([
      {
        id: "c",
        elementId: "box",
        effect: "flyIn",
        option: "bottom",
        trigger: "onClick",
        delay: 0,
        duration: 59_990,
        byParagraph: false,
      },
      {
        id: "step2-c",
        elementId: "box",
        effect: "lines",
        option: "down",
        trigger: "onClick",
        delay: 0,
        duration: 2000,
        byParagraph: false,
      },
    ]);
    expect(animationsWithDefaults("lots")).toEqual([]);
  });

  it("keeps a duplicated slide's animations on its own copies of the boxes", () => {
    const { doc, slideId, ids } = slideWith((ids) => [step(ids[0], "fade")]);
    const copy = duplicateSlide(doc, slideId)!;
    const slide = readDeck(doc).slides.find((s) => s.id === copy)!;
    expect(slide.animations).toHaveLength(1);
    expect(slide.animations[0].elementId).not.toBe(ids[0]);
    expect(slide.elements[0].id).toBe(slide.animations[0].elementId);
  });
});

describe("when steps play", () => {
  it("groups steps into clicks and times with- and after-previous steps", () => {
    const { slide, ids } = slideWith(([a, b]) => [
      step(a, "fade", { trigger: "withPrevious", duration: 500 }),
      step(b, "fade", { trigger: "afterPrevious", delay: 250, duration: 500 }),
      step(a, "pulse", { duration: 1000 }),
      step(b, "spin", { trigger: "withPrevious", delay: 100, duration: 300 }),
    ]);
    const clicks = timeline(slide);
    expect(clicks.map((c) => [c.onClick, c.duration])).toEqual([
      [false, 1250],
      [true, 1000],
    ]);
    expect(clicks[0].parts.map((p) => [p.elementId, p.start, p.end])).toEqual([
      [ids[0], 0, 500],
      [ids[1], 750, 1250],
    ]);
    expect(clicks[1].parts.map((p) => [p.start, p.end])).toEqual([
      [0, 1000],
      [100, 400],
    ]);
    expect(clickNumbers(slide)).toEqual([0, 0, 1, 1]);
  });

  it("brings text in a paragraph at a time, each on its own click", () => {
    const { slide } = slideWith(([box, text]) => [
      step(text, "appear", { byParagraph: true }),
      step(box, "pulse"),
    ]);
    const clicks = timeline(slide);
    expect(clicks).toHaveLength(4);
    expect(clicks.slice(0, 3).map((c) => c.parts[0].paragraph)).toEqual([
      0, 1, 2,
    ]);
    expect(clickNumbers(slide)).toEqual([1, 4]);
  });
});

describe("motion", () => {
  it("hides a box until its entrance and fades it in on the way", () => {
    const { slide, ids } = slideWith(([a]) => [
      step(a, "fade", { duration: 1000 }),
    ]);
    expect(slideMotion(slide, 0, -1)[ids[0]].box.hidden).toBe(true);
    expect(slideMotion(slide, 0, 500)[ids[0]].box.opacity).toBeCloseTo(0.5);
    expect(slideMotion(slide, 0, 1000)[ids[0]].box).toMatchObject({
      hidden: false,
      opacity: 1,
    });
    // A transition brings the slide in without the box.
    expect(slideAtStart(slide).elements.map((el) => el.id)).toEqual([ids[1]]);
  });

  it("takes a box out with its exit, and shows paragraphs one by one", () => {
    const { slide, ids } = slideWith(([a, text]) => [
      step(a, "flyOut", { option: "left" }),
      step(text, "appear", { byParagraph: true }),
    ]);
    expect(slideMotion(slide, 0, -1)[ids[0]].box.hidden).toBeFalsy();
    expect(slideMotion(slide, 1, -1)[ids[0]].box.hidden).toBe(true);
    const shown = (click: number) =>
      slideMotion(slide, click, -1)[ids[1]].paragraphs!.filter((p) => !p.hidden)
        .length;
    expect([1, 2, 3, 4].map(shown)).toEqual([0, 1, 2, 3]);
  });
});

describe("PowerPoint timing", () => {
  it("writes the XML PowerPoint itself saves for one Appear on click", () => {
    const { slide, ids } = slideWith(([a]) => [step(a, "appear")]);
    // Copied from a deck PowerPoint saved.
    expect(
      timingXml(slide, new Map([[ids[0], [{ spid: 2, text: true }]]])),
    ).toBe(
      '<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst><p:par><p:cTn id="3" fill="hold"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst><p:childTnLst><p:par><p:cTn id="4" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst><p:par><p:cTn id="5" presetID="1" presetClass="entr" presetSubtype="0" fill="hold" grpId="0" nodeType="clickEffect"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst><p:set><p:cBhvr><p:cTn id="6" dur="1" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn><p:tgtEl><p:spTgt spid="2"/></p:tgtEl><p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn><p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst><p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst></p:seq></p:childTnLst></p:cTn></p:par></p:tnLst><p:bldLst><p:bldP spid="2" grpId="0" animBg="1"/></p:bldLst></p:timing>',
    );
  });

  it("writes nothing for a slide with no animations", () => {
    const { slide } = slideWith(() => []);
    expect(timingXml(slide, new Map())).toBe("");
  });

  it("targets each box by the id PowerPoint reads, even after speaker notes", async () => {
    const { doc, slideId, ids } = slideWith(([a, b]) => [
      step(a, "fade"),
      step(b, "wipe"),
    ]);
    setNotes(doc, slideId, "Say hello");
    const zip = await JSZip.loadAsync(await exportPptx(readDeck(doc)));
    const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
    // The boxes' shapes, in order, after the slide's own group.
    const shapes = [...xml.matchAll(/<p:cNvPr id="(\d+)"/g)]
      .map((m) => m[1])
      .slice(1);
    expect(shapes).toHaveLength(ids.length);
    const targets = [...xml.matchAll(/<p:spTgt spid="(\d+)"/g)].map(
      (m) => m[1],
    );
    expect([...new Set(targets)]).toEqual(shapes);
    // The timing sits after the color mapping, where the schema wants it.
    expect(xml).toMatch(
      /<\/p:clrMapOvr><p:timing>[\s\S]*<\/p:timing><\/p:sld>$/,
    );
  });

  it("reads every effect and option back from an exported file", async () => {
    const doc = new Y.Doc();
    const every: AnimationStep[] = [];
    for (const effect of EFFECT_TYPES) {
      const options = EFFECTS[effect].options.map(([o]) => o);
      for (const option of options.length ? options : [""]) {
        const slideId = addSlide(doc);
        const box = addElement(doc, slideId, { type: "rect" })!;
        const s = step(box, effect, { option, duration: 750 });
        every.push(s);
        setAnimations(doc, slideId, [s]);
      }
    }
    const back = await readPptx(await exportPptx(readDeck(doc)), fakeSave);
    expect(back.skipped.animation).toBeUndefined();
    expect(
      back.slides.map((s) =>
        s.animations.map(({ effect, option, duration }) => ({
          effect,
          option,
          duration,
        })),
      ),
    ).toEqual(
      every.map(({ effect, option }) => [
        {
          effect,
          option,
          // PowerPoint holds a transparency until the slide ends.
          duration:
            EFFECTS[effect].duration && effect !== "transparency"
              ? 750
              : EFFECTS[effect].duration,
        },
      ]),
    );
  });

  it("reads triggers, delays and paragraph builds back onto the right boxes", async () => {
    const { doc } = slideWith(([a, text]) => [
      step(a, "fade", { trigger: "withPrevious", duration: 500 }),
      step(text, "flyIn", {
        option: "left",
        trigger: "afterPrevious",
        delay: 250,
        byParagraph: true,
      }),
      step(a, "colorPulse", { color: "#c00000" }),
      step(a, "flyOut", { option: "right", trigger: "withPrevious" }),
    ]);
    const deck = readDeck(doc);
    const back = await readPptx(await exportPptx(deck), fakeSave);
    const [slide] = back.slides;
    const index = (id: string) =>
      slide.elements.findIndex((el) => el.id === id);
    expect(
      slide.animations.map((s) => ({
        ...s,
        id: "",
        elementId: String(index(s.elementId)),
      })),
    ).toEqual(
      deck.slides[0].animations.map((s) => ({
        ...s,
        id: "",
        elementId: String(
          deck.slides[0].elements.findIndex((el) => el.id === s.elementId),
        ),
      })),
    );
  });
});

describe("animation lint", () => {
  const messages = (slide: Slide) =>
    lintAnimations(slide, 1).map((i) => i.message);

  it("flags a step on a deleted box and an exit with no entrance", () => {
    const { slide, ids } = slideWith(([a]) => [
      step(a, "fadeOut", { trigger: "withPrevious" }),
      step("gone", "fade"),
    ]);
    expect(messages(slide)).toEqual([
      "Animation 1 takes the box out as the slide starts, with no entrance, so no one sees it. Start it on click, or give the box an entrance first.",
      "Animation 2 is for a box that's no longer on the slide.",
    ]);
    expect(lintAnimations(slide, 1)[0].elementId).toBe(ids[0]);
  });

  it("flags an entrance on a box that's showing and text coming in over another box", () => {
    const { slide } = slideWith(([a, text]) => [
      step(a, "flyOut"),
      step(a, "flyOut"),
      step(text, "fade"),
      step(a, "fade", { trigger: "withPrevious" }),
      step(a, "fade"),
    ]);
    // Move the box under the text so they share a spot.
    const moved = {
      ...slide,
      elements: slide.elements.map((el, i) =>
        i === 0 ? { ...el, x: 450, y: 320 } : el,
      ),
    };
    expect(messages(moved)).toEqual([
      "Animation 2 takes out a box that has already left.",
      "Animation 5 brings in a box that's already showing.",
      "Animation 4 plays over the same spot as animation 3 at the same moment, so the text is hard to read. Start one after the other.",
    ]);
  });

  it("is quiet for text built in together with the card it sits on", () => {
    const { slide } = slideWith(([card, text]) => [
      step(card, "floatIn"),
      step(text, "fade", { trigger: "withPrevious" }),
    ]);
    const onCard = {
      ...slide,
      elements: slide.elements.map((el, i) => {
        const t = slide.elements[1];
        return i === 0
          ? {
              ...el,
              text: "",
              x: t.x - 20,
              y: t.y - 20,
              w: t.w + 40,
              h: t.h + 40,
            }
          : el;
      }),
    };
    expect(messages(onCard)).toEqual([]);
    // A card that only partly covers the text still makes it hard to read.
    const partly = {
      ...onCard,
      elements: onCard.elements.map((el, i) =>
        i === 0 ? { ...el, w: el.w / 2 } : el,
      ),
    };
    expect(messages(partly)).toHaveLength(1);
  });

  it("is quiet for a slide built up one box at a time", () => {
    const { slide } = slideWith(([a, text]) => [
      step(a, "fade"),
      step(text, "wipe", { byParagraph: true }),
    ]);
    expect(messages(slide)).toEqual([]);
  });
});

describe("agents and animations", () => {
  const decks = memoryDecks();
  let mcp: Awaited<ReturnType<typeof startMcpOnly>>;
  beforeAll(async () => {
    mcp = await startMcpOnly(decks);
  });
  afterAll(() => mcp.close());

  type ReadDeck = {
    slides: {
      id: string;
      animations: AnimationStep[];
      boxes: { id: string; version: string }[];
    }[];
  };
  interface Frames {
    steps: { boxId: string; effect: string; click: number }[];
    frames: { percent: number; boxes: { boxId: string; shown: boolean }[] }[];
  }
  const frames = async (
    client: Awaited<ReturnType<typeof connectAgent>>,
    args: Record<string, unknown>,
  ) => {
    const result = await client.callTool({
      name: "render_motion_frames",
      arguments: args,
    });
    const content = result.content as { text: string }[];
    return {
      isError: result.isError,
      data: JSON.parse(content[0].text) as Frames,
      svgs: content.slice(1).map((c) => c.text),
    };
  };

  it("proposes animations, which change nothing until a person accepts", async () => {
    const client = await connectAgent(mcp.url);
    const deck = "animations-propose";
    const { slides } = await callJson<ReadDeck>(client, "read_deck", { deck });
    const [title, body] = slides[0].boxes;
    await callJson(client, "propose_slide_animations", {
      deck,
      summary: "Bring the slide in a box at a time",
      slideId: slides[0].id,
      animations: [
        { boxId: title.id, effect: "fade", trigger: "withPrevious" },
        { boxId: body.id, effect: "flyIn", option: "left", byParagraph: true },
      ],
    });
    const doc = decks.docs.get(deck)!;
    expect(readDeck(doc).slides[0].animations).toEqual([]);
    const [proposal] = listProposals(doc);
    expect(proposal.op).toMatchObject({
      kind: "setAnimations",
      slideId: slides[0].id,
      animations: [
        { elementId: title.id, effect: "fade", trigger: "withPrevious" },
        { elementId: body.id, effect: "flyIn", option: "left" },
      ],
    });
  });

  it("refuses an option the effect doesn't have", async () => {
    const client = await connectAgent(mcp.url);
    const deck = "animations-bad";
    const { slides } = await callJson<ReadDeck>(client, "read_deck", { deck });
    const result = await client.callTool({
      name: "propose_slide_animations",
      arguments: {
        deck,
        summary: "Fly sideways",
        slideId: slides[0].id,
        animations: [
          { boxId: slides[0].boxes[0].id, effect: "flyIn", option: "up" },
        ],
      },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain(
      "Use one of: bottom, left, right, top",
    );
  });

  it("animates boxes a change set adds, by their refs", async () => {
    const client = await connectAgent(mcp.url);
    const deck = "animations-set";
    const { slides } = await callJson<ReadDeck>(client, "read_deck", { deck });
    const edits = [
      {
        kind: "add_box",
        slideId: slides[0].id,
        box: { type: "rect", x: 600, y: 380, w: 200, h: 100 },
        ref: "badge",
      },
      {
        kind: "set_animations",
        slideId: slides[0].id,
        animations: [{ boxId: "badge", effect: "zoom" }],
      },
    ];
    // A dry run shows the box out at the start and in at the end.
    const dry = await frames(client, { deck, slide: 1, edits, at: [0, 100] });
    expect(dry.isError).toBeFalsy();
    expect(dry.data.steps).toMatchObject([{ effect: "zoom", click: 1 }]);
    expect(dry.data.frames.map((f) => f.boxes[0].shown)).toEqual([false, true]);
    expect(dry.svgs).toHaveLength(2);
    expect(dry.svgs[0]).toContain("<svg");

    await callJson(client, "propose_change_set", {
      deck,
      summary: "Add a badge that zooms in",
      edits,
    });
    const doc = decks.docs.get(deck)!;
    const [proposal] = listProposals(doc);
    if (proposal.op.kind !== "changeSet") throw new Error("not a set");
    const [add, animate] = proposal.op.ops;
    expect(add).toMatchObject({ kind: "addElement", ref: "badge" });
    expect(animate).toMatchObject({
      kind: "setAnimations",
      animations: [{ elementId: "badge", effect: "zoom" }],
    });
  });

  it("refuses to animate a box before the edit that adds it", async () => {
    const client = await connectAgent(mcp.url);
    const deck = "animations-order";
    const { slides } = await callJson<ReadDeck>(client, "read_deck", { deck });
    const result = await client.callTool({
      name: "propose_change_set",
      arguments: {
        deck,
        summary: "Out of order",
        edits: [
          {
            kind: "set_animations",
            slideId: slides[0].id,
            animations: [{ boxId: "later", effect: "fade" }],
          },
          {
            kind: "add_box",
            slideId: slides[0].id,
            box: { type: "rect" },
            ref: "later",
          },
        ],
      },
    });
    expect(result.isError).toBe(true);
  });

  it("draws a pending proposal's animations, and says what it can't draw", async () => {
    const client = await connectAgent(mcp.url);
    const deck = "animations-pending";
    const { slides } = await callJson<ReadDeck>(client, "read_deck", { deck });
    const [title] = slides[0].boxes;
    const { proposalId } = await callJson<{ proposalId: string }>(
      client,
      "propose_slide_animations",
      {
        deck,
        summary: "Fade the title in",
        slideId: slides[0].id,
        animations: [{ boxId: title.id, effect: "fade" }],
      },
    );
    const pending = await frames(client, {
      deck,
      slide: 1,
      proposalId,
      at: [0, 100],
    });
    expect(pending.isError).toBeFalsy();
    expect(pending.data.steps).toMatchObject([
      { boxId: title.id, effect: "fade" },
    ]);
    expect(pending.data.frames.map((f) => f.boxes[0].shown)).toEqual([
      false,
      true,
    ]);
    // Drawing it changed nothing.
    expect(readDeck(decks.docs.get(deck)!).slides[0].animations).toEqual([]);

    const refused = async (args: Record<string, unknown>) => {
      const result = await client.callTool({
        name: "render_motion_frames",
        arguments: { deck, slide: 1, ...args },
      });
      expect(result.isError).toBe(true);
      return (result.content as { text: string }[])[0].text;
    };
    const edits = [
      {
        kind: "set_animations",
        slideId: slides[0].id,
        animations: [{ boxId: title.id, effect: "fade" }],
      },
    ];
    expect(await refused({ proposalId, edits })).toBe(
      "Give proposalId or edits, not both.",
    );
    expect(await refused({ proposalId: "nope" })).toBe("No such proposal.");
    expect(await refused({ edits: [{ kind: "teleport" }] })).toBeTruthy();
    expect(
      await refused({
        edits: [
          {
            kind: "update_box",
            boxId: title.id,
            baseVersion: "00000000",
            changes: { text: "Old" },
          },
        ],
      }),
    ).toContain("after you read it");
    expect(await refused({ slide: 99 })).toBe("There is no slide 99.");
  });

  it("lists the effects and draws a slide's transition", async () => {
    const client = await connectAgent(mcp.url);
    const listed = await callJson<{
      effects: { effect: string; class: string }[];
      triggers: string[];
    }>(client, "list_animations");
    expect(listed.effects.map((e) => e.effect)).toEqual(EFFECT_TYPES);
    expect(listed.triggers).toEqual([
      "onClick",
      "withPrevious",
      "afterPrevious",
    ]);
    const shown = await frames(client, {
      deck: "animations-transition",
      slide: 2,
      what: "transition",
      at: [50],
    });
    expect(shown.isError).toBeFalsy();
    expect(shown.svgs).toHaveLength(1);
    expect(shown.svgs[0]).toContain("<svg");
  });
});
