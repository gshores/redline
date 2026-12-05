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

- **Undo** and **Redo** in the toolbar, or Ctrl+Z and Ctrl+Shift+Z (or
  Ctrl+Y), take back and redo your own changes: edits, accepts and rejects.
  Other people's edits are never undone, and saved versions stay saved.
- Arrow keys move the selected box by 1 px, or 10 px with Shift. Ctrl+D
  duplicates it, Delete removes it, and Escape deselects it.
- **Move up**, **Move down**, **Duplicate** and **Delete** under **Slide** in
  the toolbar arrange slides.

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

**Export .pptx** downloads the deck as a PowerPoint file.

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
