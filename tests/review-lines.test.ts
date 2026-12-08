import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { describeOp } from "../src/client/ReviewPanel";
import { readDeck } from "../src/shared/deck";
import type { ProposalOp } from "../src/shared/proposals";
import { seedDemoDeck } from "../src/shared/seed";

describe("a review card's lines", () => {
  it("says when an agent resent a field unchanged", () => {
    const doc = new Y.Doc();
    seedDemoDeck(doc);
    const deck = readDeck(doc);
    const box = deck.slides[0].elements[0];
    const boxes = new Map([[box.id, box]]);
    const lines = (changes: object) => {
      const op = { kind: "updateElement", elementId: box.id, changes };
      return describeOp(boxes, op as ProposalOp, [], 0, deck, [
        op as ProposalOp,
      ]);
    };
    expect(lines({ h: box.h, x: box.x + 10 })).toEqual([
      `h: ${box.h} (no change)`,
      `x: ${box.x} → ${box.x + 10}`,
    ]);
  });

  it("says the box is gone rather than reading undefined", () => {
    const doc = new Y.Doc();
    seedDemoDeck(doc);
    const deck = readDeck(doc);
    const op = {
      kind: "updateElement",
      elementId: "gone",
      baseVersion: "",
      changes: { x: 120 },
    } as ProposalOp;
    expect(describeOp(new Map(), op, [], 0, deck, [op])).toEqual([
      "Changes a box that's been deleted",
    ]);
  });
});
