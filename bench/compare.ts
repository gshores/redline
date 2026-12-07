// Checks that a speed-up didn't change behavior: runs the code at a git ref
// and the working copy side by side on random decks, and fails on any
// difference. Usage: `npm run bench:compare -- <ref> [decks]` (default HEAD,
// 300 decks).
//
// Reads must return the same thing: readDeck, getElement, findSlide,
// findElement, lintDeck, renderSlideSvg, formatNumber; the animation
// timeline and motion, lintAnimations, transitions and their XML both ways,
// the animation XML both ways; listProposals, proposalChain, staleReason,
// listVersions, nextTime and versionDifferences. Edits must leave two copies
// of the same document in byte-for-byte the same Yjs state: box, slide,
// table and link edits, and accepting, rejecting and revising suggestions,
// saving and restoring versions. Ids and clocks are pinned to the same
// sequence for both, so new ids and times match.
//
// Modules a ref doesn't have yet are skipped and listed.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as Y from "yjs";
import * as nowAnimations from "../src/shared/animations";
import * as nowAnimationLint from "../src/shared/animationLint";
import * as nowAnimationXml from "../src/shared/animationXml";
import * as nowDeck from "../src/shared/deck";
import * as nowLinks from "../src/shared/links";
import * as nowLint from "../src/shared/lint";
import * as nowMotion from "../src/shared/motion";
import * as nowProposals from "../src/shared/proposals";
import * as nowRender from "../src/shared/render";
import * as nowTransitions from "../src/shared/transitions";
import * as nowTransitionXml from "../src/shared/transitionXml";
import * as nowVersions from "../src/shared/versions";
import * as nowXml from "../src/shared/xml";
import { rng, type Rng } from "../tests/random";
import { pinned } from "./fixtures";
import { extractRef } from "./refs";

type DeckModule = typeof nowDeck & typeof nowLinks;
type LintModule = typeof nowLint;
type RenderModule = typeof nowRender;

const ref = process.argv[2] ?? "HEAD";
const DOCS = Number(process.argv[3] ?? 300);

const dir = join(process.cwd(), "bench", ".old", "compare");
extractRef(ref, dir);
const load = (name: string) =>
  import(pathToFileURL(join(dir, "src", "shared", `${name}.ts`)).href);
const skipped: string[] = [];
// null when the ref doesn't have the module (or it doesn't load).
async function optional<T>(name: string): Promise<T | null> {
  try {
    return (await load(name)) as T;
  } catch {
    skipped.push(name);
    return null;
  }
}
// linkNumber and refreshNumber moved to links.ts, so this needs a ref that
// has it.
const oldDeck = {
  ...(await load("deck")),
  ...(await load("links")),
} as DeckModule;
const newDeck: DeckModule = { ...nowDeck, ...nowLinks };
const oldLint = (await load("lint")) as LintModule;
const oldRender = (await load("render")) as RenderModule;
const oldAnimations = await optional<typeof nowAnimations>("animations");
const oldMotion = await optional<typeof nowMotion>("motion");
const oldAnimationLint =
  await optional<typeof nowAnimationLint>("animationLint");
const oldTransitions = await optional<typeof nowTransitions>("transitions");
const oldTransitionXml =
  await optional<typeof nowTransitionXml>("transitionXml");
const oldAnimationXml = await optional<typeof nowAnimationXml>("animationXml");
const oldXml = await optional<typeof nowXml>("xml");
const oldProposals = await optional<typeof nowProposals>("proposals");
const oldVersions = await optional<typeof nowVersions>("versions");

let checks = 0;
const failures: string[] = [];
function same(what: string, a: unknown, b: unknown) {
  checks++;
  const x = JSON.stringify(a, sets);
  const y = JSON.stringify(b, sets);
  if (x !== y && failures.length < 20)
    failures.push(
      `${what}\n  old: ${x?.slice(0, 300)}\n  new: ${y?.slice(0, 300)}`,
    );
}

// Sets compare by what's in them.
function sets(_key: string, value: unknown) {
  return value instanceof Set ? [...value] : value;
}

