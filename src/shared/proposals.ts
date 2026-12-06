import * as Y from "yjs";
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

export type ProposalStatus = "pending" | "accepted" | "rejected";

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
): Proposal {
  const proposal: Proposal = {
    id: newId(),
    agent,
    summary,
    op,
    status: "pending",
    createdAt: Date.now(),
  };
  doc.transact(() => proposalsMap(doc).set(proposal.id, proposal));
  return proposal;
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
    const createdId = applyOps(doc, opsOf(proposal.op));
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
function applyOps(doc: Y.Doc, ops: ProposalOp[]): string | null {
  const refs = new Map<string, string>();
  let first: string | null = null;
  for (const op of ops) {
    const id = applyOp(
      doc,
      op.kind === "addElement"
        ? { ...op, slideId: refs.get(op.slideId) ?? op.slideId }
        : op,
    );
    if (op.kind === "addSlide" && op.ref && id) refs.set(op.ref, id);
    first ??= id;
  }
  return first;
}

function applyOp(doc: Y.Doc, op: ProposalOp): string | null {
  switch (op.kind) {
    case "updateElement":
      updateElement(doc, op.elementId, op.changes);
      return null;
    case "deleteElement":
      deleteElement(doc, op.elementId);
      return null;
    case "addElement":
      return addElement(doc, op.slideId, op.element);
    case "addSlide":
      return addSlide(doc, { index: op.index });
  }
}

export function rejectProposal(
  doc: Y.Doc,
  proposalId: string,
  decidedBy: string,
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
    });
    result = { ok: true };
  });
  return result;
}
