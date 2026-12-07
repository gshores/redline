import type * as Y from "yjs";
import { changeBy, recordChange } from "./blame";
import {
  addSlide,
  addTable,
  type Deck,
  ELEMENT_KEYS,
  hasAllFields,
  newId,
  readDeck,
  sameValue,
  type SlideElement,
  slidesArray,
  slideWithDefaults,
  tablesMap,
} from "./deck";
import type { Proposal } from "./proposals";

// A copy of the slides and source tables at one moment. Proposals aren't
// part of it: restoring a version shouldn't bring back decided suggestions.
export interface Version {
  id: string;
  name: string;
  savedBy: string;
  createdAt: number;
  // Saved by Redline itself, before an accept or a restore.
  auto: boolean;
  deck: Deck;
}

// Each version is a full copy of the deck, so only the latest automatic ones
// are kept. Versions people name are kept until they delete them.
export const AUTO_VERSIONS_KEPT = 20;

export function versionsMap(doc: Y.Doc): Y.Map<Version> {
  return doc.getMap<Version>("versions");
}

// Versions saved before a slide or box field existed read with its default,
// as the deck does. Each saved version is filled in once, so it keeps one deck
// object and its strings stay cached below. Versions that have every field
// are used as they are: a copy of each would double what versions take up.
const filledIn = new WeakMap<Version, Version>();

function withDefaults(version: Version): Version {
  let found = filledIn.get(version);
  if (!found) {
    found = version.deck.slides.every(hasAllFields)
      ? version
      : {
          ...version,
          deck: {
            ...version.deck,
            slides: version.deck.slides.map(slideWithDefaults),
          },
        };
    filledIn.set(version, found);
  }
  return found;
}

// Now, but always later than every version and decision before it, even
// when several land in the same millisecond (two quick accepts), so a review
// report can tell which side of a version each decision falls on.
export function nextTime(doc: Y.Doc): number {
  let last = 0;
  for (const v of versionsMap(doc).values()) last = Math.max(last, v.createdAt);
  for (const p of doc.getMap<Proposal>("proposals").values())
    last = Math.max(last, p.decidedAt ?? 0);
  return Math.max(Date.now(), last + 1);
}

// Newest first.
export function listVersions(doc: Y.Doc): Version[] {
  return [...versionsMap(doc).values()]
    .map(withDefaults)
    .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
}

export function saveVersion(
  doc: Y.Doc,
  name: string,
  savedBy: string,
  options: { auto?: boolean } = {},
): string {
  const id = newId();
  doc.transact(() => {
    const versions = versionsMap(doc);
    versions.set(id, {
      id,
      name,
      savedBy,
      createdAt: nextTime(doc),
      auto: options.auto ?? false,
      deck: readDeck(doc),
    });
    listVersions(doc)
      .filter((v) => v.auto)
      .slice(AUTO_VERSIONS_KEPT)
      .forEach((v) => versions.delete(v.id));
  });
  return id;
}

export function deleteVersion(doc: Y.Doc, versionId: string): void {
  doc.transact(() => versionsMap(doc).delete(versionId));
}

// Puts the deck back the way it was in a version. The current deck is saved
// first, so a restore can itself be undone.
export function restoreVersion(
  doc: Y.Doc,
  versionId: string,
  restoredBy: string,
): boolean {
  let restored = false;
  doc.transact(() => {
    const saved = versionsMap(doc).get(versionId);
    if (!saved) return;
    const version = withDefaults(saved);
    saveVersion(doc, `Before restoring "${version.name}"`, restoredBy, {
      auto: true,
    });
    const before = new Map<string, SlideElement>();
    for (const slide of readDeck(doc).slides)
      for (const el of slide.elements) before.set(el.id, el);
    const slides = slidesArray(doc);
    slides.delete(0, slides.length);
    for (const slide of version.deck.slides)
      addSlide(doc, {
        id: slide.id,
        background: slide.background,
        notes: slide.notes,
        elements: slide.elements,
      });
    const tables = tablesMap(doc);
    for (const id of [...tables.keys()]) tables.delete(id);
    for (const table of version.deck.tables)
      addTable(doc, table.name, table.cells, table.id);
    // Boxes keep their ids through a restore, so only what it changed is
    // credited to it.
    const change = changeBy(doc, restoredBy, {
      note: `Restored "${version.name}"`,
    });
    for (const slide of version.deck.slides)
      for (const el of slide.elements) {
        const old = before.get(el.id);
        const keys = ELEMENT_KEYS.filter(
          (key) => !old || !sameValue(old[key], el[key]),
        );
        if (keys.length > 0) recordChange(doc, el.id, keys, change);
      }
    restored = true;
  });
  return restored;
}

// Each slide and the tables as strings, to compare decks by. Saved versions
// never change, and a deck isn't changed after it's read, so each deck is
// turned into strings once instead of once per version on every render.
const fingerprints = new WeakMap<
  Deck,
  { slides: string[]; byId: Map<string, string>; tables: string }
>();

function fingerprint(deck: Deck) {
  let found = fingerprints.get(deck);
  if (!found) {
    const slides = deck.slides.map((s) => JSON.stringify(s));
    found = {
      slides,
      byId: new Map(deck.slides.map((s, i) => [s.id, slides[i]])),
      tables: JSON.stringify(deck.tables),
    };
    fingerprints.set(deck, found);
  }
  return found;
}

// What a restore would change, so people can tell versions apart at a glance.
export function versionDifferences(version: Deck, now: Deck) {
  const then = fingerprint(version);
  const current = fingerprint(now);
  const changed = new Set(
    version.slides
      .filter((s, i) => current.byId.get(s.id) !== then.slides[i])
      .map((s) => s.id),
  );
  const slideCountDiffers = version.slides.length !== now.slides.length;
  const tablesDiffer = then.tables !== current.tables;
  const parts: string[] = [];
  if (changed.size > 0)
    parts.push(
      changed.size === 1 ? "1 slide differs" : `${changed.size} slides differ`,
    );
  if (slideCountDiffers)
    parts.push(`${version.slides.length} slides vs ${now.slides.length} now`);
  if (tablesDiffer) parts.push("source tables differ");
  return {
    changed,
    summary: parts.length ? parts.join(", ") : "Same as now",
  };
}
