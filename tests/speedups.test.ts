import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  addElement,
  addSlide,
  type Deck,
  readDeck,
  setCell,
  updateElement,
} from "../src/shared/deck";
import { seedDemoDeck } from "../src/shared/seed";
import { versionDifferences } from "../src/shared/versions";
import { rng } from "./random";

// The speed-ups in PERFORMANCE.md must not change what anything returns.
// This compares the faster code with the plain code it replaced.

function versionDifferencesBefore(version: Deck, now: Deck) {
  const current = new Map(now.slides.map((s) => [s.id, JSON.stringify(s)]));
  const changed = new Set(
    version.slides
      .filter((s) => current.get(s.id) !== JSON.stringify(s))
      .map((s) => s.id),
  );
  const parts: string[] = [];
  if (changed.size > 0)
    parts.push(
      changed.size === 1 ? "1 slide differs" : `${changed.size} slides differ`,
    );
  if (version.slides.length !== now.slides.length)
    parts.push(`${version.slides.length} slides vs ${now.slides.length} now`);
  if (JSON.stringify(version.tables) !== JSON.stringify(now.tables))
    parts.push("source tables differ");
  return { changed, summary: parts.length ? parts.join(", ") : "Same as now" };
}

describe("speed-ups keep the same results", () => {
  it("versionDifferences matches comparing every slide each time", () => {
    const r = rng(12);
    const doc = new Y.Doc();
    seedDemoDeck(doc);
    const versions: Deck[] = [];
    for (let i = 0; i < 60; i++) {
      const deck = readDeck(doc);
      const slide = r.pick(deck.slides);
      const box = r.pick(slide.elements);
      if (r.chance(0.3)) setCell(doc, deck.tables[0].id, 1, 2, String(i));
      else if (r.chance(0.2)) addSlide(doc);
      // A second slide with the same id, as after two restores at once.
      else if (r.chance(0.1)) addSlide(doc, { id: slide.id });
      else if (box) updateElement(doc, box.id, { x: r.int(500) });
      else addElement(doc, slide.id, { type: "rect" });
      versions.push(readDeck(doc));
      const now = readDeck(doc);
      // Each saved deck is compared again on later rounds, which uses the
      // cached strings.
      for (const version of versions)
        expect(versionDifferences(version, now)).toEqual(
          versionDifferencesBefore(version, now),
        );
    }
  });

  it("versionDifferences follows edits to a slide and back", () => {
    const doc = new Y.Doc();
    seedDemoDeck(doc);
    const saved = readDeck(doc);
    const [first, second] = saved.slides;
    const box = second.elements[0];
    expect(versionDifferences(saved, readDeck(doc)).summary).toBe(
      "Same as now",
    );

    updateElement(doc, box.id, { text: "Typed" });
    const typed = versionDifferences(saved, readDeck(doc));
    expect([...typed.changed]).toEqual([second.id]);
    expect(typed.summary).toBe("1 slide differs");

    updateElement(doc, first.elements[0].id, { x: 1 });
    expect(versionDifferences(saved, readDeck(doc)).summary).toBe(
      "2 slides differ",
    );

    updateElement(doc, box.id, { text: box.text });
    updateElement(doc, first.elements[0].id, { x: first.elements[0].x });
    expect(versionDifferences(saved, readDeck(doc)).summary).toBe(
      "Same as now",
    );
  });
});
