import {
  type Deck,
  type NumberLink,
  sameValue,
  type Slide,
  type SlideElement,
  type SourceTable,
} from "./deck";
import { opsOf, type Proposal } from "./proposals";
import type { Version } from "./versions";

export interface PropertyChange {
  key: string;
  before: unknown;
  after: unknown;
}

export type ElementDiff =
  | { kind: "added"; id: string; after: SlideElement }
  | { kind: "removed"; id: string; before: SlideElement }
  | {
      kind: "changed";
      id: string;
      before: SlideElement;
      after: SlideElement;
      changes: PropertyChange[];
    };

export interface SlideDiff {
  id: string;
  kind: "added" | "removed" | "changed" | "unchanged";
  // Moved relative to the slides around it, not just pushed along by a slide
  // added or removed before it.
  moved: boolean;
  before: Slide | null;
  after: Slide | null;
  // 0-based positions in each deck, or null where the slide isn't there.
  beforeIndex: number | null;
  afterIndex: number | null;
  // Every slide field but its boxes: background, notes, transition and
  // animations.
  changes: PropertyChange[];
  elements: ElementDiff[];
}

export interface CellChange {
  row: number;
  col: number;
  before: string;
  after: string;
}

export interface TableDiff {
  id: string;
  name: string;
  kind: "added" | "removed" | "changed";
  renamedFrom?: string;
  cells: CellChange[];
}

export interface DeckDiff {
  slides: SlideDiff[];
  tables: TableDiff[];
}

// The ids that kept their order from one list to the other: the longest
// common subsequence. Everything else that's in both lists was moved.
export function inOrder(before: string[], after: string[]): Set<string> {
  const inBoth = new Set(after);
  const a = before.filter((id) => inBoth.has(id));
  const kept = new Set(a);
  const b = after.filter((id) => kept.has(id));
  // longest[i][j]: the longest common run of a[i..] and b[j..].
  const longest = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      longest[i][j] =
        a[i] === b[j]
          ? longest[i + 1][j + 1] + 1
          : Math.max(longest[i + 1][j], longest[i][j + 1]);
  const result = new Set<string>();
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) {
      result.add(a[i]);
      i++;
      j++;
    } else if (longest[i + 1][j] >= longest[i][j + 1]) i++;
    else j++;
  }
  return result;
}

function changedFields<T extends object>(
  before: T,
  after: T,
  skip: string[],
): PropertyChange[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys]
    .filter((key) => !skip.includes(key))
    .map((key) => ({
      key,
      before: (before as Record<string, unknown>)[key],
      after: (after as Record<string, unknown>)[key],
    }))
    .filter((change) => !sameValue(change.before, change.after));
}

function diffElements(
  before: SlideElement[],
  after: SlideElement[],
): ElementDiff[] {
  const old = new Map(before.map((el) => [el.id, el]));
  const now = new Map(after.map((el) => [el.id, el]));
  const unmoved = inOrder(
    before.map((el) => el.id),
    after.map((el) => el.id),
  );
  const diffs: ElementDiff[] = [];
  for (const [i, el] of after.entries()) {
    const was = old.get(el.id);
    if (!was) {
      diffs.push({ kind: "added", id: el.id, after: el });
      continue;
    }
    const changes = changedFields(was, el, ["id"]);
    if (!unmoved.has(el.id))
      changes.push({
        key: "layer",
        before: before.indexOf(was) + 1,
        after: i + 1,
      });
    if (changes.length)
      diffs.push({
        kind: "changed",
        id: el.id,
        before: was,
        after: el,
        changes,
      });
  }
  for (const el of before)
    if (!now.has(el.id)) diffs.push({ kind: "removed", id: el.id, before: el });
  return diffs;
}

function diffTables(before: SourceTable[], after: SourceTable[]): TableDiff[] {
  const old = new Map(before.map((t) => [t.id, t]));
  const diffs: TableDiff[] = [];
  for (const table of after) {
    const was = old.get(table.id);
    if (!was) {
      diffs.push({ id: table.id, name: table.name, kind: "added", cells: [] });
      continue;
    }
    const cells: CellChange[] = [];
    const rows = Math.max(was.rows, table.rows);
    const cols = Math.max(was.cols, table.cols);
    for (let row = 0; row < rows; row++)
      for (let col = 0; col < cols; col++) {
        const then = was.cells[row]?.[col] ?? "";
        const now = table.cells[row]?.[col] ?? "";
        if (then !== now) cells.push({ row, col, before: then, after: now });
      }
    if (cells.length || was.name !== table.name)
      diffs.push({
        id: table.id,
        name: table.name,
        kind: "changed",
        ...(was.name !== table.name ? { renamedFrom: was.name } : {}),
        cells,
      });
  }
  const now = new Set(after.map((t) => t.id));
  for (const table of before)
    if (!now.has(table.id))
      diffs.push({
        id: table.id,
        name: table.name,
        kind: "removed",
        cells: [],
      });
  return diffs;
}