// A throw is a result too: old and new must throw the same way.
function attempt(fn: () => unknown) {
  try {
    return fn();
  } catch (e) {
    return { threw: e instanceof Error ? e.message : String(e) };
  }
}

const TEXTS = [
  "Revenue $4.6M",
  "62% margin & <growth>",
  'Say "hi"',
  "1,240 customers",
  "",
  "Plain words that go on long enough to wrap onto a second line",
  "$4,600,000 and $4.6M\nnext line",
];

// A random deck, built with the current code. Some ids repeat on purpose,
// which can happen after two people restore a version at once.
function randomDoc(r: Rng) {
  const doc = new Y.Doc();
  const tables = [0, 1].map((t) =>
    nowDeck.addTable(
      doc,
      `T${t}`,
      Array.from({ length: 1 + r.int(5) }, () =>
        Array.from({ length: 1 + r.int(4) }, () =>
          r.pick(["4600000", "62", "1240", "abc", "", "0.5", "-12"]),
        ),
      ),
    ),
  );
  const boxIds: string[] = [];
  const slideIds: string[] = [];
  for (let s = 0, n = 1 + r.int(6); s < n; s++) {
    const id =
      slideIds.length && r.chance(0.1) ? r.pick(slideIds) : nowDeck.newId();
    slideIds.push(id);
    nowDeck.addSlide(doc, { id });
    for (let b = 0, m = r.int(8); b < m; b++) {
      const boxId =
        boxIds.length && r.chance(0.1) ? r.pick(boxIds) : nowDeck.newId();
      boxIds.push(boxId);
      nowDeck.addElement(doc, id, {
        id: boxId,
        type: r.pick(["text", "rect", "ellipse"] as const),
        x: r.int(1000) - 20,
        y: r.int(600) - 20,
        w: 10 + r.int(500),
        h: 10 + r.int(300),
        text: r.pick(TEXTS),
        fill: r.pick(["none", "#ff0000", "#abc"]),
        fontSize: r.pick([12, 24, 40]),
        links: r.chance(0.5)
          ? [
              {
                tableId: r.pick([...tables, "gone"]),
                row: r.int(7),
                col: r.int(5),
                format: r.pick([
                  "plain",
                  "number",
                  "currency",
                  "millions",
                  "percent",
                ] as const),
              },
            ]
          : [],
      });
    }
  }
  if (r.chance(0.2)) nowDeck.tablesMap(doc).delete(tables[1]);
  return { doc, boxIds, slideIds, tables };
}

// Two copies of a document with the same client id, so the same edit makes
// the same Yjs update in both.
function twins(doc: Y.Doc) {
  const update = Y.encodeStateAsUpdate(doc);
  return [0, 1].map(() => {
    const copy = new Y.Doc();
    copy.clientID = 7;
    Y.applyUpdate(copy, update);
    return copy;
  });
}

// The same edit by the old code on one twin and the new on the other, with
// ids and clocks pinned to the same sequence.
function sameEffect(
  what: string,
  doc: Y.Doc,
  edit: (isNew: boolean, doc: Y.Doc) => unknown,
) {
  const [a, b] = twins(doc);
  const seed = r.int(1e9);
  same(
    `${what} (return)`,
    pinned(seed, () => attempt(() => edit(false, a))),
    pinned(seed, () => attempt(() => edit(true, b))),
  );
  checks++;
  const x = Buffer.from(Y.encodeStateAsUpdate(a));
  const y = Buffer.from(Y.encodeStateAsUpdate(b));
  if (!x.equals(y) && failures.length < 20)
    failures.push(`${what}: Yjs state differs`);
}

function sameEdit(
  what: string,
  doc: Y.Doc,
  edit: (impl: DeckModule, doc: Y.Doc) => unknown,
) {
  sameEffect(what, doc, (isNew, d) => edit(isNew ? newDeck : oldDeck, d));
}

// Anything JSON can hold, which is all the shared document keeps.
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value));

const EFFECT_NAMES: string[] = [...nowAnimations.EFFECT_TYPES, "bogus"];
const TRANSITION_NAMES: string[] = [
  ...nowTransitions.TRANSITION_TYPES,
  "bogus",
];
const optionsOf = (
  table: Record<string, { options: readonly (readonly [string, string])[] }>,
  name: string,
) => table[name]?.options.map(([token]) => token) ?? [];

