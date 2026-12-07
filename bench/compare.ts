// Checks that a speed-up didn't change behavior: runs src/shared from a git
// ref and from the working copy side by side on random decks, and fails on
// any difference. Usage: `npm run bench:compare -- <ref>` (default HEAD).
//
// Reads (readDeck, getElement, findSlide, findElement, lintDeck,
// renderSlideSvg, formatNumber) must return the same thing. Edits must leave
// two copies of the same document in byte-for-byte the same Yjs state.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as Y from "yjs";
import * as nowDeck from "../src/shared/deck";
import * as nowLinks from "../src/shared/links";
import * as nowLint from "../src/shared/lint";
import * as nowRender from "../src/shared/render";
import { rng, type Rng } from "../tests/random";

type DeckModule = typeof nowDeck & typeof nowLinks;
type LintModule = typeof nowLint;
type RenderModule = typeof nowRender;

const ref = process.argv[2] ?? "HEAD";
const DOCS = Number(process.argv[3] ?? 300);

// Inside the repo (and outside node_modules), so the old code loads the same
// copy of Yjs.
const dir = join(process.cwd(), "bench", ".old");
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
writeFileSync(
  join(dir, "old.tar"),
  execFileSync("git", ["archive", "--format=tar", ref, "src/shared"]),
);
execFileSync("tar", ["-xf", "old.tar"], { cwd: dir });
const load = (name: string) =>
  import(pathToFileURL(join(dir, "src", "shared", `${name}.ts`)).href);
// linkNumber and refreshNumber moved to links.ts, so this needs a ref that
// has it.
const oldDeck = {
  ...(await load("deck")),
  ...(await load("links")),
} as DeckModule;
const newDeck: DeckModule = { ...nowDeck, ...nowLinks };
const oldLint = (await load("lint")) as LintModule;
const oldRender = (await load("render")) as RenderModule;

let checks = 0;
const failures: string[] = [];
function same(what: string, a: unknown, b: unknown) {
  checks++;
  const x = JSON.stringify(a);
  const y = JSON.stringify(b);
  if (x !== y && failures.length < 20)
    failures.push(
      `${what}\n  old: ${x?.slice(0, 300)}\n  new: ${y?.slice(0, 300)}`,
    );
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

function sameEdit(
  what: string,
  doc: Y.Doc,
  edit: (impl: DeckModule, doc: Y.Doc) => unknown,
) {
  const [a, b] = twins(doc);
  same(`${what} (return)`, edit(oldDeck, a), edit(newDeck, b));
  checks++;
  const x = Buffer.from(Y.encodeStateAsUpdate(a));
  const y = Buffer.from(Y.encodeStateAsUpdate(b));
  if (!x.equals(y) && failures.length < 20)
    failures.push(`${what}: Yjs state differs`);
}

const r = rng(2026);
for (let i = 0; i < DOCS; i++) {
  const { doc, boxIds, slideIds, tables } = randomDoc(r);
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
if (failures.length) {
  console.log(failures.join("\n"));
  process.exit(1);
}
