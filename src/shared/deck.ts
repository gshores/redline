import * as Y from "yjs";
import {
  type Change,
  editorChange,
  recordChange,
  recordCopy,
  recordMade,
} from "./blame";
import {
  type AnimationStep,
  animationsWithDefaults,
  sameAnimations,
} from "./animations";
import {
  sameTransition,
  type Transition,
  transitionWithDefaults,
} from "./transitions";

export const SLIDE_WIDTH = 960;
export const SLIDE_HEIGHT = 540;

export const SHAPES = [
  "rect",
  "ellipse",
  "triangle",
  "diamond",
  "hexagon",
  "blockArrow",
  "chevron",
  "star",
] as const;
export const LINES = ["line", "arrow"] as const;
export type ShapeType = (typeof SHAPES)[number];
type LineType = (typeof LINES)[number];
export type ElementType = "text" | "image" | ShapeType | LineType;
export type ListStyle = "none" | "bullet" | "number";
export type Align = "left" | "center" | "right";
export type VAlign = "top" | "middle" | "bottom";

export type NumberFormat =
  "plain" | "number" | "currency" | "millions" | "percent";

// A number on a slide that came from a source-table cell. Which number in the
// box's text it is gets worked out from the text (see links.ts), so nothing
// here goes out of date when the text changes. Links made before that also
// hold a `shown` text, which nothing reads.
export interface NumberLink {
  tableId: string;
  row: number;
  col: number;
  format: NumberFormat;
}

export interface SlideElement {
  id: string;
  type: ElementType;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  fill: string;
  color: string;
  fontSize: number;
  font: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  align: Align;
  valign: VAlign;
  // Bullets or numbers before each paragraph. A paragraph's leading tabs
  // give its level.
  list: ListStyle;
  // 1 is single spacing.
  lineSpacing: number;
  // "none" or a hex color. For lines and arrows it's the line's color.
  stroke: string;
  strokeWidth: number;
  // Corner radius of a rectangle, in px.
  radius: number;
  // Degrees clockwise, around the box's center.
  rotation: number;
  // Mirror the shape. A line runs from the top left to the bottom right of
  // its box, so flipping one sets which way it slopes and points.
  flipH: boolean;
  flipV: boolean;
  // How solid the fill or picture is, from 0 (clear) to 1.
  opacity: number;
  // For images: where the picture is, as /api/images/<name>.
  src: string;
  links: NumberLink[];
  // The box's name, as PowerPoint's Selection Pane shows it. Morph pairs a
  // box with the box of the same name on the slide before.
  name: string;
}

export type ElementFields = Omit<SlideElement, "id">;

export interface Slide {
  id: string;
  background: string;
  notes: string;
  // What plays as the slide comes on.
  transition: Transition;
  // Its boxes' animations, in the order they play.
  animations: AnimationStep[];
  elements: SlideElement[];
}

export const DEFAULT_BACKGROUND = "#ffffff";

export interface SourceTable {
  id: string;
  name: string;
  rows: number;
  cols: number;
  // cells[row][col]; row 0 holds column headers.
  cells: string[][];
}

export interface Deck {
  slides: Slide[];
  tables: SourceTable[];
}

export const ELEMENT_KEYS: (keyof ElementFields)[] = [
  "type",
  "x",
  "y",
  "w",
  "h",
  "text",
  "fill",
  "color",
  "fontSize",
  "font",
  "bold",
  "italic",
  "underline",
  "strike",
  "align",
  "valign",
  "list",
  "lineSpacing",
  "stroke",
  "strokeWidth",
  "radius",
  "rotation",
  "flipH",
  "flipV",
  "opacity",
  "src",
  "links",
  "name",
];

export function isLine(type: ElementType): type is LineType {
  return (LINES as readonly string[]).includes(type);
}

function isShape(type: ElementType): type is ShapeType {
  return (SHAPES as readonly string[]).includes(type);
}

export function newId(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 10);
}

