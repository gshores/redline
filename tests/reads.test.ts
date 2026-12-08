import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { lintAnimations } from "../src/shared/animationLint";
import { EFFECT_TYPES } from "../src/shared/animations";
import {
  addElement,
  addSlide,
  addTable,
  cellName,
  type Deck,
  deleteElement,
  deleteSlide,
  dropCopies,
  duplicateElement,
  duplicateSlide,
  ELEMENT_KEYS,
  moveElement,
  moveSlide,
  readDeck,
  readTables,
  setAnimations,
  setBackground,
  setCell,
  setNotes,
  setTransition,
  shownSlides,
  type Slide,
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  type SlideElement,
  slidesArray,
  slideWithDefaults,
  tablesMap,
  updateElement,
  withDefaults,
} from "../src/shared/deck";
import type { AnimationStep } from "../src/shared/animations";
import type { Transition } from "../src/shared/transitions";
import { TRANSITION_TYPES } from "../src/shared/transitions";
import { checkLinks, linkNumber } from "../src/shared/links";
import type { LintIssue } from "../src/shared/lint";
import { layoutText, renderSlideSvg, TEXT_PADDING } from "../src/shared/render";
import { createUndoManager } from "../src/shared/undo";
import { seedDemoDeck } from "../src/shared/seed";
import { exportPptx } from "../src/server/export";
import { slideViews } from "../src/client/slideViews";
import { connectAgent, callJson, memoryDecks, startMcpOnly } from "./helpers";
import { type Rng, rng } from "./random";

// readDeck rebuilt every box on every read, and the editor linted and drew
// every slide again on every change. These are the old versions, verbatim,
// to check that the cached reads and the per-slide views give exactly the
// same as reading and checking everything afresh.

function elementToJSONBefore(el: Y.Map<unknown>): SlideElement {
  const json: Record<string, unknown> = { id: el.get("id") };
  for (const key of ELEMENT_KEYS) json[key] = el.get(key);
  return withDefaults(json as Partial<SlideElement>);
}

