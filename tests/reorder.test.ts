import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  addElement,
  addSlide,
  elementVersion,
  getElement,
  moveElement,
  moveSlide,
  readDeck,
  updateElement,
} from "../src/shared/deck";
import {
  acceptProposal,
  addProposal,
  getProposal,
  watchAccepts,
  type Agent,
} from "../src/shared/proposals";
import { seedDemoDeck } from "../src/shared/seed";
import { createUndoManager } from "../src/shared/undo";

const CLAUDE: Agent = { name: "Claude", color: "#f97316" };

// The sync server, with a higher client id than everyone, settling accepts
// as src/server/sync.ts does, and people who each have the deck open.
function server() {
  const doc = new Y.Doc();
  doc.clientID = 1000;
  seedDemoDeck(doc);
  watchAccepts(doc);
  return doc;
}

function person(from: Y.Doc, id: number) {
  const doc = new Y.Doc();
  doc.clientID = id;
  pull(from, doc);
  return doc;
}

function push(from: Y.Doc, to: Y.Doc) {
  Y.applyUpdate(
    to,
    Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)),
    "client",
  );
}

// With an origin, as through the provider, so undo leaves it alone.
function pull(from: Y.Doc, to: Y.Doc) {
  Y.applyUpdate(
    to,
    Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)),
    "remote",
  );
}

const slideIds = (doc: Y.Doc) => readDeck(doc).slides.map((s) => s.id);
const boxIds = (doc: Y.Doc, slide = 0) =>
  readDeck(doc).slides[slide].elements.map((el) => el.id);

describe("reordering while someone edits", () => {
  it("keeps a suggestion accepted while someone else moves its slide", () => {
    const s = server();
    const title = readDeck(s).slides[0].elements[0];
    const p = addProposal(s, CLAUDE, "Retitle", {
      kind: "updateElement",
      elementId: title.id,
      baseVersion: elementVersion(title),
      changes: { text: "AGENT" },
    }).id;
    const ann = person(s, 1);
    const bob = person(s, 2);
    acceptProposal(ann, p, "Ann");
    moveSlide(bob, readDeck(bob).slides[0].id, 1);
    push(ann, s);
    push(bob, s);
    expect(getProposal(s, p)?.status).toBe("accepted");
    expect(getElement(s, title.id)?.text).toBe("AGENT");
    expect(slideIds(s)[1]).toBe(readDeck(ann).slides[0].id);
  });

  it("keeps typing in a box while someone else moves it to the back", () => {
    const s = server();
    const ann = person(s, 1);
    const bob = person(s, 2);
    const id = boxIds(s)[0];
    updateElement(ann, id, { text: "TYPED" });
    moveElement(bob, id, 5);
    push(ann, s);
    push(bob, s);
    pull(s, ann);
    pull(s, bob);
    expect(getElement(s, id)?.text).toBe("TYPED");
    expect(boxIds(s).at(-1)).toBe(id);
    expect(readDeck(ann)).toEqual(readDeck(s));
    expect(readDeck(bob)).toEqual(readDeck(s));
  });

  it("keeps typing on a slide someone else moves, whichever arrives first", () => {
    for (const annFirst of [true, false]) {
      const s = server();
      const ann = person(s, 1);
      const bob = person(s, 2);
      const slideId = slideIds(s)[0];
      const id = boxIds(s)[0];
      updateElement(ann, id, { text: "TYPED" });
      moveSlide(bob, slideId, 2);
      for (const doc of annFirst ? [ann, bob] : [bob, ann]) push(doc, s);
      expect(getElement(s, id)?.text).toBe("TYPED");
      expect(slideIds(s)[2]).toBe(slideId);
    }
  });
});

describe("order keys", () => {
  it("reads a deck nobody has reordered in its own order", () => {
    const doc = new Y.Doc();
    const ids = [addSlide(doc), addSlide(doc), addSlide(doc, { index: 1 })];
    expect(slideIds(doc)).toEqual([ids[0], ids[2], ids[1]]);
    const slides = doc.getArray<Y.Map<unknown>>("slides").toArray();
    expect(slides.every((slide) => !slide.has("order"))).toBe(true);
  });

  it("adds slides where asked once the deck has been reordered", () => {
    const doc = new Y.Doc();
    const [a, b, c] = [addSlide(doc), addSlide(doc), addSlide(doc)];
    moveSlide(doc, c, 0);
    const d = addSlide(doc, { index: 1 });
    const e = addSlide(doc);
    expect(slideIds(doc)).toEqual([c, d, a, b, e]);
  });

  it("still orders right after moving into the same gap many times", () => {
    const doc = new Y.Doc();
    const slideId = addSlide(doc);
    const boxes = Array.from({ length: 4 }, () =>
      addElement(doc, slideId, { type: "rect" })!,
    );
    const order = [...boxes];
    for (let i = 0; i < 200; i++) {
      const id = order[3];
      moveElement(doc, id, 1);
      order.splice(3, 1);
      order.splice(1, 0, id);
    }
    expect(boxIds(doc)).toEqual(order);
  });

  it("shows a box added while someone first reorders the slide", () => {
    const jordan = new Y.Doc();
    const slideId = addSlide(jordan);
    const [a, b] = [
      addElement(jordan, slideId, { type: "rect" })!,
      addElement(jordan, slideId, { type: "rect" })!,
    ];
    const sam = new Y.Doc();
    pull(jordan, sam);
    moveElement(jordan, b, 0);
    const c = addElement(sam, slideId, { type: "text" })!;
    pull(jordan, sam);
    pull(sam, jordan);
    // Sam's box has no key, so it goes right after the box before it.
    expect(boxIds(jordan)).toEqual([b, c, a]);
    expect(readDeck(sam)).toEqual(readDeck(jordan));
  });

  it("undoes a move without undoing someone's edit to the slide", () => {
    const s = server();
    const ann = person(s, 1);
    const bob = person(s, 2);
    const undo = createUndoManager(bob);
    const before = slideIds(s);
    const id = boxIds(s)[0];
    moveSlide(bob, before[0], 2);
    updateElement(ann, id, { text: "TYPED" });
    push(ann, s);
    pull(s, bob);
    undo.undo();
    push(bob, s);
    expect(slideIds(s)).toEqual(before);
    expect(getElement(s, id)?.text).toBe("TYPED");
  });
});
