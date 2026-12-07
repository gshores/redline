import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { EFFECT_TYPES, TRIGGERS } from "../src/shared/animations";
import {
  type Deck,
  elementVersion,
  findElement,
  findSlide,
  getElement,
  type NumberFormat,
  type Slide,
  slideWithDefaults,
  withDefaults,
} from "../src/shared/deck";
import { type LintIssue, lintDeck } from "../src/shared/lint";
import { newBoxId, proposedDeck } from "../src/shared/preview";
import {
  canOverride,
  chainVersions,
  changeSetProblem,
  deckFinder,
  onSlide,
  opsOf,
  partsOf,
  type Proposal,
  proposalChain,
  type ProposalOp,
  type ProposedChange,
  staleReason,
} from "../src/shared/proposals";
import { TRANSITION_TYPES } from "../src/shared/transitions";
import { lintChange } from "../src/server/mcp";
import { type Rng, rng } from "./random";

// propose_* linted the whole deck twice, list_proposals walked a revision
// chain per proposal, and staleReason searched the deck once per edit. These
// are the old versions, to check the faster ones return exactly the same,
// on decks and proposals as broken as anyone could write.

function describeIssueBefore(change: ProposedChange, issue: LintIssue) {
  const edit = opsOf(change).findIndex(
    (_, i) => newBoxId(i) === issue.elementId,
  );
  return {
    slide: issue.slideNumber,
    ...(edit >= 0 ? { addedByEdit: edit + 1 } : { boxId: issue.elementId }),
    kind: issue.kind,
    message: issue.message,
  };
}

function lintChangeBefore(deck: Deck, change: ProposedChange) {
  const key = (i: LintIssue) => `${i.elementId} ${i.kind} ${i.message}`;
  const before = lintDeck(deck);
  const after = lintDeck(proposedDeck(deck, change));
  const had = new Set(before.map(key));
  const has = new Set(after.map(key));
  return {
    added: after
      .filter((i) => !had.has(key(i)))
      .map((i) => describeIssueBefore(change, i)),
    fixed: before
      .filter((i) => !has.has(key(i)))
      .map((i) => describeIssueBefore(change, i)),
  };
}

function versionsBefore(proposals: Proposal[]) {
  return proposals.map((p) => proposalChain(proposals, p.id).indexOf(p) + 1);
}

function staleReasonBefore(
  doc: Y.Doc,
  op: ProposedChange,
  take?: string[],
): string | null {
  const ops = opsOf(op);
  const kept =
    take &&
    new Set(
      partsOf(op)
        .filter((part) => take.includes(part.key))
        .map((part) => part.edit),
    );
  const refs = new Set<string>();
  for (const [i, one] of ops.entries()) {
    if (kept && !kept.has(i)) continue;
    const reason = opStaleReasonBefore(doc, one, refs);
    if (reason)
      return ops.length > 1
        ? `Edit ${i + 1} of ${ops.length}: ${reason}`
        : reason;
    if (one.kind === "addSlide" && one.ref) refs.add(one.ref);
  }
  return null;
}

function opStaleReasonBefore(
  doc: Y.Doc,
  op: ProposalOp,
  refs: Set<string>,
): string | null {
  switch (op.kind) {
    case "updateElement":
    case "deleteElement": {
      const el = getElement(doc, op.elementId);
      if (!el) return "The box was deleted after the agent read it.";
      if (elementVersion(el) !== op.baseVersion)
        return "Someone changed the box after the agent read it.";
      return null;
    }
    case "addElement":
    case "setBackground":
    case "setTransition":
    case "setAnimations":
      return refs.has(op.slideId) || findSlide(doc, op.slideId)
        ? null
        : "The slide was deleted after the agent read it.";
    case "addSlide":
      return null;
  }
}

