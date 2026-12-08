import * as Y from "yjs";
import { blameMap } from "./blame";
import { slidesArray, tablesMap } from "./deck";
import { acceptsMap, proposalsMap } from "./proposals";

// Undo and redo for one person's own edits: their changes to slides and
// tables, and their accepts and rejects. Changes from other people and agents
// arrive through the sync provider, with it as the origin, so they're never
// undone here. Saved versions aren't part of it; they're deleted on purpose.
// Who changed each box goes back with the change itself.
export function createUndoManager(doc: Y.Doc): Y.UndoManager {
  const proposals = proposalsMap(doc);
  const decides = (changed: Map<unknown, unknown>) => changed.has(proposals);
  // Quick edits are grouped into one step, but two accepts a moment apart
  // are two decisions, so each one starts and ends a step of its own.
  const manager: Y.UndoManager = new Y.UndoManager(
    [
      slidesArray(doc),
      tablesMap(doc),
      proposals,
      acceptsMap(doc),
      blameMap(doc),
    ],
    {
      trackedOrigins: new Set([null]),
      captureTransaction: (transaction) => {
        if (transaction.local && decides(transaction.changedParentTypes))
          manager.stopCapturing();
        return true;
      },
    },
  );
  manager.on("stack-item-added", ({ changedParentTypes }) => {
    if (decides(changedParentTypes)) manager.stopCapturing();
  });
  return manager;
}
