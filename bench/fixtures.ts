// The decks the bench times, built with the code being timed (loaded from a
// folder by path), the same every run.
import * as Y from "yjs";
import type * as AnimationsModule from "../src/shared/animations";
import type * as DeckModule from "../src/shared/deck";
import type * as LinksModule from "../src/shared/links";
import type * as ProposalsModule from "../src/shared/proposals";
import type * as VersionsModule from "../src/shared/versions";
import { rng, type Rng } from "../tests/random";

// Imports a file of the code being timed, by its path from the repo root.
export type Load = <T>(path: string) => Promise<T>;

export interface Model {
  deck: typeof DeckModule;
  links: typeof LinksModule;
  proposals: typeof ProposalsModule;
  versions: typeof VersionsModule;
}

export async function loadModel(load: Load): Promise<Model> {
  return {
    deck: await load("src/shared/deck.ts"),
    links: await load("src/shared/links.ts"),
    proposals: await load("src/shared/proposals.ts"),
    versions: await load("src/shared/versions.ts"),
  };
}

export const claude = { name: "Claude", color: "#f97316" };
const AGENTS = [
  claude,
  { name: "Claude (Sam)", color: "#a855f7" },
  { name: "Claude (Ana)", color: "#0ea5e9" },
  { name: "Claude (Lee)", color: "#22c55e" },
];

// Ids and clocks from a seed while a fixture is built, so its file is the
// same size in every run and a change in size means the code changed.
export function pinned<T>(seed: number, build: () => T): T {
  const r = rng(seed);
  const { randomUUID } = crypto;
  const { now } = Date;
  let clock = 1_750_000_000_000;
  const hex = (n: number) =>
    Array.from({ length: n }, () => r.int(16).toString(16)).join("");
  crypto.randomUUID = () =>
    `${hex(8)}-${hex(4)}-${hex(4)}-${hex(4)}-${hex(12)}` as ReturnType<
      typeof randomUUID
    >;
  Date.now = () => (clock += 1000);
  try {
    return build();
  } finally {
    crypto.randomUUID = randomUUID;
    Date.now = now;
  }
}

// Fixtures are built by client 1 and copies edited by client 2: Yjs would
// pick a new random id for a copy still using the one it was built with.
export function newDoc(clientID = 1): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = clientID;
  return doc;
}

export function copyOf(update: Uint8Array): Y.Doc {
  const doc = newDoc(2);
  Y.applyUpdate(doc, update);
  return doc;
}

export const BIG = { slides: 60, boxes: 15, versions: 20, pending: 30 };

// A deck the size of a long board deck: 900 boxes, half the text boxes with
// a linked number, 20 saved versions and 30 pending suggestions.
export function bigDeck(m: Model) {
  return pinned(42, () => {
    const r = rng(42);
    const doc = newDoc();
    const tables = [0, 1, 2].map((t) =>
      m.deck.addTable(
        doc,
        `Table ${t}`,
        Array.from({ length: 20 }, (_, row) =>
          Array.from({ length: 6 }, (_, col) =>
            row === 0 ? `Col ${col}` : String(1000 + r.int(9_000_000)),
          ),
        ),
      ),
    );
    for (let s = 0; s < BIG.slides; s++) {
      const slideId = m.deck.addSlide(doc);
      for (let b = 0; b < BIG.boxes; b++) {
        const type = r.pick(["text", "text", "rect", "ellipse"] as const);
        const id = m.deck.addElement(doc, slideId, {
          type,
          x: r.int(700),
          y: r.int(400),
          w: 100 + r.int(250),
          h: 40 + r.int(120),
          text:
            type === "text"
              ? `Line ${b} of slide ${s} with some words to wrap around`
              : "",
        })!;
        if (type === "text" && r.chance(0.5))
          m.links.linkNumber(doc, id, {
            tableId: r.pick(tables),
            row: 1 + r.int(19),
            col: 1 + r.int(5),
            format: r.pick(["number", "currency", "millions"] as const),
          });
      }
    }
    for (let v = 0; v < BIG.versions; v++) {
      m.versions.saveVersion(doc, `v${v}`, "Jordan", { auto: v % 2 === 0 });
      // Each version differs a little from the next.
      const box = randomBox(m, doc, r);
      m.deck.updateElement(doc, box.id, { x: r.int(700) });
      m.deck.setCell(
        doc,
        r.pick(tables),
        1 + r.int(19),
        1 + r.int(5),
        String(r.int(1e6)),
      );
    }
    for (let p = 0; p < BIG.pending; p++) {
      const box = randomBox(m, doc, r);
      m.proposals.addProposal(doc, claude, `Edit ${p}`, {
        kind: "updateElement",
        elementId: box.id,
        baseVersion: m.deck.elementVersion(box),
        changes: { text: `Proposed ${p}` },
      });
    }
    return { doc, tables };
  });
}

