import type { Deck } from "../shared/deck";
import type { Proposal } from "../shared/proposals";
import { touchedSlides } from "../shared/preview";

// Whose suggestions to show: everyone's, my own agents', or one agent's.
export type Whose = "all" | "mine" | { agent: string };

export interface SuggestionFilter {
  whose: Whose;
  // Only suggestions that touch the slide that's open.
  thisSlide: boolean;
}

export const SHOW_ALL: SuggestionFilter = { whose: "all", thisSlide: false };

const FILTER_KEY = "redline-suggestion-filter";

function isWhose(p: Proposal, whose: Whose, mine: string[]): boolean {
  if (whose === "all") return true;
  if (whose === "mine") return mine.includes(p.agent.name);
  return p.agent.name === whose.agent;
}

function onSlide(deck: Deck, p: Proposal, slideId: string | null): boolean {
  return !slideId || touchedSlides(deck, p.op).some((t) => t.id === slideId);
}

export function filterSuggestions(
  deck: Deck,
  suggestions: Proposal[],
  filter: SuggestionFilter,
  mine: string[],
  slideId: string | null,
): Proposal[] {
  return suggestions.filter(
    (p) =>
      isWhose(p, filter.whose, mine) &&
      (!filter.thisSlide || onSlide(deck, p, slideId)),
  );
}

// How many each choice of whose would show, given the slide choice, with
// the agents by name.
export function whoseCounts(
  deck: Deck,
  suggestions: Proposal[],
  filter: SuggestionFilter,
  mine: string[],
  slideId: string | null,
) {
  const counted = filterSuggestions(
    deck,
    suggestions,
    { ...filter, whose: "all" },
    mine,
    slideId,
  );
  const agents = new Map<string, number>();
  for (const p of counted)
    agents.set(p.agent.name, (agents.get(p.agent.name) ?? 0) + 1);
  return {
    all: counted.length,
    mine: counted.filter((p) => mine.includes(p.agent.name)).length,
    agents: [...agents].sort(([a], [b]) => a.localeCompare(b)),
  };
}

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

export function readFilter(storage: Storage): SuggestionFilter {
  try {
    const saved = JSON.parse(storage.getItem(FILTER_KEY) ?? "null");
    const whose = saved?.whose;
    const valid =
      whose === "all" || whose === "mine" || typeof whose?.agent === "string";
    return valid ? { whose, thisSlide: saved.thisSlide === true } : SHOW_ALL;
  } catch {
    return SHOW_ALL;
  }
}

export function saveFilter(storage: Storage, filter: SuggestionFilter) {
  storage.setItem(FILTER_KEY, JSON.stringify(filter));
}
