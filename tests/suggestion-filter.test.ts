import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { readDeck } from "../src/shared/deck";
import {
  addProposal,
  listProposals,
  type ProposalOp,
} from "../src/shared/proposals";
import { seedDemoDeck } from "../src/shared/seed";
import {
  filterSuggestions,
  readFilter,
  saveFilter,
  SHOW_ALL,
  whoseCounts,
} from "../src/client/suggestionFilter";

const claude = { name: "Claude", color: "#f97316" };
const sam = { name: "Claude (Sam)", color: "#a855f7" };
const riley = { name: "Riley's Claude", color: "#14b8a6" };

function memoryStorage(saved: Record<string, string> = {}) {
  const items = new Map(Object.entries(saved));
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
}

// Suggestions from three agents: Claude on slides 1 and 2 (one change set),
// Sam on slide 2, Riley adding a slide.
function suggestions() {
  const doc = new Y.Doc();
  seedDemoDeck(doc);
  const deck = readDeck(doc);
  const [one, two] = deck.slides;
  const retitle = (id: string): ProposalOp => ({
    kind: "updateElement",
    elementId: id,
    baseVersion: "x",
    changes: { text: "New" },
  });
  addProposal(doc, claude, "Title", retitle(one.elements[0].id));
  addProposal(doc, claude, "Both", {
    kind: "changeSet",
    ops: [retitle(one.elements[0].id), retitle(two.elements[0].id)],
  });
  addProposal(doc, sam, "Two", {
    kind: "addElement",
    slideId: two.id,
    element: { type: "text", text: "Hi" },
  });
  addProposal(doc, riley, "More", { kind: "addSlide" });
  const all = listProposals(doc);
  const named = (summary: string) => all.find((p) => p.summary === summary)!;
  return { deck, all, named, one, two };
}

describe("suggestion filters", () => {
  it("shows everyone's, mine, or one agent's", () => {
    const { deck, all, named } = suggestions();
    const whose = (w: typeof SHOW_ALL.whose, mine: string[] = []) =>
      filterSuggestions(deck, all, { whose: w, thisSlide: false }, mine, null)
        .map((p) => p.summary)
        .sort();
    expect(whose("all")).toEqual(["Both", "More", "Title", "Two"]);
    expect(whose("mine", ["Claude (Sam)", "Riley's Claude"])).toEqual([
      "More",
      "Two",
    ]);
    expect(whose("mine")).toEqual([]);
    expect(whose({ agent: "Claude" })).toEqual(["Both", "Title"]);
    expect(whose({ agent: "Nobody" })).toEqual([]);
    expect(named("Title").agent).toEqual(claude);
  });

  it("shows only the suggestions that touch the open slide", () => {
    const { deck, all, one, two } = suggestions();
    const onSlide = (slideId: string, whose: typeof SHOW_ALL.whose = "all") =>
      filterSuggestions(deck, all, { whose, thisSlide: true }, [], slideId)
        .map((p) => p.summary)
        .sort();
    expect(onSlide(one.id)).toEqual(["Both", "Title"]);
    // A change set counts on every slide it touches.
    expect(onSlide(two.id)).toEqual(["Both", "Two"]);
    expect(onSlide(two.id, { agent: "Claude (Sam)" })).toEqual(["Two"]);
    expect(onSlide(deck.slides.at(-1)!.id)).toEqual([]);
  });

  it("counts what each choice of whose would show, on the open slide", () => {
    const { deck, all, two } = suggestions();
    const mine = ["Claude (Sam)"];
    expect(whoseCounts(deck, all, SHOW_ALL, mine, two.id)).toEqual({
      all: 4,
      mine: 1,
      agents: [
        ["Claude", 2],
        ["Claude (Sam)", 1],
        ["Riley's Claude", 1],
      ],
    });
    const thisSlide = { whose: { agent: "Claude" }, thisSlide: true };
    expect(whoseCounts(deck, all, thisSlide, mine, two.id)).toEqual({
      all: 2,
      mine: 1,
      agents: [
        ["Claude", 1],
        ["Claude (Sam)", 1],
      ],
    });
  });

  it("remembers the choice, and ignores anything else in storage", () => {
    const storage = memoryStorage();
    expect(readFilter(storage)).toEqual(SHOW_ALL);
    const choice = { whose: { agent: "Claude" }, thisSlide: true };
    saveFilter(storage, choice);
    expect(readFilter(storage)).toEqual(choice);
    saveFilter(storage, { whose: "mine", thisSlide: false });
    expect(readFilter(storage)).toEqual({ whose: "mine", thisSlide: false });

    for (const junk of ["{", "42", '{"whose":"some"}', '{"whose":{}}'])
      expect(
        readFilter(memoryStorage({ "redline-suggestion-filter": junk })),
      ).toEqual(SHOW_ALL);
    expect(
      readFilter(
        memoryStorage({
          "redline-suggestion-filter": '{"whose":"all","thisSlide":"yes"}',
        }),
      ),
    ).toEqual(SHOW_ALL);
  });
});
