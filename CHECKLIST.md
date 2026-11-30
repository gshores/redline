# Redline MVP checklist

Every feature from `mvp_spec.md`. **Built** is ticked when the code exists.
**Verified** is ticked only after it has been checked separately (a passing
test, or a manual run that's noted in the Notes column).

## MCP server (spec §5, §6)

| Feature                                                   | Built | Verified | Notes                                                                                                                                                         |
| --------------------------------------------------------- | ----- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MCP server over HTTP at `/mcp`                            | [x]   | [x]      | `tests/mcp.test.ts` (SDK client over HTTP, MCP-only server, no sync or editor). Also `claude mcp list` showed ✔ Connected against an MCP-only server (11/29). |
| Token sign-in (bad or missing token is refused)           | [x]   | [x]      | Test refuses empty and wrong tokens. `claude mcp list` with a wrong token: HTTP 401, Failed to connect.                                                       |
| `claude mcp add --transport http redline <server>/mcp`    | [x]   | [ ]      | `claude mcp add ... --header "Authorization: Bearer <token>"` connects. A full `claude -p` tool run was blocked: the CLI's login has expired on this machine. |
| Tool: read the deck                                       | [x]   | [x]      | `read_deck`; boxes carry a `version` for stale checks. `tests/mcp.test.ts`.                                                                                   |
| Tool: read source tables                                  | [x]   | [x]      | `read_tables`. `tests/mcp.test.ts`.                                                                                                                           |
| Tool: render a slide                                      | [x]   | [x]      | `render_slide` returns SVG. `tests/mcp.test.ts`.                                                                                                              |
| Tool: lint                                                | [x]   | [x]      | `lint_deck`; clean demo deck returns `[]`. `tests/mcp.test.ts`.                                                                                               |
| Tools: propose edits (update, add, delete box; add slide) | [x]   | [x]      | `propose_update_box`, `propose_add_box`, `propose_delete_box`, `propose_add_slide`, plus `list_proposals`. `tests/mcp.test.ts`.                               |
| No tool edits the deck                                    | [x]   | [ ]      | MCP test checks the deck is unchanged after 4 proposals; full safety suite still to come.                                                                     |

## Slide model and live sync (spec §5, §6)

| Feature                                           | Built | Verified | Notes                                                                          |
| ------------------------------------------------- | ----- | -------- | ------------------------------------------------------------------------------ |
| Each deck is one Yjs document                     | [x]   | [ ]      | `src/shared/deck.ts`: `slides`, `tables`, `proposals` in one doc.              |
| Hocuspocus sync server                            | [ ]   | [ ]      |                                                                                |
| Decks persist across server restarts              | [ ]   | [ ]      |                                                                                |
| Every deck change goes through a Yjs transaction  | [x]   | [ ]      | Every mutator in `src/shared/deck.ts` and `proposals.ts` wraps `doc.transact`. |
| Two browser tabs edit the same deck live          | [ ]   | [ ]      |                                                                                |
| Other people's cursors and selections are visible | [ ]   | [ ]      |                                                                                |

## Editor (spec §3, §6)

| Feature                                 | Built | Verified | Notes |
| --------------------------------------- | ----- | -------- | ----- |
| Slide list: add, select, delete slides  | [ ]   | [ ]      |       |
| Add text boxes                          | [ ]   | [ ]      |       |
| Add shapes (rectangle, ellipse)         | [ ]   | [ ]      |       |
| Select, move and resize boxes           | [ ]   | [ ]      |       |
| Edit text in a box                      | [ ]   | [ ]      |       |
| Change fill, text color and font size   | [ ]   | [ ]      |       |
| Delete boxes                            | [ ]   | [ ]      |       |
| One renderer used for editor and export | [ ]   | [ ]      |       |

## Proposals and review (spec §3, §4)

| Feature                                               | Built | Verified | Notes                                                                                           |
| ----------------------------------------------------- | ----- | -------- | ----------------------------------------------------------------------------------------------- |
| Agent edits go to a proposal queue, never the deck    | [x]   | [x]      | `addProposal` only writes `proposals`. `tests/mcp.test.ts`, `tests/proposals.test.ts`.          |
| Proposals show in the agent's own color               | [ ]   | [ ]      |                                                                                                 |
| A person accepts a proposal: it's applied to the deck | [ ]   | [ ]      | Logic done and tested (`acceptProposal`); editor UI still to come.                              |
| A person rejects a proposal: it's discarded           | [ ]   | [ ]      | Logic done and tested (`rejectProposal`); editor UI still to come.                              |
| Everyone keeps editing while proposals wait           | [ ]   | [ ]      |                                                                                                 |
| Stale edits held: box changed after the agent read it | [x]   | [x]      | Box fingerprint (`elementVersion`) checked on propose and on accept. `tests/proposals.test.ts`. |
| Stale edits are never applied silently                | [x]   | [x]      | Accepting a stale edit fails unless the person picks "apply anyway". `tests/proposals.test.ts`. |

## Source tables and number linter (spec §2, §4)

| Feature                                                | Built | Verified | Notes                                                                  |
| ------------------------------------------------------ | ----- | -------- | ---------------------------------------------------------------------- |
| Source tables stored with the deck                     | [x]   | [ ]      | `tables` map in the deck doc.                                          |
| Edit source table cells in the editor                  | [ ]   | [ ]      |                                                                        |
| Link a number on a slide to a cell                     | [ ]   | [ ]      |                                                                        |
| Changing a cell flags every slide that uses it         | [ ]   | [ ]      |                                                                        |
| Linter flags a linked number edited away from its cell | [ ]   | [ ]      |                                                                        |
| Layout lint (box off the slide)                        | [x]   | [ ]      | Off-slide boxes and text that overflows its box. `src/shared/lint.ts`. |
| Linter results shown in the editor                     | [ ]   | [ ]      |                                                                        |

## Renderer and export (spec §5, §6)

| Feature                                   | Built | Verified | Notes                                                                          |
| ----------------------------------------- | ----- | -------- | ------------------------------------------------------------------------------ |
| Render a slide to SVG                     | [x]   | [x]      | `src/shared/render.ts`. Checked through `render_slide` in `tests/mcp.test.ts`. |
| Export a deck to .pptx                    | [ ]   | [ ]      |                                                                                |
| .pptx opens in PowerPoint and looks right | [ ]   | [ ]      |                                                                                |

## Test suites (spec §7)

| Suite                                                              | Built | Verified | Notes |
| ------------------------------------------------------------------ | ----- | -------- | ----- |
| Convergence fuzzing: 1,000 seeds × 10,000 ops, 2–16 clients        | [ ]   | [ ]      |       |
| Suggestion safety: agents change the deck 0 times                  | [ ]   | [ ]      |       |
| Conflicts: 0 silent overwrites                                     | [ ]   | [ ]      |       |
| Number linter: ≥95% planted errors caught, ≤1 false alarm per deck | [ ]   | [ ]      |       |
| .pptx export: files open and look right                            | [ ]   | [ ]      |       |

## Project setup

| Item                                          | Built | Verified | Notes                   |
| --------------------------------------------- | ----- | -------- | ----------------------- |
| `npm run dev` serves the app on :4321         | [ ]   | [ ]      |                         |
| `npm test` passes                             | [x]   | [x]      | 12 tests after phase 1. |
| `npm run lint` passes (Prettier, ESLint, tsc) | [x]   | [x]      | Passes after phase 1.   |
