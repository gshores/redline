import { expect, it } from "vitest";
import * as Y from "yjs";
import {
  addElement,
  addSlide,
  addSlides,
  addTable,
  deleteElement,
  deleteSlide,
  duplicateElement,
  duplicateSlide,
  moveElement,
  moveSlide,
  setBackground,
  setCell,
  setNotes,
  unlinkNumber,
  updateElement,
} from "../src/shared/deck";
import { linkNumber, refreshNumber } from "../src/shared/links";
import {
  acceptProposal,
  addProposal,
  rejectProposal,
  reviseProposal,
} from "../src/shared/proposals";
import {
  askAgent,
  claimRequest,
  closeRequest,
  finishRequest,
} from "../src/shared/requests";
import { seedDemoDeck } from "../src/shared/seed";
import { createUndoManager } from "../src/shared/undo";
import {
  deleteVersion,
  restoreVersion,
  saveVersion,
} from "../src/shared/versions";

const claude = { name: "Claude", color: "#f97316" };

// A deck with something for every change to act on: two slides, two boxes,
// a table with a number linked into the first box (and since changed), a
// saved version, two pending proposals and an open request.
function setup() {
  const doc = new Y.Doc();
  const slideId = addSlide(doc);
  const otherSlideId = addSlide(doc);
  const boxId = addElement(doc, slideId, { type: "text", text: "x" })!;
  const otherBoxId = addElement(doc, slideId, { type: "rect" })!;
  const tableId = addTable(doc, "T", [["a"], ["10"]]);
  linkNumber(doc, boxId, { tableId, row: 1, col: 0, format: "plain" });
  setCell(doc, tableId, 1, 0, "20");
  const versionId = saveVersion(doc, "v", "Jordan");
  const toAccept = addProposal(doc, claude, "s", { kind: "addSlide" }).id;
  const toReject = addProposal(doc, claude, "s", { kind: "addSlide" }).id;
  const requestId = askAgent(doc, "r", {}, "Jordan").id;
  // Made last, so setting up isn't something to undo.
  const undo = createUndoManager(doc);
  return {
    doc,
    slideId,
    otherSlideId,
    boxId,
    otherBoxId,
    tableId,
    versionId,
    toAccept,
    toReject,
    requestId,
    undo,
  };
}

type Setup = ReturnType<typeof setup>;

// Each change to a deck should be one Yjs transaction, so other editors see
// it whole and never half-applied. A change made outside `doc.transact`
// would show up here as more than one. A transaction that changed nothing
// isn't counted, so a change that silently did nothing fails too.
function transactions(doc: Y.Doc, change: () => unknown) {
  let count = 0;
  const countIfChanged = (tr: Y.Transaction) => {
    if (tr.changed.size > 0) count++;
  };
  doc.on("afterTransaction", countIfChanged);
  change();
  doc.off("afterTransaction", countIfChanged);
  return count;
}

const changes: [string, (s: Setup) => unknown, ((s: Setup) => unknown)?][] = [
  ["addSlide", (s) => addSlide(s.doc)],
  [
    "addSlides",
    (s) =>
      addSlides(s.doc, [
        { background: "#000000", elements: [] },
        { background: "#ffffff", notes: "n", elements: [] },
      ]),
  ],
  ["setBackground", (s) => setBackground(s.doc, s.slideId, "#000000")],
  ["setNotes", (s) => setNotes(s.doc, s.slideId, "Say hello")],
  ["deleteSlide", (s) => deleteSlide(s.doc, s.slideId)],
  ["duplicateSlide", (s) => duplicateSlide(s.doc, s.slideId)],
  ["moveSlide", (s) => moveSlide(s.doc, s.slideId, 1)],
  ["addElement", (s) => addElement(s.doc, s.slideId, { type: "text" })],
  [
    "updateElement",
    (s) => updateElement(s.doc, s.boxId, { text: "y", x: 5, fill: "#000000" }),
  ],
  ["duplicateElement", (s) => duplicateElement(s.doc, s.boxId)],
  ["moveElement", (s) => moveElement(s.doc, s.boxId, 1)],
  ["deleteElement", (s) => deleteElement(s.doc, s.boxId)],
  ["addTable", (s) => addTable(s.doc, "U", [["b"]])],
  ["setCell (grows the table)", (s) => setCell(s.doc, s.tableId, 3, 2, "7")],
  [
    "linkNumber",
    (s) =>
      linkNumber(s.doc, s.otherBoxId, {
        tableId: s.tableId,
        row: 1,
        col: 0,
        format: "plain",
      }),
  ],
  ["refreshNumber", (s) => refreshNumber(s.doc, s.boxId, 0)],
  ["unlinkNumber", (s) => unlinkNumber(s.doc, s.boxId, 0)],
  ["seedDemoDeck", (s) => seedDemoDeck(s.doc)],
  ["addProposal", (s) => addProposal(s.doc, claude, "s", { kind: "addSlide" })],
  ["acceptProposal", (s) => acceptProposal(s.doc, s.toAccept, "Jordan")],
  ["rejectProposal", (s) => rejectProposal(s.doc, s.toReject, "Jordan", "no")],
  [
    "reviseProposal",
    (s) => reviseProposal(s.doc, claude, s.toReject, "s", { kind: "addSlide" }),
    (s) => rejectProposal(s.doc, s.toReject, "Jordan", "no"),
  ],
  ["askAgent", (s) => askAgent(s.doc, "q", {}, "Jordan")],
  ["claimRequest", (s) => claimRequest(s.doc, s.requestId, claude)],
  [
    "finishRequest",
    (s) => finishRequest(s.doc, s.requestId, claude),
    (s) => claimRequest(s.doc, s.requestId, claude),
  ],
  ["closeRequest", (s) => closeRequest(s.doc, s.requestId, "Jordan")],
  ["saveVersion", (s) => saveVersion(s.doc, "w", "Jordan")],
  ["restoreVersion", (s) => restoreVersion(s.doc, s.versionId, "Jordan")],
  ["deleteVersion", (s) => deleteVersion(s.doc, s.versionId)],
  [
    "undo",
    (s) => s.undo.undo(),
    (s) => updateElement(s.doc, s.boxId, { text: "y" }),
  ],
  [
    "redo",
    (s) => s.undo.redo(),
    (s) => {
      updateElement(s.doc, s.boxId, { text: "y" });
      s.undo.undo();
    },
  ],
];

it.each(changes)("%s is one Yjs transaction", (_, change, before) => {
  const s = setup();
  before?.(s);
  expect(transactions(s.doc, () => change(s))).toBe(1);
});
