import pako from "pako";
import type * as Y from "yjs";
import { changeBy, recordChange } from "./blame";
import {
  addSlide,
  addTable,
  type Deck,
  dropCopies,
  ELEMENT_KEYS,
  hasAllFields,
  isFiniteNumber,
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

// A version as it's stored now: its deck as deflated JSON, next to the rest
// as plain fields. Kept as nested objects, every saved deck was encoded again
// each time the deck file was stored, and each accept sent a whole copy to
// every editor. Versions saved before this hold the deck itself, and still
// read as they always did.
interface PackedVersion extends Omit<Version, "deck"> {
  packed: Uint8Array;
}

// Far more than a deck's JSON takes up, and enough to stop a few bytes that
// inflate to gigabytes. Decks bigger than this are kept unpacked, as before.
export const MAX_VERSION_BYTES = 64 * 1024 * 1024;

// Far deeper than a deck nests. JSON can nest deeper than a Yjs update can, so
// a packed deck could otherwise hold a value that overflows the stack of
// whatever turns it back into JSON or puts it back into the deck.
const MAX_DEPTH = 100;

export function versionsMap(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap("versions");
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

function hasVersionFields(value: Record<string, unknown>): boolean {
  return (
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.savedBy === "string" &&
    isFiniteNumber(value.createdAt) &&
    typeof value.auto === "boolean"
  );
}

function isPacked(value: unknown): value is PackedVersion {
  return (
    isObject(value) &&
    value.packed instanceof Uint8Array &&
    hasVersionFields(value)
  );
}

// Anyone with the deck open can write anything into the shared versions, and
// one that isn't shaped like a version would otherwise break every accept,
// restore and save, since each of them reads them all.
function isVersion(value: unknown): value is Version {
  if (!isObject(value) || !isObject(value.deck)) return false;
  const { slides, tables } = value.deck;
  return (
    hasVersionFields(value) &&
    Array.isArray(slides) &&
    slides.every(isObject) &&
    Array.isArray(tables) &&
    tables.every(isTable)
  );
}

function pack(version: Version): PackedVersion | Version {
  const { deck, ...fields } = version;
  let json: string;
  try {
    json = JSON.stringify(deck);
  } catch {
    // JSON can't hold a bigint that someone wrote into the deck.
    return version;
  }
  // Reading a packed version refuses one nested this deep, so a box someone
  // filled with nesting would make every version saved after it unreadable.
  if (tooDeep(json)) return version;
  const bytes = new TextEncoder().encode(json);
  if (bytes.length > MAX_VERSION_BYTES) return version;
  // The fastest level: an accept waits for it, and the higher ones take three
  // times as long to save only a quarter more.
  return { ...fields, packed: pako.deflate(bytes, { level: 1 }) };
}

function tooDeep(json: string): boolean {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < json.length; i++) {
    const c = json.charCodeAt(i);
    if (inString) {
      if (c === 92) i++;
      else if (c === 34) inString = false;
    } else if (c === 34) inString = true;
    else if (c === 91 || c === 123) {
      if (++depth > MAX_DEPTH) return true;
    } else if (c === 93 || c === 125) depth--;
  }
  return false;
}

// The deck a packed version holds, or null if its bytes aren't one.
function unpackDeck(packed: Uint8Array): unknown {
  const inflator = new pako.Inflate({ chunkSize: 1 << 18 });
  const keep = inflator.onData.bind(inflator);
  let size = 0;
  inflator.onData = (chunk) => {
    size += chunk.length;
    if (size > MAX_VERSION_BYTES) throw new Error("Too big to be a deck");
    keep(chunk);
  };
  try {
    inflator.push(packed, true);
    if (inflator.err) return null;
    const json = new TextDecoder().decode(inflator.result);
    return tooDeep(json) ? null : JSON.parse(json);
  } catch {
    return null;
  }
}

// Versions saved before a slide or box field existed read with its default,
// as the deck does. Each saved version is filled in once, so it keeps one deck
// object and its strings stay cached below. Versions that have every field
// are used as they are: a copy of each would double what versions take up.
// One that isn't a version at all reads as null.
const filledIn = new WeakMap<object, Version | null>();

function withDefaults(saved: unknown): Version | null {
  if (!isObject(saved)) return null;
  let found = filledIn.get(saved);
  if (found === undefined) {
    let version: unknown = saved;
    if (isPacked(saved)) {
      const { packed, ...fields } = saved;
      version = { ...fields, deck: unpackDeck(packed) };
    }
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
    filledIn.set(saved, found);
  }
  return found;
}

export type VersionFields = Omit<Version, "deck">;

// Each version's name, time and author, without unpacking any deck: saving
// and accepting only need these, and shouldn't unpack every version to get
// them. So a packed one counts even if its deck won't unpack, which only a
// hand-made client could write; it's dropped like any other old version.
function listFields(doc: Y.Doc): VersionFields[] {
  return [...versionsMap(doc).values()].filter(
    (v): v is VersionFields => isPacked(v) || withDefaults(v) !== null,
  );
}

function newestFirst<T extends VersionFields>(versions: T[]): T[] {
  return versions.sort(
    (a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id),
  );
}

// Now, but always later than every version and decision before it, even
// when several land in the same millisecond (two quick accepts), so a review
// report can tell which side of a version each decision falls on.
export function nextTime(doc: Y.Doc): number {
  let last = 0;
  for (const v of listFields(doc)) last = Math.max(last, v.createdAt);
  for (const p of doc.getMap<Proposal>("proposals").values())
    if (isObject(p) && isFiniteNumber(p.decidedAt))
      last = Math.max(last, p.decidedAt);
  return Math.max(Date.now(), last + 1);
}

// Newest first.
export function listVersions(doc: Y.Doc): Version[] {
  return newestFirst(
    [...versionsMap(doc).values()].map(withDefaults).filter((v) => v !== null),
  );
}

// Newest first, without unpacking any deck, which on a big deck takes a
// moment for each version. A packed one whose deck won't unpack is listed
// here, and readVersion gives null for it.
export function listVersionFields(doc: Y.Doc): VersionFields[] {
  return newestFirst(listFields(doc));
}

export function readVersion(doc: Y.Doc, versionId: string): Version | null {
  return withDefaults(versionsMap(doc).get(versionId));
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
    versions.set(
      id,
      pack({
        id,
        name,
        savedBy,
        createdAt: nextTime(doc),
        auto: options.auto ?? false,
        deck: readDeck(doc),
      }),
    );
    newestFirst(listFields(doc).filter((v) => v.auto))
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
    const version = readVersion(doc, versionId);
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
    const version = readVersion(doc, versionId);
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
// readDeck hands back the same slide until something on it changes, so with
// Versions open, typing in a box turns only its own slide into a string again,
// not the whole deck.
const slideStrings = new WeakMap<Slide, string>();

function slideString(slide: Slide): string {
  let found = slideStrings.get(slide);
  if (found === undefined) {
    found = JSON.stringify(slide);
    slideStrings.set(slide, found);
  }
  return found;
}

function fingerprint(deck: Deck) {
  let found = fingerprints.get(deck);
  if (!found) {
    const slides = deck.slides.map(slideString);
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
      .filter((s, i) => {
        const text = current.byId.get(s.id);
        if (text === undefined || text !== then.slides[i]) return true;
        // The same text, so keep one copy of it: two copies are compared
        // character by character, one with itself at once, and with Versions
        // open that's every slide of every version on each keystroke.
        then.slides[i] = text;
        return false;
      })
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
