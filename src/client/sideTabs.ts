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
