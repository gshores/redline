# Performance

Measurements of Redline's core parts and the speed-ups made from them. None of
the speed-ups change what any function returns or what any edit does to a
deck; the checks for that are at the end.

## How it's measured

`npm run bench` builds a large deck and times each core part on it:

- 60 slides of 15 boxes (900 boxes), about half the text boxes with a linked
  number
- 3 source tables of 20 × 6 cells
- 20 saved versions
- 30 pending suggestions

Each row is the median time per call over many runs, after a warm-up. The
**editor update** row is everything the editor works out each time the
document changes, such as on every keystroke, before React draws: read the
deck, lint it, render every thumbnail and the canvas, check each pending
suggestion, and compare each saved version with the deck now.

Results go to `bench/results/<label>.json`. The numbers below come from
alternating runs of the old and the new code on the same machine (two each)
and take the faster of the two runs. Both runs are in `bench/results/`. The
machine was an AMD Ryzen 9 8945HS running Node 22.14, on 2026-12-05. Single
runs vary by up to about 30%, so small differences mean nothing.

## Results

| Part                                     | Before (ms) | After (ms) | Faster |
| ---------------------------------------- | ----------: | ---------: | -----: |
| **Editor update** (every change)         |    **66.8** |    **9.8** |   6.8× |
| Compare every saved version with now     |        42.2 |        2.6 |    16× |
| `lintDeck`                               |        12.5 |        1.9 |   6.6× |
| `readDeck`                               |        2.84 |       0.74 |   3.9× |
| `refreshNumber` ("Use $X" in Checks)     |        3.47 |      0.017 |   200× |
| `saveVersion`                            |        3.86 |       0.82 |   4.7× |
| Accept a suggestion                      |        4.97 |       1.31 |   3.8× |
| MCP `read_deck` (build the reply)        |        7.66 |       3.06 |   2.5× |
| Render every slide to SVG                |        3.32 |       2.69 |   1.2× |
| `getElement` (last box in the deck)      |        0.18 |       0.13 |   1.4× |
| `updateElement` (last box in the deck)   |        0.21 |       0.17 |   1.2× |
| `restoreVersion`                         |        25.2 |       21.6 |   1.2× |
| Export to .pptx                          |         139 |        139 |      – |
| Convergence fuzzing, 6 seeds × 2,000 ops |       9,686 |      9,370 |      – |

At 67 ms, each keystroke on a deck this size took longer than four frames at
60 fps. At 10 ms it fits in one.

## What changed

1. **`formatNumber` reuses its number formatters** (`src/shared/deck.ts`).
   `toLocaleString` built a new `Intl.NumberFormat` on every call, about 35–55
   µs each, and the linter formats every linked number. Two formatters with
   the same options are now built once, which brings it to about 2 µs. Most
   of the linter's speed-up comes from this.
2. **Version comparisons turn each deck into strings once**
   (`src/shared/versions.ts`). The Versions panel compares every saved version
   with the deck now. Before, it re-stringified the current deck once per
   version and every saved version on every render. The strings now come from
   a `WeakMap` keyed by the deck object: saved versions never change, and a
   deck isn't changed after it's read. The comparison moved from
   `VersionsPanel.tsx` to `versionDifferences` in `src/shared/versions.ts`,
   so it can be tested and timed.
3. **`readDeck` reads a box's fields directly**: `get(key)` for each field,
   instead of copying the box with `toJSON()` and rebuilding it with
   `Object.fromEntries`. The keys come out in the same fixed order.
4. **`linkNumber` and `refreshNumber` read only the cell they need**, instead
   of reading the whole deck to find one cell.
5. **`findElement` and `findSlide` read each Yjs array once** with
   `toArray()`, instead of calling `get(i)` for every item. Both still return
   the first match.
6. **The Suggestions panel looks up boxes in the deck it already read**,
   instead of searching the Yjs document twice per suggestion. It keeps the
   first box with each id, as `getElement` does.
7. **`escapeXml` returns text that has nothing to escape as it is**, instead of
   running four replaces on it.