function randomBox(m: Model, doc: Y.Doc, r: Rng) {
  return r.pick(r.pick(m.deck.readDeck(doc).slides).elements);
}

function updateOp(m: Model, doc: Y.Doc, r: Rng, text: string) {
  const box = randomBox(m, doc, r);
  return {
    kind: "updateElement" as const,
    elementId: box.id,
    baseVersion: m.deck.elementVersion(box),
    changes: { text, x: r.int(700) },
  };
}

// What an agent writes for a transition of its own: a few KB of drawing
// code, which every saved version of the deck copies.
export const CODE_SOURCE =
  "function frame(t, scene) {\n  const ctx = scene.ctx;\n  ctx.drawImage(scene.from, 0, 0);\n" +
  Array.from(
    { length: 40 },
    (_, i) =>
      `  // Strip ${i}\n  ctx.globalAlpha = Math.min(1, (t * ${i + 1}) / 40);\n  ctx.drawImage(scene.to, ${i * 24}, 0, 24, 540, ${i * 24}, (1 - t) * ${(i % 7) * 30}, 24, 540);\n`,
  ).join("") +
  "}\n";

const TRANSITION_TYPES = ["fade", "push", "wipe", "morph", "cube", "zoom"];
const PARAGRAPHS = [
  "Revenue grew 18% to $4.6M",
  "Gross margin reached 62%",
  "1,240 customers, up from 980",
  "Churn fell for the third quarter running",
  "Two new regions opened in the spring",
  "Hiring stays flat through the year",
];

// A 40-slide deck as people build them now: titles, bulleted text, shapes
// and lines, linked numbers, a transition on every slide and animations on
// every other one. With `code`, each transition is one an agent wrote.
export function animatedDeck(m: Model, { code }: { code: boolean }) {
  return pinned(40, () => {
    const r = rng(40);
    const doc = newDoc();
    const table = m.deck.addTable(
      doc,
      "Numbers",
      Array.from({ length: 10 }, (_, row) =>
        Array.from({ length: 4 }, (_, col) =>
          row === 0 ? `Col ${col}` : String(1000 + r.int(9_000_000)),
        ),
      ),
    );
    for (let s = 0; s < 40; s++) {
      const slideId = m.deck.addSlide(doc);
      const add = (fields: Parameters<typeof m.deck.addElement>[2]) =>
        m.deck.addElement(doc, slideId, fields)!;
      const title = add({
        type: "text",
        x: 60,
        y: 30,
        w: 840,
        h: 70,
        fontSize: 40,
        bold: true,
        text: `Slide ${s + 1}: how the quarter went`,
      });
      const body = add({
        type: "text",
        x: 60,
        y: 120,
        w: 520,
        h: 300,
        list: "bullet",
        text: PARAGRAPHS.slice(0, 3 + r.int(4)).join("\n"),
      });
      const shapes = [0, 1, 2].map((i) =>
        add({
          type: r.pick(["rect", "ellipse", "diamond"] as const),
          x: 620 + i * 90,
          y: 140 + r.int(200),
          w: 80,
          h: 80,
          fill: r.pick(["#4f7cff", "#f97316", "#22c55e"]),
        }),
      );
      add({ type: "line", x: 60, y: 440, w: 840, h: 0 });
      for (let n = 0; n < 4; n++) {
        const id = add({
          type: "text",
          x: 60 + n * 220,
          y: 460,
          w: 200,
          h: 50,
          fontSize: 18,
          text: `Metric ${n}`,
        });
        m.links.linkNumber(doc, id, {
          tableId: table,
          row: 1 + r.int(9),
          col: 1 + r.int(3),
          format: r.pick(["number", "currency", "millions"] as const),
        });
      }
      add({
        type: "text",
        x: 620,
        y: 360,
        w: 280,
        h: 60,
        fontSize: 14,
        italic: true,
        text: "Source: finance team",
      });
      m.deck.setTransition(
        doc,
        slideId,
        code
          ? {
              type: "code",
              option: "",
              duration: 1500,
              code: {
                name: `Strips ${s + 1}`,
                source: CODE_SOURCE,
                fallback: "fade",
              },
            }
          : ({
              type: r.pick(TRANSITION_TYPES),
              option: "",
              duration: 1000,
            } as Parameters<typeof m.deck.setTransition>[2]),
      );
      if (s % 2 === 0)
        m.deck.setAnimations(doc, slideId, [
          step("a", title, "flyIn", "onClick"),
          step("b", body, "fade", "withPrevious", true),
          step("c", shapes[0], "pulse", "afterPrevious"),
          step("d", shapes[1], "zoom", "onClick"),
          step("e", shapes[2], "fadeOut", "onClick"),
        ]);
    }
    return doc;
  });
}