function canOverrideBefore(
  doc: Y.Doc,
  op: ProposedChange,
  take?: string[],
): boolean {
  const kept =
    take &&
    new Set(
      partsOf(op)
        .filter((part) => take.includes(part.key))
        .map((part) => part.edit),
    );
  const refs = new Set<string>();
  return opsOf(op).every((one, i) => {
    if (kept && !kept.has(i)) return true;
    if (one.kind === "addSlide" && one.ref) refs.add(one.ref);
    if (one.kind === "updateElement" || one.kind === "deleteElement")
      return getElement(doc, one.elementId) !== null;
    if (onSlide(one))
      return refs.has(one.slideId) || findSlide(doc, one.slideId) !== null;
    return true;
  });
}

// A few words, some of them numbers a link may or may not match.
function text(r: Rng) {
  const words = ["revenue", "grew", "$4.6M", "12%", "1,234", "in", "2024"];
  return Array.from({ length: r.int(30) }, () => r.pick(words)).join(" ");
}

const FORMATS: NumberFormat[] = [
  "plain",
  "number",
  "currency",
  "millions",
  "percent",
];

// A deck as readDeck could return it from a document anyone wrote to: ids
// shared between boxes and slides, animations for boxes elsewhere, links
// to missing tables and text that overflows.
function randomDeck(r: Rng): Deck {
  const ids = ["a", "b", "c", "d", "e", "f", "g", "h"];
  const slideIds = ["s1", "s2", "s3", "s4", "s5", ""];
  const tables = [
    {
      id: "t1",
      name: "Sales",
      rows: 3,
      cols: 2,
      cells: [
        ["Region", "Total"],
        ["North", "4600000"],
        ["South", r.pick(["1234", "", "0.12"])],
      ],
    },
  ];
  const slides: Slide[] = Array.from({ length: 1 + r.int(6) }, (_, n) =>
    slideWithDefaults({
      id: r.chance(0.8) ? `s${n + 1}` : r.pick(slideIds),
      background: r.pick(["#ffffff", "#000000"]),
      transition: { type: r.pick(TRANSITION_TYPES) } as Slide["transition"],
      animations: Array.from({ length: r.int(4) }, () => ({
        elementId: r.pick(ids),
        effect: r.pick(EFFECT_TYPES),
        trigger: r.pick(TRIGGERS),
        byParagraph: r.chance(0.3),
      })) as unknown as Slide["animations"],
      elements: Array.from({ length: r.int(6) }, () =>
        withDefaults({
          id: r.pick(ids),
          type: r.pick(["text", "rect", "ellipse"] as const),
          x: r.int(900),
          y: r.int(500),
          w: 20 + r.int(400),
          h: 20 + r.int(200),
          text: text(r),
          links: r.chance(0.4)
            ? [
                {
                  tableId: r.pick(["t1", "gone"]),
                  row: 1 + r.int(2),
                  col: 1,
                  format: r.pick(FORMATS),
                },
              ]
            : [],
        }),
      ),
    }),
  );
  return { slides, tables };
}

function randomOp(r: Rng, deck: Deck, i: number): ProposalOp {
  const boxIds = [...deck.slides.flatMap((s) => s.elements), { id: "zz" }].map(
    (el) => el.id,
  );
  const slideIds = [...deck.slides.map((s) => s.id), "ref", "missing"];
  const slideId = r.pick(slideIds);
  switch (r.int(7)) {
    case 0:
    case 1:
      return {
        kind: "updateElement",
        elementId: r.pick(boxIds),
        baseVersion: "x",
        changes: r.pick([
          { text: text(r) },
          { x: r.int(960), w: r.int(500) },
          { h: 10 },
          { fontSize: 8 + r.int(60) },
        ]),
      };
    case 2:
      return {
        kind: "deleteElement",
        elementId: r.pick(boxIds),
        baseVersion: "x",
      };
    case 3:
      return {
        kind: "addElement",
        slideId,
        element: { type: "text", text: text(r), w: 50 + r.int(400), h: 40 },
        ref: `box${i}`,
      };
    case 4:
      return {
        kind: "addSlide",
        ...(r.chance(0.5) ? { index: r.int(8) } : {}),
        ...(r.chance(0.7) ? { ref: r.pick(["ref", ...slideIds]) } : {}),
      };
    case 5:
      return {
        kind: "setAnimations",
        slideId,
        animations: Array.from({ length: r.int(4) }, (_, k) => ({
          id: `n${k}`,
          elementId: r.pick([...boxIds, `box${r.int(i + 1)}`]),
          effect: r.pick(EFFECT_TYPES),
          trigger: r.pick(TRIGGERS),
        })) as unknown as Slide["animations"],
      };
    default:
      return r.chance(0.5)
        ? { kind: "setBackground", slideId, color: "#123456" }
        : {
            kind: "setTransition",
            slideId,
            transition: { type: "fade" } as Slide["transition"],
          };
  }
}

