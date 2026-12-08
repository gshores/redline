import { useEffect, useReducer, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type * as Y from "yjs";
import { blameOf } from "../shared/blame";
import {
  DEFAULT_BACKGROUND,
  type Deck,
  elementVersion,
  type Slide,
  type SlideElement,
} from "../shared/deck";
import type { LintIssue } from "../shared/lint";
import {
  acceptProposal,
  canOverride,
  type DecisionResult,
  type DeckFinder,
  deckFinder,
  latestVersions,
  opsOf,
  type Part,
  partialNote,
  partsOf,
  pickChanges,
  pickParts,
  type Proposal,
  type ProposalOp,
  type ProposedChange,
  chainFinder,
  rejectProposal,
  staleReason,
  togglePart,
} from "../shared/proposals";
import type { AgentRequest } from "../shared/requests";
import {
  proposedDeck,
  slideOfOp,
  type Touched,
  touchedSlides,
} from "../shared/preview";
import { animationsWithDefaults, describeStep } from "../shared/animations";
import {
  describeTransition,
  NO_TRANSITION,
  TRANSITIONS,
  type Transition,
  transitionWithDefaults,
} from "../shared/transitions";
import {
  filterSuggestions,
  SHOW_ALL,
  type SuggestionFilter,
  whoseCounts,
} from "./suggestionFilter";
import type { Presence } from "./useDeck";

interface Props {
  doc: Y.Doc;
  deck: Deck;
  proposals: Proposal[];
  requests: AgentRequest[];
  // Everyone else here, to tell what each agent is doing with a note.
  peers: Presence[];
  me: string;
  mine: string[];
  // The slide that's open, for the "this slide" filter.
  slideId: string | null;
  filter: SuggestionFilter;
  onFilter: (filter: SuggestionFilter) => void;
  // The proposal being previewed and which of its slides the canvas shows.
  shown: { proposalId: string; slideId: string } | null;
  onPreview: (proposal: Proposal | null) => void;
  onShow: (proposal: Proposal, slideId?: string) => void;
  // Plays a transition on the canvas, from the slide before.
  onPlay: (from: Slide | null, to: Slide, transition: Transition) => void;
  // Plays a slide's animations on the canvas.
  onPlayAnimations: (slide: Slide) => void;
  // The lint warnings accepting a change would add (slideViews).
  newIssues: (change: ProposedChange, touched?: Touched[]) => LintIssue[];
}

// One line per kind of warning, so eight boxes that overflow read as one.
export function warningLines(issues: LintIssue[]): string[] {
  const counts = new Map<string, number>();
  for (const { message } of issues)
    counts.set(message, (counts.get(message) ?? 0) + 1);
  return [...counts].map(([message, n]) =>
    n > 1 ? `${message} (×${n})` : message,
  );
}

// Who changed the boxes a held suggestion edits since the agent made it, and
// which properties, from each box's history. So a reviewer can tell whether
// applying it anyway would undo someone's work. Null when the history doesn't
// say, as for a change from before history was kept.
// Each held card's note, by its boxes' versions: walking their history on
// every keystroke added up once dozens of cards were held.
const details = new Map<string, string | null>();

export function heldDetail(
  doc: Y.Doc,
  p: Proposal,
  find: DeckFinder,
): string | null {
  const versions = opsOf(p.op).map((op) => {
    if (op.kind !== "updateElement" && op.kind !== "deleteElement") return "";
    const el = find.element(op.elementId);
    return el ? elementVersion(el) : "gone";
  });
  const key = `${p.id} ${versions.join(" ")}`;
  if (details.has(key)) return details.get(key) ?? null;
  if (details.size > 2000) details.clear();
  const detail = describeHeld(doc, p, find);
  details.set(key, detail);
  return detail;
}

function describeHeld(
  doc: Y.Doc,
  p: Proposal,
  find: DeckFinder,
): string | null {
  const byWho = new Map<string, Set<string>>();
  const ours = new Set<string>();
  for (const op of opsOf(p.op)) {
    if (op.kind !== "updateElement" && op.kind !== "deleteElement") continue;
    const el = find.element(op.elementId);
    if (!el || elementVersion(el) === op.baseVersion) continue;
    if (op.kind === "updateElement")
      for (const key of Object.keys(op.changes)) ours.add(key);
    // Newest first.
    for (const entry of blameOf(doc, op.elementId, []).history) {
      if (entry.at <= p.createdAt) break;
      const who = entry.agent
        ? `${entry.by} (taking ${entry.agent.name}'s suggestion)`
        : entry.by;
      const keys = byWho.get(who) ?? new Set();
      for (const key of entry.keys) keys.add(key);
      byWho.set(who, keys);
    }
  }
  if (byWho.size === 0) return null;
  const lines = [...byWho].map(
    ([who, keys]) =>
      `${who} changed ${keys.size ? [...keys].join(", ") : "the box"}`,
  );
  const theirs = [...byWho.values()].flatMap((keys) => [...keys]);
  const apart =
    ours.size > 0 && theirs.length > 0 && !theirs.some((k) => ours.has(k));
  return `${lines.join("; ")}.${apart ? " This suggestion changes none of those." : ""}`;
}

const HELD_NOTE =
  "Held: the deck changed after you read it. Read it again and propose anew if it still matters.";

// Rejects held suggestions in one go, telling each agent why, so a pile of
// stale ones doesn't bury the rest.
export function rejectHeld(doc: Y.Doc, held: Proposal[], me: string): void {
  doc.transact(() => {
    for (const p of held) rejectProposal(doc, p.id, me, HELD_NOTE);
  });
}

// How long a note stays in view while nobody is seen working from it.
export const NOTE_SHOWN_MS = 3 * 60_000;

// A suggestion rejected with a note and not revised yet. "unread": its agent
// hasn't been seen with the note. "revising": it's working from it now.
// "dropped": it had the note and stopped without sending a revision.
export interface SentBack {
  proposal: Proposal;
  state: "unread" | "revising" | "dropped";
}

// What each agent is doing with the notes people rejected its suggestions
// with, so whoever wrote one sees it picked up and worked on until the
// revision comes. Notes left on held suggestions cleared in bulk get none.
// `heard` holds the ones seen being revised, and gains those being revised
// now.
export function sentBack(
  latest: Proposal[],
  peers: Presence[],
  heard: Set<string>,
  now: number,
): SentBack[] {
  const found: SentBack[] = [];
  for (const p of latest) {
    if (p.status !== "rejected" || !p.note || p.note === HELD_NOTE) continue;
    const revising = peers.some(
      (peer) =>
        peer.agent &&
        peer.activity === "revising" &&
        // Name and color, since two agents can share a name.
        peer.user?.name === p.agent.name &&
        peer.user.color === p.agent.color &&
        peer.about?.some((a) => a.id === p.id),
    );
    if (revising) heard.add(p.id);
    else if (now - (p.decidedAt ?? 0) >= NOTE_SHOWN_MS) continue;
    found.push({
      proposal: p,
      state: revising ? "revising" : heard.has(p.id) ? "dropped" : "unread",
    });
  }
  return found;
}

export function noteLine({ proposal: p, state }: SentBack, me: string): string {
  const agent = p.agent.name;
  const whose = p.decidedBy === me ? "your" : `${p.decidedBy}'s`;
  if (state === "revising") return `${agent} got ${whose} note · revising…`;
  if (state === "dropped")
    return `${agent} read ${whose} note but hasn't sent a revision`;
  return `Waiting for ${agent} to read ${whose} note`;
}

// The first box with each id, as getElement finds it, read once per render
// instead of searching the document once per suggestion.
function boxesById(deck: Deck) {
  const boxes = new Map<string, SlideElement>();
  for (const slide of deck.slides)
    for (const el of slide.elements)
      if (!boxes.has(el.id)) boxes.set(el.id, el);
  return boxes;
}

const slideName = (t: Touched | undefined) =>
  t ? `${t.isNew ? "new " : ""}slide ${t.number}` : "slide ?";

// One line per part a person can take or leave. A change set's lines are
// numbered by edit, as stale notes number them.
function describePart(
  boxes: Map<string, SlideElement>,
  deck: Deck,
  p: Proposal,
  touched: Touched[],
  part: Part,
): string {
  const op = opsOf(p.op)[part.edit];
  const cut =
    op.kind === "updateElement" && part.fields
      ? { ...op, changes: pickChanges(op.changes, part.fields) }
      : op;
  const text = describeOp(
    boxes,
    cut,
    touched,
    part.edit,
    deck,
    opsOf(p.op),
  ).join(", ");
  if (p.op.kind !== "changeSet") return text;
  const where = touched.find((t) => t.id === slideOfOp(deck, op, part.edit));
  return op.kind === "updateElement" || op.kind === "deleteElement"
    ? `${part.edit + 1}. ${slideName(where)}: ${text}`
    : `${part.edit + 1}. ${text}`;
}

export function describeOp(
  boxes: Map<string, SlideElement>,
  op: ProposalOp,
  touched: Touched[],
  i: number,
  deck: Deck,
  // All the proposal's edits, which name the boxes it adds.
  all: ProposalOp[],
): string[] {
  switch (op.kind) {
    case "updateElement": {
      const before = boxes.get(op.elementId);
      if (!before) return ["Changes a box that's been deleted"];
      // Agents often resend a field as it is; "h: 220 → 220" read as a change.
      return Object.entries(op.changes).map(([key, value]) => {
        const old = JSON.stringify(before[key as keyof typeof before]);
        const next = JSON.stringify(value);
        return old === next
          ? `${key}: ${old} (no change)`
          : `${key}: ${old} → ${next}`;
      });
    }
    case "addElement": {
      const where = touched.find((t) => t.id === op.slideId);
      const text = op.element.text ? `: "${op.element.text}"` : "";
      return [`Add a ${op.element.type} to ${slideName(where)}${text}`];
    }
    case "deleteElement": {
      const text = boxes.get(op.elementId)?.text;
      return [`Delete the box${text ? ` "${text}"` : ""}`];
    }
    case "addSlide": {
      const where = touched.find((t) => t.id === slideOfOp(deck, op, i));
      return [`Add a slide at position ${where?.number ?? "?"}`];
    }
    case "setBackground": {
      const where = touched.find((t) => t.id === op.slideId);
      const before = deck.slides.find((s) => s.id === op.slideId)?.background;
      return [
        `${slideName(where)} background: ${JSON.stringify(before ?? DEFAULT_BACKGROUND)} → ${JSON.stringify(op.color)}`,
      ];
    }
    case "setTransition": {
      const where = touched.find((t) => t.id === op.slideId);
      const before = deck.slides.find((s) => s.id === op.slideId)?.transition;
      return [
        `${slideName(where)} transition: ${describeTransition(before ?? NO_TRANSITION)} → ${describeTransition(transitionWithDefaults(op.transition))}`,
      ];
    }
    case "setAnimations": {
      const where = touched.find((t) => t.id === op.slideId);
      const steps = animationsWithDefaults(op.animations);
      const added = new Map(
        all.flatMap((o, k) =>
          o.kind === "addElement" && o.ref ? [[o.ref, k]] : [],
        ),
      );
      const boxName = (id: string) => {
        const text = boxes.get(id)?.text.split("\n")[0];
        if (text)
          return `"${text.length > 30 ? `${text.slice(0, 30)}…` : text}"`;
        if (added.has(id)) return `the box edit ${added.get(id)! + 1} adds`;
        return boxes.has(id)
          ? `the ${boxes.get(id)!.type}`
          : "a box that's gone";
      };
      if (steps.length === 0)
        return [`${slideName(where)}: remove all animations`];
      const list = steps.map(
        (step, k) =>
          `(${k + 1}) ${boxName(step.elementId)}: ${describeStep(step)}`,
      );
      return [`${slideName(where)} animations: ${list.join("; ")}`];
    }
  }
}

// A button for each slide whose animations a proposal sets, playing them
// on the canvas as they'd be once it's accepted.
function PlayAnimations({
  deck,
  proposal,
  onPlay,
}: {
  deck: Deck;
  proposal: Proposal;
  onPlay: (slideId: string, slide: Slide) => void;
}) {
  const ops = opsOf(proposal.op);
  if (!ops.some((op) => op.kind === "setAnimations")) return null;
  const after = proposedDeck(deck, proposal.op);
  return (
    <div className="play-transitions">
      {ops.map((op, i) => {
        if (op.kind !== "setAnimations") return null;
        const id = slideOfOp(deck, op, i);
        const k = after.slides.findIndex((s) => s.id === id);
        if (k < 0 || after.slides[k].animations.length === 0) return null;
        return (
          <button
            key={i}
            onClick={(e) => {
              e.stopPropagation();
              onPlay(id!, after.slides[k]);
            }}
          >
            ▶ Play slide {k + 1}'s animations
          </button>
        );
      })}
    </div>
  );
}

// A button for each transition a proposal sets, playing it on the canvas
// between the slides as they'd be once it's accepted.
function PlayTransitions({
  deck,
  proposal,
  onPlay,
}: {
  deck: Deck;
  proposal: Proposal;
  onPlay: (slideId: string, from: Slide | null, to: Slide) => void;
}) {
  const ops = opsOf(proposal.op);
  if (!ops.some((op) => op.kind === "setTransition")) return null;
  const after = proposedDeck(deck, proposal.op);
  return (
    <div className="play-transitions">
      {ops.map((op, i) => {
        if (op.kind !== "setTransition") return null;
        const id = slideOfOp(deck, op, i);
        const k = after.slides.findIndex((s) => s.id === id);
        if (k < 0) return null;
        const t = after.slides[k].transition;
        return (
          <div key={i}>
            <button
              title={describeTransition(t)}
              onClick={(e) => {
                e.stopPropagation();
                onPlay(id!, after.slides[k - 1] ?? null, after.slides[k]);
              }}
            >
              ▶ Play{" "}
              {t.code?.name ? `"${t.code.name}"` : TRANSITIONS[t.type].label} on
              slide {k + 1}
            </button>
            {t.code && (
              // Code runs sandboxed, but a person can still read what it does.
              <details onClick={(e) => e.stopPropagation()}>
                <summary>Show the code</summary>
                <pre className="code-source">{t.code.source}</pre>
              </details>
            )}
          </div>
        );
      })}
    </div>
  );
}

// Reject asks for an optional reason, so the agent can send a better version.
function RejectButton({ onReject }: { onReject: (note: string) => void }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  if (!open)
    return (
      <button ref={button} onClick={() => setOpen(true)}>
        Reject
      </button>
    );
  return (
    <span className="reject-note">
      <input
        autoFocus
        value={note}
        placeholder="Why? (optional)"
        aria-label="Why reject it? Optional, the agent reads it"
        onChange={(e) => setNote(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") onReject(note);
          if (e.key === "Escape") {
            // Back on the button, not the top of the page.
            flushSync(() => setOpen(false));
            button.current?.focus();
          }
        }}
      />
      <button onClick={() => onReject(note)}>Reject</button>
    </span>
  );
}

function outcome(p: Proposal): string {
  if (p.status === "superseded") return "Replaced before review";
  const part = partialNote(p);
  if (part) return `Accepted in part by ${p.decidedBy}: ${part}`;
  const how = `${p.status[0].toUpperCase()}${p.status.slice(1)} by ${p.decidedBy}`;
  return p.note ? `${how}: “${p.note}”` : how;
}

// The versions before the newest, newest first, folded away by default.
function EarlierVersions({ chain }: { chain: Proposal[] }) {
  const earlier = chain.slice(0, -1).reverse();
  if (earlier.length === 0) return null;
  return (
    <details className="earlier" onClick={(e) => e.stopPropagation()}>
      <summary>Earlier versions ({earlier.length})</summary>
      <ol>
        {earlier.map((p) => (
          <li key={p.id}>
            <span className="version-tag">v{chain.indexOf(p) + 1}</span>{" "}
            {p.summary}
            <div className="outcome">{outcome(p)}</div>
          </li>
        ))}
      </ol>
    </details>
  );
}

// What led to this version: the note on the one it replaced.
function RevisedAfter({ chain }: { chain: Proposal[] }) {
  const before = chain.at(-2);
  if (!before?.note) return null;
  return (
    <div className="revised-after">
      Revised after {before.decidedBy}: “{before.note}”
    </div>
  );
}

function VersionTag({ chain }: { chain: Proposal[] }) {
  if (chain.length < 2) return null;
  return <span className="version-tag">v{chain.length}</span>;
}

// Whose suggestions to show, and only the open slide's, with how many each
// choice shows.
function FilterRow(props: {
  counts: ReturnType<typeof whoseCounts>;
  filter: SuggestionFilter;
  onFilter: (filter: SuggestionFilter) => void;
}) {
  const { counts, filter, onFilter } = props;
  const { whose } = filter;
  const agents = [...counts.agents];
  // An agent picked earlier stays a choice after its suggestions are gone.
  if (typeof whose === "object" && !agents.some(([a]) => a === whose.agent))
    agents.push([whose.agent, 0]);
  return (
    <div className="suggestion-filter">
      <select
        aria-label="Whose suggestions"
        value={typeof whose === "object" ? `agent:${whose.agent}` : whose}
        onChange={(e) => {
          const v = e.target.value;
          onFilter({
            ...filter,
            whose:
              v === "all" || v === "mine"
                ? v
                : { agent: v.slice("agent:".length) },
          });
        }}
      >
        <option value="all">All ({counts.all})</option>
        <option value="mine">Mine ({counts.mine})</option>
        {agents.map(([name, n]) => (
          <option key={name} value={`agent:${name}`}>
            {name} ({n})
          </option>
        ))}
      </select>
      <label className="this-slide">
        <input
          type="checkbox"
          checked={filter.thisSlide}
          onChange={(e) => onFilter({ ...filter, thisSlide: e.target.checked })}
        />
        This slide
      </label>
    </div>
  );
}

export function ReviewPanel(props: Props) {
  const { doc, deck, proposals, requests, me, mine, slideId, filter } = props;
  // Each chain of revisions shows once, as its newest version, and
  // suggestions that answer the same request sit together.
  const latest = latestVersions(proposals);
  const groups = [...new Set(latest.map((p) => p.requestId))];
  const pending = latest
    .filter((p) => p.status === "pending")
    .sort((a, b) => groups.indexOf(a.requestId) - groups.indexOf(b.requestId));
  const decided = latest.filter((p) => p.status !== "pending").reverse();
  const heard = useRef(new Set<string>());
  const notes = sentBack(latest, props.peers, heard.current, Date.now());
  // Each note shown waiting here, so the revision that answers it can be
  // picked out when it takes the note's place.
  const sentBackShown = useRef(new Set<string>());
  for (const { proposal } of notes) sentBackShown.current.add(proposal.id);
  // Notes nobody is working from leave after a while, with or without
  // anything else here changing.
  const [, recheck] = useReducer((n: number) => n + 1, 0);
  const anyNotes = notes.length > 0;
  useEffect(() => {
    if (!anyNotes) return;
    const timer = setInterval(recheck, 15_000);
    return () => clearInterval(timer);
  }, [anyNotes]);
  const boxes = boxesById(deck);
  // One finder checks every card against the deck as it is now.
  const find = deckFinder(doc);
  const chainOf = chainFinder(proposals);
  const shown = filterSuggestions(deck, pending, filter, mine, slideId);
  // The parts a reviewer has ticked, by proposal id. Untouched cards take
  // everything.
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const keysOf = (p: Proposal) => partsOf(p.op).map((part) => part.key);
  // The parts to take, or undefined to take the whole proposal.
  const takeOf = (p: Proposal, take = picked[p.id]) =>
    take && take.length < keysOf(p).length ? take : undefined;
  // The proposal with only its ticked parts, for the canvas preview.
  const ticked = (p: Proposal, take = picked[p.id]): Proposal => {
    const part = takeOf(p, take);
    return part ? { ...p, op: pickParts(p.op, part) } : p;
  };
  const toggle = (p: Proposal, key: string) => {
    const next = togglePart(p.op, picked[p.id] ?? keysOf(p), key);
    setPicked({ ...picked, [p.id]: next });
    props.onPreview(ticked(p, next));
  };
  const staleOf = new Map(
    shown.map((p) => [p.id, staleReason(doc, p.op, takeOf(p), find)]),
  );
  const held = shown.filter((p) => staleOf.get(p.id));
  const rejectAllHeld = () => {
    const n = held.length;
    if (
      confirm(
        `Reject ${n} held suggestion${n === 1 ? "" : "s"}? Each agent is told the deck changed after it read it.`,
      )
    )
      rejectHeld(doc, held, me);
  };

  // A decided card goes away with the focused button in it, so focus moves
  // on to the card that takes its place, or the heading once none are left,
  // instead of dropping to the top of the page.
  const panel = useRef<HTMLElement>(null);
  const focusCard = useRef<number | null>(null);
  const movedOn = (result: DecisionResult, index: number) => {
    if (result.ok) focusCard.current = index;
  };
  useEffect(() => {
    const index = focusCard.current;
    if (index === null) return;
    focusCard.current = null;
    const cards = panel.current?.querySelectorAll(".proposal") ?? [];
    const card = cards[Math.min(index, cards.length - 1)];
    (
      card?.querySelector<HTMLElement>(".actions button:enabled") ??
      panel.current?.querySelector("h3")
    )?.focus();
  });

  return (
    <section className="panel review" ref={panel}>
      <h3 tabIndex={-1}>
        Suggestions <span className="count">{pending.length}</span>
      </h3>
      {pending.length === 0 && notes.length === 0 && (
        <p className="hint">
          Nothing waiting. Suggestions from Claude show up here.
        </p>
      )}
      {pending.length > 0 && (
        <FilterRow
          counts={whoseCounts(deck, pending, filter, mine, slideId)}
          filter={filter}
          onFilter={props.onFilter}
        />
      )}
      {shown.length < pending.length && (
        <p className="filter-note">
          {shown.length} of {pending.length} shown ·{" "}
          <button className="link" onClick={() => props.onFilter(SHOW_ALL)}>
            Show all
          </button>
        </p>
      )}
      {held.length > 1 && (
        <p className="held-all">
          {held.length} of these are held ·{" "}
          <button className="link" onClick={rejectAllHeld}>
            Reject all held
          </button>
        </p>
      )}
      {shown.map((p, index) => {
        const parts = partsOf(p.op);
        const take = takeOf(p);
        const stale = staleOf.get(p.id);
        const why = stale && heldDetail(doc, p, find);
        const chain = chainOf(p.id);
        const request = requests.find((r) => r.id === p.requestId);
        const touched = touchedSlides(deck, p.op);
        const isSet = p.op.kind === "changeSet";
        const count = take ? ` ${take.length} of ${parts.length}` : "";
        const toTake = ticked(p).op;
        const issues = props.newIssues(
          toTake,
          toTake === p.op ? touched : undefined,
        );
        const answersNote = sentBackShown.current.has(chain.at(-2)?.id ?? "");
        return (
          <div
            key={p.id}
            className={`proposal${stale ? " stale" : ""}${answersNote ? " answers-note" : ""}`}
            style={{ borderLeftColor: p.agent.color }}
            onMouseEnter={() => props.onPreview(ticked(p))}
            onMouseLeave={() => props.onPreview(null)}
            // Tabbing into a card previews it as hovering does, so nobody
            // accepts a change they haven't seen. Leaving it by Tab, or a
            // click outside it, takes the preview away again. Focus from a
            // click, or moved on after a decision made with the mouse,
            // isn't visible and leaves the preview to the mouse.
            onFocus={(e) =>
              e.target.matches(":focus-visible") && props.onPreview(ticked(p))
            }
            onBlur={(e) => {
              const card = e.currentTarget;
              if (!card.contains(e.relatedTarget) && !card.matches(":hover"))
                props.onPreview(null);
            }}
            onClick={() => props.onShow(ticked(p))}
          >
            <div className="who" style={{ color: p.agent.color }}>
              {p.agent.name} <VersionTag chain={chain} />
            </div>
            {request && (
              <div className="for-request">
                For {request.askedBy}: “{request.text}”
              </div>
            )}
            <div className="summary">{p.summary}</div>
            <RevisedAfter chain={chain} />
            {isSet && (
              <div className="set-slides">
                {opsOf(p.op).length} edits on
                {touchedSlides(deck, ticked(p).op).map((t) => (
                  <button
                    key={t.id}
                    className={
                      p.id === props.shown?.proposalId &&
                      t.id === props.shown.slideId
                        ? "set-slide shown"
                        : "set-slide"
                    }
                    title={`Preview ${slideName(t)}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      props.onShow(ticked(p), t.id);
                    }}
                  >
                    {t.isNew ? `New ${t.number}` : t.number}
                  </button>
                ))}
              </div>
            )}
            {parts.length > 1 ? (
              <ul className="changes pick">
                {parts.map((part) => (
                  <li key={part.key}>
                    <label onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={(picked[p.id] ?? keysOf(p)).includes(part.key)}
                        onChange={() => toggle(p, part.key)}
                      />
                      <span>{describePart(boxes, deck, p, touched, part)}</span>
                    </label>
                  </li>
                ))}
              </ul>
            ) : (
              <ul className={isSet ? "changes numbered" : "changes"}>
                {parts.map((part) => (
                  <li key={part.key}>
                    {describePart(boxes, deck, p, touched, part)}
                  </li>
                ))}
              </ul>
            )}
            <PlayTransitions
              deck={deck}
              proposal={ticked(p)}
              onPlay={(slideId, from, to) => {
                props.onShow(ticked(p), slideId);
                props.onPlay(from, to, to.transition);
              }}
            />
            <PlayAnimations
              deck={deck}
              proposal={ticked(p)}
              onPlay={(slideId, slide) => {
                props.onShow(ticked(p), slideId);
                props.onPlayAnimations(slide);
              }}
            />
            {issues.length > 0 && (
              <div
                className="new-warnings"
                title="What Checks would show once it's accepted"
              >
                Accepting adds {issues.length === 1 ? "a" : issues.length}{" "}
                warning{issues.length === 1 ? "" : "s"}:
                <ul>
                  {warningLines(issues).map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </div>
            )}
            {stale && (
              <div className="stale-note">
                Held: {stale}
                {why && <div className="held-why">{why}</div>}
              </div>
            )}
            <div className="actions">
              {!stale && (
                <button
                  className="accept"
                  disabled={take?.length === 0}
                  onClick={() =>
                    movedOn(acceptProposal(doc, p.id, me, { take }), index)
                  }
                >
                  Accept{count}
                </button>
              )}
              {stale && canOverride(doc, p.op, take) && (
                <button
                  disabled={take?.length === 0}
                  onClick={() =>
                    movedOn(
                      acceptProposal(doc, p.id, me, {
                        overrideStale: true,
                        take,
                      }),
                      index,
                    )
                  }
                >
                  Apply{count} anyway
                </button>
              )}
              <RejectButton
                onReject={(note) =>
                  movedOn(rejectProposal(doc, p.id, me, note), index)
                }
              />
            </div>
            <EarlierVersions chain={chain} />
          </div>
        );
      })}
      {/* Kept on the page while empty: screen readers only announce what
          changes inside a live region that was already there. */}
      <div className="sent-back-list" aria-live="polite">
        {notes.map((note) => {
          const p = note.proposal;
          return (
            <div
              key={p.id}
              className={`sent-back ${note.state}`}
              style={{ borderLeftColor: p.agent.color }}
            >
              <div className="who" style={{ color: p.agent.color }}>
                {p.agent.name} <VersionTag chain={chainOf(p.id)} />
              </div>
              <div className="summary">{p.summary}</div>
              <div className="outcome">{outcome(p)}</div>
              <div className="note-status">
                {note.state === "revising" && (
                  <span
                    className="note-dot"
                    style={{ background: p.agent.color }}
                  />
                )}
                {noteLine(note, me)}
              </div>
            </div>
          );
        })}
      </div>
      {decided.length > 0 && (
        <details>
          <summary>History ({decided.length})</summary>
          {decided.map((p) => {
            const chain = chainOf(p.id);
            return (
              <div key={p.id} className="decided">
                <span style={{ color: p.agent.color }}>{p.agent.name}</span>{" "}
                <VersionTag chain={chain} /> {p.summary}
                {p.op.kind === "changeSet" && ` (${p.op.ops.length} edits)`}
                <div className="outcome">{outcome(p)}</div>
                <EarlierVersions chain={chain} />
              </div>
            );
          })}
        </details>
      )}
    </section>
  );
}