// A step as anyone could write it into the document, good or not.
function randomStep(r: Rng, boxIds: string[]) {
  const effect = r.pick(EFFECT_NAMES);
  const options = optionsOf(nowAnimations.EFFECTS, effect);
  return plain({
    id: r.chance(0.9) ? `s${r.int(6)}` : undefined,
    elementId: r.chance(0.95) ? r.pick([...boxIds, "missing"]) : 5,
    effect,
    option: options.length && r.chance(0.8) ? r.pick(options) : "zz",
    trigger: r.pick([...nowAnimations.TRIGGERS, "never"]),
    delay: r.pick([0, 0, 250, -5, 1e9, "x"]),
    duration: r.pick([undefined, 0, 500, 2000, 70_000]),
    byParagraph: r.chance(0.5),
    color: r.pick([undefined, "#ABCDEF", "red"]),
    path: r.chance(0.3)
      ? Array.from({ length: r.int(5) }, () => [
          r.int(5000) - 2500,
          r.int(400) - 200,
        ])
      : undefined,
  });
}

function randomTransition(r: Rng) {
  const type = r.pick(TRANSITION_NAMES);
  const options = optionsOf(nowTransitions.TRANSITIONS, type);
  return plain({
    type,
    option: options.length && r.chance(0.8) ? r.pick(options) : "zz",
    duration: r.pick([undefined, 0, 700, 1234.6, -1, 1e7]),
    custom: r.chance(0.5)
      ? {
          rotateX: r.int(2000) - 1000,
          rotateY: r.pick([undefined, -90, 45]),
          depth: r.pick([undefined, -300, 5000]),
          fallback: r.pick(["fade", "cube", "code", "zz"]),
        }
      : undefined,
    code: r.chance(0.5)
      ? {
          name: r.pick(["Crumple", "a\u0007b", ""]),
          source: r.pick(["function frame(t) {}", "x\u0001y\nz", '<&>"']),
          fallback: r.pick(["fade", "none", "push"]),
        }
      : undefined,
  });
}

// Transitions and animations on most slides, some written raw so reading
// them has to fill in or drop what's wrong.
function addMotion(r: Rng, doc: Y.Doc, slideIds: string[], boxIds: string[]) {
  for (const id of new Set(slideIds)) {
    const slide = nowDeck.findSlide(doc, id)?.slide;
    if (!slide) continue;
    if (r.chance(0.7)) slide.set("transition", randomTransition(r));
    if (r.chance(0.7))
      slide.set(
        "animations",
        Array.from({ length: r.int(10) }, () => randomStep(r, boxIds)),
      );
  }
}

// One edit an agent could propose, against the deck as it is (or stale).
function randomOp(
  r: Rng,
  deck: nowDeck.Deck,
  slideIds: string[],
  boxIds: string[],
): nowProposals.ProposalOp {
  const box = r.pick([...deck.slides.flatMap((s) => s.elements), null]);
  const slideId = r.pick([...slideIds, "missing"]);
  const baseVersion =
    box && r.chance(0.8) ? nowDeck.elementVersion(box) : "stale";
  switch (r.int(7)) {
    case 0:
      return {
        kind: "updateElement",
        elementId: box?.id ?? "missing",
        baseVersion,
        changes: plain({
          text: r.pick([undefined, "Proposed", "Two\nlines"]),
          x: r.pick([undefined, 40]),
          y: r.pick([undefined, 60]),
          w: r.pick([undefined, 300]),
          fill: r.pick([undefined, "#123456"]),
          flipH: r.pick([undefined, true]),
        }),
      };
    case 1:
      return {
        kind: "deleteElement",
        elementId: box?.id ?? "missing",
        baseVersion,
      };
    case 2:
      return {
        kind: "addElement",
        slideId,
        element: { type: r.pick(["text", "rect"] as const), text: "New" },
      };
    case 3:
      return { kind: "addSlide", index: r.int(5) };
    case 4:
      return { kind: "setBackground", slideId, color: "#eeeeee" };
    case 5:
      return {
        kind: "setTransition",
        slideId,
        transition: nowTransitions.transitionWithDefaults(randomTransition(r)),
      };
    default:
      return {
        kind: "setAnimations",
        slideId,
        animations: nowAnimations.animationsWithDefaults(
          Array.from({ length: r.int(4) }, () => randomStep(r, boxIds)),
        ),
      };
  }
}