function step(
  id: string,
  elementId: string,
  effect: AnimationsModule.EffectType,
  trigger: AnimationsModule.Trigger,
  byParagraph = false,
) {
  return {
    id,
    elementId,
    effect,
    option: "",
    trigger,
    delay: 0,
    duration: 500,
    byParagraph,
  };
}

// One slide whose animations play `parts` pieces: 200 steps (the most a
// slide holds) on 50 overlapping text boxes, each step by paragraph.
export function partsSlide(m: Model, parts: number) {
  const paragraphs = Math.max(1, Math.round(parts / 200));
  const doc = newDoc();
  const slideId = m.deck.addSlide(doc);
  const text = Array.from(
    { length: paragraphs },
    (_, i) => `Point ${i + 1}`,
  ).join("\n");
  const steps = [];
  for (let b = 0; b < 50; b++) {
    const id = m.deck.addElement(doc, slideId, {
      type: "text",
      x: (b % 10) * 80,
      y: Math.floor(b / 10) * 90,
      w: 200,
      h: 200,
      fontSize: 10,
      text,
    })!;
    steps.push(
      step(`${b}a`, id, "fade", b % 5 === 0 ? "onClick" : "withPrevious", true),
      step(`${b}b`, id, "pulse", "afterPrevious", true),
      step(`${b}c`, id, "fadeOut", "withPrevious", true),
      step(`${b}d`, id, "wipe", "afterPrevious", true),
    );
  }
  m.deck.setAnimations(doc, slideId, steps);
  return m.deck.readDeck(doc).slides[0];
}

