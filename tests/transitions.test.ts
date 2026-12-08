import JSZip from "jszip";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { morphFrame, transitionPlan } from "../src/shared/transitionFrames";
import { exportPptx } from "../src/server/export";
import {
  addElement,
  addSlide,
  duplicateSlide,
  findSlide,
  moveSlide,
  readDeck,
  setTransition,
  setTransitionEverywhere,
  slidesArray,
} from "../src/shared/deck";
import { readPptx } from "../src/shared/importPptx";
import { listProposals } from "../src/shared/proposals";
import { restoreVersion, saveVersion } from "../src/shared/versions";
import { slideTransition, transitionXml } from "../src/shared/transitionXml";
import {
  defaultTransition,
  describeTransition,
  morphPairs,
  type Transition,
  TRANSITION_TYPES,
  TRANSITIONS,
  type TransitionType,
  transitionWithDefaults,
} from "../src/shared/transitions";
import { parseXml } from "../src/shared/xml";
import { callJson, connectAgent, memoryDecks, startMcpOnly } from "./helpers";

const fakeSave = async () => "/api/images/x.png";

function every(): Transition[] {
  return TRANSITION_TYPES.flatMap((type) => {
    const options = TRANSITIONS[type].options.map(([o]) => o);
    return (options.length ? options : [""]).map((option) =>
      transitionWithDefaults({ type, option, duration: 1500 }),
    );
  });
}

describe("transitions in the deck", () => {
  it("reads a slide made before transitions as having none", () => {
    const doc = new Y.Doc();
    const id = addSlide(doc);
    expect(findSlide(doc, id)!.slide.has("transition")).toBe(false);
    expect(readDeck(doc).slides[0].transition).toEqual({
      type: "none",
      option: "",
      duration: 0,
    });
  });

  it("sets a transition in one transaction and reads it back", () => {
    const doc = new Y.Doc();
    const id = addSlide(doc);
    let transactions = 0;
    doc.on("afterTransaction", () => transactions++);
    setTransition(doc, id, {
      type: "cube",
      option: "u",
      duration: 1250,
    });
    expect(transactions).toBe(1);
    expect(readDeck(doc).slides[0].transition).toEqual({
      type: "cube",
      option: "u",
      duration: 1250,
    });
  });

  it("reads anything that isn't a transition as none, and fixes bad options", () => {
    expect(transitionWithDefaults("cube").type).toBe("none");
    expect(transitionWithDefaults({ type: "teleport" }).type).toBe("none");
    expect(
      transitionWithDefaults({ type: "push", option: "sideways" }),
    ).toEqual({ type: "push", option: "l", duration: 1000 });
    expect(
      transitionWithDefaults({ type: "fade", duration: Infinity }).duration,
    ).toBe(700);
    expect(
      transitionWithDefaults({ type: "fade", duration: 10 ** 9 }).duration,
    ).toBe(59_990);
    const custom = transitionWithDefaults({
      type: "custom3d",
      custom: { rotateY: 5000, fallback: "none", depth: "far" },
    }).custom!;
    expect(custom.rotateY).toBe(720);
    expect(custom.fallback).toBe("flip");
    expect(custom.depth).toBe(-200);
  });

  it("keeps the transition through duplicate, move, apply to all and restore", () => {
    const doc = new Y.Doc();
    const a = addSlide(doc);
    addSlide(doc);
    setTransition(doc, a, defaultTransition("vortex"));
    const copy = duplicateSlide(doc, a)!;
    moveSlide(doc, a, 2);
    const byId = (id: string) =>
      readDeck(doc).slides.find((s) => s.id === id)!.transition.type;
    expect(byId(a)).toBe("vortex");
    expect(byId(copy)).toBe("vortex");

    const version = saveVersion(doc, "with vortex", "Jordan");
    setTransitionEverywhere(doc, defaultTransition("fade"));
    expect(
      readDeck(doc).slides.every((s) => s.transition.type === "fade"),
    ).toBe(true);
    restoreVersion(doc, version, "Jordan");
    expect(byId(a)).toBe("vortex");
  });

  it("applies a transition to every slide past an entry that isn't one", () => {
    const doc = new Y.Doc();
    addSlide(doc);
    // Any client can write one of these into the list.
    slidesArray(doc).push(["junk" as never]);
    addSlide(doc);
    setTransitionEverywhere(doc, defaultTransition("fade"));
    expect(readDeck(doc).slides.map((s) => s.transition.type)).toEqual([
      "fade",
      "fade",
    ]);
  });

  it("says what a transition is, and what PowerPoint plays for a custom one", () => {
    expect(describeTransition(defaultTransition("push"))).toBe(
      "Push, from right, 1 s",
    );
    expect(describeTransition(defaultTransition("custom3d"))).toBe(
      "Custom 3D, 1.5 s, plays as Flip in PowerPoint",
    );
  });
});

