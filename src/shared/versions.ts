import type * as Y from "yjs";
import { changeBy, recordChange } from "./blame";
import {
  addSlide,
  addTable,
  type Deck,
  dropCopies,
  ELEMENT_KEYS,
  hasAllFields,
  newId,
  readDeck,
  sameValue,
  type Slide,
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

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isTable(table: unknown): boolean {
  return (
    isObject(table) &&
    typeof table.id === "string" &&
    typeof table.name === "string" &&
    isFiniteNumber(table.rows) &&
    isFiniteNumber(table.cols) &&
    Array.isArray(table.cells) &&
    table.cells.every(
      (row) =>
        Array.isArray(row) && row.every((cell) => typeof cell === "string"),
    )
  );
}

// Anyone with the deck open can write anything into the shared versions, and
// one that isn't shaped like a version would otherwise break every accept,
// restore and save, since each of them reads them all.
function isVersion(value: unknown): value is Version {
  if (!isObject(value) || !isObject(value.deck)) return false;
  const { slides, tables } = value.deck;
  return (
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.savedBy === "string" &&
    isFiniteNumber(value.createdAt) &&
    typeof value.auto === "boolean" &&
    Array.isArray(slides) &&
    slides.every(isObject) &&
    Array.isArray(tables) &&
    tables.every(isTable)
  );
}

// Versions saved before a slide or box field existed read with its default,
// as the deck does. Each saved version is filled in once, so it keeps one deck
// object and its strings stay cached below. Versions that have every field
// are used as they are: a copy of each would double what versions take up.
// One that isn't a version at all reads as null.
const filledIn = new WeakMap<Version, Version | null>();

function withDefaults(version: Version): Version | null {
  if (!isObject(version)) return null;
  let found = filledIn.get(version);
  if (found === undefined) {
    found = !isVersion(version)
      ? null
      : version.deck.slides.every(hasAllFields)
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
  for (const v of listVersions(doc)) last = Math.max(last, v.createdAt);
  for (const p of doc.getMap<Proposal>("proposals").values())
    if (isObject(p) && isFiniteNumber(p.decidedAt))
      last = Math.max(last, p.decidedAt);
  return Math.max(Date.now(), last + 1);
}

// Newest first.
export function listVersions(doc: Y.Doc): Version[] {
  return [...versionsMap(doc).values()]
    .map(withDefaults)
    .filter((v) => v !== null)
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

// Boxes keep their ids through a restore, so only what it changed is
// credited to it.
function creditRestore(
  doc: Y.Doc,
  before: Slide[],
  after: Slide[],
  restoredBy: string,
  note: string,
) {
  const old = new Map<string, SlideElement>();
  for (const slide of before)
    for (const el of slide.elements) old.set(el.id, el);
  const change = changeBy(doc, restoredBy, { note });
  for (const slide of after)
    for (const el of slide.elements) {
      const was = old.get(el.id);
      const keys = ELEMENT_KEYS.filter(
        (key) => !was || !sameValue(was[key], el[key]),
      );
      if (keys.length > 0) recordChange(doc, el.id, keys, change);
    }
}

function putSlide(doc: Y.Doc, slide: Slide, index: number) {
  addSlide(doc, {
    id: slide.id,
    index,
    background: slide.background,
    notes: slide.notes,
    transition: slide.transition,
    animations: slide.animations,
    elements: slide.elements,
  });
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
    const version = saved && withDefaults(saved);
    if (!version) return;
    saveVersion(doc, `Before restoring "${version.name}"`, restoredBy, {
      auto: true,
    });
    const before = readDeck(doc).slides;
    const slides = slidesArray(doc);
    slides.delete(0, slides.length);
    version.deck.slides.forEach((slide, i) => putSlide(doc, slide, i));
    const tables = tablesMap(doc);
    for (const id of [...tables.keys()]) tables.delete(id);
    for (const table of version.deck.tables)
      addTable(doc, table.name, table.cells, table.id);
    creditRestore(
      doc,
      before,
      version.deck.slides,
      restoredBy,
      `Restored "${version.name}"`,
    );
    restored = true;
  });
  return restored;
}

// Puts one slide back the way it was in a version, leaving every other slide
// and the source tables as they are. It stays where it is now, or goes back
// where it was if it has since been deleted. The deck is saved first, as for
// a whole restore.
export function restoreSlide(
  doc: Y.Doc,
  versionId: string,
  slideId: string,
  restoredBy: string,
): boolean {
  let restored = false;
  doc.transact(() => {
    const saved = versionsMap(doc).get(versionId);
    const version = saved && withDefaults(saved);
    if (!version) return;
    const then = version.deck.slides.findIndex((s) => s.id === slideId);
    if (then < 0) return;
    const slide = version.deck.slides[then];
    dropCopies(doc);
    const current = readDeck(doc).slides;
    const now = current.findIndex((s) => s.id === slideId);
    const index = now >= 0 ? now : then;
    saveVersion(
      doc,
      `Before restoring slide ${Math.min(index, current.length) + 1} from "${version.name}"`,
      restoredBy,
      { auto: true },
    );
    if (now >= 0) slidesArray(doc).delete(now, 1);
    putSlide(doc, slide, index);
    creditRestore(
      doc,
      now >= 0 ? [current[now]] : [],
      [slide],
      restoredBy,
      `Restored slide from "${version.name}"`,
    );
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