function firstOfEachIdBefore(items: Y.Map<unknown>[]): Y.Map<unknown>[] {
  const seen = new Set<unknown>();
  return items.filter((item) => {
    const id = item.get("id");
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

function readDeckBefore(doc: Y.Doc): Deck {
  const slides: Slide[] = [];
  for (const slide of shownSlides(doc)) {
    const elements = slide.get("elements");
    slides.push({
      ...slideWithDefaults({
        id: slide.get("id") as string,
        background: slide.get("background") as string,
        notes: slide.get("notes") as string,
        transition: slide.get("transition") as Transition,
        animations: slide.get("animations") as AnimationStep[],
      }),
      elements:
        elements instanceof Y.Array
          ? firstOfEachIdBefore(
              elements.toArray().filter((el) => el instanceof Y.Map),
            ).map(elementToJSONBefore)
          : [],
    });
  }
  return { slides, tables: readTables(doc) };
}

function drawnBox(el: SlideElement) {
  const turn = (el.rotation * Math.PI) / 180;
  const cos = Math.abs(Math.cos(turn));
  const sin = Math.abs(Math.sin(turn));
  const halfW = (el.w * cos + el.h * sin) / 2;
  const halfH = (el.w * sin + el.h * cos) / 2;
  const cx = el.x + el.w / 2;
  const cy = el.y + el.h / 2;
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    left: round(cx - halfW),
    top: round(cy - halfH),
    right: round(cx + halfW),
    bottom: round(cy + halfH),
  };
}

function lintDeckBefore(deck: Deck): LintIssue[] {
  const issues: LintIssue[] = [];
  deck.slides.forEach((slide, i) => {
    issues.push(...lintAnimations(slide, i + 1));
    for (const el of slide.elements) {
      const at = { slideId: slide.id, slideNumber: i + 1, elementId: el.id };
      checkLinks(deck, el).forEach((check, linkIndex) => {
        const { link, expected } = check;
        const table = deck.tables.find((t) => t.id === link.tableId);
        const source = `${table?.name ?? "a deleted table"} ${cellName(link.row, link.col)}`;
        const issue = { ...at, kind: "number" as const, linkIndex };
        if (expected === null)
          issues.push({
            ...issue,
            message: `A number here is linked to ${source}, which no longer exists.`,
          });
        else if (expected === "")
          issues.push({
            ...issue,
            message: `A number here is linked to ${source}, which is empty.`,
          });
        else if (check.unsure)
          issues.push({
            ...issue,
            message: `${source} is ${expected}, but it's not clear which of ${check.unsure.map((n) => `"${n.text}"`).join(", ")} should say so.`,
          });
        else if (!check.ok)
          issues.push({
            ...issue,
            expected,
            message: check.wrong
              ? `"${check.wrong.text}" doesn't match ${source}, which is ${expected}.`
              : `The number linked to ${source} isn't on the slide; it should be ${expected}.`,
          });
        for (const n of check.conflicts)
          issues.push({
            ...issue,
            message: `Also says "${n.text}", but ${source} is ${expected}.`,
          });
      });
      const drawn = drawnBox(el);
      if (
        drawn.left < 0 ||
        drawn.top < 0 ||
        drawn.right > SLIDE_WIDTH ||
        drawn.bottom > SLIDE_HEIGHT
      ) {
        issues.push({
          ...at,
          kind: "layout",
          message: "Box goes past the edge of the slide.",
        });
      }
      const { lines, height } = layoutText(el);
      if (lines.length > 0 && height + 2 * TEXT_PADDING > el.h + 1) {
        issues.push({
          ...at,
          kind: "layout",
          message: "Text doesn't fit in its box.",
        });
      }
    }
  });
  return issues;
}

// Reads the same as it would have, here and at any moment a transaction or
// an observer could read it.
function expectFresh(doc: Y.Doc) {
  expect(readDeck(doc)).toEqual(readDeckBefore(doc));
}

function boxMaps(doc: Y.Doc) {
  return shownSlides(doc).flatMap((slide) => {
    const elements = slide.get("elements");
    return elements instanceof Y.Array
      ? elements.toArray().filter((el) => el instanceof Y.Map)
      : [];
  });
}

// Values no editor writes: wrong types, nested Yjs types, and junk entries.
function junk(r: Rng): unknown {
  return r.pick([
    () => 42,
    () => "<b>",
    () => null,
    () => [1, 2],
    () => ({ tableId: "t", row: 0, col: 0, format: "plain" }),
    () => new Y.Text("nested"),
    () => Y.Array.from([1, 2]),
    () => new Y.Map(),
  ])();
}

function randomEdit(r: Rng, doc: Y.Doc) {
  const slides = shownSlides(doc).map((s) => s.get("id") as string);
  const slide = slides.length ? r.pick(slides) : null;
  const boxes = boxMaps(doc);
  const box = boxes.length ? r.pick(boxes) : null;
  const boxId = box?.get("id") as string | undefined;
  const tables = [...tablesMap(doc).keys()];
  const roll = r.int(27);
  if (!slide || roll === 0) addSlide(doc, { index: r.int(slides.length + 1) });
  else if (!boxId || roll === 1)
    addElement(doc, slide, {
      type: r.pick(["text", "rect", "arrow"] as const),
      text: `Revenue ${r.int(5)}.${r.int(10)}M`,
      x: r.int(900),
      y: r.int(500),
    });
  else if (roll < 8)
    updateElement(
      doc,
      boxId,
      r.pick([
        { text: `Revenue $${r.int(5)}.${r.int(10)}M, up ${r.int(90)}%` },
        {
          text: "a long line of text that may not fit in a small box ".repeat(
            3,
          ),
        },
        { x: r.int(960), y: r.int(540) },
        { w: 10 + r.int(500), h: r.int(200) },
        { bold: r.chance(0.5), fontSize: 10 + r.int(40) },
        { rotation: r.int(360) },
      ]),
    );
  else if (roll === 8) deleteElement(doc, boxId);
  else if (roll === 9) duplicateElement(doc, boxId);
  else if (roll === 10) moveElement(doc, boxId, r.int(5));
  else if (roll === 11 && slides.length > 1) deleteSlide(doc, slide);
  else if (roll === 12) moveSlide(doc, slide, r.int(slides.length));
  else if (roll === 13 && slides.length < 12) duplicateSlide(doc, slide);
  else if (roll === 14) setBackground(doc, slide, r.pick(["#000", "#fef3c7"]));
  else if (roll === 15)
    setTransition(doc, slide, {
      type: r.pick(TRANSITION_TYPES),
      option: "",
      duration: r.int(2000),
    });
  else if (roll === 16)
    setAnimations(
      doc,
      slide,
      Array.from({ length: r.int(4) }, (_, i) => ({
        id: `s${i}`,
        // Sometimes a box that isn't on the slide.
        elementId: r.chance(0.7) ? boxId : "gone",
        effect: r.pick(EFFECT_TYPES),
        option: "",
        trigger: r.pick(["onClick", "withPrevious", "afterPrevious"] as const),
        delay: 0,
        duration: 500,
        byParagraph: r.chance(0.3),
      })),
    );
  else if (roll === 17 || tables.length === 0)
    addTable(doc, `T${r.int(3)}`, [
      ["Item", "Value"],
      ["Revenue", `${r.int(5)}${r.int(10)}00000`],
      ["Growth", `${r.int(90)}`],
    ]);
  else if (roll === 18)
    setCell(
      doc,
      r.pick(tables),
      r.int(3),
      r.int(2),
      r.chance(0.8) ? String(r.int(5_000_000)) : "",
    );
  else if (roll === 19)
    linkNumber(doc, boxId, {
      tableId: r.chance(0.9) ? r.pick(tables) : "gone",
      row: 1 + r.int(2),
      col: 1,
      format: r.pick(["millions", "percent", "plain", "number"] as const),
    });
  else if (roll === 20)
    // Any client can write anything, with or without an origin.
    doc.transact(
      () => box!.set(r.pick([...ELEMENT_KEYS, "id", "extra"]), junk(r)),
      r.chance(0.5) ? null : "someone",
    );
  else if (roll === 21) {
    // Changes inside a nested type, which reads as a default either way.
    const nested = [...box!.values()].find((v) => v instanceof Y.AbstractType);
    if (nested instanceof Y.Text) nested.insert(0, "x");
    else if (nested instanceof Y.Array) nested.push([3]);
    else if (nested instanceof Y.Map) nested.set("type", "fade");
    else box!.delete(r.pick([...ELEMENT_KEYS]));
  } else if (roll === 22) {
    // A copy of a box or slide with the same id, or junk among them.
    const slideMap = r.pick(shownSlides(doc));
    const elements = slideMap.get("elements");
    const which = r.int(3);
    if (which === 0) slidesArray(doc).push([junk(r) as Y.Map<unknown>]);
    else if (which === 1) {
      const copy = new Y.Map<unknown>();
      slidesArray(doc).insert(r.int(slidesArray(doc).length + 1), [copy]);
      copy.set("id", slideMap.get("id"));
      copy.set("elements", new Y.Array());
    } else if (elements instanceof Y.Array) {
      const copy = new Y.Map<unknown>();
      elements.insert(r.int(elements.length + 1), [copy]);
      copy.set("id", boxId);
      copy.set("type", "rect");
    }
  } else if (roll === 23) dropCopies(doc);
  else if (roll === 24) {
    // Reads partway through a transaction see what's changed so far.
    doc.transact(() => {
      updateElement(doc, boxId, { text: `mid ${r.int(100)}` });
      expectFresh(doc);
      addElement(doc, slide, { type: "text", text: "new" });
      expectFresh(doc);
      updateElement(doc, boxId, { x: r.int(900) });
      expectFresh(doc);
    });
  } else if (roll === 25) setNotes(doc, slide, `n${r.int(10)}`);
  else {
    const slideMap = r.pick(shownSlides(doc));
    const key = r.pick([
      "background",
      "notes",
      "transition",
      "animations",
      "elements",
    ]);
    // Not a nested type as notes or a background: moving or copying the
    // slide puts those back in as they are, which Yjs can't do.
    const value = junk(r);
    if (
      !(value instanceof Y.AbstractType) ||
      !["background", "notes"].includes(key)
    )
      slideMap.set(key, value);
  }
}

// Brings `to` up to date with `from`, as the sync server does.
function sync(from: Y.Doc, to: Y.Doc) {
  Y.applyUpdate(
    to,
    Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)),
    "net",
  );
}

