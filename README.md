# Redline

A live slide editor where Claude agents can only suggest edits, and people
accept or reject them. Numbers on slides stay linked to source-table cells,
and a linter flags any that drift. See `mvp_spec.md` for the spec and
`CHECKLIST.md` for what's built and how each part was checked.

## Run it

```sh
npm install
npm run dev
```

Open http://localhost:4321. Open it in a second tab to edit the same deck live.
Each deck is picked by `?deck=<id>` (default `demo`, which starts with a sample
deck). Decks and tokens are saved in `data/`.

## Editing

The editor is laid out like PowerPoint: a ribbon along the top, slides down
the left, the slide in the middle, and the format panel on the right.

- The ribbon has **Slides** (new, duplicate, delete), **Insert** (text box,
  rectangle, ellipse, picture), **Font** (font, size, bold, italic, color),
  **Paragraph** (left, center, right; top, middle, bottom), **Arrange**
  (front, back, forward, backward, center on the slide) and **PowerPoint**
  (import and export).
- Select a box to set its position and size, fill, border, rounded corners
  and linked numbers in the format panel. With nothing selected, it sets the
  slide's background.
- **Undo** and **Redo**, or Ctrl+Z and Ctrl+Shift+Z (or Ctrl+Y), take back and
  redo your own changes: edits, accepts and rejects. Other people's edits are
  never undone, and saved versions stay saved.
- Arrow keys move the selected box by 1 px, or 10 px with Shift. Ctrl+B and
  Ctrl+I set bold and italic, Ctrl+D duplicates the box, Delete removes it,
  and Escape deselects it.
- Drag slides in the slide list to reorder them, or use the **⋯** menu on the
  current slide.

## Pictures

Click **Picture**, paste an image, or drop one on the slide. PNG, JPEG, GIF
and WebP up to 20 MB are stored in `data/images/` and named by their
contents. Agents can move, resize and border pictures but can't change which
picture a box shows.

## Import .pptx

Click **Import** or drop a .pptx file on the slide. Its slides are added after
the current one in a single step, so one Undo takes them all back. Redline
reads text boxes, placeholders with the look they inherit from the layout and
master, shapes, groups, pictures, theme colors, bullets and backgrounds, and
scales the slides to fit. It leaves out lines, tables and charts and says how
many it skipped.

## Connect Claude Code

On start, the server prints a `claude mcp add` command with a token. You can
also click **Connect Claude** in the editor to make a token under your own
name:

```sh
claude mcp add --transport http redline http://localhost:4321/mcp --header "Authorization: Bearer <token>"
```

Claude gets tools to read the deck (all of it or one slide) and source
tables, render a slide, lint, and propose edits. None of them change the deck: proposals wait in the
editor's Suggestions panel until a person accepts or rejects them. If someone
changed a box after Claude read it, Claude's edit to that box is held as stale.

## Source tables and the linter

Edit cells in the **Source tables** panel. Select a box and use **Linked
numbers** in the inspector to tie a number to a cell. When a cell changes,
every slide using it is flagged in **Checks**, with a button to put the new
value in.

## Versions

The **Versions** panel saves a named copy of the deck: its slides and source
tables. Open a version to see its slides (the ones that differ from now are
outlined) and restore it. Redline also saves a version before each accepted
suggestion and before each restore, so both can be undone. It keeps the 20
latest automatic versions and every named one. Agents can't save or restore
versions.

## Export

**Export** downloads the deck as a PowerPoint file, with fonts, bold and
italic, alignment, borders, rounded corners, pictures and backgrounds.

## Known limits

- **No sign-in for people yet.** OAuth is planned for later, so anyone who can
  reach the server can open the editor and make an agent token. Run it on a
  network you trust.
- **Stale checks see what the accepting person sees.** If someone else's edit
  to a box is still on its way over the network at the moment a suggestion is
  accepted, Yjs keeps one of the two, just as when two people type into the
  same box at once.
- **A restore replaces the whole deck.** An edit someone makes while a restore
  is still on its way to them is lost, and a pending suggestion for a box the
  restore changed is held as stale.
- **Moving a slide puts in a copy of it.** Yjs lists can't move items, so
  an edit someone makes to that slide while the move is on its way to them is
  lost, and if two people move the same slide at the same moment it shows up
  twice (delete one).
- **Imports are close, not exact.** Each box keeps one font, size and color
  (the one most of its text uses), so mixed styles within a box are lost.
  Lines, tables and charts are skipped, and other fonts are drawn with
  their nearest web font, so lines may wrap a little differently. The
  linter may flag imported text that overflows its box.
- Agents (and export) can only reach decks that already exist. A new deck is
  made by opening a new `?deck=` in the editor.

## Tests

- `npm test` runs every suite, with a smaller convergence fuzzing sample.
- `npm run test:fuzz` runs the spec's full target: 1,000 seeds of 10,000
  operations with 2 to 16 clients, spread over worker threads (about 45
  minutes on 16 cores). To run a slice, set `FUZZ_FIRST` and `FUZZ_SEEDS`,
  e.g. `FUZZ_FIRST=101 FUZZ_SEEDS=100` for seeds 101 to 200.
- `npm run lint` checks formatting, lint rules and types.
- `npm run bench` times the core parts on a large deck, and
  `npm run bench:compare -- <git ref>` checks that the code at that ref and
  the working copy behave the same. See `PERFORMANCE.md`.