// What changed from one deck to another, slide by slide and box by box.
// Slides come in the newer deck's order, with each removed slide placed after
// the slide it used to follow.
export function diffDecks(before: Deck, after: Deck): DeckDiff {
  const afterIndex = new Map(after.slides.map((s, i) => [s.id, i]));
  const beforeIndex = new Map(before.slides.map((s, i) => [s.id, i]));
  const unmoved = inOrder(
    before.slides.map((s) => s.id),
    after.slides.map((s) => s.id),
  );

  const removedAfter = new Map<string | null, Slide[]>();
  let anchor: string | null = null;
  for (const slide of before.slides) {
    if (afterIndex.has(slide.id)) anchor = slide.id;
    else removedAfter.set(anchor, [...(removedAfter.get(anchor) ?? []), slide]);
  }
  const removed = (id: string | null): SlideDiff[] =>
    (removedAfter.get(id) ?? []).map((slide) => ({
      id: slide.id,
      kind: "removed",
      moved: false,
      before: slide,
      after: null,
      beforeIndex: beforeIndex.get(slide.id)!,
      afterIndex: null,
      changes: [],
      elements: slide.elements.map((el) => ({
        kind: "removed",
        id: el.id,
        before: el,
      })),
    }));

  const slides: SlideDiff[] = removed(null);
  for (const [i, slide] of after.slides.entries()) {
    const was = before.slides[beforeIndex.get(slide.id) ?? -1];
    if (!was) {
      slides.push({
        id: slide.id,
        kind: "added",
        moved: false,
        before: null,
        after: slide,
        beforeIndex: null,
        afterIndex: i,
        changes: [],
        elements: slide.elements.map((el) => ({
          kind: "added",
          id: el.id,
          after: el,
        })),
      });
    } else {
      const changes = changedFields(was, slide, ["id", "elements"]);
      const elements = diffElements(was.elements, slide.elements);
      slides.push({
        id: slide.id,
        kind: changes.length || elements.length ? "changed" : "unchanged",
        moved: !unmoved.has(slide.id),
        before: was,
        after: slide,
        beforeIndex: beforeIndex.get(slide.id)!,
        afterIndex: i,
        changes,
        elements,
      });
    }
    slides.push(...removed(slide.id));
  }
  return { slides, tables: diffTables(before.tables, after.tables) };
}

export function slideChanged(slide: SlideDiff): boolean {
  return slide.kind !== "unchanged" || slide.moved;
}

// The current deck, shaped like a version so it can be either end of a
// comparison.
export function currentVersion(deck: Deck, now = Date.now()): Version {
  return {
    id: "now",
    name: "Current deck",
    savedBy: "",
    createdAt: now,
    auto: false,
    deck,
  };
}

// Older first, whichever way round they were picked.
export function inTimeOrder(a: Version, b: Version): [Version, Version] {
  return a.createdAt <= b.createdAt ? [a, b] : [b, a];
}

// The suggestions decided after one version was saved and up to another.
// Versions and decisions on a deck never share a time (see nextTime).
export function decisionsBetween(
  proposals: Proposal[],
  from: Version,
  to: Version,
): Proposal[] {
  return proposals
    .filter(
      (p) =>
        p.status !== "pending" &&
        p.decidedAt !== undefined &&
        p.decidedAt > from.createdAt &&
        p.decidedAt <= to.createdAt,
    )
    .sort((a, b) => a.decidedAt! - b.decidedAt! || a.id.localeCompare(b.id));
}

// The accepted suggestions that touched each slide or box, by its id.
export function suggestionsByTarget(
  decisions: Proposal[],
): Map<string, Proposal[]> {
  const byId = new Map<string, Proposal[]>();
  for (const p of decisions) {
    if (p.status !== "accepted") continue;
    const targets = new Set(p.createdIds);
    for (const op of opsOf(p.op))
      if (op.kind === "updateElement" || op.kind === "deleteElement")
        targets.add(op.elementId);
      else if (
        op.kind === "setBackground" ||
        op.kind === "setTransition" ||
        op.kind === "setAnimations"
      )
        targets.add(op.slideId);
    for (const target of targets)
      byId.set(target, [...(byId.get(target) ?? []), p]);
  }
  return byId;
}

