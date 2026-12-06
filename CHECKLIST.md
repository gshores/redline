# Redline MVP checklist

Every feature from `mvp_spec.md`. **Built** is ticked when the code exists.
**Verified** is ticked only after it has been checked separately (a passing
test, or a manual run that's noted in the Notes column).

## MCP server (spec §5, §6)

| Feature                                                   | Built | Verified | Notes                                                                                                                                                                                                                                                                             |
| --------------------------------------------------------- | ----- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MCP server over HTTP at `/mcp`                            | [x]   | [x]      | `tests/mcp.test.ts` (SDK client over HTTP, MCP-only server, no sync or editor). Also `claude mcp list` showed ✔ Connected against an MCP-only server (11/29).                                                                                                                     |
| Token sign-in (bad or missing token is refused)           | [x]   | [x]      | Test refuses empty and wrong tokens. `claude mcp list` with a wrong token: HTTP 401. (Tokens are made from the editor with no sign-in for people; OAuth is "Later" in the spec.)                                                                                                  |
| `claude mcp add --transport http redline <server>/mcp`    | [x]   | [x]      | `claude mcp list` connects with a token (401 with a bad one). On 12/1 real Claude Code (`claude -p` with the same HTTP config) ran `lint_deck` and `read_deck` and proposed fixing slide 3 to $4.8M; the deck was unchanged until a person clicked Accept, then Checks went to 0. |
| Tool: read the deck                                       | [x]   | [x]      | `read_deck`; boxes carry a `version` for stale checks. `tests/mcp.test.ts`.                                                                                                                                                                                                       |
| Tool: read source tables                                  | [x]   | [x]      | `read_tables`. `tests/mcp.test.ts`.                                                                                                                                                                                                                                               |
| Tool: render a slide                                      | [x]   | [x]      | `render_slide` returns SVG. `tests/mcp.test.ts`.                                                                                                                                                                                                                                  |
| Tool: lint                                                | [x]   | [x]      | `lint_deck`; clean demo deck returns `[]`. `tests/mcp.test.ts`.                                                                                                                                                                                                                   |
| Tools: propose edits (update, add, delete box; add slide) | [x]   | [x]      | `propose_update_box`, `propose_add_box`, `propose_delete_box`, `propose_add_slide`, plus `list_proposals`. `tests/mcp.test.ts`.                                                                                                                                                   |
| No tool edits the deck                                    | [x]   | [x]      | `tests/safety.test.ts`: 1,500 random and hostile calls from two agents, 0 deck changes. Agents also can't create decks: `tests/sync.test.ts` (found in the review).                                                                                                               |

## Slide model and live sync (spec §5, §6)

| Feature                                           | Built | Verified | Notes                                                                                                                                                |
| ------------------------------------------------- | ----- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Each deck is one Yjs document                     | [x]   | [x]      | `src/shared/deck.ts`: `slides`, `tables`, `proposals` in one doc per deck. `tests/sync.test.ts`.                                                     |
| Hocuspocus sync server                            | [x]   | [x]      | `src/server/sync.ts`, WebSocket at `/collab`. `tests/sync.test.ts` and two browser tabs (11/29).                                                     |
| Decks persist across server restarts              | [x]   | [x]      | Saved to `data/decks/<id>.ydoc`. `tests/sync.test.ts`; also restarted the dev server and read the deck back over MCP.                                |
| Every deck change goes through a Yjs transaction  | [x]   | [x]      | `tests/transactions.test.ts`: each of the 13 deck and proposal changes is exactly one Yjs transaction.                                               |
| Two browser tabs edit the same deck live          | [x]   | [x]      | Checked in two tabs: text edit, drag, add/delete box and slide all showed up in the other tab. `tests/sync.test.ts` covers it with two Node clients. |
| Other people's cursors and selections are visible | [x]   | [x]      | Awareness: name chips, pointer, selection outline, dot on the slide thumbnail. Checked in two tabs.                                                  |

## Editor (spec §3, §6)

| Feature                                 | Built | Verified | Notes                                                                                                                                                                         |
| --------------------------------------- | ----- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Slide list: add, select, delete slides  | [x]   | [x]      | Checked in the browser.                                                                                                                                                       |
| Add text boxes                          | [x]   | [x]      | Checked in the browser.                                                                                                                                                       |
| Add shapes (rectangle, ellipse)         | [x]   | [x]      | Ellipse added in the browser; rectangle uses the same code path.                                                                                                              |
| Select, move and resize boxes           | [x]   | [x]      | Drag to move, corner handle to resize. Checked in the browser.                                                                                                                |
| Edit text in a box                      | [x]   | [x]      | Double-click to edit. Checked in the browser.                                                                                                                                 |
| Change fill, text color and font size   | [x]   | [x]      | Inspector. Changed fill, text color and font size in the browser and read them back over MCP, then undid them.                                                                |
| Delete boxes                            | [x]   | [x]      | Delete key and the inspector button. Delete key checked in the browser.                                                                                                       |
| One renderer used for editor and export | [x]   | [x]      | Editor, thumbnails, previews and `render_slide` use `renderSlideSvg`; the .pptx export uses the same `layoutText` line breaks. `tests/export.test.ts` checks the lines match. |

## Proposals and review (spec §3, §4)

| Feature                                               | Built | Verified | Notes                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------- | ----- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent edits go to a proposal queue, never the deck    | [x]   | [x]      | `addProposal` only writes `proposals`. `tests/mcp.test.ts`, `tests/proposals.test.ts`.                                                                                                                                                                                |
| Proposals show in the agent's own color               | [x]   | [x]      | Card border, dashed outline on the box, thumbnail badge, hover preview. Checked in the browser with two agents.                                                                                                                                                       |
| A person accepts a proposal: it's applied to the deck | [x]   | [x]      | Accept button. `tests/proposals.test.ts` and checked in the browser.                                                                                                                                                                                                  |
| A person rejects a proposal: it's discarded           | [x]   | [x]      | Reject button. `tests/proposals.test.ts` and checked in the browser.                                                                                                                                                                                                  |
| Everyone keeps editing while proposals wait           | [x]   | [x]      | Nothing locks the deck. `tests/conflicts.test.ts` has two people editing throughout while proposals wait.                                                                                                                                                             |
| Stale edits held: box changed after the agent read it | [x]   | [x]      | Box fingerprint (`elementVersion`) checked on propose and on accept. `tests/proposals.test.ts`; in the browser, accepting one agent's title edit held the other's.                                                                                                    |
| Stale edits are never applied silently                | [x]   | [x]      | Accepting a stale edit fails unless the person picks "Apply anyway". `tests/proposals.test.ts`, `tests/conflicts.test.ts`. Checked against what the accepting person sees; an edit still in flight is resolved like two people typing at once (README, Known limits). |

## Source tables and number linter (spec §2, §4)

| Feature                                                | Built | Verified | Notes                                                                                                     |
| ------------------------------------------------------ | ----- | -------- | --------------------------------------------------------------------------------------------------------- |
| Source tables stored with the deck                     | [x]   | [x]      | `tables` map in the deck doc; synced and saved with it. Checked in two tabs.                              |
| Edit source table cells in the editor                  | [x]   | [x]      | Source tables panel (+ Row, + Column, + Table). Changed Revenue FY2026 in the browser.                    |
| Link a number on a slide to a cell                     | [x]   | [x]      | Inspector, Linked numbers. Linked and unlinked a cell in the browser; `tests/links.test.ts`.              |
| Changing a cell flags every slide that uses it         | [x]   | [x]      | Changing Revenue FY2026 flagged slides 2 and 3 in both tabs and in `lint_deck`; `tests/links.test.ts`.    |
| Linter flags a linked number edited away from its cell | [x]   | [x]      | `tests/links.test.ts`, `tests/linter.test.ts`.                                                            |
| Layout lint (box off the slide)                        | [x]   | [x]      | Off-slide boxes and text that overflows its box. `tests/links.test.ts`.                                   |
| Linter results shown in the editor                     | [x]   | [x]      | Checks panel with a one-click fix, red dot on thumbnails, red outline on the box. Checked in the browser. |

## Renderer and export (spec §5, §6)

| Feature                                   | Built | Verified | Notes                                                                                                                     |
| ----------------------------------------- | ----- | -------- | ------------------------------------------------------------------------------------------------------------------------- |
| Render a slide to SVG                     | [x]   | [x]      | `src/shared/render.ts`. Checked through `render_slide` in `tests/mcp.test.ts`.                                            |
| Export a deck to .pptx                    | [x]   | [x]      | Export .pptx button, `GET /api/decks/<id>/export.pptx`. `tests/export.test.ts`.                                           |
| .pptx opens in PowerPoint and looks right | [x]   | [x]      | Opened the demo export in PowerPoint 16 (COM): 3 slides at 16:9, text intact; its rendered slide images match the editor. |

## Test suites (spec §7)

| Suite                                                              | Built | Verified | Notes                                                                                                                                                                                                                  |
| ------------------------------------------------------------------ | ----- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Convergence fuzzing: 1,000 seeds × 10,000 ops, 2–16 clients        | [x]   | [x]      | Full target run 11/30 in ten slices of 100: all 1,000 seeds × 10,000 ops converged, 0 diverged, 66–67 seeds at each client count from 2 to 16, about 45 min on 15 worker threads. `npm test` runs a 32 × 1,000 sample. |
| Suggestion safety: agents change the deck 0 times                  | [x]   | [x]      | `tests/safety.test.ts`: 1,500 agent calls, 0 deck changes by agents (the counter is checked to work first).                                                                                                            |
| Conflicts: 0 silent overwrites                                     | [x]   | [x]      | `tests/conflicts.test.ts`: 400 rounds, two people and two agents over MCP with sync delays; 22 applied, 236 held, 0 silent overwrites, judged against the accepting person's view (see README, Known limits).          |
| Number linter: ≥95% planted errors caught, ≤1 false alarm per deck | [x]   | [x]      | `tests/linter.test.ts`: 200 random decks, caught 732/742 planted errors (98.7%), 0 false alarms on every deck.                                                                                                         |
| .pptx export: files open and look right                            | [x]   | [x]      | `tests/export.test.ts` checks shapes, positions, fill, text color, font size and line breaks for 21 decks; opened in PowerPoint by hand.                                                                               |

## After the MVP: version history (spec §6, "Later")

| Feature                                                    | Built | Verified | Notes                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------- | ----- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Save a named version of the slides and source tables       | [x]   | [x]      | `src/shared/versions.ts`, Versions panel. `tests/versions.test.ts`. Saved "Clean start" in the editor.                                                                                                                                                                        |
| See a version's slides, with the ones that differ outlined | [x]   | [x]      | Checked in the editor: after a cell change and one "Use $5.1M", the version showed "1 slide differs, source tables differ" and outlined slide 2.                                                                                                                              |
| Restore a version in one transaction, live for everyone    | [x]   | [x]      | `tests/versions.test.ts` (two synced docs) and `tests/transactions.test.ts`. In the editor, a restore in one tab put C2 back to 4600000 and Checks to 0 in the other.                                                                                                         |
| A version is saved before each accept and each restore     | [x]   | [x]      | `tests/versions.test.ts`: restoring "Before Claude's suggestion" undoes an accepted edit; restoring "Before restoring" undoes a restore. Only the 20 latest automatic versions are kept.                                                                                      |
| A restore can't slip a stale suggestion through            | [x]   | [x]      | `tests/versions.test.ts`: a pending edit to a box the restore changed is held.                                                                                                                                                                                                |
| Agents can't save or restore versions                      | [x]   | [x]      | No MCP tool for it. `tests/safety.test.ts` now also counts any agent change to saved versions: 0.                                                                                                                                                                             |
| Saves and restores converge                                | [x]   | [x]      | `tests/fuzz.ts` now saves and restores versions among the random edits and compares versions too. 12/2: 64 seeds × 10,000 ops with 2–16 clients all converged (about 18 min; full deck copies make the fuzz slower than before). `npm test` runs it in the 32 × 1,000 sample. |

## After the MVP: change sets

| Feature                                                   | Built | Verified | Notes                                                                                                                                                              |
| --------------------------------------------------------- | ----- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| An agent proposes several edits as one change set         | [x]   | [x]      | `propose_change_set` MCP tool; `list_proposals` shows how many edits a set holds. `tests/changesets.test.ts`, and `tests/safety.test.ts` fuzzes it too.            |
| Later edits can use a slide an earlier edit adds          | [x]   | [x]      | `ref` on an added slide, swapped for the real id on accept. Refs used before they're added, or taken twice, are refused. `tests/changesets.test.ts`.               |
| Accept is one transaction and one saved version           | [x]   | [x]      | `tests/changesets.test.ts` counts one document update. In the editor, accepting a 6-edit set retitled slide 1, added an agenda slide and resized slide 3's title.  |
| A stale edit holds the whole set and says which           | [x]   | [x]      | "Edit 6 of 6: Someone changed the box…"; "Apply anyway" applies all of it if every target still exists. `tests/changesets.test.ts` and checked in the editor.      |
| Reject and Undo take the whole set                        | [x]   | [x]      | `tests/changesets.test.ts`; one Undo in the editor put back all 6 edits and the set went back to pending.                                                          |
| One card that previews every edit and steps across slides | [x]   | [x]      | Card lists the edits and a button per slide (new ones marked). Hover previews; buttons step the canvas to each slide, a new slide included. Checked in the editor. |

## Project setup

| Item                                          | Built | Verified | Notes                                                                                                                                                                                |
| --------------------------------------------- | ----- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm run dev` serves the app on :4321         | [x]   | [x]      | Serves editor, `/collab`, `/mcp` and export on :4321. (The preview pane uses `node --import tsx` because `tsx watch` hangs under its runner; `npm run dev` works in a normal shell.) |
| `npm test` passes                             | [x]   | [x]      | 112 tests in 17 files pass (12/5, after the lists, shapes, notes and slide show work).                                                                                               |
| `npm run lint` passes (Prettier, ESLint, tsc) | [x]   | [x]      | Prettier, ESLint and tsc pass (12/5).                                                                                                                                                |
