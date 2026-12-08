import type { Presence } from "./useDeck";

export type SideTab = "format" | "claude" | "checks" | "tables" | "versions";

// Picking a different box brings up its format pane, like PowerPoint's Shape
// Format tab. Clicking the box that's already selected, to drag it, leaves the
// tab alone, so dragging a box never pulls someone away from the suggestions.
export function tabAfterSelect(
  tab: SideTab,
  before: string | null,
  after: string | null,
): SideTab {
  return after !== null && after !== before ? "format" : tab;
}

// What the Claude tab's pulsing dot says while another tab is open: an agent
// at work, or suggestions that came in since the Claude tab was last open.
// Null when there's nothing new, or the Claude tab is the one open.
export function claudeTabLive(
  tab: SideTab,
  pendingIds: string[],
  seen: ReadonlySet<string>,
  working: string[],
): string | null {
  if (tab === "claude") return null;
  if (working.length) return `${working.join(", ")} working`;
  if (pendingIds.some((id) => !seen.has(id))) return "New suggestions";
  return null;
}

// Agents doing something now. One only listening for asks, or waiting for a
// decision, is waiting, not working, and would keep the dot pulsing for as
// long as its loop runs.
export function workingAgents(peers: Presence[]): string[] {
  const names = peers
    .filter(
      (p) => p.agent && p.activity !== "listening" && p.activity !== "waiting",
    )
    .map((p) => p.user?.name ?? "An agent");
  return [...new Set(names)];
}
