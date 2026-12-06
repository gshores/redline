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
  // Set when a person took only some of an update's changes. The rest were
  // dropped, not left pending: the taken part changes the box, so what's left
  // would be stale at once, and the agent can propose it again from list_proposals.
  acceptedFields?: (keyof ElementFields)[];
}

type Field = keyof ElementFields;

export interface ChangeGroup {
  name: string;
  fields: Field[];
}

// Properties that only make sense together, so taking part of a suggestion
// can't leave a box half moved, half resized or half flipped.
const LINKED: ChangeGroup[] = [
  { name: "position", fields: ["x", "y"] },
  { name: "size", fields: ["w", "h"] },
  { name: "flip", fields: ["flipH", "flipV"] },
];

// The changes a person can tick one by one.
export function changeGroups(changes: Partial<ElementFields>): ChangeGroup[] {
  const changed = (Object.keys(changes) as Field[]).filter(
    (key) => changes[key] !== undefined,
  );
  const groups: ChangeGroup[] = [];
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

// What a partly accepted update took and what it left, or null if it was taken
// whole or isn't an update.
export function partialResult(proposal: Proposal) {
  const { op, acceptedFields } = proposal;
  if (op.kind !== "updateElement" || !acceptedFields) return null;
  const left = (Object.keys(op.changes) as Field[]).filter(
    (f) => !acceptedFields.includes(f),
  );
  return {
    taken: pickChanges(op.changes, acceptedFields),
    left: pickChanges(op.changes, left),
  };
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
// silently. `take` names the change groups to apply from an update; leave it
// out to take them all.
//
// A stale update is held even when the person is only taking changes the
// other edit didn't touch: the version covers the whole box, so we can't tell
// which property changed, and the agent wrote all of its changes against the
// box as it was then.
export function acceptProposal(
  doc: Y.Doc,
  proposalId: string,
  decidedBy: string,
  options: { overrideStale?: boolean; take?: string[] } = {},
): DecisionResult {
  let result: DecisionResult = { ok: false, reason: "No such proposal." };
  doc.transact(() => {
    const proposal = proposalsMap(doc).get(proposalId);
    if (!proposal) return;
    if (proposal.status !== "pending") {
      result = { ok: false, reason: `Already ${proposal.status}.` };
      return;
    }
    const part = options.take && partOf(proposal.op, options.take);
    if (typeof part === "string") {
      result = { ok: false, reason: part };
      return;
    }
    const stale = staleReason(doc, proposal.op);
    if (stale && !(options.overrideStale && canOverride(doc, proposal.op))) {
      result = { ok: false, reason: stale };
      return;
    }
    const op = part ? part.op : proposal.op;
    // So an accepted suggestion can be undone from the version history.
    saveVersion(
      doc,
      `Before ${proposal.agent.name}'s suggestion: ${proposal.summary}${part ? ` (took ${part.note})` : ""}`,
      decidedBy,
      { auto: true },
    );
    const createdId = applyOp(doc, op);
    proposalsMap(doc).set(proposalId, {
      ...proposal,
      status: "accepted",
      decidedBy,
      ...(createdId ? { createdId } : {}),
      ...(part ? { acceptedFields: part.fields } : {}),
    });
    result = { ok: true };
  });
  return result;
}

// The part of an update to apply, null if that's all of it, or why it can't
// be taken.
function partOf(op: ProposalOp, take: string[]) {
  if (op.kind !== "updateElement")
    return "Only changes to a box can be taken in part.";
  const groups = changeGroups(op.changes);
  const unknown = take.find((name) => !groups.some((g) => g.name === name));
  if (unknown) return `This suggestion doesn't change ${unknown}.`;
  const taken = groups.filter((g) => take.includes(g.name));
  if (taken.length === 0) return "Pick at least one change to take.";
  if (taken.length === groups.length) return null;
  const left = groups.filter((g) => !take.includes(g.name));
  const fields = taken.flatMap((g) => g.fields);
  return {
    op: { ...op, changes: pickChanges(op.changes, fields) },
    fields,
    note: `${names(taken)}; left ${names(left)}`,
  };
}

function names(groups: ChangeGroup[]): string {
  return groups.map((g) => g.name).join(", ");
}

// Overriding only makes sense when the target still exists.
export function canOverride(doc: Y.Doc, op: ProposalOp): boolean {
  if (op.kind === "updateElement" || op.kind === "deleteElement")
    return getElement(doc, op.elementId) !== null;
  if (op.kind === "addElement") return findSlide(doc, op.slideId) !== null;
  return true;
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