// A property's value, short enough for one line.
function formatValue(key: string, value: unknown): string {
  if (key === "links") {
    const links = value as NumberLink[];
    return links.length === 1
      ? "1 linked number"
      : `${links.length} linked numbers`;
  }
  if (key === "src")
    return value
      ? `picture ${String(value).split("/").pop()!.slice(0, 8)}`
      : "none";
  if (typeof value === "string") {
    const text = value.replace(/\t/g, "  ").replace(/\n/g, " ⏎ ");
    return JSON.stringify(text.length > 80 ? `${text.slice(0, 79)}…` : text);
  }
  return String(value);
}

export function describeChange(change: PropertyChange): string {
  return `${change.key}: ${formatValue(change.key, change.before)} → ${formatValue(change.key, change.after)}`;
}

const BOX_NAMES: Partial<Record<SlideElement["type"], string>> = {
  text: "Text box",
  image: "Picture",
  rect: "Rectangle",
  blockArrow: "Block arrow",
};

// A box in a few words, to say which one changed.
export function describeElement(el: SlideElement): string {
  const name =
    BOX_NAMES[el.type] ?? el.type[0].toUpperCase() + el.type.slice(1);
  const text = el.text.trim().split("\n")[0];
  return text
    ? `${name} "${text.length > 40 ? `${text.slice(0, 39)}…` : text}"`
    : name;
}

// What the slide is about: the text of its first box with any.
export function slideTitle(slide: Slide | null): string {
  const text = slide?.elements.find((el) => el.text.trim())?.text.trim();
  return text ? text.split("\n")[0].slice(0, 60) : "";
}

// Where a slide is in each deck, as people count slides.
export function slidePosition(slide: SlideDiff): string {
  const then = slide.beforeIndex === null ? null : slide.beforeIndex + 1;
  const now = slide.afterIndex === null ? null : slide.afterIndex + 1;
  if (now === null) return `Was slide ${then}`;
  if (then === null || then === now) return `Slide ${now}`;
  return `Slide ${now} (was ${then})`;
}

// Box outlines for each side of a comparison: what was removed or changed
// on the older side, what was added or changed on the newer one.
export const DIFF_COLORS = {
  added: "#16a34a",
  removed: "#dc2626",
  changed: "#d97706",
};

export function diffHighlights(slide: SlideDiff) {
  const before: Record<string, string> = {};
  const after: Record<string, string> = {};
  for (const el of slide.elements) {
    if (el.kind !== "added") before[el.id] = DIFF_COLORS[el.kind];
    if (el.kind !== "removed") after[el.id] = DIFF_COLORS[el.kind];
  }
  return { before, after };
}

// The same slide in two versions, as a diff. Either side can be missing.
export function diffSlide(
  before: Slide | null,
  after: Slide | null,
): SlideDiff {
  return diffDecks(
    { slides: before ? [before] : [], tables: [] },
    { slides: after ? [after] : [], tables: [] },
  ).slides[0];
}

export interface SlideHistoryEntry {
  version: Version;
  slide: Slide;
  // Its place in that version's deck, from 0.
  index: number;
  // How it came to look this way since the version before it: "first" for
  // the oldest version that has it, "added" if the version before didn't.
  // Only the current deck can be "same", when nothing changed since.
  kind: "first" | "added" | "changed" | "same";
  // The accepted suggestions that changed it since the version before.
  suggestions: Proposal[];
}

// One slide across the saved versions, newest first: the current deck, then
// each version where the slide looks different from the version before it.
export function slideHistory(
  slideId: string,
  deck: Deck,
  versions: Version[],
  proposals: Proposal[],
): SlideHistoryEntry[] {
  // Later than any decision, so one decided this very millisecond counts.
  const now = currentVersion(deck, Number.MAX_SAFE_INTEGER);
  const entries: SlideHistoryEntry[] = [];
  let previous: { version: Version; slide: Slide | null } | null = null;
  for (const version of [...versions].reverse().concat(now)) {
    const index = version.deck.slides.findIndex((s) => s.id === slideId);
    const slide = index < 0 ? null : version.deck.slides[index];
    const kind = !previous
      ? "first"
      : !previous.slide
        ? "added"
        : sameValue(previous.slide, slide)
          ? "same"
          : "changed";
    if (slide && (kind !== "same" || version === now)) {
      const decided = previous
        ? decisionsBetween(proposals, previous.version, version)
        : [];
      const byTarget = suggestionsByTarget(decided);
      const touched = [
        slideId,
        ...slide.elements.map((el) => el.id),
        ...(previous?.slide?.elements.map((el) => el.id) ?? []),
      ];
      entries.push({
        version,
        slide,
        index,
        kind,
        suggestions:
          kind === "same"
            ? []
            : decided.filter((p) =>
                touched.some((id) => byTarget.get(id)?.includes(p)),
              ),
      });
    }
    previous = { version, slide };
  }
  return entries.reverse();
}