function randomChange(r: Rng, deck: Deck): ProposedChange {
  const ops = Array.from({ length: 1 + r.int(6) }, (_, i) =>
    randomOp(r, deck, i),
  );
  return ops.length === 1 && r.chance(0.5)
    ? ops[0]
    : { kind: "changeSet", ops };
}

// A document with the same kinds of trouble: entries that aren't slides or
// boxes, boxes that aren't a list, ids repeated or not strings at all.
function randomDoc(r: Rng) {
  const doc = new Y.Doc();
  const pool: unknown[] = ["a", "b", "c", "d", "", 5, NaN];
  doc.transact(() => {
    const slides = doc.getArray<unknown>("slides");
    for (let s = 0; s < 1 + r.int(6); s++) {
      if (r.chance(0.1)) {
        slides.push(["not a slide"]);
        continue;
      }
      const slide = new Y.Map<unknown>();
      slide.set("id", r.chance(0.7) ? `s${s}` : r.pick(["s0", 7, NaN, ""]));
      if (r.chance(0.1)) slide.set("elements", "not a list");
      else {
        const elements = new Y.Array<unknown>();
        for (let b = 0; b < r.int(6); b++) {
          if (r.chance(0.1)) {
            elements.push([42]);
            continue;
          }
          const box = new Y.Map<unknown>();
          box.set("id", r.pick(pool));
          box.set("type", "text");
          box.set("text", r.pick(["one", "two"]));
          elements.push([box]);
        }
        slide.set("elements", elements);
      }
      slides.push([slide]);
    }
  });
  return { doc, pool: [...pool, "s0", "s1", "s2", 7, "zz"] as string[] };
}

function randomDocOp(r: Rng, doc: Y.Doc, pool: string[]): ProposalOp {
  const id = r.pick(pool);
  const el = typeof id === "string" ? getElement(doc, id) : null;
  switch (r.int(4)) {
    case 0:
    case 1:
      return {
        kind: r.chance(0.5) ? "updateElement" : "deleteElement",
        elementId: id,
        baseVersion: el && r.chance(0.7) ? elementVersion(el) : "old",
        changes: { x: 1 },
      } as ProposalOp;
    case 2:
      return {
        kind: "addSlide",
        ...(r.chance(0.6) ? { ref: r.pick(pool) } : {}),
      };
    default:
      return { kind: "setBackground", slideId: id, color: "#000000" };
  }
}