// What PowerPoint itself wrote for each, set over COM and saved, with
// p14:dur="1500".
const POWERPOINT: [string, TransitionType, string][] = [
  ['<p:fade thruBlk="1"/>', "fade", "black"],
  ["<p:fade/>", "fade", "smooth"],
  ['<p:cut thruBlk="1"/>', "cut", "black"],
  ["<p:push/>", "push", "l"],
  ['<p:push dir="u"/>', "push", "u"],
  ['<p:wipe dir="d"/>', "wipe", "d"],
  ["<p:split/>", "split", "horz-out"],
  ['<p:split orient="vert" dir="in"/>', "split", "vert-in"],
  ['<p:cover dir="rd"/>', "cover", "rd"],
  ['<p:pull dir="lu"/>', "pull", "lu"],
  ['<p:randomBar dir="vert"/>', "randomBar", "vert"],
  ['<p:zoom dir="in"/>', "zoom", "in"],
  ["<p:circle/>", "circle", ""],
  ["<p:diamond/>", "diamond", ""],
  ["<p:plus/>", "plus", ""],
  ['<p:wheel spokes="8"/>', "wheel", "8"],
  ["<p:wheel/>", "wheel", "4"],
  ['<p:strips dir="ld"/>', "strips", "ld"],
  ['<p:checker dir="vert"/>', "checker", "vert"],
  ['<p:comb dir="vert"/>', "comb", "vert"],
  ["<p:dissolve/>", "dissolve", ""],
  ["<p:newsflash/>", "newsflash", ""],
  ["<p:wedge/>", "wedge", ""],
  ["<p:random/>", "random", ""],
  ['<p14:vortex dir="u"/>', "vortex", "u"],
  ["<p14:ripple/>", "ripple", "center"],
  ['<p14:ripple dir="ru"/>', "ripple", "ru"],
  ['<p14:glitter dir="u" pattern="hexagon"/>', "glitter", "hexagon-u"],
  ["<p14:glitter/>", "glitter", "diamond-l"],
  ["<p14:honeycomb/>", "honeycomb", ""],
  ["<p14:prism/>", "cube", "l"],
  ['<p14:prism dir="r" isContent="1"/>', "rotate", "r"],
  ['<p14:prism dir="d" isInverted="1"/>', "box", "d"],
  ['<p14:prism dir="u" isContent="1" isInverted="1"/>', "orbit", "u"],
  ['<p14:doors dir="vert"/>', "doors", "vert"],
  ["<p14:window/>", "window", "horz"],
  ['<p14:flythrough dir="out" hasBounce="1"/>', "flythrough", "out-bounce"],
  ["<p14:flythrough/>", "flythrough", "in"],
  ['<p14:shred pattern="rectangle" dir="out"/>', "shred", "rectangle-out"],
  ['<p14:reveal thruBlk="1" dir="r"/>', "reveal", "black-r"],
  ['<p14:gallery dir="l"/>', "gallery", "l"],
  ['<p14:conveyor dir="r"/>', "conveyor", "r"],
  ['<p14:ferris dir="l"/>', "ferris", "l"],
  ['<p14:switch dir="r"/>', "switch", "r"],
  ['<p14:flip dir="l"/>', "flip", "l"],
  ['<p14:pan dir="d"/>', "pan", "d"],
  ['<p14:warp dir="in"/>', "warp", "in"],
  ["<p14:flash/>", "flash", ""],
  ['<p14:wheelReverse spokes="1"/>', "wheelReverse", ""],
  ['<p15:prstTrans prst="curtains"/>', "curtains", ""],
  ['<p15:prstTrans prst="wind" invX="1"/>', "wind", "l"],
  ['<p15:prstTrans prst="wind"/>', "wind", "r"],
  ['<p15:prstTrans prst="airplane"/>', "airplane", "r"],
  ['<p15:prstTrans prst="origami" invX="1"/>', "origami", "l"],
  ['<p15:prstTrans prst="pageCurlDouble" invX="1"/>', "pageCurlDouble", "r"],
  ['<p15:prstTrans prst="pageCurlSingle"/>', "pageCurlSingle", "l"],
  ['<p15:prstTrans prst="fallOver"/>', "fallOver", "l"],
  ['<p15:prstTrans prst="drape" invX="1"/>', "drape", "r"],
  ['<p15:prstTrans prst="peelOff"/>', "peelOff", "l"],
  ['<p15:prstTrans prst="fracture"/>', "fracture", ""],
  ['<p15:prstTrans prst="crush"/>', "crush", ""],
  ['<p15:prstTrans prst="prestige"/>', "prestige", ""],
  ['<p159:morph option="byObject"/>', "morph", "byObject"],
  ['<p159:morph option="byChar"/>', "morph", "byChar"],
];

