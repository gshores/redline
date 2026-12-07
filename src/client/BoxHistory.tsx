import { useState } from "react";
import type * as Y from "yjs";
import { blameOf, type Change } from "../shared/blame";
import { ELEMENT_KEYS, type SlideElement } from "../shared/deck";
import {
  animationsWithDefaults,
  describeAnimations,
} from "../shared/animations";
import {
  describeTransition,
  transitionWithDefaults,
} from "../shared/transitions";
import {
  opsOf,
  partialResult,
  type Proposal,
  type ProposalOp,
} from "../shared/proposals";

const LABELS: Record<string, string> = {
  type: "shape",
  x: "position",
  y: "position",
  w: "size",
  h: "size",
  text: "text",
  fill: "fill",
  color: "text color",
  fontSize: "font size",
  font: "font",
  bold: "bold",
  italic: "italic",
  underline: "underline",
  strike: "strikethrough",
  align: "alignment",
  valign: "alignment",
  list: "bullets",
  lineSpacing: "line spacing",
  stroke: "border",
  strokeWidth: "border width",
  radius: "corners",
  rotation: "rotation",
  flipH: "flip",
  flipV: "flip",
  opacity: "transparency",
  src: "picture",
  links: "linked numbers",
  name: "name",
};

function labels(keys: string[]): string {
  const names = [...new Set(keys.map((key) => LABELS[key] ?? key))].join(", ");
  return names.charAt(0).toUpperCase() + names.slice(1);
}

function ago(at: number, now = Date.now()): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(at).toLocaleDateString();
}

function Chips({ change }: { change: Change }) {
  return (
    <span className="chips">
      {change.agent && (
        <span
          className="chip"
          style={{ background: change.agent.color }}
          title={`Suggested by ${change.agent.name}`}
        >
          {change.agent.name.charAt(0)}
        </span>
      )}
      <span
        className="chip"
        style={{ background: change.color }}
        title={change.agent ? `Accepted by ${change.by}` : change.by}
      >
        {change.by.charAt(0)}
      </span>
    </span>
  );
}

function who(change: Change): string {
  const by = change.agent
    ? `${change.agent.name}, accepted by ${change.by}`
    : change.by;
  return change.note ? `${change.note} by ${by}` : by;
}

function proposalLines(p: Proposal): string[] {
  return opsOf(p.op).flatMap(opLines);
}

function opLines(op: ProposalOp): string[] {
  switch (op.kind) {
    case "updateElement":
      return Object.entries(op.changes).map(
        ([key, value]) => `${LABELS[key] ?? key} → ${JSON.stringify(value)}`,
      );
    case "addElement":
      return [`Add a ${op.element.type}`];
    case "deleteElement":
      return ["Delete the box"];
    case "addSlide":
      return ["Add a slide"];
    case "setBackground":
      return [`Slide background → ${JSON.stringify(op.color)}`];
    case "setTransition":
      return [
        `Slide transition → ${describeTransition(transitionWithDefaults(op.transition))}`,
      ];
    case "setAnimations":
      return [
        `Slide animations → ${describeAnimations(animationsWithDefaults(op.animations))}`,
      ];
  }
}

function ProposalCard({ proposal }: { proposal: Proposal | undefined }) {
  if (!proposal)
    return <div className="blame-proposal">The suggestion is gone.</div>;
  const part = partialResult(proposal);
  return (
    <div
      className="blame-proposal"
      style={{ borderLeftColor: proposal.agent.color }}
    >
      <div className="who" style={{ color: proposal.agent.color }}>
        {proposal.agent.name}
      </div>
      <div>{proposal.summary}</div>
      <ul className="changes">
        {(part ? part.taken.flatMap(opLines) : proposalLines(proposal)).map(
          (line) => (
            <li key={line}>{line}</li>
          ),
        )}
      </ul>
      {part && (
        <div className="when">
          Left out: {part.left.flatMap(opLines).join(", ")}
        </div>
      )}
      <div className="when">
        Suggested {ago(proposal.createdAt)}, {proposal.status}
        {part ? " in part" : ""}
        {proposal.decidedBy ? ` by ${proposal.decidedBy}` : ""}
      </div>
    </div>
  );
}

// One row of the history. A row that came from a suggestion opens it.
function Row({
  change,
  what,
  proposals,
}: {
  change: Change | undefined;
  what: string;
  proposals: Proposal[];
}) {
  const [open, setOpen] = useState(false);
  if (!change)
    return (
      <li className="blame-row">
        <span className="chips">
          <span className="chip unknown">?</span>
        </span>
        <span className="blame-text">
          <strong>{what}</strong>
          <span className="when">Not recorded</span>
        </span>
      </li>
    );
  const proposalId = change.proposalId;
  return (
    <li className={`blame-row${proposalId ? " from-proposal" : ""}`}>
      <span className="chips-cell">
        <Chips change={change} />
      </span>
      <span className="blame-text">
        {proposalId ? (
          <button
            className="link"
            aria-expanded={open}
            title="Show the suggestion"
            onClick={() => setOpen(!open)}
          >
            {what}
          </button>
        ) : (
          <strong>{what}</strong>
        )}
        <span className="when">
          {who(change)} · {ago(change.at)}
        </span>
        {open && (
          <ProposalCard proposal={proposals.find((p) => p.id === proposalId)} />
        )}
      </span>
    </li>
  );
}

// Who last changed each property of the selected box, and how it got there.
export function BoxHistory({
  doc,
  el,
  proposals,
}: {
  doc: Y.Doc;
  el: SlideElement;
  proposals: Proposal[];
}) {
  const blame = blameOf(doc, el.id, ELEMENT_KEYS);
  // Keyed by what the change was, not by object: changes that arrive from
  // others are separate copies even when one edit wrote them.
  const idOf = (change: Change | undefined) =>
    change
      ? `${change.by}|${change.at}|${change.proposalId}|${change.note}`
      : "";
  const groups = new Map<string, { change?: Change; keys: string[] }>();
  for (const key of ELEMENT_KEYS) {
    const change = blame.last[key];
    const group = groups.get(idOf(change)) ?? { change, keys: [] };
    group.keys.push(key);
    groups.set(idOf(change), group);
  }
  // Newest first; the change that made the box, and anything from before
  // history was kept, cover whatever's left.
  const rest = (change: Change | undefined) =>
    !change || idOf(change) === idOf(blame.made);
  const sorted = [...groups.values()].sort(
    (a, b) =>
      Number(rest(a.change)) - Number(rest(b.change)) ||
      (b.change?.at ?? 0) - (a.change?.at ?? 0),
  );

  return (
    <section className="panel box-history">
      <h3>History</h3>
      <ul className="blame">
        {sorted.map(({ change, keys }) => (
          <Row
            key={keys.join()}
            change={change}
            what={
              !rest(change)
                ? labels(keys)
                : groups.size > 1
                  ? "Everything else"
                  : "Everything"
            }
            proposals={proposals}
          />
        ))}
      </ul>
      {blame.history.length > 0 && (
        <details>
          <summary>Earlier changes ({blame.history.length})</summary>
          <ul className="blame">
            {blame.history.map((entry) => (
              <Row
                key={`${entry.at}-${entry.by}-${entry.keys.join()}`}
                change={entry}
                what={entry.keys.length ? labels(entry.keys) : "The box"}
                proposals={proposals}
              />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