describe("agent speed-ups keep the same results", () => {
  it("lintChange reports the same warnings added and fixed", () => {
    let found = 0;
    for (let seed = 0; seed < 800; seed++) {
      const r = rng(seed);
      const deck = randomDeck(r);
      const change = randomChange(r, deck);
      const before = lintChangeBefore(deck, change);
      expect(lintChange(deck, change), `seed ${seed}`).toEqual(before);
      if (before.added.length && before.fixed.length) found++;
    }
    // The cases must exercise both lists.
    expect(found).toBeGreaterThan(50);
  });

  it("numbers revision chains the same, forks and loops included", () => {
    for (let seed = 0; seed < 300; seed++) {
      const r = rng(seed);
      const ids = Array.from({ length: 2 + r.int(30) }, (_, i) => `p${i}`);
      const proposals = Array.from({ length: ids.length }, (_, i) => {
        const p = {
          id: r.chance(0.05) ? r.pick(ids) : ids[i],
          createdAt: i,
        } as Proposal;
        if (r.chance(0.8))
          p.revises = r.chance(0.8)
            ? ids[Math.max(0, i - 1 - r.int(3))]
            : r.pick([...ids, "gone"]);
        return p;
      });
      const versions = chainVersions(proposals);
      expect(
        proposals.map((p) => versions.get(p)),
        `seed ${seed}`,
      ).toEqual(versionsBefore(proposals));
    }
  });

  it("finds boxes and slides as findElement and findSlide do", () => {
    for (let seed = 0; seed < 300; seed++) {
      const r = rng(seed);
      const { doc, pool } = randomDoc(r);
      const find = deckFinder(doc);
      for (let i = 0; i < 20; i++) {
        const id = r.pick(pool);
        const found = findElement(doc, id);
        const got = find.box(id);
        expect(got?.element, `seed ${seed}`).toBe(found?.element);
        expect(got?.slide, `seed ${seed}`).toBe(found?.slide);
        expect(find.element(id)).toEqual(getElement(doc, id));
        expect(find.hasSlide(id)).toBe(findSlide(doc, id) !== null);
      }
    }
  });

  it("staleReason, canOverride and changeSetProblem say the same", () => {
    let stale = 0;
    for (let seed = 0; seed < 500; seed++) {
      const r = rng(seed);
      const { doc, pool } = randomDoc(r);
      const ops = Array.from({ length: 1 + r.int(8) }, () =>
        randomDocOp(r, doc, pool),
      );
      const change: ProposedChange =
        ops.length === 1 ? ops[0] : { kind: "changeSet", ops };
      const keys = partsOf(change).map((p) => p.key);
      const take = r.chance(0.5) ? keys.filter(() => r.chance(0.5)) : undefined;
      const reason = staleReasonBefore(doc, change, take);
      if (reason) stale++;
      expect(staleReason(doc, change, take), `seed ${seed}`).toBe(reason);
      expect(staleReason(doc, change, take, deckFinder(doc))).toBe(reason);
      expect(canOverride(doc, change, take)).toBe(
        canOverrideBefore(doc, change, take),
      );
      expect(changeSetProblem(doc, ops)).toBe(changeSetProblemBefore(doc, ops));
    }
    expect(stale).toBeGreaterThan(100);
  });
});

function changeSetProblemBefore(doc: Y.Doc, ops: ProposalOp[]) {
  const refs = new Set<string>();
  for (const [i, op] of ops.entries()) {
    if (op.kind === "addSlide" && op.ref !== undefined) {
      if (refs.has(op.ref) || findSlide(doc, op.ref))
        return `Edit ${i + 1}: the ref "${op.ref}" is already taken.`;
      refs.add(op.ref);
    }
    if (op.kind === "addElement" && op.ref !== undefined) {
      if (refs.has(op.ref))
        return `Edit ${i + 1}: the ref "${op.ref}" is already taken.`;
      refs.add(op.ref);
    }
    const later = (ref: string) =>
      !refs.has(ref) &&
      ops.some((o) => o.kind === "addElement" && o.ref === ref);
    if (
      op.kind === "setAnimations" &&
      op.animations.some((step) => later(step.elementId))
    )
      return `Edit ${i + 1} animates a box before the edit that adds it.`;
    if (
      onSlide(op) &&
      !refs.has(op.slideId) &&
      ops.some((later) => later.kind === "addSlide" && later.ref === op.slideId)
    )
      return `Edit ${i + 1} uses the slide "${op.slideId}" before the edit that adds that slide.`;
  }
  return null;
}