// The big deck with 300 suggestions from four agents: accepted, rejected
// with notes, revised (in chains), superseded and pending. The last is a
// pending change set of 20 edits from Claude, to preview.
export function agentsDeck(m: Model) {
  const { doc } = bigDeck(m);
  return pinned(300, () => {
    const r = rng(300);
    const map = m.proposals.proposalsMap(doc);
    while (map.size < 299) {
      const agent = r.pick(AGENTS);
      const change = r.chance(0.2)
        ? {
            kind: "changeSet" as const,
            ops: Array.from({ length: 5 + r.int(16) }, (_, i) =>
              updateOp(m, doc, r, `Set edit ${i}`),
            ),
          }
        : updateOp(m, doc, r, `Edit ${map.size}`);
      let p = m.proposals.addProposal(doc, agent, `Change ${map.size}`, change);
      // Rejected with a note, then revised, sometimes more than once.
      while (r.chance(0.35) && map.size < 299) {
        m.proposals.rejectProposal(doc, p.id, "Jordan", "Too wordy");
        const revised = m.proposals.reviseProposal(
          doc,
          agent,
          p.id,
          `Revised ${map.size}`,
          updateOp(m, doc, r, `Shorter ${map.size}`),
        );
        if (!revised.ok) break;
        p = revised.proposal;
      }
      const roll = r.next();
      if (roll < 0.2) m.proposals.acceptProposal(doc, p.id, "Jordan");
      else if (roll < 0.45)
        m.proposals.rejectProposal(doc, p.id, "Jordan", "Not now");
      else if (roll < 0.5 && map.size < 299)
        m.proposals.reviseProposal(
          doc,
          agent,
          p.id,
          `Superseding ${map.size}`,
          updateOp(m, doc, r, "Superseding"),
        );
    }
    const slides = m.deck.readDeck(doc).slides;
    const preview = m.proposals.addProposal(doc, claude, "Twenty edits", {
      kind: "changeSet",
      ops: slides.slice(40, 60).map((s, i) => ({
        kind: "updateElement" as const,
        elementId: s.elements[0].id,
        baseVersion: m.deck.elementVersion(s.elements[0]),
        changes: { text: `Previewed ${i}`, y: 20 },
      })),
    });
    return { doc, previewId: preview.id };
  });
}

// 1,000 suggestions on a small deck, a third of them in revision chains of
// two to five versions.
export function manyProposals(m: Model) {
  return pinned(1000, () => {
    const r = rng(1000);
    const doc = newDoc();
    for (let s = 0; s < 10; s++) {
      const slideId = m.deck.addSlide(doc);
      for (let b = 0; b < 5; b++)
        m.deck.addElement(doc, slideId, {
          type: "text",
          x: b * 100,
          y: 50,
          text: `Box ${b}`,
        });
    }
    const map = m.proposals.proposalsMap(doc);
    while (map.size < 1000) {
      const agent = r.pick(AGENTS);
      let p = m.proposals.addProposal(
        doc,
        agent,
        `Edit ${map.size}`,
        updateOp(m, doc, r, `Edit ${map.size}`),
      );
      if (r.chance(0.33))
        for (let v = 1 + r.int(4); v > 0 && map.size < 1000; v--) {
          m.proposals.rejectProposal(doc, p.id, "Jordan", "Again");
          const revised = m.proposals.reviseProposal(
            doc,
            agent,
            p.id,
            `Revision of ${p.id}`,
            updateOp(m, doc, r, "Revised"),
          );
          if (!revised.ok) break;
          p = revised.proposal;
        }
      if (r.chance(0.1)) m.proposals.acceptProposal(doc, p.id, "Jordan");
      else if (r.chance(0.4))
        m.proposals.rejectProposal(doc, p.id, "Jordan", "No");
    }
    return doc;
  });
}

// The 40-slide deck with `count` saved versions: up to 20 that accepts
// saved, the rest named by people.
export function versionedDeck(m: Model, count: number) {
  const doc = animatedDeck(m, { code: false });
  return pinned(count, () => {
    const r = rng(count);
    for (let v = 0; v < count; v++) {
      m.versions.saveVersion(doc, `v${v}`, "Jordan", { auto: v < 20 });
      const box = randomBox(m, doc, r);
      m.deck.updateElement(doc, box.id, { x: r.int(700) });
    }
    return doc;
  });
}

// Puts up a suggestion to accept, as an agent would.
export function proposeOne(m: Model, doc: Y.Doc, r: Rng) {
  return m.proposals.addProposal(
    doc,
    claude,
    "One edit",
    updateOp(m, doc, r, "Accepted text"),
  ).id;
}

// The 40-slide deck's file after 0, 20 and 60 accepted suggestions.
export function grownDeck(m: Model, code: boolean) {
  const doc = animatedDeck(m, { code });
  return pinned(60, () => {
    const r = rng(60);
    const files = new Map<number, Uint8Array>();
    for (let n = 0; n <= 60; n++) {
      if (n === 0 || n === 20 || n === 60)
        files.set(n, Y.encodeStateAsUpdate(doc));
      if (n < 60)
        m.proposals.acceptProposal(doc, proposeOne(m, doc, r), "Jordan");
    }
    return files;
  });
}
