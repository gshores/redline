import * as Y from "yjs";
import { type Change, changeBy } from "./blame";
import {
  addElement,
  addSlide,
  deleteElement,
  deleteSlide,
  elementToJSON,
  elementVersion,
  type ElementFields,
  type ElementType,
  findElement,
  fingerprint,
  moveElement,
  newId,
  sameValue,
  setAnimations,
  setBackground,
  setTransition,
  shownSlides,
  type Slide,
  type SlideElement,
  slideToJSON,
  updateElement,
} from "./deck";
import { type AnimationStep, animationsWithDefaults } from "./animations";
import { getRequest } from "./requests";
import { type Transition, transitionWithDefaults } from "./transitions";
import { nextTime, saveVersion } from "./versions";

export interface Agent {
  name: string;
  color: string;
}

export type ProposalOp =
  | {
      kind: "updateElement";
      elementId: string;
      baseVersion: string;
      changes: Partial<ElementFields>;
    }
  | {
      kind: "addElement";
      // In a change set, this can be the `ref` of a slide an earlier edit adds.
      slideId: string;
      element: Partial<ElementFields> & { type: ElementType };
      // In a change set, a name later edits can animate the box by.
      ref?: string;
    }
  | { kind: "deleteElement"; elementId: string; baseVersion: string }
  | {
      kind: "addSlide";
      // Only used when `after` can't be: proposals from before it existed,
      // or the slide it went after was deleted. Left out for the end.
      index?: number;
      ref?: string;
      // The slide it goes right after, null for first, then past up to
      // `skip` slides its own proposal adds. Set when it's proposed, so
      // slides other proposals add meanwhile don't split it from its
      // neighbours.
      after?: string | null;
      skip?: number;
    }
  // slideId, like addElement's, can be a ref in a change set. baseVersion is
  // what the slide had when the agent proposed it; set by addProposal.
  | {
      kind: "setBackground";
      slideId: string;
      color: string;
      baseVersion?: string;
    }
  | {
      kind: "setTransition";
      slideId: string;
      transition: Transition;
      baseVersion?: string;
    }
  // A step's elementId can be the ref of a box an earlier edit adds.
  | {
      kind: "setAnimations";
      slideId: string;
      animations: AnimationStep[];
      baseVersion?: string;
    };

type SlideOp = Extract<ProposalOp, { slideId: string }>;
type AddSlideOp = Extract<ProposalOp, { kind: "addSlide" }>;
// Edits that replace one whole property of a slide.
type SlideWideOp = Exclude<SlideOp, { kind: "addElement" }>;

function isSlideWide(op: ProposalOp): op is SlideWideOp {
  return onSlide(op) && op.kind !== "addElement";
}

// The property of the slide a slide-wide edit replaces.
function slidePart(slide: Slide, op: SlideWideOp): unknown {
  switch (op.kind) {
    case "setBackground":
      return slide.background;
    case "setTransition":
      return slide.transition;
    case "setAnimations":
      return slide.animations;
  }
}

const PART_NAMES = {
  setBackground: "background",
  setTransition: "transition",
  setAnimations: "animations",
};

// The box or slide property an edit replaces, or null if it only adds.
function targetOf(op: ProposalOp): string | null {
  if (op.kind === "updateElement" || op.kind === "deleteElement")
    return `box ${op.elementId}`;
  return isSlideWide(op) ? `${PART_NAMES[op.kind]} ${op.slideId}` : null;
}

// Edits that put something on a slide by its id, or by the ref of a slide
// an earlier edit in the set adds.
export function onSlide(op: ProposalOp): op is SlideOp {
  return (
    op.kind === "addElement" ||
    op.kind === "setBackground" ||
    op.kind === "setTransition" ||
    op.kind === "setAnimations"
  );
}

// Related edits an agent sends together. They're one proposal, so they're
// previewed, accepted, rejected and undone together, and never half applied.
export interface ChangeSet {
  kind: "changeSet";
  ops: ProposalOp[];
}

// What a proposal holds: one edit, or a set accepted together.
export type ProposedChange = ProposalOp | ChangeSet;

export function opsOf(op: ProposedChange): ProposalOp[] {
  return op.kind === "changeSet" ? op.ops : [op];
}

// "superseded" is a pending proposal its own agent replaced with a revision
// before anyone decided on it, and "withdrawn" one it took back.
type ProposalStatus =
  "pending" | "accepted" | "rejected" | "superseded" | "withdrawn";

export interface Proposal {
  id: string;
  agent: Agent;
  summary: string;
  op: ProposedChange;
  status: ProposalStatus;
  createdAt: number;
  decidedBy?: string;
  // When it was accepted or rejected, so a review report can say when and
  // tell which versions it falls between.
  decidedAt?: number;
  // Why it was rejected, written by decidedBy, for the agent to act on.
  note?: string;
  // The id of the earlier proposal this one is a revised version of.
  revises?: string;
  // The request in the editor that this proposal answers, if any.
  requestId?: string;
  // The slides and boxes an accepted proposal added, so the UI can credit it.
  createdIds?: string[];
  // Set when a person took only some of its parts (keys from partsOf). The
  // rest were dropped, not left pending: the taken part changes the deck, so
  // what's left could be stale at once, and the agent sees it in
  // list_proposals and wait_for_decision.
  acceptedParts?: string[];
  // Set on accept, for settleAccepts. For each box or slide property it
  // replaced (see targetOf), the proposal last accepted onto it before, or
  // "" for none. Two accepts that name the same one were made at the same
  // moment, neither seeing the other.
  basis?: Record<string, string>;
  // What it replaced, oldest edit first, so a losing accept can be undone.
  undo?: Undo[];
}

type Undo =
  | {
      kind: "updateElement";
      elementId: string;
      changes: Partial<ElementFields>;
    }
  | {
      kind: "restoreElement";
      slideId: string;
      index: number;
      element: SlideElement;
    }
  | SlideWideOp;

type Field = keyof ElementFields;

// Properties that only make sense together, so taking part of a suggestion
// can't leave a box half moved, half resized or half flipped.
const LINKED: { name: string; fields: Field[] }[] = [
  { name: "position", fields: ["x", "y"] },
  { name: "size", fields: ["w", "h"] },
  { name: "flip", fields: ["flipH", "flipV"] },
];

function changeGroups(changes: Partial<ElementFields>) {
  const changed = (Object.keys(changes) as Field[]).filter(
    (key) => changes[key] !== undefined,
  );
  const groups: { name: string; fields: Field[] }[] = [];
  for (const key of changed) {
    const linked = LINKED.find((g) => g.fields.includes(key));
    if (!linked) groups.push({ name: key, fields: [key] });
    else if (!groups.some((g) => g.name === linked.name))
      groups.push({
        name: linked.name,
        fields: linked.fields.filter((f) => changed.includes(f)),
      });
  }
  return groups;
}

