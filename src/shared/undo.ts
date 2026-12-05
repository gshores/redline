import * as Y from "yjs";
import { slidesArray, tablesMap } from "./deck";
import { proposalsMap } from "./proposals";

// Undo and redo for one person's own edits: their changes to slides and
// tables, and their accepts and rejects. Changes from other people and agents
// arrive through the sync provider, with it as the origin, so they're never
// undone here. Saved versions aren't part of it; they're deleted on purpose.
export function createUndoManager(doc: Y.Doc): Y.UndoManager {
  return new Y.UndoManager(
    [slidesArray(doc), tablesMap(doc), proposalsMap(doc)],
    { trackedOrigins: new Set([null]) },
  );
}