// Suggestions, some in change sets that add a slide and fill it by ref,
// some already decided, and saved versions, one of them from before some
// fields existed and one not a version at all.
function addHistory(r: Rng, doc: Y.Doc, slideIds: string[], boxIds: string[]) {
  const deck = nowDeck.readDeck(doc);
  const agents = [
    { name: "Claude", color: "#f97316" },
    { name: "Sam", color: "#a855f7" },
  ];
  for (let p = 0, n = r.int(6); p < n; p++) {
    const ops = Array.from({ length: 1 + r.int(3) }, () =>
      randomOp(r, deck, slideIds, boxIds),
    );
    if (r.chance(0.3))
      ops.push(
        { kind: "addSlide", ref: "new-slide" },
        {
          kind: "addElement",
          slideId: "new-slide",
          ref: "new-box",
          element: { type: "text", text: "On the new slide" },
        },
        {
          kind: "setAnimations",
          slideId: "new-slide",
          animations: [nowAnimations.defaultStep("x", "new-box", "fade")],
        },
      );
    const op: nowProposals.ProposedChange =
      ops.length === 1 ? ops[0] : { kind: "changeSet", ops };
    const proposal = nowProposals.addProposal(doc, r.pick(agents), `P${p}`, op);
    if (r.chance(0.2))
      nowProposals.rejectProposal(doc, proposal.id, "Jordan", "Not this");
  }
  for (let v = 0, n = r.int(3); v < n; v++)
    nowVersions.saveVersion(doc, `v${v}`, "Jordan", { auto: r.chance(0.5) });
  const versions = nowVersions.versionsMap(doc);
  if (r.chance(0.2))
    versions.set("junk", {
      id: "junk",
      name: 3,
    } as unknown as nowVersions.Version);
  if (r.chance(0.2))
    versions.set("older", {
      id: "older",
      name: "Before transitions",
      savedBy: "Jordan",
      createdAt: 5,
      auto: false,
      deck: { slides: [{ id: "x", elements: [] }], tables: [] },
    } as unknown as nowVersions.Version);
}

// The shapes the export makes for each box, as export.ts numbers them.
const shapesOf = (slide: nowDeck.Slide) =>
  new Map(
    slide.elements.map((el, i) => [
      el.id,
      [{ spid: i + 2, text: el.type === "text" }],
    ]),
  );

