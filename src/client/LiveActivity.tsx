import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Deck } from "../shared/deck";
import type { Proposal } from "../shared/proposals";
import { agentsSummary } from "./AgentsPanel";
import { type Touched, touchedSlides } from "../shared/preview";
import { type Presence, presenceLabel } from "./useDeck";

// How long a new suggestion's note and its slide's flash stay up.
const ARRIVAL_MS = 6_000;
// As many notes as fit above the slide, so they don't cover it.
const MAX_ARRIVAL_NOTES = 2;

// A suggestion that came in while the deck was open, and where it landed.
export interface Arrival {
  id: string;
  name: string;
  color: string;
  summary: string;
  slides: Touched[];
  // A new version of an earlier suggestion, such as one rejected with a note.
  revision: boolean;
}

// A new key each time an agent acts, so its pulse plays again.
export const peerKey = (p: Presence) =>
  p.agent ? `${p.clientId}-${p.at}` : `${p.clientId}`;

export const initial = (name = "") => name.trim().charAt(0).toUpperCase();

// White, or near black where white wouldn't read, for text on a person's or
// an agent's color. Agents' colors are bright, so outlines show on slides.
export function inkOn(color = "#000000"): string {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(color.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return 1.05 / (luminance + 0.05) >= 4.5 ? "#fff" : "#111827";
}

const chip = (color?: string) => ({ background: color, color: inkOn(color) });

function slideNumber(p: Presence, slideIds: string[]) {
  return p.slideId ? slideIds.indexOf(p.slideId) + 1 : 0;
}

function Strip({
  peers,
  slideIds,
  collapsed,
  onShowAgents,
}: {
  peers: Presence[];
  slideIds: string[];
  collapsed: boolean;
  onShowAgents: () => void;
}) {
  const people = peers.filter((p) => !p.agent);
  const agents = peers.filter((p) => p.agent);
  return (
    <>
      {people.map((p) =>
        collapsed ? (
          <span
            key={p.clientId}
            className="avatar"
            style={{ background: p.user?.color }}
            title={p.user?.name}
          >
            {initial(p.user?.name)}
          </span>
        ) : (
          <span
            key={p.clientId}
            className="person"
            style={{ background: p.user?.color }}
            title={
              slideNumber(p, slideIds)
                ? `On slide ${slideNumber(p, slideIds)}`
                : undefined
            }
          >
            {p.user?.name}
          </span>
        ),
      )}
      {!collapsed &&
        agents.map((p) => {
          const label = presenceLabel(p, slideNumber(p, slideIds));
          return (
            <button
              key={peerKey(p)}
              className={`person agent ${p.activity}`}
              style={chip(p.user?.color)}
              // In full, since a long one is cut short on the chip.
              title={`${label}
Click to see what each agent is doing`}
              onClick={onShowAgents}
            >
              <span className="chip-label">{label}</span>
            </button>
          );
        })}
      {collapsed && agents.length > 0 && (
        <button
          className="person agent agents-summary"
          title={agents
            .map((p) => presenceLabel(p, slideNumber(p, slideIds)))
            .join("\n")}
          onClick={onShowAgents}
        >
          {agents.map((p) => (
            <span
              key={peerKey(p)}
              className={`agent-dot ${p.activity}`}
              style={{ background: p.user?.color }}
            />
          ))}
          {agentsSummary(agents)}
        </button>
      )}
    </>
  );
}

// Everyone in the deck, people and agents, with what each agent is doing
// and on which slide. Only when that doesn't fit do people shrink to
// initials and agents to one chip, which still says how many are at work.
export function LiveStrip({
  peers,
  slideIds,
  onShowAgents,
}: {
  peers: Presence[];
  slideIds: string[];
  onShowAgents: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const full = useRef<HTMLDivElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const fit = () =>
    setCollapsed(full.current!.scrollWidth > box.current!.clientWidth);

  useLayoutEffect(fit);
  useEffect(() => {
    const observer = new ResizeObserver(fit);
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="live-strip" ref={box}>
      {/* Laid out but never seen, to tell whether the full strip fits. */}
      <div className="live-strip-measure" ref={full} aria-hidden inert>
        <Strip
          peers={peers}
          slideIds={slideIds}
          collapsed={false}
          onShowAgents={onShowAgents}
        />
      </div>
      <Strip
        peers={peers}
        slideIds={slideIds}
        collapsed={collapsed}
        onShowAgents={onShowAgents}
      />
    </div>
  );
}

// Who is on a slide, for its thumbnail: people round, agents square.
export function OnSlide({ peers }: { peers: Presence[] }) {
  if (peers.length === 0) return null;
  return (
    <div className="on-slide">
      {peers.map((p) => (
        <span
          key={peerKey(p)}
          className={p.agent ? `who agent ${p.activity}` : "who"}
          style={chip(p.user?.color)}
          title={presenceLabel(p)}
        >
          {initial(p.user?.name)}
        </span>
      ))}
    </div>
  );
}

// The pending suggestions not seen before, marking them seen.
export function newArrivals(
  seen: Set<string>,
  proposals: Proposal[],
  deck: Deck,
): Arrival[] {
  const fresh = proposals.filter((p) => !seen.has(p.id));
  for (const p of fresh) seen.add(p.id);
  return fresh
    .filter((p) => p.status === "pending")
    .map((p) => ({
      id: p.id,
      name: p.agent.name,
      color: p.agent.color,
      summary: p.summary,
      slides: touchedSlides(deck, p.op),
      revision: p.revises !== undefined,
    }));
}

// Suggestions that came in over the last few seconds. Those already there
// when the deck opened don't count.
export function useArrivals(proposals: Proposal[], deck: Deck): Arrival[] {
  const seen = useRef<Set<string> | null>(null);
  const [arrivals, setArrivals] = useState<Arrival[]>([]);
  useEffect(() => {
    if (!seen.current) {
      seen.current = new Set(proposals.map((p) => p.id));
      return;
    }
    const added = newArrivals(seen.current, proposals, deck);
    if (added.length === 0) return;
    setArrivals((shown) => [...shown, ...added]);
    setTimeout(
      () => setArrivals((shown) => shown.filter((a) => !added.includes(a))),
      ARRIVAL_MS,
    );
  }, [proposals, deck]);
  return arrivals;
}

// The notes to show: each agent's newest, and only the newest few of those.
// `more` counts the suggestions left out.
export function arrivalNotes(arrivals: Arrival[]): {
  shown: Arrival[];
  more: number;
} {
  const newestEach = arrivals.filter(
    (a, i) => !arrivals.slice(i + 1).some((b) => b.name === a.name),
  );
  const shown = newestEach.slice(-MAX_ARRIVAL_NOTES);
  return { shown, more: arrivals.length - shown.length };
}

// "Sam's Claude suggested on slide 5: Shorter title", over the canvas.
// A burst shows the latest few and how many more came, which the Claude tab
// lists.
export function ArrivalNotes({
  arrivals,
  onShow,
  onMore,
}: {
  arrivals: Arrival[];
  onShow: (slideId: string) => void;
  onMore: () => void;
}) {
  const { shown, more } = arrivalNotes(arrivals);
  // Kept on the page while empty: screen readers only announce what changes
  // inside a live region that was already there.
  return (
    <div className="arrivals" aria-live="polite">
      {shown.map((a) => {
        const go = a.slides.find((s) => !s.isNew);
        const where = a.slides
          .map((s) => `${s.isNew ? "new " : ""}slide ${s.number}`)
          .join(", ");
        return (
          <button
            key={a.id}
            className="arrival"
            style={{ borderLeftColor: a.color }}
            onClick={() => go && onShow(go.id)}
          >
            <strong>{a.name}</strong>{" "}
            {a.revision ? "sent a revision" : "suggested"}
            {where ? ` on ${where}` : ""}: {a.summary}
          </button>
        );
      })}
      {more > 0 && (
        <button className="arrival" onClick={onMore}>
          and {more} more suggestion{more === 1 ? "" : "s"}
        </button>
      )}
    </div>
  );
}
