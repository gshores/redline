import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  addElement,
  addSlide,
  addTable,
  deleteElement,
  deleteSlide,
  duplicateElement,
  duplicateSlide,
  linkNumber,
  moveSlide,
  refreshNumber,
  setCell,
  unlinkNumber,
  updateElement,
} from "../src/shared/deck";
import {
  acceptProposal,
  addProposal,
  rejectProposal,
} from "../src/shared/proposals";
import {
  askAgent,
  claimRequest,
  closeRequest,
  finishRequest,
} from "../src/shared/requests";
import { createUndoManager } from "../src/shared/undo";
import {
  deleteVersion,
  restoreVersion,
  saveVersion,
} from "../src/shared/versions";

// Each change to a deck should be one Yjs transaction, so other editors see
// it whole and never half-applied. A change made outside `doc.transact`
// would show up here as more than one.
describe("every deck change is one Yjs transaction", () => {
  const doc = new Y.Doc();
  let count = 0;
  doc.on("afterTransaction", () => count++);
  const transactions = (change: () => unknown) => {
    count = 0;
    change();
    return count;
  };

  const claude = { name: "Claude", color: "#f97316" };
  let slideId = "";
  let boxId = "";
  let tableId = "";
  let versionId = "";
  let requestId = "";
  // Proposals to decide, made before anything is counted.
  const toAccept = addProposal(doc, claude, "s", { kind: "addSlide" }).id;
  const toReject = addProposal(doc, claude, "s", { kind: "addSlide" }).id;

  const undo = createUndoManager(doc);
  const changes: [string, () => unknown][] = [
    ["addSlide", () => (slideId = addSlide(doc))],
    ["addTable", () => (tableId = addTable(doc, "T", [["a"], ["10"]]))],
    [
      "addElement",
      () => (boxId = addElement(doc, slideId, { type: "text", text: "x" })!),
    ],
    [
      "updateElement",
      () => updateElement(doc, boxId, { text: "y", x: 5, fill: "#000000" }),
    ],
    ["setCell (grows the table)", () => setCell(doc, tableId, 3, 2, "7")],
    [
      "linkNumber",
      () =>
        linkNumber(doc, boxId, { tableId, row: 1, col: 0, format: "plain" }),
    ],
    ["refreshNumber", () => refreshNumber(doc, boxId, 0)],
    ["unlinkNumber", () => unlinkNumber(doc, boxId, 0)],
    ["addProposal", () => addProposal(doc, claude, "s", { kind: "addSlide" })],
    ["acceptProposal", () => acceptProposal(doc, toAccept, "Jordan")],
    ["rejectProposal", () => rejectProposal(doc, toReject, "Jordan")],
    ["askAgent", () => (requestId = askAgent(doc, "r", {}, "Jordan").id)],
    ["claimRequest", () => claimRequest(doc, requestId, claude)],
    ["finishRequest", () => finishRequest(doc, requestId, claude)],
    ["closeRequest", () => closeRequest(doc, requestId, "Jordan")],
    ["saveVersion", () => (versionId = saveVersion(doc, "v", "Jordan"))],
    ["restoreVersion", () => restoreVersion(doc, versionId, "Jordan")],
    ["deleteVersion", () => deleteVersion(doc, versionId)],
    ["duplicateElement", () => duplicateElement(doc, boxId)],
    ["duplicateSlide", () => duplicateSlide(doc, slideId)],
    ["moveSlide", () => moveSlide(doc, slideId, 1)],
    ["undo", () => undo.undo()],
    ["redo", () => undo.redo()],
    ["deleteElement", () => deleteElement(doc, boxId)],
    ["deleteSlide", () => deleteSlide(doc, slideId)],
  ];

  it.each(changes)("%s", (_, change) => {
    expect(transactions(change)).toBe(1);
  });
});
