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

// "superseded" is a pending proposal its own agent replaced with a revision
// before anyone decided on it.
export type ProposalStatus = "pending" | "accepted" | "rejected" | "superseded";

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
  op: ProposalOp,
  requestId?: string,
): Proposal {
  const proposal = newProposal(agent, summary, op, requestId);
  doc.transact(() => proposalsMap(doc).set(proposal.id, proposal));
  return proposal;
}

function newProposal(
  agent: Agent,
  summary: string,
  op: ProposalOp,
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
  op: ProposalOp,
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
