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

## Connect Claude Code

On start, the server prints a `claude mcp add` command with a token. You can
also click **Connect Claude** in the editor to make a token under your own
name:

```sh
claude mcp add --transport http redline http://localhost:4321/mcp --header "Authorization: Bearer <token>"
```

Claude gets tools to read the deck and source tables, render a slide, lint,
and propose edits. None of them change the deck: proposals wait in the
editor's Suggestions panel until a person accepts or rejects them. If someone
changed a box after Claude read it, Claude's edit to that box is held as stale.

## Source tables and the linter

Edit cells in the **Source tables** panel. Select a box and use **Linked
numbers** in the inspector to tie a number to a cell. When a cell changes,
every slide using it is flagged in **Checks**, with a button to put the new
value in.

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
- Agents (and export) can only reach decks that already exist. A new deck is
  made by opening a new `?deck=` in the editor.

## Tests

- `npm test` runs every suite, with a smaller convergence fuzzing sample.
- `npm run test:fuzz` runs the spec's full target: 1,000 seeds of 10,000
  operations with 2 to 16 clients, spread over worker threads (about 45
  minutes on 16 cores). To run a slice, set `FUZZ_FIRST` and `FUZZ_SEEDS`,
  e.g. `FUZZ_FIRST=101 FUZZ_SEEDS=100` for seeds 101 to 200.
- `npm run lint` checks formatting, lint rules and types.