const MC =
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"';
const P14 =
  'xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main"';

describe("transitions in PowerPoint's XML", () => {
  it("writes each transition as PowerPoint does, and reads PowerPoint's back", () => {
    for (const [xml, type, option] of POWERPOINT) {
      const t = transitionWithDefaults({ type, option, duration: 1500 });
      expect(transitionXml(t), `${type} ${option}`).toContain(
        `p14:dur="1500">${xml}</p:transition></mc:Choice>`,
      );
      const slide = parseXml(
        `<p:sld><p:transition spd="slow" p14:dur="1500">${xml}</p:transition></p:sld>`,
      ).children[0];
      expect(slideTransition(slide), xml).toEqual(t);
    }
  });

  it("wraps each one the way PowerPoint does, byte for byte", () => {
    const fade = transitionWithDefaults({
      type: "fade",
      option: "black",
      duration: 1500,
    });
    expect(transitionXml(fade)).toBe(
      `<mc:AlternateContent ${MC}><mc:Choice ${P14} Requires="p14"><p:transition spd="slow" p14:dur="1500"><p:fade thruBlk="1"/></p:transition></mc:Choice><mc:Fallback><p:transition spd="slow"><p:fade thruBlk="1"/></p:transition></mc:Fallback></mc:AlternateContent>`,
    );
    const vortex = transitionWithDefaults({ type: "vortex", duration: 1500 });
    expect(transitionXml(vortex)).toBe(
      `<mc:AlternateContent ${MC}><mc:Choice ${P14} Requires="p14"><p:transition spd="slow" p14:dur="1500"><p14:vortex/></p:transition></mc:Choice><mc:Fallback><p:transition spd="slow"><p:fade/></p:transition></mc:Fallback></mc:AlternateContent>`,
    );
    const curtains = transitionWithDefaults({
      type: "curtains",
      duration: 1500,
    });
    expect(transitionXml(curtains)).toBe(
      `<mc:AlternateContent ${MC}><mc:Choice xmlns:p15="http://schemas.microsoft.com/office/powerpoint/2012/main" Requires="p15"><p:transition spd="slow" ${P14} p14:dur="1500"><p15:prstTrans prst="curtains"/></p:transition></mc:Choice><mc:Fallback><p:transition spd="slow"><p:fade/></p:transition></mc:Fallback></mc:AlternateContent>`,
    );
    const morph = transitionWithDefaults({ type: "morph", duration: 2000 });
    expect(transitionXml(morph)).toBe(
      `<mc:AlternateContent ${MC}><mc:Choice xmlns:p159="http://schemas.microsoft.com/office/powerpoint/2015/09/main" Requires="p159"><p:transition spd="slow" ${P14} p14:dur="2000"><p159:morph option="byObject"/></p:transition></mc:Choice><mc:Fallback><p:transition spd="slow"><p:fade/></p:transition></mc:Fallback></mc:AlternateContent>`,
    );
  });

  it("gives the speed PowerPoint gives each length", () => {
    const spd = (duration: number) =>
      /<p:transition( spd="\w+")? p14/.exec(
        transitionXml(transitionWithDefaults({ type: "cut", duration })),
      )![1] ?? "";
    expect([300, 500, 600, 750, 900, 2000].map(spd)).toEqual([
      "",
      "",
      ' spd="med"',
      ' spd="med"',
      ' spd="slow"',
      ' spd="slow"',
    ]);
    expect(transitionXml(defaultTransition("none"))).toBe("");
  });

  it("reads a slide with only the old-style transition, and one it doesn't know", () => {
    const old = parseXml(
      '<p:sld><p:transition spd="med"><p:push dir="d"/></p:transition></p:sld>',
    ).children[0];
    expect(slideTransition(old)).toEqual({
      type: "push",
      option: "d",
      duration: 750,
    });
    // A newer transition Redline doesn't know falls back to PowerPoint's
    // own fallback.
    const unknown = parseXml(
      '<p:sld><mc:AlternateContent><mc:Choice Requires="p99"><p:transition><p99:teleport/></p:transition></mc:Choice><mc:Fallback><p:transition spd="slow"><p:fade/></p:transition></mc:Fallback></mc:AlternateContent></p:sld>',
    ).children[0];
    expect(slideTransition(unknown).type).toBe("fade");
  });

  it("puts the transition where the schema wants it in each exported slide", async () => {
    const doc = new Y.Doc();
    for (const t of every()) setTransition(doc, addSlide(doc), t);
    const zip = await JSZip.loadAsync(await exportPptx(readDeck(doc)));
    const count = every().length;
    for (let i = 1; i <= count; i++) {
      const xml = await zip.file(`ppt/slides/slide${i}.xml`)!.async("string");
      const t = every()[i - 1];
      if (t.type === "none") {
        expect(xml).not.toContain("transition");
        continue;
      }
      // After the color mapping, and the slide's last element.
      expect(xml).toMatch(
        /<\/p:clrMapOvr><mc:AlternateContent [^>]*>[\s\S]*<\/mc:AlternateContent><\/p:sld>$/,
      );
      const root = parseXml(xml).children.find((c) => c.name === "p:sld")!;
      expect(root.children.map((c) => c.name)).toEqual([
        "p:cSld",
        "p:clrMapOvr",
        "mc:AlternateContent",
      ]);
    }
  });
});

