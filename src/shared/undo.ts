import * as Y from "yjs";
import { blameMap } from "./blame";
import { slidesArray, tablesMap } from "./deck";
import { proposalsMap } from "./proposals";

// Undo and redo for one person's own edits: their changes to slides and
// tables, and their accepts and rejects. Changes from other people and agents
// arrive through the sync provider, with it as the origin, so they're never
// undone here. Saved versions aren't part of it; they're deleted on purpose.
// Who changed each box goes back with the change itself.
export function createUndoManager(doc: Y.Doc): Y.UndoManager {
  return new Y.UndoManager(
    [slidesArray(doc), tablesMap(doc), proposalsMap(doc), blameMap(doc)],
    { trackedOrigins: new Set([null]) },
  );
}
