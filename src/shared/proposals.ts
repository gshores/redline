import * as Y from "yjs";
import { type Change, changeBy } from "./blame";
import {
  addElement,
  addSlide,
  deleteElement,
  elementToJSON,
  elementVersion,
  type ElementFields,
  type ElementType,
  findElement,
  newId,
  setAnimations,
  setBackground,
  setTransition,
  shownSlides,
  type SlideElement,
  updateElement,
} from "./deck";
import type { AnimationStep } from "./animations";
import type { Transition } from "./transitions";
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
  | { kind: "addSlide"; index?: number; ref?: string }
  // slideId, like addElement's, can be a ref in a change set.
  | { kind: "setBackground"; slideId: string; color: string }
  | { kind: "setTransition"; slideId: string; transition: Transition }
  // A step's elementId can be the ref of a box an earlier edit adds.
  | { kind: "setAnimations"; slideId: string; animations: AnimationStep[] };

type SlideOp = Extract<ProposalOp, { slideId: string }>;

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
// before anyone decided on it.
export type ProposalStatus = "pending" | "accepted" | "rejected" | "superseded";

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
}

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

// The edit that adds the slide edit `i` puts something on, or -1.
function slideEdit(ops: ProposalOp[], i: number): number {
  const op = ops[i];
  if (!onSlide(op)) return -1;
  return ops.findIndex((o) => o.kind === "addSlide" && o.ref === op.slideId);
}

// Ticks or unticks one part. Ticking an edit that puts something on a slide
// the set adds ticks that slide too; unticking the slide unticks them.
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
    const slide = slideEdit(ops, part.edit);
    next = [...take, key, ...(slide === -1 ? [] : [`${slide + 1}`])];
  } else {
    next = take.filter(
      (k) =>
        k !== key &&
        !parts.some((p) => p.key === k && slideEdit(ops, p.edit) === part.edit),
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
  for (const i of kept) {
    const slide = slideEdit(ops, i);
    if (slide !== -1 && !kept.has(slide))
      return `Edit ${i + 1} needs the slide edit ${slide + 1} adds.`;
  }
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

export function listProposals(doc: Y.Doc): Proposal[] {
  return [...proposalsMap(doc).values()]
    .filter(wellFormed)
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

// How an agent suggests a change. It touches the proposal queue and nothing
// else in the document.
export function addProposal(
  doc: Y.Doc,
  agent: Agent,
  summary: string,
  op: ProposedChange,
  requestId?: string,
): Proposal {
  const proposal = newProposal(agent, summary, op, requestId);
  doc.transact(() => proposalsMap(doc).set(proposal.id, proposal));
  return proposal;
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

export type RevisionResult =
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
    if (old.status === "pending")
      map.set(revises, { ...old, status: "superseded", decidedBy: agent.name });
    // A revision answers the same request as the version before it.
    const proposal = {
      ...newProposal(agent, summary, op, requestId ?? old.requestId),
      revises,
    };
    map.set(proposal.id, proposal);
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
    case "setBackground":
    case "setTransition":
    case "setAnimations":
      return refs.has(op.slideId) || find.hasSlide(op.slideId)
        ? null
        : "The slide was deleted after the agent read it.";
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
  let slideIds: Set<unknown> | null = null;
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
      slides ??= shownSlides(doc);
      slideIds ??= new Set(slides.map((s) => s.get("id")).filter(usable));
      return slideIds.has(id);
    },
  };
}

// Why an agent's change set can't be queued, or null if it can. A slide one
// edit adds is named by its `ref`, and only edits after it can use the name.
export function changeSetProblem(doc: Y.Doc, ops: ProposalOp[]): string | null {
  const find = deckFinder(doc);
  const refs = new Set<string>();
  for (const [i, op] of ops.entries()) {
    if (op.kind === "addSlide" && op.ref !== undefined) {
      if (refs.has(op.ref) || find.hasSlide(op.ref))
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
    const createdIds = applyOps(
      doc,
      proposal.id,
      part
        ? keptEdits(proposal.op, part)
        : opsOf(proposal.op).map((op, edit) => ({ op, edit })),
      changeBy(doc, decidedBy, {
        proposalId: proposal.id,
        agent: proposal.agent,
      }),
    );
    proposalsMap(doc).set(proposalId, {
      ...accepted,
      decidedAt: nextTime(doc),
      ...(createdIds.length ? { createdIds } : {}),
    });
    return { ok: true };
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
    const id = applyOp(
      doc,
      withRefs(op, refs),
      `${proposalId}-${edit}`,
      change,
    );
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
      setBackground(doc, op.slideId, op.color);
      return null;
    case "setTransition":
      setTransition(doc, op.slideId, op.transition);
      return null;
    case "setAnimations":
      setAnimations(doc, op.slideId, op.animations);
      return null;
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
  return wellFormed(entry) ? entry : undefined;
}