const r = rng(2026);
for (let i = 0; i < DOCS; i++) {
  const { doc, boxIds, slideIds, tables } = randomDoc(r);
  addMotion(r, doc, slideIds, boxIds);
  addHistory(r, doc, slideIds, boxIds);
  const deck = nowDeck.readDeck(doc);
  same("readDeck", oldDeck.readDeck(doc), deck);
  same("lintDeck", oldLint.lintDeck(deck), nowLint.lintDeck(deck));
  const highlights = Object.fromEntries(
    boxIds.slice(0, 3).map((id) => [id, r.pick(["#f00", '"x"'])]),
  );
  for (const slide of deck.slides)
    same(
      "renderSlideSvg",
      oldRender.renderSlideSvg(slide, { highlights }),
      nowRender.renderSlideSvg(slide, { highlights }),
    );
  for (const id of [...boxIds, "missing"]) {
    same(
      "getElement",
      oldDeck.getElement(doc, id),
      nowDeck.getElement(doc, id),
    );
    same(
      "findElement index",
      oldDeck.findElement(doc, id)?.index,
      nowDeck.findElement(doc, id)?.index,
    );
  }
  for (const id of [...slideIds, "missing"])
    same(
      "findSlide index",
      oldDeck.findSlide(doc, id)?.index,
      nowDeck.findSlide(doc, id)?.index,
    );

  const box = r.pick([...boxIds, "missing"]);
  const slide = r.pick([...slideIds, "missing"]);
  sameEdit("updateElement", doc, (impl, d) =>
    impl.updateElement(d, box, { text: "new", x: 5, fill: "#000000" }),
  );
  sameEdit("deleteElement", doc, (impl, d) => impl.deleteElement(d, box));
  sameEdit("deleteSlide", doc, (impl, d) => impl.deleteSlide(d, slide));
  sameEdit("addElement", doc, (impl, d) =>
    impl.addElement(d, slide, { id: "fixed", type: "rect" }),
  );
  sameEdit("refreshNumber", doc, (impl, d) => impl.refreshNumber(d, box, 0));
  sameEdit("unlinkNumber", doc, (impl, d) => impl.unlinkNumber(d, box, 0));
  // Random arguments are drawn once, so both copies get the same edit.
  const link = {
    tableId: r.pick([...tables, "gone"]),
    row: r.int(7),
    col: r.int(5),
    format: r.pick(["plain", "currency", "millions", "percent"] as const),
  };
  sameEdit("linkNumber", doc, (impl, d) => impl.linkNumber(d, box, link));
  const [row, col] = [r.int(8), r.int(6)];
  sameEdit("setCell", doc, (impl, d) =>
    impl.setCell(d, tables[0], row, col, "99"),
  );

  if (oldAnimations && oldMotion)
    for (const s of deck.slides) {
      same("timeline", oldAnimations.timeline(s), nowAnimations.timeline(s));
      same(
        "clickNumbers",
        oldAnimations.clickNumbers(s),
        nowAnimations.clickNumbers(s),
      );
      same(
        "slideAtStart",
        oldMotion.slideAtStart(s),
        nowMotion.slideAtStart(s),
      );
      const clicks = nowAnimations.timeline(s).length;
      for (const [click, t] of [
        [0, -1],
        [r.int(clicks + 1), r.int(3000)],
        [r.int(clicks + 1), 0],
      ])
        same(
          "slideMotion",
          attempt(() => oldMotion.slideMotion(s, click, t)),
          attempt(() => nowMotion.slideMotion(s, click, t)),
        );
      const fraction = r.pick([0, 0.5, 1, r.next()]);
      same(
        "momentAt",
        oldMotion.momentAt(s, fraction),
        nowMotion.momentAt(s, fraction),
      );
    }
  if (oldAnimationLint)
    deck.slides.forEach((s, n) =>
      same(
        "lintAnimations",
        oldAnimationLint.lintAnimations(s, n + 1),
        nowAnimationLint.lintAnimations(s, n + 1),
      ),
    );
  if (oldTransitions) {
    const raw = randomTransition(r);
    same(
      "transitionWithDefaults",
      oldTransitions.transitionWithDefaults(raw),
      nowTransitions.transitionWithDefaults(raw),
    );
    deck.slides.forEach((s, n) => {
      same(
        "describeTransition",
        oldTransitions.describeTransition(s.transition),
        nowTransitions.describeTransition(s.transition),
      );
      if (n > 0)
        same(
          "morphPairs",
          oldTransitions.morphPairs(deck.slides[n - 1], s),
          nowTransitions.morphPairs(deck.slides[n - 1], s),
        );
    });
  }
  if (oldTransitionXml && oldAnimationXml && oldXml)
    for (const s of deck.slides) {
      const shapes = shapesOf(s);
      const xml = nowTransitionXml.transitionXml(s.transition);
      same("transitionXml", oldTransitionXml.transitionXml(s.transition), xml);
      const timing = nowAnimationXml.timingXml(s, shapes);
      same("timingXml", oldAnimationXml.timingXml(s, shapes), timing);
      const page = `<p:sld><p:cSld/>${xml}${timing}</p:sld>`;
      const [a, b] = [oldXml.parseXml(page), nowXml.parseXml(page)];
      same("parseXml", a, b);
      same(
        "slideTransition",
        oldTransitionXml.slideTransition(a.children[0]),
        nowTransitionXml.slideTransition(b.children[0]),
      );
      const boxes = new Map(
        [...shapes].map(([id, [shape]]) => [String(shape.spid), id]),
      );
      same(
        "slideAnimations",
        oldAnimationXml.slideAnimations(a.children[0], boxes),
        nowAnimationXml.slideAnimations(b.children[0], boxes),
      );
    }
  if (oldProposals) {
    const all = nowProposals.listProposals(doc);
    same("listProposals", oldProposals.listProposals(doc), all);
    same(
      "latestVersions",
      oldProposals.latestVersions(all),
      nowProposals.latestVersions(all),
    );
    for (const p of all) {
      same(
        "proposalChain",
        oldProposals.proposalChain(all, p.id),
        nowProposals.proposalChain(all, p.id),
      );
      same(
        "staleReason",
        oldProposals.staleReason(doc, p.op),
        nowProposals.staleReason(doc, p.op),
      );
      same("partsOf", oldProposals.partsOf(p.op), nowProposals.partsOf(p.op));
    }
    const proposals = { old: oldProposals, now: nowProposals };
    for (const p of all) {
      const keys = nowProposals.partsOf(p.op).map((part) => part.key);
      const options = r.pick([
        {},
        { overrideStale: true },
        { take: keys.filter(() => r.chance(0.5)) },
        { take: ["bogus"] },
      ]);
      sameEffect("acceptProposal", doc, (isNew, d) =>
        proposals[isNew ? "now" : "old"].acceptProposal(
          d,
          p.id,
          "Jordan",
          options,
        ),
      );
    }
    const target = r.pick([...all.map((p) => p.id), "missing"]);
    const agent = r.pick(all)?.agent ?? { name: "Claude", color: "#f97316" };
    const op = randomOp(r, deck, slideIds, boxIds);
    sameEffect("rejectProposal", doc, (isNew, d) =>
      proposals[isNew ? "now" : "old"].rejectProposal(
        d,
        target,
        "Jordan",
        " Too long ",
      ),
    );
    sameEffect("reviseProposal", doc, (isNew, d) =>
      proposals[isNew ? "now" : "old"].reviseProposal(
        d,
        agent,
        target,
        "Revised",
        op,
      ),
    );
  }
  if (oldVersions) {
    const versions = { old: oldVersions, now: nowVersions };
    sameEffect("listVersions", doc, (isNew, d) =>
      versions[isNew ? "now" : "old"].listVersions(d),
    );
    sameEffect("nextTime", doc, (isNew, d) =>
      versions[isNew ? "now" : "old"].nextTime(d),
    );
    for (const v of nowVersions.listVersions(doc))
      same(
        "versionDifferences",
        oldVersions.versionDifferences(v.deck, deck),
        nowVersions.versionDifferences(v.deck, deck),
      );
    sameEffect("saveVersion", doc, (isNew, d) =>
      versions[isNew ? "now" : "old"].saveVersion(d, "Saved", "Jordan", {
        auto: true,
      }),
    );
    const restore = r.pick([
      ...nowVersions.listVersions(doc).map((v) => v.id),
      "junk",
      "missing",
    ]);
    sameEffect("restoreVersion", doc, (isNew, d) =>
      versions[isNew ? "now" : "old"].restoreVersion(d, restore, "Jordan"),
    );
  }
}

// Numbers across the whole range the formats see.
const values = ["", "  ", "abc", "Infinity", "1e21", "-0", "$1,234.5", "12%"];
for (let i = 0; i < 20_000; i++)
  values.push(String((r.next() - 0.5) * 10 ** r.int(16)));
for (const value of values)
  for (const format of [
    "plain",
    "number",
    "currency",
    "millions",
    "percent",
  ] as const)
    same(
      `formatNumber(${value}, ${format})`,
      oldDeck.formatNumber(value, format),
      nowDeck.formatNumber(value, format),
    );

rmSync(dir, { recursive: true, force: true });
console.log(
  `${checks} checks against ${ref} on ${DOCS} random decks: ${failures.length ? `${failures.length}+ DIFFERENCES` : "all the same"}`,
);
if (skipped.length)
  console.log(`Skipped, as ${ref} doesn't have them: ${skipped.join(", ")}`);
if (failures.length) {
  console.log(failures.join("\n"));
  process.exit(1);
}
