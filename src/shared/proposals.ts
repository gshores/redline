import * as Y from "yjs";
import { type Change, changeBy } from "./blame";
import {
  addElement,
  addSlide,
  deleteElement,
  elementVersion,
  type ElementFields,
  type ElementType,
  findSlide,
  getElement,
  newId,
  updateElement,
} from "./deck";
import { saveVersion } from "./versions";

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
    }
  | { kind: "deleteElement"; elementId: string; baseVersion: string }
  | { kind: "addSlide"; index?: number; ref?: string };

// Related edits an agent sends together. They're one proposal, so they're
// previewed, accepted, rejected and undone together, and never half applied.
export interface ChangeSet {
  kind: "changeSet";
  ops: ProposalOp[];
}

export function opsOf(op: ProposalOp | ChangeSet): ProposalOp[] {
  return op.kind === "changeSet" ? op.ops : [op];
}

// "superseded" is a pending proposal its own agent replaced with a revision
// before anyone decided on it.
export type ProposalStatus = "pending" | "accepted" | "rejected" | "superseded";

export interface Proposal {
  id: string;
  agent: Agent;
  summary: string;
  op: ProposalOp | ChangeSet;
  status: ProposalStatus;
  createdAt: number;
  decidedBy?: string;
  // Set when the proposal adds something, so the UI can point at it. For a
  // change set, the first thing it adds.
  createdId?: string;
  // Why it was rejected, written by decidedBy, for the agent to act on.
  note?: string;
  // The id of the earlier proposal this one is a revised version of.
  revises?: string;
  // The request in the editor that this proposal answers, if any.
  requestId?: string;
}

export function proposalsMap(doc: Y.Doc): Y.Map<Proposal> {
  return doc.getMap<Proposal>("proposals");
}

