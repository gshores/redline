# Redline: MVP Spec

**Agents propose. People decide.**

Gabriel Shores, CSCI-B 629 Agentic Programming
11/29/2026

---

## 1. The problem

Groups build slide decks together, and more and more often the first draft comes from AI. The AI tools for slides (Gemini in Slides, Copilot in PowerPoint, Claude for PowerPoint) write their changes straight into the deck. On a shared deck, nobody can tell which numbers the AI changed.

## 2. What I'm building

Redline is a self-hosted, open source slide editor. The team edits one deck live, and Claude joins as a collaborator. Two ideas make it different:

1. **Agents can only propose.** Every agent edit waits for a person to accept or reject it.
2. **Numbers stay linked to the cell they came from.** A linter flags any number that drifts.

Each person connects their own Claude over MCP, mainly through Claude Code.

---

## 3. The editor

Claude's edits show up in their own color. Someone accepts or rejects each one, and everyone else keeps editing meanwhile.

```
   Claude proposes  -->  shows in Claude's color  -->  a person decides
                                                         |          |
                                                       Accept     Reject
                                                         |          |
                                                  applied to deck   discarded
```

## 4. Safety

**Stale edits get held.** If someone changed a box after Claude read it, Claude's edit to that box waits instead of overwriting them.

```
   Claude reads the title  -->  Jordan edits the title  -->  Claude's edit arrives
                                                                   |
                                                                   v
                                                   STALE: held, never applied silently
```

**Numbers stay tied to a cell.** Changing one cell in a source table flags every slide that uses it.

```
                      +--> Slide 2: "$4.6M"  --> flagged
   Source table       |
   Revenue = 4.6M  ---+--> Slide 5: "$4.6M"  --> flagged
   (cell changes)     |
                      +--> Slide 9: "$4.6M"  --> flagged
```

---

## 5. Architecture

Each deck is one Yjs document on a Hocuspocus sync server, and people edit it directly. Agents go through an MCP server that can only add to a proposal queue. Nothing is applied until someone accepts it.

```
  +------------------+    edits     +-------------------------------------------+
  |  Browser editor  | -----------> |  Sync server (Hocuspocus)                 |
  |  live canvas     |              |                                           |
  |  and cursors     | <----------- |   +---------+      +-----------------+    |
  +------------------+  accept or   |   |  Deck   | <--- | Proposal queue  |    |
                        reject      |   | one Yjs |  on  | agents write    |    |
                                    |   |   doc   |accept| only here       |    |
                                    |   +---------+      +-----------------+    |
                                    |   Source tables (cells bound to numbers)  |
                                    |   Linter (layout and numbers)             |
                                    |   Renderer (SVG and .pptx export)         |
                                    +-------------------------------------------+
                                          | reads               ^ propose
                                          v                     |
                                    +-------------------------------------------+
                                    |  MCP server: tools, token sign-in         |
                                    +-------------------------------------------+
                                                     ^
                                                     | MCP over HTTP
                                    +-------------------------------------------+
                                    |  Claude Code (each person's own plan)     |
                                    +-------------------------------------------+
```

**Connecting Claude Code:** `claude mcp add --transport http redline <server>/mcp`

**Agent tools:** read the deck, read source tables, render a slide, lint, propose edits. No tool edits the deck.

---

## 6. MVP scope

**In**
- Slide model, live sync and a simple editor (text boxes and shapes)
- Proposals with accept and reject, and stale edits held
- Source tables, linked numbers and the number linter
- MCP server with token sign-in
- Renderer and .pptx export

**Later**
- OAuth sign-in
- Version history
- .pptx import

---

## 7. Tests

| Suite | Target |
|---|---|
| Convergence fuzzing | Same final state on 1,000 seeds of 10,000 operations, with 2 to 16 clients |
| Suggestion safety | Agents change the deck 0 times |
| Conflicts | 0 silent overwrites |
| Number linter | 95% of planted errors caught, at most 1 false alarm per deck |
| .pptx export | Files open in PowerPoint and look right |

---

## 8. Plan

| Phase | What to build |
|---|---|
| 1 | MCP server and an agent proposing to a deck |
| 2 | Slide model, live sync, simple editor, renderer |
| 3 | Proposals and review, source tables, number linter |
| 4 | .pptx export, test suites, demo |

## 9. Demo

A 3-minute video:
- Two people edit live.
- Claude's suggestions get accepted or rejected.
- A second agent's edit goes stale.
- Changing a source cell makes the linter flag slides.
