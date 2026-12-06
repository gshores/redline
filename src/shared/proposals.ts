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
      slideId: string;
      element: Partial<ElementFields> & { type: ElementType };
    }
  | { kind: "deleteElement"; elementId: string; baseVersion: string }
  | { kind: "addSlide"; index?: number };

export type ProposalStatus = "pending" | "accepted" | "rejected";

export interface Proposal {
  id: string;
  agent: Agent;
  summary: string;
  op: ProposalOp;
  status: ProposalStatus;
  createdAt: number;
  decidedBy?: string;
  // Set when the proposal adds something, so the UI can point at it.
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
  op: ProposalOp,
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

// Why a proposal can't be applied as-is, or null if it can.
export function staleReason(doc: Y.Doc, op: ProposalOp): string | null {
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
      return findSlide(doc, op.slideId)
        ? null
        : "The slide was deleted after the agent read it.";
    case "addSlide":
      return null;
  }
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
    const createdId = applyOp(
      doc,
      proposal.op,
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

// Overriding only makes sense when the target still exists.
export function canOverride(doc: Y.Doc, op: ProposalOp): boolean {
  if (op.kind === "updateElement" || op.kind === "deleteElement")
    return getElement(doc, op.elementId) !== null;
  if (op.kind === "addElement") return findSlide(doc, op.slideId) !== null;
  return true;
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
