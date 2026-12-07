import type * as Y from "yjs";

// Who last changed each property of each box, and a short list of earlier
// changes to it. It's kept beside the deck, keyed by box id, so moving a box
// or a slide (which puts in a copy with the same ids) and restoring a version
// keep it, and agents reading the deck never see it.
//
// The map is flat, with plain values, so two people changing a box at once
// never race to make a nested map for it:
//   "<box id>"          the change that made the box
//   "<box id>:<key>"    the last change to that property since
//   "history:<box id>"  the latest changes, oldest first

export interface Person {
  name: string;
  color: string;
}

export interface Change {
  // The person who made the change, or who accepted the suggestion.
  by: string;
  color: string;
  at: number;
  // Set when the change was an agent's suggestion that `by` accepted.
  proposalId?: string;
  agent?: Person;
  // For changes that weren't plain edits, e.g. "Imported from q3.pptx".
  note?: string;
}

export interface HistoryEntry extends Change {
  // The properties it changed; empty when it made the box.
  keys: string[];
}

export const HISTORY_KEPT = 10;
// Edits by one person within this long count as one change, so a drag or a
// burst of typing writes once instead of on every pointer move or key.
export const BURST_MS = 30_000;
const UNKNOWN_COLOR = "#6b7280";

export function blameMap(doc: Y.Doc): Y.Map<Change | HistoryEntry[]> {
  return doc.getMap<Change | HistoryEntry[]>("blame");
}

// The person using this copy of the document. Edits from the editor UI are
// credited to them; with no one set (the server, scripts), they aren't
// recorded.
const editors = new WeakMap<Y.Doc, Person>();

export function setEditor(doc: Y.Doc, person: Person): void {
  editors.set(doc, person);
}

export function editorChange(doc: Y.Doc, note?: string): Change | null {
  const person = editors.get(doc);
  if (!person) return null;
  return {
    by: person.name,
    color: person.color,
    at: Date.now(),
    ...(note ? { note } : {}),
  };
}

// For changes made on someone's behalf by name, like an accept.
export function changeBy(
  doc: Y.Doc,
  name: string,
  extra: Partial<Change> = {},
): Change {
  const person = editors.get(doc);
  return {
    by: name,
    color: person?.name === name ? person.color : UNKNOWN_COLOR,
    at: Date.now(),
    ...extra,
  };
}

function sameBurst(earlier: Change | undefined, later: Change): boolean {
  return (
    !!earlier &&
    earlier.by === later.by &&
    !earlier.proposalId &&
    !later.proposalId &&
    !earlier.note &&
    !later.note &&
    later.at - earlier.at < BURST_MS
  );
}

function addToHistory(doc: Y.Doc, elementId: string, entry: HistoryEntry) {
  const blame = blameMap(doc);
  const history = historyOf(blame, elementId);
  const last = history.at(-1);
  const next =
    last && sameBurst(last, entry)
      ? [
          ...history.slice(0, -1),
          { ...entry, keys: [...new Set([...last.keys, ...entry.keys])] },
        ]
      : [...history, entry].slice(-HISTORY_KEPT);
  blame.set(`history:${elementId}`, next);
}

export function recordMade(doc: Y.Doc, elementId: string, change: Change) {
  blameMap(doc).set(elementId, change);
  addToHistory(doc, elementId, { ...change, keys: [] });
}

export function recordChange(
  doc: Y.Doc,
  elementId: string,
  keys: string[],
  change: Change,
) {
  const blame = blameMap(doc);
  const fresh = keys.filter(
    (key) => !sameBurst(changeAt(blame, `${elementId}:${key}`), change),
  );
  if (fresh.length === 0) return;
  for (const key of fresh) blame.set(`${elementId}:${key}`, change);
  addToHistory(doc, elementId, { ...change, keys: fresh });
}

// A copy of a box keeps what's known about its properties, and its history
// notes the copy. `moved` are the properties the copy changed.
export function recordCopy(
  doc: Y.Doc,
  fromId: string,
  toId: string,
  keys: readonly string[],
  moved: string[],
  change: Change,
) {
  const blame = blameMap(doc);
  for (const [from, to] of [
    [fromId, toId],
    [`history:${fromId}`, `history:${toId}`],
    ...keys.map((key) => [`${fromId}:${key}`, `${toId}:${key}`]),
  ]) {
    const value = blame.get(from);
    if (value !== undefined) blame.set(to, value);
  }
  if (!blame.has(toId)) blame.set(toId, change);
  for (const key of moved) blame.set(`${toId}:${key}`, change);
  addToHistory(doc, toId, { ...change, keys: moved });
}

export interface BoxBlame {
  made?: Change;
  // The last change to each property, or the one that made the box.
  last: Record<string, Change | undefined>;
  // Newest first.
  history: HistoryEntry[];
}

export function blameOf(
  doc: Y.Doc,
  elementId: string,
  keys: readonly string[],
): BoxBlame {
  const blame = blameMap(doc);
  const made = changeAt(blame, elementId);
  const last: Record<string, Change | undefined> = {};
  for (const key of keys)
    last[key] = changeAt(blame, `${elementId}:${key}`) ?? made;
  const history = historyOf(blame, elementId);
  return { made, last, history: [...history].reverse() };
}

// Blame is written by any client, so what's read back may not be a change,
// and showing one that isn't would break the box's history for everyone.
function isChange(value: unknown): value is Change {
  const c = value as Partial<Change> | null;
  return (
    typeof c === "object" &&
    c !== null &&
    typeof c.by === "string" &&
    typeof c.color === "string" &&
    typeof c.at === "number" &&
    (c.agent === undefined ||
      (typeof c.agent?.name === "string" &&
        typeof c.agent?.color === "string")) &&
    (c.note === undefined || typeof c.note === "string")
  );
}

function changeAt(blame: ReturnType<typeof blameMap>, key: string) {
  const value = blame.get(key);
  return isChange(value) ? value : undefined;
}

function historyOf(
  blame: ReturnType<typeof blameMap>,
  elementId: string,
): HistoryEntry[] {
  const history = blame.get(`history:${elementId}`);
  return Array.isArray(history)
    ? history.filter(
        (e) =>
          isChange(e) &&
          Array.isArray(e.keys) &&
          e.keys.every((k) => typeof k === "string"),
      )
    : [];
}