## How we know nothing else changed

- **`npm run bench:compare -- <git ref>`** takes `src/shared` from a git ref
  and runs it side by side with the working copy on 300 random decks:
  - Reads must return the same thing: `readDeck`, `getElement`, `findElement`,
    `findSlide`, `lintDeck`, `renderSlideSvg` and `formatNumber`.
  - Edits must leave two copies of the same document in byte-for-byte the same
    Yjs state: `updateElement`, `deleteElement`, `deleteSlide`, `addElement`,
    `linkNumber`, `unlinkNumber`, `refreshNumber` and `setCell`.
  - The decks include repeated slide and box ids, links to missing cells and
    deleted tables, and text that needs escaping. `formatNumber` is also
    checked on about 20,000 values in every format.
  - Against the code before these changes (`0a37eea`): **115,698 checks, all
    the same.**
  - To make sure the checker can fail, two small behavior changes were planted
    and then undone: `findElement` returning the last match, and millions
    rounding to two decimals. It caught both.
- **`tests/speedups.test.ts`** keeps `versionDifferences` tied to the plain
  code it replaced (`formatNumber`'s copy was dropped once
  `tests/links.test.ts` covered every format), including repeated ids and repeated
  comparisons that use the cached strings.
- **The editor** showed the same suggestion text and version summaries as
  before, with no console errors.
- **Every test still passes.** `npm test` passed 59 tests, and a convergence fuzzing slice of 32 seeds ×
  10,000 operations with 2 to 16 clients converged on every seed.

One difference, only for input nothing can produce: for a link to a negative
row or column, `refreshNumber` used to throw. It now treats the cell as empty.
Links are only made from cells that exist, in the editor's Linked numbers
menu.

## Later: presence updates skip the deck work

Every pointer move, yours or anyone else's, changes presence, and each
presence change used to re-render the editor from scratch: reading the deck,
linting it and rendering every thumbnail (about 10 ms on the deck above, so
up to 60 times a second while someone moves the mouse). The editor now keeps
that work until the document itself changes (`useDeck` counts document
changes apart from presence changes). Checked in the editor: your own edits,
and edits made in a second tab, still show up live.

## Left as they are

- **Convergence fuzzing (and syncing versions).** Most of its time goes to Yjs
  encoding and decoding saved versions, which are whole copies of the deck, as
  they pass between clients. Making that faster means storing versions
  differently, which would change the saved files.
- **Export to .pptx.** Almost all of it is pptxgenjs building the zip file.
- **`restoreVersion`.** Its time goes to deleting and re-adding every slide and
  box, which is what a restore is. It's rare and takes about 20 ms on this
  deck.

## Later: real font widths

Wrapping now adds up each character's real width instead of counting
characters (see "Text measuring" in the README), so laying out a box costs
more. Measured with `npm run bench`, alternating the code before
(`c88b381`, results `bench/results/metrics-before-*.json`) and after
(`metrics-after-*.json`), two runs each, the faster of the two. Other work
was running on the machine at the time (2026-12-07), so every row is slower
than in the table above; compare the two columns with each other.

| Part                             | Before (ms) | After (ms) | Change |
| -------------------------------- | ----------: | ---------: | -----: |
| **Editor update** (every change) |    **22.6** |   **23.6** |    +4% |
| `lintDeck`                       |        2.96 |       3.51 |   +18% |
| Render every slide to SVG        |        4.00 |       4.58 |   +14% |
| Export to .pptx                  |         361 |        350 |      – |

What keeps it cheap:

- The font, style and size are looked up once per box, not per word.
- Widths are decoded from `src/shared/fontWidths.ts` into a typed array per
  font and style the first time they're used.
- With no kerning, a line's width is the sum of its words' widths, so each
  line keeps a running width instead of being measured again as it grows,
  and pieces are measured in place, without copying strings.
- Break points are found with character codes, not one-letter strings.

A first version, which measured every candidate line from the start, made
lint and rendering about four times slower; profiling found the per-call
font lookup and the repeated measuring.