export function pickChanges(
  changes: Partial<ElementFields>,
  fields: Field[],
): Partial<ElementFields> {
  return Object.fromEntries(
    Object.entries(changes).filter(([key]) => fields.includes(key as Field)),
  );
}

// A piece of a proposal a person can take or leave: a whole edit, or one
// group of the changes an update makes to a box.
export interface Part {
  // "2" for the whole second edit, "2:position" for part of it.
  key: string;
  // What the version name and the history call it.
  name: string;
  // Its edit's index in opsOf.
  edit: number;
  // For part of an update, the properties it sets.
  fields?: Field[];
}

export function partsOf(change: ProposedChange): Part[] {
  const isSet = change.kind === "changeSet";
  return opsOf(change).flatMap((op, i) => {
    const edit = isSet ? `edit ${i + 1}` : "the edit";
    const groups = op.kind === "updateElement" ? changeGroups(op.changes) : [];
    if (groups.length === 0) return [{ key: `${i + 1}`, name: edit, edit: i }];
    return groups.map((g) => ({
      key: `${i + 1}:${g.name}`,
      name: !isSet ? g.name : groups.length > 1 ? `${edit} ${g.name}` : edit,
      edit: i,
      fields: g.fields,
    }));
  });
}

// The edits cut down to the parts in `take`, with their index in the whole.
function keptEdits(
  change: ProposedChange,
  take: string[],
): { edit: number; op: ProposalOp }[] {
  const parts = partsOf(change).filter((part) => take.includes(part.key));
  return opsOf(change).flatMap((op, edit) => {
    const mine = parts.filter((part) => part.edit === edit);
    if (mine.length === 0) return [];
    const fields = mine.flatMap((part) => part.fields ?? []);
    const cut: ProposalOp =
      op.kind === "updateElement"
        ? { ...op, changes: pickChanges(op.changes, fields) }
        : op;
    return [{ edit, op: cut }];
  });
}

// The proposal as it would be with only the parts in `take`, for previews.
export function pickParts(
  change: ProposedChange,
  take: string[],
): ProposedChange {
  const ops = keptEdits(change, take).map((e) => e.op);
  return change.kind !== "changeSet" && ops.length === 1
    ? ops[0]
    : { kind: "changeSet", ops };
}

// The edits that add what edit `i` uses: the slide it puts something on, and
// the boxes it animates, when earlier edits in the set add them.
function editsUsed(ops: ProposalOp[], i: number): number[] {
  const op = ops[i];
  if (!onSlide(op)) return [];
  const adds = (kind: "addSlide" | "addElement", ref: unknown) =>
    ops.findIndex((o) => o.kind === kind && o.ref === ref);
  const used = [adds("addSlide", op.slideId)];
  if (op.kind === "setAnimations" && Array.isArray(op.animations))
    for (const step of op.animations)
      used.push(adds("addElement", step.elementId));
  return used.filter((edit) => edit !== -1 && edit !== i);
}

// editsUsed, and what those use in turn.
function allEditsUsed(ops: ProposalOp[], i: number): Set<number> {
  const used = new Set<number>();
  const visit = (edit: number) => {
    for (const next of editsUsed(ops, edit))
      if (!used.has(next)) {
        used.add(next);
        visit(next);
      }
  };
  visit(i);
  return used;
}

// Ticks or unticks one part. Ticking an edit ticks the new slides and boxes
// it uses too; unticking one of those unticks the edits that use it.
export function togglePart(
  change: ProposedChange,
  take: string[],
  key: string,
): string[] {
  const parts = partsOf(change);
  const ops = opsOf(change);
  const part = parts.find((p) => p.key === key);
  if (!part) return take;
  let next: string[];
  if (!take.includes(key)) {
    const used = [...allEditsUsed(ops, part.edit)].map((edit) => `${edit + 1}`);
    next = [...take, key, ...used];
  } else {
    next = take.filter(
      (k) =>
        k !== key &&
        !parts.some(
          (p) => p.key === k && allEditsUsed(ops, p.edit).has(part.edit),
        ),
    );
  }
  return parts.map((p) => p.key).filter((k) => next.includes(k));
}

// Why these parts can't be taken on their own, or null if they can.
function partProblem(change: ProposedChange, take: string[]): string | null {
  const parts = partsOf(change);
  const unknown = take.find((key) => !parts.some((p) => p.key === key));
  if (unknown) return `This suggestion has no part "${unknown}".`;
  if (take.length === 0) return "Pick at least one part to take.";
  const ops = opsOf(change);
  const kept = new Set(keptEdits(change, take).map((e) => e.edit));
  for (const i of kept)
    for (const used of editsUsed(ops, i))
      if (!kept.has(used))
        return ops[used].kind === "addSlide"
          ? `Edit ${i + 1} needs the slide edit ${used + 1} adds.`
          : `Edit ${i + 1} animates the box edit ${used + 1} adds.`;
  return null;
}

// What a partly accepted proposal took and what it left, each edit with its
// number in the proposal, or null if it wasn't accepted in part.
export function partialResult(proposal: Proposal) {
  const { op, acceptedParts } = proposal;
  if (!acceptedParts) return null;
  const left = partsOf(op)
    .map((p) => p.key)
    .filter((key) => !acceptedParts.includes(key));
  const listed = (keys: string[]) =>
    keptEdits(op, keys).map((e) => ({ edit: e.edit + 1, ...e.op }));
  return { taken: listed(acceptedParts), left: listed(left) };
}

// "took text; left color, position", for a partly accepted proposal. An edit
// of a set that was taken or left whole is named once.
export function partialNote(proposal: Proposal): string | null {
  const { op, acceptedParts } = proposal;
  if (!acceptedParts) return null;
  const parts = partsOf(op);
  const taken = (p: Part) => acceptedParts.includes(p.key);
  const names = (side: boolean) =>
    parts
      .filter((p) => taken(p) === side)
      .flatMap((p) => {
        const edit = parts.filter((q) => q.edit === p.edit);
        if (edit.some((q) => taken(q) !== side)) return [p.name];
        return edit[0] === p ? [`edit ${p.edit + 1}`] : [];
      })
      .join(", ");
  return `took ${names(true)}; left ${names(false)}`;
}

export function proposalsMap(doc: Y.Doc): Y.Map<Proposal> {
  return doc.getMap<Proposal>("proposals");
}

