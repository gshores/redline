// A simulated network of editors making random edits, for convergence fuzzing.
import * as Y from "yjs";
import { blameMap, setEditor } from "../src/shared/blame";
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
  readDeck,
  setBackground,
  setCell,
  setNotes,
  slidesArray,
  tablesMap,
  updateElement,
} from "../src/shared/deck";
import {
  acceptProposal,
  addProposal,
  listProposals,
  proposalsMap,
  rejectProposal,
} from "../src/shared/proposals";
import {
  listVersions,
  restoreVersion,
  saveVersion,
  versionsMap,
} from "../src/shared/versions";
import { type Rng, rng } from "./random";

interface Client {
  doc: Y.Doc;
  // Updates this client made that others haven't received yet, per peer.
  outbox: Uint8Array[][];
}

// Decks stay about as big as real ones. Unchecked, adds outpace deletes and
// 10,000 operations grow a deck to hundreds of slides, with every saved
// version a full copy of it, until 16 clients in one worker run out of memory.
const MAX_SLIDES = 30;
const MAX_BOXES = 12;

// A random slide and a random box on it, found without walking the whole deck.
function randomTargets(r: Rng, doc: Y.Doc) {
  const slides = slidesArray(doc);
  const slide = slides.length > 0 ? slides.get(r.int(slides.length)) : null;
  const elements = slide?.get("elements") as
    Y.Array<Y.Map<unknown>> | undefined;
  const element =
    elements && elements.length > 0
      ? elements.get(r.int(elements.length))
      : null;
  return {
    slideCount: slides.length,
    boxCount: elements?.length ?? 0,
    slide: slide?.get("id") as string | undefined,
    element: element?.get("id") as string | undefined,
    tables: [...tablesMap(doc).keys()],
  };
}

// One random edit, the kind a person (or an accepted proposal) makes.
function randomOp(r: Rng, doc: Y.Doc) {
  const { slideCount, boxCount, slide, element, tables } = randomTargets(
    r,
    doc,
  );
  const roll = r.next();
  // When a deck is full, an add falls through to the delete after it.
  const roomForSlides = slideCount < MAX_SLIDES;
  if (!slide || (roll < 0.05 && roomForSlides))
    addSlide(doc, { index: r.int(slideCount + 1) });
  else if (roll < 0.08 && slideCount > 2) deleteSlide(doc, slide);
  else if ((roll < 0.25 && boxCount < MAX_BOXES) || !element)
    addElement(doc, slide, {
      type: r.pick(["text", "rect", "ellipse", "star", "arrow"] as const),
      x: r.int(900),
      y: r.int(500),
      text: `t${r.int(1000)}`,
    });
  else if (roll < 0.31) deleteElement(doc, element);
  else if (roll < 0.32) duplicateElement(doc, element);
  else if (roll < 0.325 && roomForSlides) duplicateSlide(doc, slide);
  else if (roll < 0.33) moveSlide(doc, slide, r.int(slideCount));
  else if (roll < 0.34) moveElement(doc, element, r.int(6));
  else if (roll < 0.345)
    setBackground(doc, slide, r.pick(["#000000", "#fef3c7"]));
  else if (roll < 0.347 && roomForSlides)
    addSlides(
      doc,
      [
        { background: "#eeeeee", elements: [] },
        { background: "#ffffff", elements: [] },
      ],
      r.int(slideCount + 1),
    );
  else if (roll < 0.35) setNotes(doc, slide, `n${r.int(1000)}`);
  else if (roll < 0.75)
    updateElement(
      doc,
      element,
      r.pick([
        { text: `t${r.int(1000)}` },
        { x: r.int(900), y: r.int(500) },
        { w: 20 + r.int(400), h: 20 + r.int(200) },
        { fill: r.pick(["#ff0000", "#00ff00", "none"]) },
        { bold: r.chance(0.5), align: r.pick(["left", "right"] as const) },
        { stroke: r.pick(["#000000", "none"]), radius: r.int(20) },
        {
          list: r.pick(["none", "bullet", "number"] as const),
          text: "a\n\tb",
        },
        { rotation: r.int(360), flipH: r.chance(0.5) },
        { underline: r.chance(0.5), lineSpacing: r.pick([1, 1.5]) },
        { opacity: r.pick([1, 0.5]), strike: r.chance(0.5) },
      ]),
    );
  else if (roll < 0.8 && (tables.length === 0 || r.chance(0.1)))
    addTable(doc, `T${r.int(100)}`, [["a", "b"]]);
  else if (roll < 0.82)
    setCell(doc, r.pick(tables), r.int(4), r.int(3), String(r.int(1e6)));
  else if (roll < 0.92)
    addProposal(doc, { name: "Claude", color: "#f97316" }, "edit", {
      kind: "updateElement",
      elementId: element,
      baseVersion: "00000000",
      changes: { text: `p${r.int(1000)}` },
    });
  else if (roll < 0.93)
    saveVersion(doc, `v${r.int(1000)}`, "fuzz", { auto: r.chance(0.8) });
  else if (roll < 0.935) {
    const versions = [...versionsMap(doc).keys()];
    if (versions.length > 0) restoreVersion(doc, r.pick(versions), "fuzz");
  } else {
    const pending = [...proposalsMap(doc).values()].filter(
      (p) => p.status === "pending",
    );
    if (pending.length === 0) return;
    const p = r.pick(pending);
    if (r.chance(0.5))
      acceptProposal(doc, p.id, "fuzz", { overrideStale: true });
    else rejectProposal(doc, p.id, "fuzz");
  }
}

