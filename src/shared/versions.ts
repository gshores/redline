import type * as Y from "yjs";
import {
  addSlide,
  addTable,
  type Deck,
  newId,
  readDeck,
  slidesArray,
  tablesMap,
} from "./deck";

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

// Newest first.
export function listVersions(doc: Y.Doc): Version[] {
  return [...versionsMap(doc).values()].sort(
    (a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id),
  );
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
      createdAt: Date.now(),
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
    const version = versionsMap(doc).get(versionId);
    if (!version) return;
    saveVersion(doc, `Before restoring "${version.name}"`, restoredBy, {
      auto: true,
    });
    const slides = slidesArray(doc);
    slides.delete(0, slides.length);
    for (const slide of version.deck.slides)
      addSlide(doc, { id: slide.id, elements: slide.elements });
    const tables = tablesMap(doc);
    for (const id of [...tables.keys()]) tables.delete(id);
    for (const table of version.deck.tables)
      addTable(doc, table.name, table.cells, table.id);
    restored = true;
  });
  return restored;
}