describe("transitions through a round trip", () => {
  it("gets back every transition and option it exported", async () => {
    const doc = new Y.Doc();
    const all = [
      ...every(),
      transitionWithDefaults({
        type: "custom3d",
        duration: 1800,
        custom: {
          rotateX: 20,
          rotateY: -120,
          rotateZ: 10,
          depth: -400,
          fallback: "cube",
        },
      }),
    ];
    for (const t of all) setTransition(doc, addSlide(doc), t);
    const back = await readPptx(await exportPptx(readDeck(doc)), fakeSave);
    expect(back.slides.map((s) => s.transition)).toEqual(all);
  });

  it("exports a custom 3D transition as the PowerPoint one it names", () => {
    const xml = transitionXml(
      transitionWithDefaults({
        type: "custom3d",
        custom: { fallback: "gallery" },
      }),
    );
    expect(xml).toContain('<p14:gallery dir="r"/><p:extLst>');
    expect(xml).toContain('<mc:Fallback><p:transition spd="slow"><p:fade/>');
  });

  it("names boxes so PowerPoint's Morph pairs the ones Redline does", async () => {
    const doc = new Y.Doc();
    const a = addSlide(doc);
    addElement(doc, a, { type: "rect", name: "Hero", x: 10 });
    addElement(doc, a, { type: "text", text: "Same words", x: 10 });
    addElement(doc, a, { type: "ellipse", x: 10 });
    const b = duplicateSlide(doc, a)!;
    setTransition(doc, b, defaultTransition("morph"));
    const deck = readDeck(doc);
    const zip = await JSZip.loadAsync(await exportPptx(deck));
    const names = async (i: number) =>
      [
        ...(
          await zip.file(`ppt/slides/slide${i}.xml`)!.async("string")
        ).matchAll(/<p:cNvPr id="\d+" name="([^"]*)"/g),
      ].map((m) => m[1]);
    const first = await names(1);
    expect(first.slice(1, 3)).toEqual([
      "!!Hero",
      `!!${deck.slides[0].elements[1].id}`,
    ]);
    expect(await names(2)).toEqual(first);

    const back = await readPptx(await exportPptx(deck), fakeSave);
    expect(back.slides[1].transition.type).toBe("morph");
    expect(back.slides[1].elements[0].name).toBe("Hero");
    expect(back.slides[0].elements[1].name).toBe(
      back.slides[1].elements[1].name,
    );
  });
});