function deliver(
  r: Rng,
  clients: Client[],
  from: number,
  to: number,
  everything = false,
) {
  const queue = clients[from].outbox[to];
  if (queue.length === 0) return;
  // Sometimes hold back a random part of the queue, so later updates arrive
  // before earlier ones.
  const held =
    !everything && r.chance(0.3) ? queue.filter(() => r.chance(0.5)) : [];
  const sent = queue.filter((u) => !held.includes(u));
  clients[from].outbox[to] = held;
  if (sent.length > 0)
    Y.applyUpdate(clients[to].doc, Y.mergeUpdates(sent), "net");
}

function state(doc: Y.Doc) {
  return JSON.stringify({
    deck: readDeck(doc),
    proposals: listProposals(doc),
    versions: listVersions(doc),
    // Sorted, since keys come in the order each client heard of them.
    blame: [...blameMap(doc).entries()].sort(([a], [b]) => a.localeCompare(b)),
  });
}

export function runSeed(seed: number, ops: number) {
  const r = rng(seed);
  const count = 2 + (seed % 15);
  const clients: Client[] = [];
  for (let i = 0; i < count; i++) {
    const doc = new Y.Doc();
    // So every edit records who made it, as it does in the editor.
    setEditor(doc, { name: `p${i}`, color: "#2563eb" });
    const client: Client = { doc, outbox: [] };
    for (let j = 0; j < count; j++) client.outbox.push([]);
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === "net") return;
      for (let j = 0; j < count; j++)
        if (j !== i) client.outbox[j].push(update);
    });
    clients.push(client);
  }

  for (let op = 0; op < ops; op++) {
    randomOp(r, r.pick(clients).doc);
    // Let some messages through, in random order between random peers.
    for (let k = r.int(3); k > 0; k--) {
      const from = r.int(count);
      const to = r.int(count);
      if (from !== to) deliver(r, clients, from, to);
    }
  }

  // Everyone eventually hears everything.
  for (let from = 0; from < count; from++)
    for (let to = 0; to < count; to++)
      if (from !== to) deliver(r, clients, from, to, true);

  const states = clients.map((c) => state(c.doc));
  return { count, converged: states.every((s) => s === states[0]) };
}
