# Benchmarks

Three commands, all run from the repo root:

| Command                                         | What it does                                                   |
| ----------------------------------------------- | -------------------------------------------------------------- |
| `npm run bench -- [label]`                      | Times every scenario on the working copy                       |
| `npm run bench:diff -- <base-ref> [<head-ref>]` | Times two versions of the code and says what got faster/slower |
| `npm run bench:compare -- <ref> [decks]`        | Checks the working copy behaves exactly like `<ref>`           |

`bench` and `bench:diff` take `--filter <text>` (only scenarios whose name
has it, case ignored) and `--quick` (less time per scenario: about a minute
for `bench`, five for `bench:diff`). `bench:diff` also takes `--rounds <n>`.

## What's timed

Every deck is built the same way each run (`fixtures.ts`), with the code
being timed. The scenarios (`scenarios.ts`):

- **core**: the model functions on a 60-slide deck of 900 boxes with linked
  numbers, 20 versions and 30 pending suggestions, plus everything the editor
  works out on each change, and the heap the loaded deck takes.
- **agent**: MCP tool calls end to end, through the real server
  (`createApp`) on a random port with a temporary data folder: `read_deck`,
  `list_proposals` over 300 suggestions, `propose_change_set` with 20 edits,
  `preview_proposal`, `lint_deck`, `render_slide`, and `render_slide` again
  while 4 agents sit in `wait_for_request` on a deck nobody has open.
- **proposals / accept**: `listProposals` and `proposalChain` over 1,000
  suggestions with revision chains; `acceptProposal` on a 40-slide deck with
  20, 60 and 150 saved versions, the file size, the bytes one accept adds to
  the file and sends to each client, encode time, and peak heap over 20
  accepts.
- **growth**: the 40-slide deck's file size and encode time after 0, 20 and
  60 accepts, with and without code transitions, and how long the file
  takes to load.
- **editor**: what an open editor does on every change (`App.tsx`):
  `readDeck`, `listProposals`, `listVersions`, `lintDeck` (which runs
  `lintAnimations` on every slide) and a thumbnail of every slide.
- **animations**: `lintAnimations`, `timeline`, `clickNumbers`,
  `slideMotion` and `slideAtStart` on a slide with 200 by-paragraph steps
  playing 1k, 4k and 16k parts.
- **transitions / xml**: every transition's plan and 30 frames, Morph
  frames, and the transition and animation XML of 40 slides, out and back.
- **pptx**: `exportPptx` and `importPptx` of the big deck and an animated
  one.
- **fuzz**: convergence fuzzing, 6 seeds of 2,000 ops (1 with `--quick`).

## Reading `npm run bench`

Each row is one scenario: the **median** and **p90** time per call (or the
value, for sizes and memory, with its unit) and how many calls were timed.
Fast calls are timed in batches of at least 5 ms; each scenario warms up
first, then runs until its time budget is spent and it has 5 samples (or 2,
for calls that take seconds). Every sample goes to
`bench/results/<label>.json`. Heap numbers need node's `--expose-gc`, which
the npm script passes.

## Comparing a change

```
npm run bench:diff -- main            # main against your working copy
npm run bench:diff -- main HEAD       # two commits
npm run bench:diff -- main --quick --filter accept
```

The code at each ref is copied into `bench/.old/` (shared, server, the
client's plain TypeScript, and the fuzzer). Each run is its own node
process, so nothing is shared between them, and runs alternate base, head,
base, head (3 rounds, or 2 with `--quick`) so the machine speeding up or
slowing down lands on both. Samples from all rounds are pooled.

The table gives each side's median and p90, the change in the median, and a
verdict:

- **faster** / **slower** (or **smaller** / **bigger** for sizes): the
  middle 80% of the two sides' samples (p10 to p90) don't overlap, and the
  medians differ by 1% or more.
- **within noise**: they overlap, or the medians are within 1%. Two runs of
  the same code land here, even on a busy machine, so read nothing into the
  change column for these rows. A real change that small needs more
  `--rounds` or a quieter machine to show.
- **n/a**: a side couldn't run it, usually because the ref doesn't have that
  code yet. The reason is listed under the table.

The table and the samples go to `bench/results/diff-<base>-<head>.txt` and
`.json`.

Then check the speed-up changed nothing with `npm run bench:compare -- main`.
It runs both versions side by side on 300 random decks with animations,
transitions, suggestions (some in change sets that add a slide and fill it)
and versions (some malformed): reads must return the same thing and edits,
including accepting, rejecting and revising suggestions and saving and
restoring versions, must leave byte-for-byte the same Yjs state. Ids and
clocks are pinned so both sides make the same ones. Modules the ref doesn't
have are skipped and listed.