describe("playing transitions", () => {
  // Only the numbers may change from frame to frame, or the browser can't
  // blend one keyframe into the next.
  const shape = (css: string) => css.replace(/-?\d+(\.\d+)?/g, "#");

  it("plans every transition so its frames blend, with no bad numbers", () => {
    for (const t of [...every(), defaultTransition("custom3d")]) {
      const plan = transitionPlan(t, 960, 7);
      const first = plan.frame(0);
      expect(first).toHaveLength(plan.layers.length);
      for (let i = 0; i <= 20; i++) {
        const frame = plan.frame(i / 20);
        frame.forEach((f, j) => {
          const label = `${t.type} ${t.option} layer ${j}`;
          expect(shape(f.transform), label).toBe(shape(first[j].transform));
          expect(shape(f.clipPath), label).toBe(shape(first[j].clipPath));
          expect(shape(f.filter), label).toBe(shape(first[j].filter));
          expect(`${f.transform}${f.clipPath}${f.filter}`, label).not.toMatch(
            /NaN|Infinity|e-|e\+/,
          );
          expect(Number.isFinite(f.opacity), label).toBe(true);
        });
      }
      // Something of the new slide is drawn.
      expect(
        plan.layers.some((l) => l.show === "to"),
        t.type,
      ).toBe(true);
    }
  });

  it("pairs boxes for Morph by name, then by type and text", () => {
    const doc = new Y.Doc();
    const a = addSlide(doc);
    const b = addSlide(doc);
    addElement(doc, a, { type: "rect", name: "Card", x: 0 });
    addElement(doc, a, { type: "text", text: "Hello", x: 0 });
    addElement(doc, a, { type: "text", text: "Only here" });
    addElement(doc, b, { type: "text", text: "Hello", x: 300 });
    addElement(doc, b, {
      type: "ellipse",
      name: "Card",
      x: 600,
      fill: "#000000",
    });
    const [from, to] = readDeck(doc).slides;
    const pairs = morphPairs(from, to);
    expect(pairs.map(([x, y]) => [x.type, y.type])).toEqual([
      ["rect", "ellipse"],
      ["text", "text"],
    ]);

    const halfway = morphFrame(from, to, 0.5);
    const card = halfway.moving.elements.find((el) => el.name === "Card")!;
    expect(card.x).toBe(300);
    expect(card.fill).toBe("#283e80");
    expect(halfway.leaving.elements.map((el) => el.text)).toEqual([
      "Only here",
    ]);
    expect(halfway.leavingOpacity).toBeCloseTo(0.5);
  });
});