export function listProposals(doc: Y.Doc): Proposal[] {
  return [...proposalsMap(doc).values()].sort(
    (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
  );
}

// The only write an agent can make. It touches the proposal queue and
// nothing else in the document.
export function addProposal(
  doc: Y.Doc,
  agent: Agent,
  summary: string,
  op: ProposalOp | ChangeSet,
  requestId?: string,
): Proposal {
  const proposal = newProposal(agent, summary, op, requestId);
  doc.transact(() => proposalsMap(doc).set(proposal.id, proposal));
  return proposal;
}

function newProposal(
  agent: Agent,
  summary: string,
  op: ProposalOp | ChangeSet,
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
  op: ProposalOp | ChangeSet,
  requestId?: string,
): RevisionResult {
  let result: RevisionResult = { ok: false, reason: "No such proposal." };
  doc.transact(() => {
    const map = proposalsMap(doc);
    const old = map.get(revises);
    if (!old) return;
    if (old.agent.name !== agent.name) {
      result = {
        ok: false,
        reason: `Only ${old.agent.name} can revise their own proposal.`,
      };
      return;
    }
    const newer = [...map.values()].find((p) => p.revises === revises);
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
  const byId = new Map(proposals.map((p) => [p.id, p]));
  const next = new Map<string, Proposal>();
  for (const p of proposals) if (p.revises) next.set(p.revises, p);
  let first = byId.get(id);
  if (!first) return [];
  // The seen set guards against a loop, which no agent can make but a broken
  // document could hold.
  const seen = new Set([first.id]);
  while (first.revises && byId.has(first.revises) && !seen.has(first.revises)) {
    first = byId.get(first.revises) as Proposal;
    seen.add(first.id);
  }
  const chain = [first];
  for (let p = next.get(first.id); p && !chain.includes(p); p = next.get(p.id))
    chain.push(p);
  return chain;
}

// The proposals no later version replaces, in the order they were made.
export function latestVersions(proposals: Proposal[]): Proposal[] {
  const revised = new Set(proposals.map((p) => p.revises));
  return proposals.filter((p) => !revised.has(p.id));
}

// Why a proposal can't be applied as-is, or null if it can. Every edit in a
// change set is checked against the deck as the agent read it, before any of
// them is applied.
export function staleReason(
  doc: Y.Doc,
  op: ProposalOp | ChangeSet,
): string | null {
  const ops = opsOf(op);
  const refs = new Set<string>();
  for (const [i, one] of ops.entries()) {
    const reason = opStaleReason(doc, one, refs);
    if (reason)
      return ops.length > 1
        ? `Edit ${i + 1} of ${ops.length}: ${reason}`
        : reason;
    if (one.kind === "addSlide" && one.ref) refs.add(one.ref);
  }
  return null;
}

function opStaleReason(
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
      return refs.has(op.slideId) || findSlide(doc, op.slideId)
        ? null
        : "The slide was deleted after the agent read it.";
    case "addSlide":
      return null;
  }
}

// Why an agent's change set can't be queued, or null if it can. A slide one
// edit adds is named by its `ref`, and only edits after it can use the name.
export function changeSetProblem(doc: Y.Doc, ops: ProposalOp[]): string | null {
  const refs = new Set<string>();
  for (const [i, op] of ops.entries()) {
    if (op.kind === "addSlide" && op.ref !== undefined) {
      if (refs.has(op.ref) || findSlide(doc, op.ref))
        return `Edit ${i + 1}: the ref "${op.ref}" is already taken.`;
      refs.add(op.ref);
    }
    if (
      op.kind === "addElement" &&
      !refs.has(op.slideId) &&
      ops.some((later) => later.kind === "addSlide" && later.ref === op.slideId)
    )
      return `Edit ${i + 1} puts a box on "${op.slideId}" before the edit that adds that slide.`;
  }
  return null;
}

export type DecisionResult = { ok: true } | { ok: false; reason: string };

// Applies a pending proposal to the deck. A stale proposal is held unless the
// person explicitly chooses to apply it anyway, so nothing is overwritten
// silently.
export function acceptProposal(
  doc: Y.Doc,
  proposalId: string,
  decidedBy: string,
  options: { overrideStale?: boolean } = {},
): DecisionResult {
  let result: DecisionResult = { ok: false, reason: "No such proposal." };
  doc.transact(() => {
    const proposal = proposalsMap(doc).get(proposalId);
    if (!proposal) return;
    if (proposal.status !== "pending") {
      result = { ok: false, reason: `Already ${proposal.status}.` };
      return;
    }
    const stale = staleReason(doc, proposal.op);
    if (stale && !(options.overrideStale && canOverride(doc, proposal.op))) {
      result = { ok: false, reason: stale };
      return;
    }
    // So an accepted suggestion can be undone from the version history.
    saveVersion(
      doc,
      `Before ${proposal.agent.name}'s suggestion: ${proposal.summary}`,
      decidedBy,
      { auto: true },
    );
    const createdId = applyOps(
      doc,
      opsOf(proposal.op),
      changeBy(doc, decidedBy, {
        proposalId: proposal.id,
        agent: proposal.agent,
      }),
    );
    proposalsMap(doc).set(proposalId, {
      ...proposal,
      status: "accepted",
      decidedBy,
      ...(createdId ? { createdId } : {}),
    });
    result = { ok: true };
  });
  return result;
}

// Overriding only makes sense when every target still exists.
export function canOverride(doc: Y.Doc, op: ProposalOp | ChangeSet): boolean {
  const refs = new Set<string>();
  return opsOf(op).every((one) => {
    if (one.kind === "addSlide" && one.ref) refs.add(one.ref);
    if (one.kind === "updateElement" || one.kind === "deleteElement")
      return getElement(doc, one.elementId) !== null;
    if (one.kind === "addElement")
      return refs.has(one.slideId) || findSlide(doc, one.slideId) !== null;
    return true;
  });
}

// Applies edits in order, swapping each slide ref for the id the slide got.
// Returns the id of the first thing added, if any.
function applyOps(
  doc: Y.Doc,
  ops: ProposalOp[],
  change: Change,
): string | null {
  const refs = new Map<string, string>();
  let first: string | null = null;
  for (const op of ops) {
    const id = applyOp(
      doc,
      op.kind === "addElement"
        ? { ...op, slideId: refs.get(op.slideId) ?? op.slideId }
        : op,
      change,
    );
    if (op.kind === "addSlide" && op.ref && id) refs.set(op.ref, id);
    first ??= id;
  }
  return first;
}

function applyOp(doc: Y.Doc, op: ProposalOp, change: Change): string | null {
  switch (op.kind) {
    case "updateElement":
      updateElement(doc, op.elementId, op.changes, change);
      return null;
    case "deleteElement":
      deleteElement(doc, op.elementId);
      return null;
    case "addElement":
      return addElement(doc, op.slideId, op.element, {
        ...change,
        note: "Added",
      });
    case "addSlide":
      return addSlide(doc, { index: op.index });
  }
}

export function rejectProposal(
  doc: Y.Doc,
  proposalId: string,
  decidedBy: string,
  note = "",
): DecisionResult {
  let result: DecisionResult = { ok: false, reason: "No such proposal." };
  doc.transact(() => {
    const proposal = proposalsMap(doc).get(proposalId);
    if (!proposal) return;
    if (proposal.status !== "pending") {
      result = { ok: false, reason: `Already ${proposal.status}.` };
      return;
    }
    proposalsMap(doc).set(proposalId, {
      ...proposal,
      status: "rejected",
      decidedBy,
      ...(note.trim() ? { note: note.trim() } : {}),
    });
    result = { ok: true };
  });
  return result;
}
