import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  addElement,
  addSlide,
  type Deck,
  formatNumber,
  readDeck,
  setCell,
  updateElement,
} from "../src/shared/deck";
import { seedDemoDeck } from "../src/shared/seed";
import { versionDifferences } from "../src/shared/versions";
import { rng } from "./random";

// The speed-ups in PERFORMANCE.md must not change what anything returns.
// These compare the faster code with the plain code it replaced.

function formatNumberBefore(value: string, format: string): string {
  const n = Number(value.replace(/[$,%\s]/g, ""));
  if (format === "plain" || value.trim() === "" || !Number.isFinite(n))
    return value.trim();
  const grouped = (x: number, digits: number) =>
    x.toLocaleString("en-US", {
      minimumFractionDigits: 0,
      maximumFractionDigits: digits,
    });
  switch (format) {
    case "number":
      return grouped(n, 2);
    case "currency":
      return `$${grouped(n, 2)}`;
    case "millions":
      return `$${grouped(n / 1_000_000, 1)}M`;
    default:
      return `${grouped(n, 1)}%`;
  }
}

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
  it("formatNumber matches toLocaleString", () => {
    const r = rng(11);
    const formats = ["number", "currency", "millions", "percent"] as const;
    for (let i = 0; i < 5000; i++) {
      const value = String((r.next() - 0.5) * 10 ** r.int(14));
      for (const format of formats)
        expect(formatNumber(value, format)).toBe(
          formatNumberBefore(value, format),
        );
    }
  });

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
});