describe("agents and transitions", () => {
  const decks = memoryDecks();
  let mcp: Awaited<ReturnType<typeof startMcpOnly>>;
  beforeAll(async () => {
    mcp = await startMcpOnly(decks);
  });
  afterAll(() => mcp.close());

  type ReadDeck = {
    slides: {
      id: string;
      transition: Transition;
      boxes: { id: string; version: string; name: string }[];
    }[];
  };

  it("proposes a transition, which changes nothing until a person accepts", async () => {
    const client = await connectAgent(mcp.url);
    const deck = "transition-propose";
    const { slides } = await callJson<ReadDeck>(client, "read_deck", { deck });
    expect(slides[1].transition.type).toBe("none");
    await callJson(client, "propose_slide_transition", {
      deck,
      summary: "Turn to the numbers like a cube",
      slideId: slides[1].id,
      type: "cube",
      option: "u",
      duration: 900,
    });
    const doc = decks.docs.get(deck)!;
    expect(readDeck(doc).slides[1].transition.type).toBe("none");
    const [proposal] = listProposals(doc);
    expect(proposal.op).toEqual({
      kind: "setTransition",
      slideId: slides[1].id,
      transition: { type: "cube", option: "u", duration: 900 },
      baseVersion: expect.any(String),
    });
  });

  it("takes an option by its name as well as PowerPoint's code", async () => {
    const client = await connectAgent(mcp.url);
    const deck = "transition-names";
    const { slides } = await callJson<ReadDeck>(client, "read_deck", { deck });
    // "l" is Push from the right: the code says which way the slide moves.
    for (const option of ["from right", "From Right", "fromRight", "l"])
      await callJson(client, "propose_slide_transition", {
        deck,
        summary: `Push ${option}`,
        slideId: slides[1].id,
        type: "push",
        option,
      });
    const doc = decks.docs.get(deck)!;
    expect(
      listProposals(doc).map(
        (p) => p.op.kind === "setTransition" && p.op.transition.option,
      ),
    ).toEqual(["l", "l", "l", "l"]);
  });

  it("refuses an option the type doesn't have", async () => {
    const client = await connectAgent(mcp.url);
    const deck = "transition-bad";
    const { slides } = await callJson<ReadDeck>(client, "read_deck", { deck });
    const result = await client.callTool({
      name: "propose_slide_transition",
      arguments: {
        deck,
        summary: "Push sideways",
        slideId: slides[0].id,
        type: "push",
        option: "sideways",
      },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain(
      '\\"from right\\" (\\"l\\"), \\"from bottom\\" (\\"u\\")',
    );
    const custom = await client.callTool({
      name: "propose_slide_transition",
      arguments: {
        deck,
        summary: "Spin",
        slideId: slides[0].id,
        type: "fade",
        custom: { rotateY: 90 },
      },
    });
    expect(custom.isError).toBe(true);
  });

  it("designs a Morph: a new slide with the same names, in one change set", async () => {
    const client = await connectAgent(mcp.url);
    const deck = "transition-morph";
    const { slides } = await callJson<ReadDeck>(client, "read_deck", { deck });
    const box = slides[0].boxes[0];
    await callJson(client, "propose_change_set", {
      deck,
      summary: "Morph the title to the corner",
      edits: [
        {
          kind: "update_box",
          boxId: box.id,
          baseVersion: box.version,
          changes: { name: "Title" },
        },
        { kind: "add_slide", position: 2, ref: "moved" },
        {
          kind: "add_box",
          slideId: "moved",
          box: {
            type: "text",
            text: "Moved",
            name: "Title",
            x: 600,
            y: 400,
            w: 300,
            h: 80,
          },
        },
        { kind: "set_transition", slideId: "moved", type: "morph" },
      ],
    });
    const preview = await callJson<{ slides: { number: number }[] }>(
      client,
      "preview_proposal",
      { deck, proposalId: listProposals(decks.docs.get(deck)!)[0].id },
    );
    expect(preview.slides.length).toBeGreaterThan(0);
    const { transitions } = await callJson<{
      transitions: { type: string; options: { option: string }[] }[];
    }>(client, "list_transitions");
    expect(transitions.find((t) => t.type === "glitter")!.options).toHaveLength(
      8,
    );
    expect(transitions.map((t) => t.type)).toEqual(TRANSITION_TYPES);
    // Nothing reached the deck.
    expect(slidesArray(decks.docs.get(deck)!).length).toBe(slides.length);
  });
});