// Each accept, as well as on the proposal itself. A reject, withdraw or
// revision made on another screen at the same moment writes the same
// proposal entry, and Yjs keeps one of the two by client id, but the
// accept's edits are in the deck either way. Kept here, the accept can't be
// lost, so it wins on every copy of the deck (see withAccept).
//
// Each proposal gets a map of its own here when it's made, and each client
// writes its accept under its own id in that, so two people accepting at
// once keep both: taking back one (see settleAccepts) can't hide the other.
export function acceptsMap(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap("accepts");
}

// What an accept adds to a proposal.
const ACCEPT_KEYS = [
  "decidedBy",
  "decidedAt",
  "acceptedParts",
  "createdIds",
  "basis",
  "undo",
] as const;

type Accept = Pick<Proposal, (typeof ACCEPT_KEYS)[number]>;

function acceptOf(entry: unknown): Accept | null {
  if (typeof entry !== "object" || entry === null) return null;
  const record = entry as Record<string, unknown>;
  if (typeof record.decidedBy !== "string") return null;
  return Object.fromEntries(
    ACCEPT_KEYS.filter((key) => key in record).map((key) => [key, record[key]]),
  ) as Accept;
}

// The proposal's accept, or null. Of two, the first by key, so every copy of
// the deck picks the same one.
function acceptFor(accepts: Y.Map<unknown>, id: string): Accept | null {
  const mine = accepts.get(id);
  if (!(mine instanceof Y.Map)) return null;
  for (const key of [...mine.keys()].sort()) {
    const accept = acceptOf(mine.get(key));
    if (accept) return accept;
  }
  return null;
}

// Two people taking different parts at once both put theirs in the deck,
// but the proposal's entry keeps one of them, so the parts come from every
// accept.
function withAllParts(proposal: Proposal, accepts: Y.Map<unknown>): Proposal {
  const mine = accepts.get(proposal.id);
  if (!(mine instanceof Y.Map) || mine.size < 2) return proposal;
  const taken = [...mine.values()].map(acceptOf).filter((a) => a !== null);
  if (taken.length < 2) return proposal;
  const merged: Proposal = { ...proposal };
  if (taken.some((a) => a.acceptedParts === undefined))
    delete merged.acceptedParts;
  else {
    const keys = new Set(taken.flatMap((a) => a.acceptedParts ?? []));
    merged.acceptedParts = partsOf(proposal.op)
      .map((part) => part.key)
      .filter((key) => keys.has(key));
  }
  return merged;
}

// A new proposal's map in acceptsMap.
function makeAcceptsFor(doc: Y.Doc, id: string) {
  const mine = new Y.Map<unknown>();
  acceptsMap(doc).set(id, mine);
  return mine;
}

// What a decision made at the same moment as an accept can leave. Pending is
// a take back (see settleAccepts) racing a second accept of the same proposal.
const HIDE_ACCEPTS: string[] = [
  "pending",
  "rejected",
  "withdrawn",
  "superseded",
];

// The proposal with its accept, if a concurrent decision hid it. A revision
// made while the version it revises was being accepted has nothing left to
// do, and accepting it too would make the change twice.
function withAccept(proposal: Proposal, accepts: Y.Map<unknown>): Proposal {
  if (proposal.status === "accepted") return withAllParts(proposal, accepts);
  if (!HIDE_ACCEPTS.includes(proposal.status)) return proposal;
  const accept = acceptFor(accepts, proposal.id);
  if (accept) {
    const accepted: Proposal = { ...proposal, ...accept, status: "accepted" };
    delete accepted.note;
    return withAllParts(accepted, accepts);
  }
  if (
    proposal.status === "pending" &&
    typeof proposal.revises === "string" &&
    acceptFor(accepts, proposal.revises)
  )
    return {
      ...proposal,
      status: "withdrawn",
      decidedBy: proposal.agent.name,
      note: "The version it revises was accepted at the same moment.",
    };
  return proposal;
}

