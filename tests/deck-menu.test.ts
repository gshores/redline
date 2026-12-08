import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { askLoopPrompt, workOnPrompt } from "../src/client/ConnectClaude";
import { deckDetails, deckHref } from "../src/client/DeckMenu";
import { deckTitle, MAX_TITLE, setDeckTitle } from "../src/shared/deck";

const NOW = Date.parse("2026-12-07T12:00:00Z");

describe("the deck menu", () => {
  it("says how big each deck is, when it changed and who's in it", () => {
    const deck = {
      deck: "q3",
      title: "Q3",
      slides: 12,
      people: ["Riley", "Sam"],
      changedAt: new Date(NOW - 5 * 60_000).toISOString(),
    };
    expect(deckDetails(deck, NOW)).toBe(
      "12 slides · changed 5 min ago · Riley, Sam here",
    );
    expect(deckDetails({ ...deck, slides: 1, people: [] }, NOW)).toBe(
      "1 slide · changed 5 min ago",
    );
  });

  it("links to each deck by its id", () => {
    expect(deckHref("q3-review")).toBe("?deck=q3-review");
  });

  it("goes by a deck's name, or its id until it has one", () => {
    const doc = new Y.Doc();
    expect(deckTitle(doc, "q3-review")).toBe("q3-review");
    setDeckTitle(doc, "  Q3 Review ");
    expect(deckTitle(doc, "q3-review")).toBe("Q3 Review");
    setDeckTitle(doc, "x".repeat(500));
    expect(deckTitle(doc, "q3-review")).toHaveLength(MAX_TITLE);
  });
});

describe("pointing Claude at a deck", () => {
  it("names the deck and its id, so Claude finds it even if two share a name", () => {
    expect(workOnPrompt("Q3 Review", "q3-review")).toBe(
      'Work on the Redline deck "Q3 Review" (id q3-review).',
    );
    expect(workOnPrompt("demo", "demo")).toBe(
      'Work on the Redline deck "demo".',
    );
    expect(askLoopPrompt("Q3 Review", "q3-review")).toContain(
      '"Q3 Review" (id q3-review) for requests',
    );
  });
});