export function defaultElement(type: ElementType): ElementFields {
  const shape = type !== "text";
  const line = isLine(type);
  return {
    type,
    x: 80,
    y: 80,
    w: line ? 240 : shape ? 200 : 360,
    h: line ? 0 : shape ? 140 : 60,
    text: shape ? "" : "Text",
    fill: isShape(type) ? "#4f7cff" : "none",
    color: shape ? "#ffffff" : "#1f2937",
    fontSize: 24,
    font: "Arial",
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    align: shape ? "center" : "left",
    valign: shape ? "middle" : "top",
    list: "none",
    lineSpacing: 1,
    stroke: line ? "#1f2937" : "none",
    strokeWidth: line ? 3 : 2,
    radius: 0,
    rotation: 0,
    flipH: false,
    flipV: false,
    opacity: 1,
    src: "",
    links: [],
    name: "",
  };
}

const DEFAULTS = new Map<string, ElementFields>();

const TYPES: readonly string[] = ["text", "image", ...SHAPES, ...LINES];
const CHOICES: Partial<Record<keyof ElementFields, readonly string[]>> = {
  type: TYPES,
  align: ["left", "center", "right"],
  valign: ["top", "middle", "bottom"],
  list: ["none", "bullet", "number"],
};
export const NUMBER_FORMATS = [
  "plain",
  "number",
  "currency",
  "millions",
  "percent",
] as const satisfies readonly NumberFormat[];