export function listProposals(doc: Y.Doc): Proposal[] {
  const accepts = acceptsMap(doc);
  return [...proposalsMap(doc).values()]
    .filter(wellFormed)
    .map((p) => withAccept(p, accepts))
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

// How an agent suggests a change. It touches the proposal queue, and the
// proposal's place in acceptsMap, and nothing else in the document.
export function addProposal(
  doc: Y.Doc,
  agent: Agent,
  summary: string,
  op: ProposedChange,
  requestId?: string,
): Proposal {
  const proposal = newProposal(agent, summary, pinned(doc, op), requestId);
  doc.transact(() => {
    proposalsMap(doc).set(proposal.id, proposal);
    makeAcceptsFor(doc, proposal.id);
  });
  return proposal;
}

// The change tied to the deck as it is now, which is as the agent read it.
// An edit replacing a slide's background, transition or animations gets the
// version it replaces, so a person's change since holds it as for a box. A
// new slide gets the slide it goes after instead of only a number.
function pinned(doc: Y.Doc, change: ProposedChange): ProposedChange {
  const find = deckFinder(doc);
  // The slides as the agent counted them, with the ones earlier edits add.
  const order: { id?: unknown; added?: true }[] = shownSlides(doc).map(
    (slide) => ({ id: slide.get("id") }),
  );
  const ops = opsOf(change).map((op): ProposalOp => {
    if (op.kind === "addSlide") {
      if (op.index === undefined || op.after !== undefined) {
        order.push({ added: true });
        return op;
      }
      const at = Math.max(0, Math.min(op.index, order.length));
      let before = at - 1;
      while (before >= 0 && order[before].added) before--;
      const after = before < 0 ? null : order[before].id;
      order.splice(at, 0, { added: true });
      // At the end stays at the end, so outlines added in parts keep the
      // order they're accepted in.
      if (at === order.length - 1)
        return {
          kind: "addSlide",
          ...(op.ref === undefined ? {} : { ref: op.ref }),
        };
      if (after !== null && typeof after !== "string") return op;
      return { ...op, after, skip: at - 1 - before };
    }
    if (isSlideWide(op) && op.baseVersion === undefined) {
      const slide = find.slide(op.slideId);
      if (slide) return { ...op, baseVersion: slideVersion(slide, op) };
    }
    return op;
  });
  return change.kind === "changeSet" ? { ...change, ops } : ops[0];
}

function slideVersion(slide: Y.Map<unknown>, op: SlideWideOp): string {
  return fingerprint(slidePart(slideToJSON(slide), op));
}

function newProposal(
  agent: Agent,
  summary: string,
  op: ProposedChange,
  requestId: string | undefined,
): Proposal {
  return {
    id: newId(),
    agent,
    summary,
    op,
    status: "pending",
    createdAt: Date.now(),
    ...(requestId ? { requestId } : {}),
  };
}

type RevisionResult =
  { ok: true; proposal: Proposal } | { ok: false; reason: string };

// Adds a new version of one of the agent's own proposals. Revising a pending
// proposal supersedes it, so a person never sees two live versions of the same
// edit and can't accept both. Each version can be revised once, which keeps a
// chain a single line from v1 to the newest.
export function reviseProposal(
  doc: Y.Doc,
  agent: Agent,
  revises: string,
  summary: string,
  op: ProposedChange,
  requestId?: string,
): RevisionResult {
  let result: RevisionResult = { ok: false, reason: "No such proposal." };
  doc.transact(() => {
    const map = proposalsMap(doc);
    const old = getProposal(doc, revises);
    if (!old) return;
    if (old.agent.name !== agent.name) {
      result = {
        ok: false,
        reason: `Only ${old.agent.name} can revise their own proposal.`,
      };
      return;
    }
    const newer = listProposals(doc).find((p) => p.revises === revises);
    if (newer) {
      result = {
        ok: false,
        reason: `It was already revised by ${newer.id}. Revise the newest version instead.`,
      };
      return;
    }
    if (old.status === "accepted") {
      result = { ok: false, reason: "It was accepted. Propose a new edit." };
      return;
    }
    // The request it answers may have been reopened and claimed since.
    const request =
      requestId === undefined && old.requestId
        ? getRequest(doc, old.requestId)
        : undefined;
    if (
      request?.claimedBy &&
      request.status !== "done" &&
      request.claimedBy.name !== agent.name
    ) {
      result = {
        ok: false,
        reason: `${request.claimedBy.name} is already working on the request it answers.`,
      };
      return;
    }
    if (old.status === "pending")
      map.set(revises, { ...old, status: "superseded", decidedBy: agent.name });
    // A revision answers the same request as the version before it.
    const proposal = {
      ...newProposal(
        agent,
        summary,
        pinned(doc, op),
        requestId ?? old.requestId,
      ),
      revises,
    };
    map.set(proposal.id, proposal);
    makeAcceptsFor(doc, proposal.id);
    result = { ok: true, proposal };
  });
  return result;
}

// Every version of the proposal with this id, oldest first.
export function proposalChain(proposals: Proposal[], id: string): Proposal[] {
  return chainFinder(proposals)(id);
}

// proposalChain for many ids, indexing the proposals once rather than once
// per id, which made a long review list quadratic.
export function chainFinder(proposals: Proposal[]): (id: string) => Proposal[] {
  const byId = new Map(proposals.map((p) => [p.id, p]));
  const next = new Map<string, Proposal>();
  for (const p of proposals) if (p.revises) next.set(p.revises, p);
  return (id) => {
    let first = byId.get(id);
    if (!first) return [];
    // The seen set guards against a loop, which no agent can make but a
    // broken document could hold.
    const seen = new Set([first.id]);
    while (
      first.revises &&
      byId.has(first.revises) &&
      !seen.has(first.revises)
    ) {
      first = byId.get(first.revises) as Proposal;
      seen.add(first.id);
    }
    const chain = [first];
    for (
      let p = next.get(first.id);
      p && !chain.includes(p);
      p = next.get(p.id)
    )
      chain.push(p);
    return chain;
  };
}

// Each proposal's place in its proposalChain, from 1, or 0 if a broken
// document leaves it out of its own chain (two revisions of one proposal
// make a fork, and the chain follows only the later one). The same as
// proposalChain(proposals, p.id).indexOf(p) + 1 for each, but walking each
// chain once instead of once per proposal in it, which took seconds on a
// long session.
export function chainVersions(proposals: Proposal[]): Map<Proposal, number> {
  const byId = new Map(proposals.map((p) => [p.id, p]));
  const next = new Map<string, Proposal>();
  for (const p of proposals) if (p.revises) next.set(p.revises, p);
  // The first version, by the id the walk back starts from. Only walks that
  // end without meeting a loop are kept: inside a loop, where the walk stops
  // depends on where it started.
  const firsts = new Map<string, Proposal>();
  const firstOf = (id: string) => {
    let first = byId.get(id) as Proposal;
    const seen = new Set([first.id]);
    let known: Proposal | undefined;
    while (first.revises && byId.has(first.revises)) {
      known = firsts.get(first.revises);
      if (known || seen.has(first.revises)) break;
      first = byId.get(first.revises) as Proposal;
      seen.add(first.id);
    }
    if (known || !first.revises || !byId.has(first.revises))
      for (const walked of seen) firsts.set(walked, known ?? first);
    return known ?? first;
  };
  const chains = new Map<Proposal, Map<Proposal, number>>();
  const versions = new Map<Proposal, number>();
  for (const p of proposals) {
    const first = firstOf(p.id);
    let places = chains.get(first);
    if (!places) {
      places = new Map();
      let q: Proposal | undefined = first;
      while (q && !places.has(q)) {
        places.set(q, places.size);
        q = next.get(q.id);
      }
      chains.set(first, places);
    }
    versions.set(p, (places.get(p) ?? -1) + 1);
  }
  return versions;
}

// The proposals no later version replaces, in the order they were made.
export function latestVersions(proposals: Proposal[]): Proposal[] {
  const revised = new Set(proposals.map((p) => p.revises));
  return proposals.filter((p) => !revised.has(p.id));
}

// Why a proposal can't be applied as-is, or null if it can. Every edit in a
// change set is checked against the deck as the agent read it, before any of
// them is applied. With `take`, only the edits with a part taken are checked.
//
// An update is held even when the person is only taking changes the other
// edit didn't touch: the version covers the whole box, so we can't tell which
// property changed, and the agent wrote all of its changes against the box as
// it was then.
//
// To check many proposals against the deck as it is, pass them one finder.
export function staleReason(
  doc: Y.Doc,
  op: ProposedChange,
  take?: string[],
  find = deckFinder(doc),
): string | null {
  const ops = opsOf(op);
  const kept = take && new Set(keptEdits(op, take).map((e) => e.edit));
  const refs = new Set<string>();
  for (const [i, one] of ops.entries()) {
    if (kept && !kept.has(i)) continue;
    const reason = opStaleReason(find, one, refs);
    if (reason)
      return ops.length > 1
        ? `Edit ${i + 1} of ${ops.length}: ${reason}`
        : reason;
    if (one.kind === "addSlide" && one.ref) refs.add(one.ref);
  }
  return null;
}

function opStaleReason(
  find: DeckFinder,
  op: ProposalOp,
  refs: Set<string>,
): string | null {
  switch (op.kind) {
    case "updateElement":
    case "deleteElement": {
      const el = find.element(op.elementId);
      if (!el) return "The box was deleted after the agent read it.";
      if (elementVersion(el) !== op.baseVersion)
        return "Someone changed the box after the agent read it.";
      return null;
    }
    case "addElement":
      return refs.has(op.slideId) || find.hasSlide(op.slideId)
        ? null
        : "The slide was deleted after the agent read it.";
    case "setBackground":
    case "setTransition":
    case "setAnimations": {
      if (refs.has(op.slideId)) return null;
      const slide = find.slide(op.slideId);
      if (!slide) return "The slide was deleted after the agent read it.";
      // Each replaces the whole property, so a person's change to any of it
      // would be lost.
      if (
        op.baseVersion !== undefined &&
        slideVersion(slide, op) !== op.baseVersion
      )
        return `Someone changed the slide's ${PART_NAMES[op.kind]} after the agent read ${op.kind === "setAnimations" ? "them" : "it"}.`;
      return null;
    }
    case "addSlide":
      return null;
  }
}

export type DeckFinder = ReturnType<typeof deckFinder>;

// Finds boxes and slides by id the way findElement and findSlide do, for
// many edits at once. Those read the deck from the start for each edit, so a
// change set of 500 edits took a quarter of a second at 1,000 boxes. This reads
// each slide's boxes once, and only as far as the boxes asked for. It's for
// the deck as it is: make a new one after the deck changes.
export function deckFinder(doc: Y.Doc) {
  let slides: Y.Map<unknown>[] | null = null;
  let read = 0;
  const boxes = new Map<
    unknown,
    { element: Y.Map<unknown>; slide: Y.Map<unknown> }
  >();
  let byId: Map<unknown, Y.Map<unknown>> | null = null;
  // === never matches NaN, but a Map would.
  const usable = (id: unknown) => !Number.isNaN(id);
  let asked = false;
  // The box's Y.Map and the slide it's on, as findElement finds them.
  const box = (id: string) => {
    // A plain search finds one box quicker than filling the map does.
    if (!asked) {
      asked = true;
      const found = findElement(doc, id);
      return found && { element: found.element, slide: found.slide };
    }
    slides ??= shownSlides(doc);
    while (!boxes.has(id) && read < slides.length) {
      const slide = slides[read++];
      const list = slide.get("elements");
      if (!(list instanceof Y.Array)) continue;
      for (const element of list.toArray()) {
        if (!(element instanceof Y.Map)) continue;
        const elId = element.get("id");
        if (usable(elId) && !boxes.has(elId))
          boxes.set(elId, { element, slide });
      }
    }
    return boxes.get(id) ?? null;
  };
  return {
    box,
    // As getElement reads it.
    element(id: string): SlideElement | null {
      const found = box(id);
      return found ? elementToJSON(found.element) : null;
    },
    hasSlide(id: string) {
      return slide(id) !== null;
    },
    slide,
  };
  function slide(id: string): Y.Map<unknown> | null {
    slides ??= shownSlides(doc);
    byId ??= new Map(
      slides.filter((s) => usable(s.get("id"))).map((s) => [s.get("id"), s]),
    );
    return byId.get(id) ?? null;
  }
}

// Why an agent's change set can't be queued, or null if it can. A slide one
// edit adds is named by its `ref`, and only edits after it can use the name.
export function changeSetProblem(doc: Y.Doc, ops: ProposalOp[]): string | null {
  const find = deckFinder(doc);
  const refs = new Set<string>();
  for (const [i, op] of ops.entries()) {
    // On accept a ref stands in for its new slide or box wherever it's
    // used, so one that's an id in the deck would hide that slide or box.
    if (
      (op.kind === "addSlide" || op.kind === "addElement") &&
      op.ref !== undefined
    ) {
      if (refs.has(op.ref) || find.hasSlide(op.ref) || find.box(op.ref))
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

export type DecisionResult = { ok: true } | { ok: false; reason: string };

// A person's decision on a pending proposal, as one transaction.
function decide(
  doc: Y.Doc,
  proposalId: string,
  apply: (proposal: Proposal) => DecisionResult,
): DecisionResult {
  let result: DecisionResult = { ok: false, reason: "No such proposal." };
  doc.transact(() => {
    const proposal = getProposal(doc, proposalId);
    if (!proposal) return;
    result =
      proposal.status === "pending"
        ? apply(proposal)
        : { ok: false, reason: `Already ${proposal.status}.` };
  });
  return result;
}

// Applies a pending proposal to the deck. A stale proposal is held unless the
// person explicitly chooses to apply it anyway, so nothing is overwritten
// silently. `take` names the parts to apply (keys from partsOf); leave it out
// to take the whole proposal.
export function acceptProposal(
  doc: Y.Doc,
  proposalId: string,
  decidedBy: string,
  options: { overrideStale?: boolean; take?: string[] } = {},
): DecisionResult {
  return decide(doc, proposalId, (proposal) => {
    const { take } = options;
    const problem = take && partProblem(proposal.op, take);
    if (problem) return { ok: false, reason: problem };
    const keys = partsOf(proposal.op).map((p) => p.key);
    const taken = take && keys.filter((key) => take.includes(key));
    const part = taken && taken.length < keys.length ? taken : undefined;
    const stale = staleReason(doc, proposal.op, part);
    if (
      stale &&
      !(options.overrideStale && canOverride(doc, proposal.op, part))
    )
      return { ok: false, reason: stale };
    const accepted: Proposal = {
      ...proposal,
      status: "accepted",
      decidedBy,
      ...(part ? { acceptedParts: part } : {}),
    };
    const note = partialNote(accepted);
    // So an accepted suggestion can be undone from the version history.
    saveVersion(
      doc,
      `Before ${proposal.agent.name}'s suggestion: ${proposal.summary}${note ? ` (${note})` : ""}`,
      decidedBy,
      { auto: true },
    );
    const edits = takenEdits(accepted);
    const basis = claimTargets(doc, proposal.id, edits);
    const undo = undoFor(doc, edits);
    const createdIds = applyOps(
      doc,
      proposal.id,
      edits,
      changeBy(doc, decidedBy, {
        proposalId: proposal.id,
        agent: proposal.agent,
      }),
    );
    const record: Proposal = {
      ...accepted,
      decidedAt: nextTime(doc),
      ...(createdIds.length ? { createdIds } : {}),
      basis,
      undo,
    };
    proposalsMap(doc).set(proposalId, record);
    // Proposals from before acceptsMap have no map of their own yet.
    const accepts = acceptsMap(doc).get(proposalId);
    const mine: Y.Map<unknown> =
      accepts instanceof Y.Map ? accepts : makeAcceptsFor(doc, proposalId);
    mine.set(`${doc.clientID}`, acceptOf(record));
    return { ok: true };
  });
}

// The edits an accepted proposal applied, with their index in the whole.
function takenEdits(proposal: Proposal): { edit: number; op: ProposalOp }[] {
  return proposal.acceptedParts
    ? keptEdits(proposal.op, proposal.acceptedParts)
    : opsOf(proposal.op).map((op, edit) => ({ op, edit }));
}

// Who accepted what onto each box or slide property last (see targetOf).
function lastAccepted(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap("lastAccepted");
}

// Marks the boxes and slide properties the edits replace as this proposal's,
// and returns what they were marked with before (see Proposal.basis).
function claimTargets(
  doc: Y.Doc,
  proposalId: string,
  edits: { op: ProposalOp }[],
): Record<string, string> {
  const find = deckFinder(doc);
  const last = lastAccepted(doc);
  const basis: Record<string, string> = {};
  for (const { op } of edits) {
    const target = targetOf(op);
    // A slide the same proposal adds is new, so nobody else can change it.
    if (!target || (isSlideWide(op) && !find.hasSlide(op.slideId))) continue;
    const before = last.get(target);
    basis[target] ??= typeof before === "string" ? before : "";
  }
  for (const target of Object.keys(basis)) last.set(target, proposalId);
  return basis;
}

// What puts back what the edits replace, read before any is applied.
function undoFor(doc: Y.Doc, edits: { op: ProposalOp }[]): Undo[] {
  const find = deckFinder(doc);
  return edits.flatMap(({ op }): Undo[] => {
    if (op.kind === "updateElement") {
      const el = find.element(op.elementId);
      if (!el) return [];
      const fields = Object.keys(op.changes) as Field[];
      return [
        {
          kind: "updateElement",
          elementId: op.elementId,
          changes: pickChanges(el, fields),
        },
      ];
    }
    if (op.kind === "deleteElement") {
      const found = find.box(op.elementId);
      const slideId = found?.slide.get("id");
      if (!found || typeof slideId !== "string") return [];
      const index = slideToJSON(found.slide).elements.findIndex(
        (el) => el.id === op.elementId,
      );
      return [
        {
          kind: "restoreElement",
          slideId,
          index,
          element: elementToJSON(found.element),
        },
      ];
    }
    if (!isSlideWide(op)) return [];
    const slide = find.slide(op.slideId);
    if (!slide) return [];
    const now = slideToJSON(slide);
    switch (op.kind) {
      case "setBackground":
        return [{ ...op, color: now.background }];
      case "setTransition":
        return [{ ...op, transition: now.transition }];
      case "setAnimations":
        return [{ ...op, animations: now.animations }];
    }
  });
}

// Overriding only makes sense when every target still exists. With `take`,
// only the edits with a part taken count.
export function canOverride(
  doc: Y.Doc,
  op: ProposedChange,
  take?: string[],
): boolean {
  const kept = take && new Set(keptEdits(op, take).map((e) => e.edit));
  const refs = new Set<string>();
  const find = deckFinder(doc);
  return opsOf(op).every((one, i) => {
    if (kept && !kept.has(i)) return true;
    if (one.kind === "addSlide" && one.ref) refs.add(one.ref);
    if (one.kind === "updateElement" || one.kind === "deleteElement")
      return find.box(one.elementId) !== null;
    if (onSlide(one))
      return refs.has(one.slideId) || find.hasSlide(one.slideId);
    return true;
  });
}

// The edit with the refs of slides and boxes earlier edits added swapped
// for their ids.
function withRefs(op: ProposalOp, refs: Map<string, string>): ProposalOp {
  if (!onSlide(op)) return op;
  const slideId = refs.get(op.slideId) ?? op.slideId;
  if (op.kind !== "setAnimations") return { ...op, slideId };
  return {
    ...op,
    slideId,
    animations: op.animations.map((step) => ({
      ...step,
      elementId: refs.get(step.elementId) ?? step.elementId,
    })),
  };
}

// Where a new slide goes among `ids`, the deck's slide ids in order: after
// the slide it was proposed after, then past up to `skip` slides in `ours`,
// the ones its own proposal added. A slide another proposal added there
// meanwhile goes after it rather than between it and its neighbours.
export function slideSlot(
  ids: unknown[],
  op: AddSlideOp,
  ours: Set<unknown>,
): number {
  const found = typeof op.after === "string" ? ids.indexOf(op.after) : -1;
  if (op.after !== null && found === -1) {
    const index = typeof op.index === "number" ? op.index : ids.length;
    return Math.max(0, Math.min(index, ids.length));
  }
  let at = found + 1;
  const skip = typeof op.skip === "number" ? op.skip : 0;
  for (let n = 0; n < skip && ours.has(ids[at]); n++) at++;
  return at;
}

// Applies edits in order, swapping each ref for the id its slide or box got.
// Returns the ids of the slides and boxes it added. Each gets an id made from
// the proposal's and the edit's place in it, so two people accepting at the
// same moment add the same slide or box, which every reader sees once.
function applyOps(
  doc: Y.Doc,
  proposalId: string,
  edits: { op: ProposalOp; edit: number }[],
  change: Change,
): string[] {
  const refs = new Map<string, string>();
  const created: string[] = [];
  for (const { op, edit } of edits) {
    const one =
      op.kind === "addSlide"
        ? {
            ...op,
            index: slideSlot(
              shownSlides(doc).map((s) => s.get("id")),
              op,
              new Set(created),
            ),
          }
        : withRefs(op, refs);
    const id = applyOp(doc, one, `${proposalId}-${edit}`, change);
    if (id) created.push(id);
    if ((op.kind === "addSlide" || op.kind === "addElement") && op.ref && id)
      refs.set(op.ref, id);
  }
  return created;
}

function applyOp(
  doc: Y.Doc,
  op: ProposalOp,
  idIfNew: string,
  change: Change,
): string | null {
  switch (op.kind) {
    case "updateElement":
      updateElement(doc, op.elementId, op.changes, change);
      return null;
    case "deleteElement":
      deleteElement(doc, op.elementId);
      return null;
    case "addElement":
      return addElement(
        doc,
        op.slideId,
        { ...op.element, id: idIfNew },
        {
          ...change,
          note: "Added",
        },
      );
    case "addSlide":
      return addSlide(doc, { id: idIfNew, index: op.index });
    case "setBackground":
    case "setTransition":
    case "setAnimations":
      setSlidePart(doc, op);
      return null;
  }
}

function setSlidePart(doc: Y.Doc, op: SlideWideOp) {
  switch (op.kind) {
    case "setBackground":
      setBackground(doc, op.slideId, op.color);
      return;
    case "setTransition":
      setTransition(doc, op.slideId, op.transition);
      return;
    case "setAnimations":
      setAnimations(doc, op.slideId, op.animations);
      return;
  }
}

export function rejectProposal(
  doc: Y.Doc,
  proposalId: string,
  decidedBy: string,
  note = "",
): DecisionResult {
  return decide(doc, proposalId, (proposal) => {
    proposalsMap(doc).set(proposalId, {
      ...proposal,
      status: "rejected",
      decidedBy,
      decidedAt: nextTime(doc),
      ...(note.trim() ? { note: note.trim() } : {}),
    });
    return { ok: true };
  });
}

// Two people can accept proposals that change the same box or slide property
// at the same moment, each on their own screen. Yjs merges both, which could
// leave a mix that neither proposal described, like one's text with the
// other's colour. This keeps the accept that was there first and takes back
// each later one in `arrived` (proposal ids), putting it back as pending,
// where it's held as stale. Two versions of one proposal accepted at once
// would make its change twice, so they count as changing the same thing. Of
// two arriving together, the one decided first stays.
//
// Run it where every accept arrives, on the sync server, so the losing
// agent is never told its edit went in. See watchAccepts.
function settleAccepts(doc: Y.Doc, arrived: Iterable<string>): void {
  const fresh = new Set(arrived);
  const incoming = [...fresh]
    .map((id) => getProposal(doc, id))
    .filter(isSettled)
    .sort(
      (a, b) =>
        (a.decidedAt ?? 0) - (b.decidedAt ?? 0) || a.id.localeCompare(b.id),
    );
  if (incoming.length === 0) return;
  const all = listProposals(doc);
  const chainOf = chainFinder(all);
  const claims = (p: Proposal) => [
    ...Object.entries(p.basis ?? {}).map(
      ([target, base]) => `${target}\n${base}`,
    ),
    `versions of ${chainOf(p.id)[0]?.id ?? p.id}`,
  ];
  const holders = new Map<string, Proposal>();
  for (const p of all)
    if (isSettled(p) && !fresh.has(p.id))
      for (const claim of claims(p)) holders.set(claim, p);
  const putBack: string[] = [];
  const seen = new Set<string>();
  // An accept built on one that's taken back loses what it built on, so it's
  // taken back too, newest first, as each undo restores what was before it.
  const takeBackAll = (loser: Proposal, winners: Proposal[]) => {
    const group: Proposal[] = [];
    const gather = (taken: Proposal) => {
      seen.add(taken.id);
      for (const p of all)
        if (
          !seen.has(p.id) &&
          isSettled(getProposal(doc, p.id)) &&
          Object.values(p.basis ?? {}).includes(taken.id)
        )
          gather(p);
      group.push(taken);
    };
    gather(loser);
    // Read before any is undone, since each undo writes what the one before
    // it wrote.
    const held = new Set(group.flatMap((p) => [...heldBy(doc, p)]));
    for (const p of group) {
      takeBack(doc, p, p === loser ? winners : [], held);
      putBack.push(p.id);
    }
  };
  doc.transact(() => {
    for (const p of incoming) {
      if (putBack.includes(p.id)) continue;
      const winners = new Set(
        claims(p).flatMap((claim) => {
          const holder = holders.get(claim);
          return holder && !putBack.includes(holder.id) ? [holder] : [];
        }),
      );
      if (winners.size === 0) {
        for (const claim of claims(p)) holders.set(claim, p);
        continue;
      }
      try {
        takeBackAll(p, [...winners]);
      } catch {
        // A malformed entry is left as it is; takeBack checks what it can
        // before changing anything.
      }
    }
  });
}

// More than any one proposal can claim, so an entry written to take every
// accept back can't make each one cost much.
const MAX_BASIS = 1000;

// An accepted proposal settleAccepts can weigh against others.
function isSettled(p: Proposal | undefined): p is Proposal {
  return (
    p?.status === "accepted" &&
    typeof p.basis === "object" &&
    p.basis !== null &&
    Object.keys(p.basis).length <= MAX_BASIS &&
    Object.values(p.basis).every((base) => typeof base === "string") &&
    (p.undo === undefined || Array.isArray(p.undo))
  );
}

// Undoes a losing accept, then applies again what was accepted onto what
// both changed: each winner's edits and those of the accepts built on it
// since, in order. Only what is `held` (see heldBy) is changed, so anything
// written over the loser since, by anyone, stays. The deck is then as if the
// loser had never been accepted.
function takeBack(
  doc: Y.Doc,
  loser: Proposal,
  winners: Proposal[],
  held: Set<string>,
) {
  const targets = Object.keys(loser.basis ?? {});
  // Worked out first, so an entry that can't be read throws before anything
  // in the deck has changed.
  const holds = (elementId: string, field: string) =>
    held.has(`box ${elementId}`) || held.has(`${elementId}\n${field}`);
  const settled = listProposals(doc).filter(
    (p) => p.id !== loser.id && isSettled(p),
  );
  const redo = targets.map((target) => {
    const chain: Proposal[] = [];
    let next = winners.find((w) => w.basis?.[target] === loser.basis?.[target]);
    while (next && !chain.includes(next)) {
      chain.push(next);
      const id = next.id;
      next = settled.find((p) => p.basis?.[target] === id);
    }
    const edits = chain.flatMap((p) => {
      const change = changeBy(doc, p.decidedBy ?? p.agent.name, {
        proposalId: p.id,
        agent: p.agent,
      });
      return appliedEdits(p)
        .filter(({ op }) => targetOf(op) === target)
        .map((edit) => ({ ...edit, change }));
    });
    return { target, owner: chain[chain.length - 1], edits };
  });
  const undos = (loser.undo ?? [])
    .flatMap((undo): Undo[] => {
      if (undo.kind === "restoreElement") return [undo];
      if (undo.kind !== "updateElement")
        return held.has(targetOf(undo) ?? "") ? [undo] : [];
      const changes = Object.fromEntries(
        Object.entries(undo.changes).filter(([field]) =>
          holds(undo.elementId, field),
        ),
      );
      return Object.keys(changes).length ? [{ ...undo, changes }] : [];
    })
    .reverse();
  for (const id of loser.createdIds ?? []) {
    deleteElement(doc, id);
    deleteSlide(doc, id);
  }
  for (const undo of undos)
    if (undo.kind !== "restoreElement") undoOne(doc, undo);
  // Each index was read before any delete, so lower ones go back first.
  const restores = undos.filter((undo) => undo.kind === "restoreElement");
  restores.sort((a, b) => a.index - b.index);
  for (const undo of restores) undoOne(doc, undo);
  for (const { target, edits } of redo)
    for (const { op, id, change } of edits) {
      if (op.kind === "updateElement") {
        const fields = (Object.keys(op.changes) as Field[]).filter((field) =>
          holds(op.elementId, field),
        );
        if (fields.length)
          applyOp(
            doc,
            { ...op, changes: pickChanges(op.changes, fields) },
            id,
            change,
          );
      } else if (op.kind === "deleteElement" || held.has(target))
        applyOp(doc, op, id, change);
    }
  const last = lastAccepted(doc);
  for (const { target, owner } of redo) {
    if (last.get(target) !== loser.id) continue;
    const before = loser.basis?.[target];
    if (owner) last.set(target, owner.id);
    else if (before) last.set(target, before);
    else last.delete(target);
  }
  const pending: Proposal = { ...loser, status: "pending" };
  for (const key of ACCEPT_KEYS) delete pending[key];
  proposalsMap(doc).set(loser.id, pending);
  const accepts = acceptsMap(doc).get(loser.id);
  if (accepts instanceof Y.Map)
    for (const key of [...accepts.keys()]) accepts.delete(key);
}

// The edits an accepted proposal applied, each with the id it gave what it
// added, and with refs swapped for those ids (see applyOps).
function appliedEdits(proposal: Proposal) {
  const edits = takenEdits(proposal);
  const refs = new Map<string, string>();
  for (const { op, edit } of edits)
    if ((op.kind === "addSlide" || op.kind === "addElement") && op.ref)
      refs.set(op.ref, `${proposal.id}-${edit}`);
  return edits.map(({ op, edit }) => ({
    op: withRefs(op, refs),
    id: `${proposal.id}-${edit}`,
  }));
}

// What an accept wrote that the deck still holds: "<box id>\n<field>" for a
// box's property, "box <id>" for a box it deleted that's still gone, and the
// target (see targetOf) for a property of a slide.
function heldBy(doc: Y.Doc, proposal: Proposal): Set<string> {
  const find = deckFinder(doc);
  // By key, so a later edit in a set counts over an earlier one.
  const checks = new Map<string, () => boolean>();
  for (const { op } of appliedEdits(proposal)) {
    if (op.kind === "updateElement") {
      for (const [field, value] of Object.entries(op.changes))
        if (value !== undefined)
          checks.set(`${op.elementId}\n${field}`, () =>
            sameValue(find.box(op.elementId)?.element.get(field), value),
          );
    } else if (op.kind === "deleteElement") {
      checks.set(`box ${op.elementId}`, () => !find.box(op.elementId));
    } else if (isSlideWide(op)) {
      checks.set(`${PART_NAMES[op.kind]} ${op.slideId}`, () => {
        const slide = find.slide(op.slideId);
        return (
          slide !== null &&
          sameValue(slidePart(slideToJSON(slide), op), written(op))
        );
      });
    }
  }
  return new Set(
    [...checks].filter(([, holds]) => holds()).map(([key]) => key),
  );
}

// What a slide-wide edit puts on the slide, as slideToJSON reads it back.
function written(op: SlideWideOp): unknown {
  switch (op.kind) {
    case "setBackground":
      return op.color;
    case "setTransition":
      return transitionWithDefaults(op.transition);
    case "setAnimations":
      return animationsWithDefaults(op.animations);
  }
}

function undoOne(doc: Y.Doc, undo: Undo) {
  switch (undo.kind) {
    case "updateElement":
      updateElement(doc, undo.elementId, undo.changes, null);
      return;
    case "restoreElement":
      if (
        !findElement(doc, undo.element.id) &&
        addElement(doc, undo.slideId, undo.element, null)
      )
        moveElement(doc, undo.element.id, undo.index);
      return;
    default:
      setSlidePart(doc, undo);
  }
}

// Settles accepts as they arrive at the sync server (see settleAccepts).
// An accept can arrive only in acceptsMap, when a concurrent write to the
// proposal itself won.
export function watchAccepts(doc: Y.Doc): void {
  const settle = (ids: Iterable<string>) => {
    // Any client can write anything into the map, and an entry that isn't
    // shaped like a proposal mustn't stop the server taking updates.
    try {
      settleAccepts(doc, ids);
    } catch {
      // The map stays as it was.
    }
  };
  const accepts = acceptsMap(doc);
  proposalsMap(doc).observe((event) => settle(event.keysChanged));
  accepts.observeDeep((events) =>
    settle(
      events.flatMap((event) =>
        event.target === accepts
          ? [...event.keys.keys()]
          : event.path.slice(0, 1).map(String),
      ),
    ),
  );
}

// So an agent can clear away its own suggestion once it's no use, such as
// one held because the deck moved on, instead of leaving it for people.
export function withdrawProposal(
  doc: Y.Doc,
  proposalId: string,
  agent: Agent,
): DecisionResult {
  return decide(doc, proposalId, (proposal) => {
    if (proposal.agent.name !== agent.name)
      return {
        ok: false,
        reason: `Only ${proposal.agent.name} can withdraw their own proposal.`,
      };
    proposalsMap(doc).set(proposalId, {
      ...proposal,
      status: "withdrawn",
      decidedBy: agent.name,
      decidedAt: nextTime(doc),
    });
    return { ok: true };
  });
}

// Any client can write anything into the map. One entry that isn't shaped
// like the rest is left out, rather than breaking every agent's calls.
function wellFormed(entry: unknown): entry is Proposal {
  const e = entry as Partial<Proposal> | null;
  return (
    typeof e === "object" &&
    e !== null &&
    typeof e.id === "string" &&
    typeof e.createdAt === "number" &&
    typeof e.status === "string" &&
    typeof e.agent?.name === "string" &&
    typeof e.op?.kind === "string" &&
    (e.op.kind !== "changeSet" ||
      (Array.isArray(e.op.ops) &&
        e.op.ops.every((op) => typeof op?.kind === "string")))
  );
}

export function getProposal(doc: Y.Doc, id: string): Proposal | undefined {
  const entry = proposalsMap(doc).get(id);
  return wellFormed(entry) ? withAccept(entry, acceptsMap(doc)) : undefined;
}
