import { useEffect, useState } from "react";
import {
  type AgentInfo,
  type AgentLook,
  agentDoing,
  fadeMs,
} from "../shared/presence";
import type { Proposal } from "../shared/proposals";
import type { Presence } from "./useDeck";

// Often enough that "last active" stays about right.
const REFRESH_MS = 15_000;
const PANEL_ID = "agents-panel";

interface AgentRow {
  name: string;
  color: string;
  state: "working" | "listening" | "waiting" | "idle" | "never";
  // What it's doing, or when it was last active.
  text: string;
  // The request it's on, as the person asked it.
  ask?: string;
  // The slide it's on, in this deck.
  slideId?: string;
  // The deck it's working in, when that's another one.
  deckId?: string;
  lastUsedAt: number | null;
  // Its suggestions waiting on this deck.
  waiting: number;
}

export function ago(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

export function lastActive(lastUsedAt: number | null, now: number): string {
  if (lastUsedAt === null) return "never used";
  const when = ago(lastUsedAt, now);
  return when === "just now" ? "active just now" : `last active ${when}`;
}

// "3 agents working", or how many are working, listening and waiting.
export function agentsSummary(agents: Presence[]): string {
  const counts = (["working", "listening", "waiting"] as const)
    .map((state) => ({
      state,
      n: agents.filter((p) => p.activity && lookState(p) === state).length,
    }))
    .filter(({ n }) => n > 0);
  if (counts.length === 1) {
    const { state, n } = counts[0];
    const doing = state === "waiting" ? "waiting for review" : state;
    return `${n} agent${n === 1 ? "" : "s"} ${doing}`;
  }
  return counts.map(({ state, n }) => `${n} ${state}`).join(", ");
}

function lookState(look: Partial<Pick<AgentLook, "activity">>) {
  return look.activity === "listening" || look.activity === "waiting"
    ? look.activity
    : "working";
}

// One row per agent: from its live presence on this deck when it has one,
// else from what the server last saw it do, which may be on another deck.
export function agentRows(
  agents: AgentInfo[],
  peers: Presence[],
  deckId: string,
  slideIds: string[],
  proposals: Proposal[],
  now: number,
): AgentRow[] {
  const live = peers.filter((p) => p.agent && p.user && p.activity);
  // Two tokens can share a name, but each has its own color.
  const same = (p: Presence, agent: { name: string; color: string }) =>
    p.user!.name === agent.name && p.user!.color === agent.color;
  const all = [
    ...agents,
    // Agents shown here before the list of tokens has caught up.
    ...live
      .filter((p) => !agents.some((a) => same(p, a)))
      .map((p) => ({ ...p.user!, lastUsedAt: now, deckId, look: null })),
  ];
  const rows = all.map((agent): AgentRow => {
    const base = {
      name: agent.name,
      color: agent.color,
      lastUsedAt: agent.lastUsedAt,
      waiting: proposals.filter(
        (p) =>
          p.status === "pending" &&
          p.agent.name === agent.name &&
          p.agent.color === agent.color,
      ).length,
    };
    const here = live.find((p) => same(p, agent));
    if (here) {
      const look = here as AgentLook;
      const number = look.slideId ? slideIds.indexOf(look.slideId) + 1 : 0;
      return {
        ...base,
        state: lookState(look),
        text: agentDoing(look, number),
        ask: look.request?.text,
        slideId: number ? look.slideId : undefined,
      };
    }
    const { look, lastUsedAt } = agent;
    if (
      look &&
      agent.deckId &&
      agent.deckId !== deckId &&
      lastUsedAt !== null &&
      now - lastUsedAt < fadeMs(look)
    )
      return {
        ...base,
        state: lookState(look),
        text: `${agentDoing(look)} · in ${agent.deckId}`,
        ask: look.request?.text,
        deckId: agent.deckId,
      };
    return {
      ...base,
      state: lastUsedAt === null ? "never" : "idle",
      text: lastActive(lastUsedAt, now),
    };
  });
  // Working and listening agents keep their places among themselves, so a
  // row doesn't move from under the pointer each time an agent picks up an
  // ask. Idle ones follow, most recent first.
  const rank = (row: AgentRow) =>
    row.state === "never" ? 2 : row.state === "idle" ? 1 : 0;
  return rows.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (rank(a) === 0 ? 0 : (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0)),
  );
}

// For the header's agent chip, wherever the panel is placed.
export function showAgentsPanel() {
  const panel = document.getElementById(PANEL_ID);
  panel?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  panel?.focus({ preventScroll: true });
}

// Every agent with a token: what it's doing now, or when it was last active,
// and how many of its suggestions wait on this deck. Clicking one that's on
// this deck goes to its slide.
export function AgentsPanel({
  deckId,
  peers,
  slideIds,
  proposals,
  onShow,
}: {
  deckId: string;
  peers: Presence[];
  slideIds: string[];
  proposals: Proposal[];
  onShow: (slideId: string) => void;
}) {
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [now, setNow] = useState(() => Date.now());
  // Looked up again whenever an agent comes or goes here, too.
  const liveNames = peers
    .filter((p) => p.agent)
    .map((p) => p.user?.name)
    .sort()
    .join("\n");

  useEffect(() => {
    const load = async () => {
      try {
        const res = await fetch("/api/tokens");
        if (res.ok) setAgents((await res.json()) as AgentInfo[]);
      } catch {
        // Offline for now; tried again on the next refresh.
      }
      setNow(Date.now());
    };
    void load();
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, [liveNames]);

  const rows = agentRows(agents, peers, deckId, slideIds, proposals, now);
  const active = rows.filter((r) => r.state === "working").length;

  return (
    <section className="panel agents-panel" id={PANEL_ID} tabIndex={-1}>
      <h3>
        Agents
        {active > 0 && (
          <span className="count" title="Working now">
            {active}
          </span>
        )}
      </h3>
      {rows.length === 0 && (
        <p className="hint">No agents yet. Connect Claude to add one.</p>
      )}
      <ul>
        {rows.map((row, i) => {
          const slideId = row.slideId;
          return (
            <li
              // Two tokens can share a name.
              key={`${i}-${row.name}`}
              className={`agent-row ${row.state}${slideId ? " jump" : ""}`}
              title={slideId ? "Go to the slide it's on" : undefined}
              onClick={() => slideId && onShow(slideId)}
            >
              <span className="agent-dot" style={{ background: row.color }} />
              {slideId ? (
                // A button so the keyboard reaches it; its click goes on to
                // the row.
                <button
                  className="row-button agent-name"
                  aria-label={`${row.name}: go to the slide it's on`}
                >
                  {row.name}
                </button>
              ) : (
                <span className="agent-name">{row.name}</span>
              )}
              {row.waiting > 0 && (
                <span
                  className="agent-waiting"
                  title="Its suggestions waiting on this deck"
                >
                  {row.waiting}
                </span>
              )}
              {/* In full, since a long one is cut short. */}
              <span className="agent-doing" title={row.text}>
                {row.text}
                {row.deckId && (
                  <>
                    {" "}
                    <a href={`?deck=${encodeURIComponent(row.deckId)}`}>open</a>
                  </>
                )}
              </span>
              {row.ask && <span className="agent-ask">“{row.ask}”</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