function defaultsFor(type: ElementType) {
  if (!DEFAULTS.has(type)) DEFAULTS.set(type, defaultElement(type));
  return DEFAULTS.get(type)!;
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isLink(link: unknown): link is NumberLink {
  const l = link as Partial<NumberLink> | null;
  return (
    typeof l === "object" &&
    l !== null &&
    typeof l.tableId === "string" &&
    isFiniteNumber(l.row) &&
    isFiniteNumber(l.col) &&
    (NUMBER_FORMATS as readonly string[]).includes(l.format as string)
  );
}

// Whether a value is one the field can hold. Anyone in the editor can write
// anything into the shared document, not only what the editor would write,
// and these values end up in the SVG every viewer sees.
function fits(key: keyof ElementFields, value: unknown, fallback: unknown) {
  const choices = CHOICES[key];
  if (choices) return choices.includes(value as string);
  if (key === "links") return Array.isArray(value) && value.every(isLink);
  // Text of size 0, or lines 0 apart, would stack up and never overflow.
  if (key === "fontSize" || key === "lineSpacing")
    return isFiniteNumber(value) && value > 0;
  if (typeof fallback === "number") return isFiniteNumber(value);
  return typeof value === typeof fallback;
}

// Boxes made before a field existed don't have it, in the document or in
// saved versions, and a field holding something it can't (see fits) is
// treated as missing. Either way it reads as the default.
export function withDefaults(el: Partial<SlideElement>): SlideElement {
  const type = fits("type", el.type, "") ? el.type! : "rect";
  const defaults = defaultsFor(type);
  const json: Record<string, unknown> = {
    id: typeof el.id === "string" ? el.id : "",
  };
  for (const key of ELEMENT_KEYS)
    json[key] = fits(key, el[key], defaults[key]) ? el[key] : defaults[key];
  json.type = type;
  if (Array.isArray(el.links)) json.links = el.links.filter(isLink);
  return json as unknown as SlideElement;
}

// Whether a saved slide already reads as itself, so it needs no copy.
export function hasAllFields(slide: Partial<Slide>): boolean {
  return (
    typeof slide.id === "string" &&
    typeof slide.background === "string" &&
    typeof slide.notes === "string" &&
    slide.transition !== undefined &&
    sameTransition(
      transitionWithDefaults(slide.transition),
      slide.transition,
    ) &&
    Array.isArray(slide.animations) &&
    sameAnimations(
      animationsWithDefaults(slide.animations),
      slide.animations,
    ) &&
    Array.isArray(slide.elements) &&
    slide.elements.every(
      (el) =>
        typeof el === "object" &&
        el !== null &&
        typeof el.id === "string" &&
        fits("type", el.type, "") &&
        ELEMENT_KEYS.every((key) =>
          fits(key, el[key], defaultsFor(el.type)[key]),
        ),
    )
  );
}

export function slideWithDefaults(slide: Partial<Slide>): Slide {
  return {
    id: typeof slide.id === "string" ? slide.id : "",
    background:
      typeof slide.background === "string"
        ? slide.background
        : DEFAULT_BACKGROUND,
    notes: typeof slide.notes === "string" ? slide.notes : "",
    transition: transitionWithDefaults(slide.transition),
    animations: animationsWithDefaults(slide.animations),
    elements: (Array.isArray(slide.elements) ? slide.elements : [])
      .filter((el) => typeof el === "object" && el !== null)
      .map(withDefaults),
  };
}

export function slidesArray(doc: Y.Doc): Y.Array<Y.Map<unknown>> {
  return doc.getArray<Y.Map<unknown>>("slides");
}

export function tablesMap(doc: Y.Doc): Y.Map<Y.Map<unknown>> {
  return doc.getMap<Y.Map<unknown>>("tables");
}

export const MAX_TITLE = 100;

// A deck made before decks had names, or by opening a new ?deck=, goes by
// its id.
export function deckTitle(doc: Y.Doc, deckId: string): string {
  const title = doc.getMap("meta").get("title");
  return typeof title === "string" && title.trim()
    ? title.slice(0, MAX_TITLE)
    : deckId;
}

export function setDeckTitle(doc: Y.Doc, title: string): void {
  doc.transact(() =>
    doc.getMap("meta").set("title", title.trim().slice(0, MAX_TITLE)),
  );
}

// Any client can write anything into the document. A slide whose boxes
// aren't a list reads as having none, so one bad value can't stop edits and
// accepts everywhere else in the deck, as it can't stop readDeck.
function elementsOf(slide: Y.Map<unknown>): Y.Array<Y.Map<unknown>> | null {
  const elements = slide.get("elements");
  return elements instanceof Y.Array ? elements : null;
}

// Reading every box afresh was most of what reading a deck cost, and most
// boxes don't change between reads, so each box and slide keeps what it last
// read as, along with the Yjs items its map held. A map holds one item per
// key, never drops a key, and every set or delete puts in a new item or
// deletes the old one. So the same items, just as deleted as before, mean the
// same values, whichever transaction, undo or remote update changed the
// document, and even partway through a transaction. A value that is itself a
// Yjs type reads as the field's default whatever it holds, so its insides
// don't matter.
type Cached<T> = { items: (Y.Item | null)[]; json: T };

const boxCache = new WeakMap<Y.Map<unknown>, Cached<SlideElement>>();
const slideCache = new WeakMap<Y.Map<unknown>, Cached<Slide>>();

// Going through the items in order is a few times faster than looking up
// each key.
function liveItems(map: Y.Map<unknown>) {
  return Array.from(map._map.values(), (item) => (item.deleted ? null : item));
}

function unchanged<T>(
  map: Y.Map<unknown>,
  cached: Cached<T> | undefined,
): cached is Cached<T> {
  if (!cached || map._map.size !== cached.items.length) return false;
  let i = 0;
  for (const item of map._map.values())
    if ((item.deleted ? null : item) !== cached.items[i++]) return false;
  return true;
}

// Fields in a fixed order, so every client reads the same JSON no matter the
// order the fields arrived in.
export function elementToJSON(el: Y.Map<unknown>): SlideElement {
  const cached = boxCache.get(el);
  if (unchanged(el, cached)) return cached.json;
  const raw: Record<string, unknown> = { id: el.get("id") };
  for (const key of ELEMENT_KEYS) raw[key] = el.get(key);
  // Callers share what's cached, so none of them may change it. Freezing it
  // would enforce that, but made rendering and lint half again slower.
  const json = withDefaults(raw as Partial<SlideElement>);
  boxCache.set(el, { items: liveItems(el), json });
  return json;
}

export function slideToJSON(slide: Y.Map<unknown>): Slide {
  const list = slide.get("elements");
  const elements =
    list instanceof Y.Array ? shownIn(list).map(elementToJSON) : [];
  const cached = slideCache.get(slide);
  if (
    unchanged(slide, cached) &&
    cached.json.elements.length === elements.length &&
    cached.json.elements.every((el, i) => el === elements[i])
  )
    return cached.json;
  const json = {
    ...slideWithDefaults({
      id: slide.get("id") as string,
      background: slide.get("background") as string,
      notes: slide.get("notes") as string,
      transition: slide.get("transition") as Transition,
      animations: slide.get("animations") as AnimationStep[],
    }),
    elements,
  };
  slideCache.set(slide, { items: liveItems(slide), json });
  return json;
}

// More than anyone would put on a slide, and few enough that a table can't
// hang the editor.
export const MAX_TABLE_ROWS = 1000;
export const MAX_TABLE_COLS = 100;

function count(value: unknown, max: number) {
  return isFiniteNumber(value)
    ? Math.min(Math.max(0, Math.floor(value)), max)
    : 0;
}

function tableToJSON(table: Y.Map<unknown>): SourceTable {
  const rows = count(table.get("rows"), MAX_TABLE_ROWS);
  const cols = count(table.get("cols"), MAX_TABLE_COLS);
  const cellMap = table.get("cells");
  const cell = (r: number, c: number) => {
    const value =
      cellMap instanceof Y.Map ? cellMap.get(`${r}:${c}`) : undefined;
    return typeof value === "string" ? value : "";
  };
  const cells: string[][] = [];
  for (let r = 0; r < rows; r++) {
    const row: string[] = [];
    for (let c = 0; c < cols; c++) row.push(cell(r, c));
    cells.push(row);
  }
  const id = table.get("id");
  const name = table.get("name");
  return {
    id: typeof id === "string" ? id : "",
    name: typeof name === "string" ? name : "",
    rows,
    cols,
    cells,
  };
}

// Skips anything in the document that isn't shaped like a slide, a box or a
// table, so a bad write can't stop the deck from showing. A slide or box
// that hasn't changed reads as the same frozen object as last time.
export function readDeck(doc: Y.Doc): Deck {
  return { slides: shownSlides(doc).map(slideToJSON), tables: readTables(doc) };
}

export function readTables(doc: Y.Doc): SourceTable[] {
  return [...tablesMap(doc).values()]
    .filter((table) => table instanceof Y.Map)
    .map(tableToJSON)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

// Two people moving or restoring the same slide at once each put in a copy
// with its id, and two people moving the same box each put in a copy of the
// box. Every client has the copies in the same order, so all of them show
// the first copy and leave the rest out, and edits by id go to that one.
function firstOfEachId(items: Y.Map<unknown>[]): Y.Map<unknown>[] {
  const seen = new Set<unknown>();
  return items.filter((item) => {
    const id = item.get("id");
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

// A Yjs map can't be moved, only removed and copied, and an edit someone
// makes to it meanwhile goes into the removed one and is lost. So a slide or
// box is moved by its "order" key instead, and lists read sorted by it. Lists
// nobody has reordered have no keys and read in the list's own order. An
// entry without a key, such as one added to a keyed list at the same time as
// someone else's reorder gave it keys, goes right after the entry before it.
function inOrder(items: Y.Map<unknown>[]): Y.Map<unknown>[] {
  let last = -Infinity;
  const keyed = items.map((item) => {
    const order = item.get("order");
    if (isFiniteNumber(order)) last = order;
    return { item, order: last };
  });
  // The sort is stable, so ties, as from two people moving boxes into the
  // same gap at once, keep the list's order, which every client shares.
  keyed.sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
  return keyed.map(({ item }) => item);
}

export function shownIn(list: Y.Array<Y.Map<unknown>>): Y.Map<unknown>[] {
  return inOrder(
    firstOfEachId(list.toArray().filter((item) => item instanceof Y.Map)),
  );
}

export function shownSlides(doc: Y.Doc): Y.Map<unknown>[] {
  return shownIn(slidesArray(doc));
}

const hasOrder = (item: Y.Map<unknown>) => isFiniteNumber(item.get("order"));

// Gives `item`, which is in `list`, the order key that puts it at `index`
// among the others.
function placeAt(
  list: Y.Array<Y.Map<unknown>>,
  item: Y.Map<unknown>,
  index: number,
) {
  const others = shownIn(list).filter((other) => other !== item);
  const at = Math.max(0, Math.min(index, others.length));
  const before = others[at - 1]?.get("order") as number | undefined;
  const after = others[at]?.get("order") as number | undefined;
  let order =
    before === undefined
      ? after === undefined
        ? 0
        : after - 1
      : after === undefined
        ? before + 1
        : (before + after) / 2;
  // Keys run out when a list has none yet, two entries share one, or a gap
  // has been halved until no number fits in it.
  const fits =
    others.every(hasOrder) &&
    (before === undefined || order > before) &&
    (after === undefined || order < after);
  if (!fits) {
    others.forEach((other, i) => other.set("order", i));
    order = at - 0.5;
  }
  item.set("order", order);
}

// Adds a new slide or box at `index` among the shown ones.
function insertAt(
  list: Y.Array<Y.Map<unknown>>,
  item: Y.Map<unknown>,
  index: number,
) {
  if (!shownIn(list).some(hasOrder)) {
    list.insert(rawIndex(list, Math.max(0, index)), [item]);
    return;
  }
  list.push([item]);
  placeAt(list, item, index);
}

function dropRepeats(array: Y.Array<Y.Map<unknown>>) {
  const items = array.toArray();
  const shown = new Set(
    firstOfEachId(items.filter((item) => item instanceof Y.Map)),
  );
  for (let i = items.length - 1; i >= 0; i--)
    if (items[i] instanceof Y.Map && !shown.has(items[i])) array.delete(i, 1);
}

// Deletes the copies nobody sees (see firstOfEachId). Otherwise deleting a
// slide or box would bring an old copy of it into view.
export function dropCopies(doc: Y.Doc): void {
  doc.transact(() => {
    dropRepeats(slidesArray(doc));
    for (const slide of shownSlides(doc)) {
      const elements = slide.get("elements");
      if (elements instanceof Y.Array)
        dropRepeats(elements as Y.Array<Y.Map<unknown>>);
    }
  });
}

// Positions people and agents see skip entries that aren't slides or boxes,
// which any client can write. These turn one into the list's own and back.
function rawIndex<T>(list: Y.Array<T>, shown: number): number {
  let seen = 0;
  for (let i = 0; i < list.length; i++) {
    if (!(list.get(i) instanceof Y.Map)) continue;
    if (seen === shown) return i;
    seen++;
  }
  return list.length;
}

export function findSlide(doc: Y.Doc, slideId: string) {
  const slides = slidesArray(doc).toArray();
  const index = slides.findIndex(
    (slide) => slide instanceof Y.Map && slide.get("id") === slideId,
  );
  return index >= 0 ? { slide: slides[index], index } : null;
}

export function findElement(doc: Y.Doc, elementId: string) {
  for (const slide of shownSlides(doc)) {
    const elements = elementsOf(slide);
    if (!elements) continue;
    // One toArray is about twice as fast as calling get(i) for each box.
    const boxes = elements.toArray();
    const index = boxes.findIndex(
      (el) => el instanceof Y.Map && el.get("id") === elementId,
    );
    if (index >= 0) return { slide, elements, element: boxes[index], index };
  }
  return null;
}

export function getElement(doc: Y.Doc, elementId: string) {
  const found = findElement(doc, elementId);
  return found ? elementToJSON(found.element) : null;
}

// A short fingerprint of a box. Agents get it when they read the deck and
// send it back with their edit, so we can tell if a person changed the box in
// between.
export function elementVersion(el: SlideElement): string {
  return fingerprint(ELEMENT_KEYS.map((key) => el[key]));
}

export function fingerprint(value: unknown): string {
  return hashText(JSON.stringify(value) ?? "");
}

export function hashText(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function addSlide(
  doc: Y.Doc,
  options: {
    id?: string;
    index?: number;
    background?: string;
    notes?: string;
    transition?: Transition;
    animations?: AnimationStep[];
    elements?: SlideElement[];
    // Credits the boxes to the person adding them, e.g. "Added".
    note?: string;
  } = {},
): string {
  const id = options.id ?? newId();
  doc.transact(() => {
    const slides = slidesArray(doc);
    const slide = new Y.Map<unknown>();
    slide.set("id", id);
    if (options.background) slide.set("background", options.background);
    if (options.notes) slide.set("notes", options.notes);
    if (options.transition && options.transition.type !== "none")
      slide.set("transition", options.transition);
    if (options.animations?.length) slide.set("animations", options.animations);
    const elements = new Y.Array<Y.Map<unknown>>();
    elements.push((options.elements ?? []).map(elementToYMap));
    slide.set("elements", elements);
    insertAt(slides, slide, options.index ?? slides.length);
    const made = options.note ? editorChange(doc, options.note) : null;
    if (made)
      for (const el of options.elements ?? []) recordMade(doc, el.id, made);
  });
  return id;
}

// Adds several slides as one change, so one undo takes them all away.
export function addSlides(
  doc: Y.Doc,
  slides: (Omit<Slide, "id" | "notes" | "transition" | "animations"> & {
    notes?: string;
    transition?: Transition;
    animations?: AnimationStep[];
  })[],
  index = slidesArray(doc).length,
  note = "Added",
): string[] {
  const ids: string[] = [];
  doc.transact(() => {
    slides.forEach((slide, i) =>
      ids.push(
        addSlide(doc, {
          index: index + i,
          background: slide.background,
          notes: slide.notes,
          transition: slide.transition,
          animations: slide.animations,
          elements: slide.elements,
          note,
        }),
      ),
    );
  });
  return ids;
}

export function setBackground(
  doc: Y.Doc,
  slideId: string,
  color: string,
): void {
  doc.transact(() => findSlide(doc, slideId)?.slide.set("background", color));
}

export function setTransition(
  doc: Y.Doc,
  slideId: string,
  transition: Transition,
): void {
  doc.transact(() =>
    findSlide(doc, slideId)?.slide.set(
      "transition",
      transitionWithDefaults(transition),
    ),
  );
}

// The same transition on every slide, as PowerPoint's Apply To All does.
export function setTransitionEverywhere(
  doc: Y.Doc,
  transition: Transition,
): void {
  doc.transact(() => {
    for (const slide of shownSlides(doc))
      slide.set("transition", transitionWithDefaults(transition));
  });
}

function transitionOf(slide: Y.Map<unknown>): Transition {
  return transitionWithDefaults(slide.get("transition"));
}

// The slide's whole animation sequence, replaced at once.
export function setAnimations(
  doc: Y.Doc,
  slideId: string,
  animations: AnimationStep[],
): void {
  doc.transact(() =>
    findSlide(doc, slideId)?.slide.set(
      "animations",
      animationsWithDefaults(animations),
    ),
  );
}

function animationsOf(slide: Y.Map<unknown>): AnimationStep[] {
  return animationsWithDefaults(slide.get("animations"));
}

export function setNotes(doc: Y.Doc, slideId: string, notes: string): void {
  doc.transact(() => findSlide(doc, slideId)?.slide.set("notes", notes));
}

export function deleteSlide(doc: Y.Doc, slideId: string): void {
  doc.transact(() => {
    dropCopies(doc);
    const found = findSlide(doc, slideId);
    if (found) slidesArray(doc).delete(found.index, 1);
  });
}

// Puts a copy of the slide, with new ids, right after it.
export function duplicateSlide(doc: Y.Doc, slideId: string): string | null {
  let id: string | null = null;
  doc.transact(() => {
    dropCopies(doc);
    const found = findSlide(doc, slideId);
    if (!found) return;
    const originals = slideToJSON(found.slide).elements;
    const copies = originals.map((el) => copyElement(el, newId()));
    id = addSlide(doc, {
      index: shownSlides(doc).indexOf(found.slide) + 1,
      background: found.slide.get("background") as string | undefined,
      notes: found.slide.get("notes") as string | undefined,
      transition: transitionOf(found.slide),
      // The copies animate as the boxes they're copied from.
      animations: animationsOf(found.slide).map((step) => ({
        ...step,
        elementId:
          copies[originals.findIndex((el) => el.id === step.elementId)]?.id ??
          step.elementId,
      })),
      elements: copies,
    });
    const made = editorChange(doc, "Duplicated");
    if (made)
      originals.forEach((el, i) =>
        recordCopy(doc, el.id, copies[i].id, ELEMENT_KEYS, [], made),
      );
  });
  return id;
}

export function moveSlide(
  doc: Y.Doc,
  slideId: string,
  toIndex: number,
): boolean {
  let moved = false;
  doc.transact(() => {
    const found = findSlide(doc, slideId);
    if (!found) return;
    const shown = shownSlides(doc);
    const index = Math.max(0, Math.min(toIndex, shown.length - 1));
    if (index === shown.indexOf(found.slide)) return;
    placeAt(slidesArray(doc), found.slide, index);
    moved = true;
  });
  return moved;
}

// Links are an array, so two equal ones aren't the same object.
export function sameValue(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

function copyElement(el: SlideElement, id: string): SlideElement {
  return { ...el, id, links: el.links.map((link) => ({ ...link })) };
}

function elementToYMap(el: SlideElement): Y.Map<unknown> {
  const map = new Y.Map<unknown>();
  map.set("id", el.id);
  for (const key of ELEMENT_KEYS) map.set(key, el[key]);
  return map;
}

export function addElement(
  doc: Y.Doc,
  slideId: string,
  fields: Partial<ElementFields> & { type: ElementType; id?: string },
  made = editorChange(doc, "Added"),
): string | null {
  const id = fields.id ?? newId();
  let added = false;
  doc.transact(() => {
    const found = findSlide(doc, slideId);
    if (!found) return;
    let elements = elementsOf(found.slide);
    // A slide whose list of boxes some client broke shows none, so starting
    // a new list loses nothing, and the box people accepted does appear.
    if (!elements) {
      elements = new Y.Array<Y.Map<unknown>>();
      found.slide.set("elements", elements);
    }
    const el = { ...defaultElement(fields.type), ...fields, id };
    insertAt(elements, elementToYMap(el), elements.length);
    if (made) recordMade(doc, id, made);
    added = true;
  });
  return added ? id : null;
}

export function updateElement(
  doc: Y.Doc,
  elementId: string,
  changes: Partial<ElementFields>,
  change: Change | null = editorChange(doc),
): boolean {
  let updated = false;
  doc.transact(() => {
    const found = findElement(doc, elementId);
    if (!found) return;
    const changed: string[] = [];
    for (const key of ELEMENT_KEYS) {
      if (changes[key] === undefined) continue;
      if (!sameValue(found.element.get(key), changes[key])) changed.push(key);
      found.element.set(key, changes[key]);
    }
    if (change && changed.length > 0)
      recordChange(doc, elementId, changed, change);
    updated = true;
  });
  return updated;
}

// Puts a copy of the box, with a new id, a little below and to the right of
// it on the same slide.
export function duplicateElement(doc: Y.Doc, elementId: string): string | null {
  let id: string | null = null;
  doc.transact(() => {
    const found = findElement(doc, elementId);
    if (!found) return;
    const el = elementToJSON(found.element);
    id = newId();
    insertAt(
      found.elements,
      elementToYMap({ ...copyElement(el, id), x: el.x + 20, y: el.y + 20 }),
      found.elements.length,
    );
    const made = editorChange(doc, "Duplicated");
    if (made) recordCopy(doc, el.id, id, ELEMENT_KEYS, ["x", "y"], made);
  });
  return id;
}

// Moves a box in front of or behind others on its slide; the last box is on
// top.
export function moveElement(
  doc: Y.Doc,
  elementId: string,
  toIndex: number,
): boolean {
  let moved = false;
  doc.transact(() => {
    const found = findElement(doc, elementId);
    if (!found) return;
    const shown = shownIn(found.elements);
    const index = Math.max(0, Math.min(toIndex, shown.length - 1));
    if (index === shown.indexOf(found.element)) return;
    placeAt(found.elements, found.element, index);
    moved = true;
  });
  return moved;
}

export function deleteElement(doc: Y.Doc, elementId: string): void {
  doc.transact(() => {
    dropCopies(doc);
    const found = findElement(doc, elementId);
    if (found) found.elements.delete(found.index, 1);
  });
}

export function addTable(
  doc: Y.Doc,
  name: string,
  cells: string[][],
  id = newId(),
): string {
  doc.transact(() => {
    const table = new Y.Map<unknown>();
    table.set("id", id);
    table.set("name", name);
    table.set("rows", cells.length);
    table.set("cols", Math.max(0, ...cells.map((row) => row.length)));
    const cellMap = new Y.Map<string>();
    cells.forEach((row, r) =>
      row.forEach((value, c) => cellMap.set(`${r}:${c}`, value)),
    );
    table.set("cells", cellMap);
    tablesMap(doc).set(id, table);
  });
  return id;
}

export function setCell(
  doc: Y.Doc,
  tableId: string,
  row: number,
  col: number,
  value: string,
): void {
  doc.transact(() => {
    const table = tablesMap(doc).get(tableId);
    if (!(table instanceof Y.Map)) return;
    const cells = table.get("cells");
    if (!(cells instanceof Y.Map)) return;
    cells.set(`${row}:${col}`, value);
    if (row >= (table.get("rows") as number)) table.set("rows", row + 1);
    if (col >= (table.get("cols") as number)) table.set("cols", col + 1);
  });
}

export function getCell(
  deck: Pick<Deck, "tables">,
  tableId: string,
  row: number,
  col: number,
): string | null {
  const table = deck.tables.find((t) => t.id === tableId);
  // A link anyone wrote into the shared document can say any number.
  const inside = (n: number, size: number) =>
    Number.isInteger(n) && n >= 0 && n < size;
  if (!table || !inside(row, table.rows) || !inside(col, table.cols))
    return null;
  return table.cells[row][col];
}

// Where `value` appears in `text` as a whole number, or -1. Plain `indexOf`
// would find "2%" inside "62%".
export function findNumber(text: string, value: string): number {
  if (!value) return -1;
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.search(new RegExp(`(?<![\\d.,])${escaped}(?![\\d]|[.,]\\d)`));
}

export function unlinkNumber(
  doc: Y.Doc,
  elementId: string,
  index: number,
): void {
  doc.transact(() => {
    const el = getElement(doc, elementId);
    if (!el) return;
    updateElement(doc, elementId, {
      links: el.links.filter((_, i) => i !== index),
    });
  });
}

// "B3"-style name for a cell, the way spreadsheets show it.
export function cellName(row: number, col: number): string {
  let letters = "";
  for (let n = col + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  }
  return `${letters}${row + 1}`;
}

// toLocaleString builds a new formatter on every call, which made the linter
// slow on big decks. These give the same output and are built once.
const upTo = (digits: number) =>
  new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: digits,
  });
const UP_TO_DIGITS = { 1: upTo(1), 2: upTo(2) };

export function formatNumber(value: string, format: NumberFormat): string {
  const n = Number(value.replace(/[$,%\s]/g, ""));
  if (format === "plain" || value.trim() === "" || !Number.isFinite(n))
    return value.trim();
  const grouped = (x: number, digits: 1 | 2) => UP_TO_DIGITS[digits].format(x);
  switch (format) {
    case "number":
      return grouped(n, 2);
    case "currency":
      return `$${grouped(n, 2)}`;
    case "millions":
      return `$${grouped(n / 1_000_000, 1)}M`;
    case "percent":
      return `${grouped(n, 1)}%`;
  }
}