describe("cached deck reads", () => {
  it("read and check exactly as reading everything afresh does", () => {
    for (let seed = 1; seed <= 12; seed++) {
      const r = rng(seed);
      const here = new Y.Doc();
      const there = new Y.Doc();
      const undo = createUndoManager(here);
      // Something reading the deck as soon as it changes, before anything
      // else hears of the change.
      let observed = 0;
      here.on("beforeObserverCalls", () => expectFresh(here));
      slidesArray(here).observeDeep(() => {
        observed++;
        expectFresh(here);
      });
      here.on("afterTransaction", () => expectFresh(here));
      const views = slideViews();
      for (let step = 0; step < 250; step++) {
        const roll = r.int(11);
        if (roll < 5) randomEdit(r, here);
        else if (roll < 7) randomEdit(r, there);
        else if (roll === 7) undo.undo();
        else if (roll === 8) undo.redo();
        else {
          sync(here, there);
          sync(there, here);
        }
        for (const doc of [here, there]) {
          // Cached reads are shared, so this also catches lint or rendering
          // below changing what they were given.
          expect(readDeck(doc)).toEqual(readDeckBefore(doc));
        }
        const deck = readDeck(here);
        const { issues, thumbnails } = views(deck);
        expect({ issues, thumbnails }).toEqual({
          issues: lintDeckBefore(deck),
          thumbnails: deck.slides.map((s) => renderSlideSvg(s)),
        });
      }
      expect(observed).toBeGreaterThan(0);
      undo.destroy();
    }
  });

  it("hands back the same objects for slides and boxes that didn't change", () => {
    const doc = new Y.Doc();
    for (let i = 0; i < 5; i++)
      addSlide(doc, {
        elements: ["a", "b", "c"].map((name) =>
          withDefaults({ id: `${name}${i}`, type: "text", text: name }),
        ),
      });
    const before = readDeck(doc);
    expect(readDeck(doc).slides).toEqual(before.slides);
    readDeck(doc).slides.forEach((s, i) => expect(s).toBe(before.slides[i]));

    updateElement(doc, "b2", { text: "changed" });
    const after = readDeck(doc);
    after.slides.forEach((s, i) =>
      i === 2
        ? expect(s).not.toBe(before.slides[i])
        : expect(s).toBe(before.slides[i]),
    );
    expect(after.slides[2].elements[0]).toBe(before.slides[2].elements[0]);
    expect(after.slides[2].elements[1].text).toBe("changed");

    // The same from an edit made elsewhere and synced in.
    const other = new Y.Doc();
    sync(doc, other);
    updateElement(other, "a4", { x: 5 });
    sync(other, doc);
    const synced = readDeck(doc);
    synced.slides.forEach((s, i) =>
      i === 4
        ? expect(s).not.toBe(after.slides[i])
        : expect(s).toBe(after.slides[i]),
    );
    expect(synced.slides[4].elements[0].x).toBe(5);
  });

  it("isn't changed by exporting what it hands back", async () => {
    const doc = new Y.Doc();
    seedDemoDeck(doc);
    await exportPptx(readDeck(doc));
    expect(readDeck(doc)).toEqual(readDeckBefore(doc));
  });
});

describe("read_deck for one slide", () => {
  const decks = memoryDecks();
  let mcp: Awaited<ReturnType<typeof startMcpOnly>>;
  beforeAll(async () => {
    mcp = await startMcpOnly(decks);
  });
  afterAll(() => mcp.close());

  it("replies as the whole deck's reply filtered to that slide", async () => {
    const client = await connectAgent(mcp.url);
    const r = rng(7);
    const deck = "reads";
    await decks.withDeck(deck, (doc) => {
      for (let i = 0; i < 60; i++) randomEdit(r, doc);
    });
    type Reply = { slideCount: number; slides: { number: number }[] };
    const all = await callJson<Reply>(client, "read_deck", { deck });
    for (let n = 1; n <= all.slideCount; n++)
      expect(await callJson(client, "read_deck", { deck, slide: n })).toEqual({
        slideCount: all.slideCount,
        slides: all.slides.filter((s) => s.number === n),
      });
    await client.close();
  });
});
