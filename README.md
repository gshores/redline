<p align="center">
  <img src="docs/images/banner.svg" alt="Redline: Claude suggests. People decide." width="100%">
</p>
 
<p align="center">
  <img alt="Tests: 582 passing" src="https://img.shields.io/badge/tests-582%20passing-16a34a">
  <img alt="TypeScript: strict" src="https://img.shields.io/badge/TypeScript-strict-2563eb?logo=typescript&logoColor=white">
  <img alt="Built with Claude Code" src="https://img.shields.io/badge/built%20with-Claude%20Code-111827">
</p>
 
Redline is a live slide editor where different agents and users are able to
collaborate. People see each suggestion on the slide, check it, and accept or
reject it.
 
**Demo:** [video walkthrough](docs/demo-video.md) ·
[try it yourself](docs/demo.md)
 
![The Redline editor: a deck with agents at work on it and their suggestions waiting for review](docs/images/hero.png)
 
Making a presentation with multiple people using AI sucks and is unintuitive.
AI tools for slides typically write straight into the deck, so, on a shared
deck, nobody can tell what numbers the AI changed, and comparing before and
after can be difficult. Redline keeps someone in the loop to approve any agent
edits, and keeps numbers tied to tables that serve as sources of truth.
 
<p align="center">
  <img src="docs/images/live.gif" alt="Five agents and three people working on one deck at once" width="100%">
  <br>
  <sub>Five scripted agents and three people on one deck where each agent shows where it is and what it's doing.</sub>
</p>
 
## Features
 
- Edit a deck together, live, in a slide editor like PowerPoint.
- Connect your agent over MCP. Agents read the deck, render slides, check
  their work and suggest edits.
- Review each suggestion to see what changes, a preview on the slide, and
  any warnings it would add. Accept it, reject it with a note, or take only
  part of it.
- See all people and agents at work. This includes which slide each person
  and agent is on, what each agent is doing, and which ones are waiting on
  you.
- Link numbers to cells in source tables. Then, when a cell changes, the
  linter flags every slide that uses it.
- Save versions, compare any two, and see the history of a slide or a box.
- Use PowerPoint's transitions and animations, or make custom ones.
- Import or export .pptx files.
 
<table>
  <tr>
    <td width="50%"><img src="docs/images/review.png" alt="A suggestion card showing the old and new text and a warning, with the slide previewing it"><br><b>Review.</b> A card shows what changes and any warning it adds. Then hover it to preview.</td>
    <td width="50%"><img src="docs/images/live.png" alt="Several agents and people on one slide, with the Agents list"><br><b>Live.</b> People and agents on one slide, and what each agent is doing.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/compare.png" alt="Two versions of a slide side by side, with each change listed and the suggestion behind it"><br><b>Compare.</b> Any two versions, with each change and who suggested and accepted it.</td>
    <td width="50%"><img src="docs/images/slideshow.png" alt="A chart slide shown full screen"><br><b>Present.</b> The slide show, here after the chart suggestion was accepted.</td>
  </tr>
</table>
 
## Quick start
 
Node 22 or later is required.
 
```sh
npm install
npm run dev
```
 
Open http://localhost:4321, and open it in a second tab to see live editing.
Each deck is picked by `?deck=<id>`. The default, `demo`, starts with a
sample deck.
 
The first time it starts, the server prints a command that connects Claude
Code. Run it, then ask Claude something like "read the Redline deck and
suggest a more funny title for slide 1":
 
```sh
claude mcp add --transport http redline http://localhost:4321/mcp --header "Authorization: Bearer <token>"
```
 
After that, **Connect Claude** in the editor makes a token under your own
name. To share Redline with a group, see [docs/hosting.md](docs/hosting.md).
 
## How it works
 
![People edit one Yjs document through Hocuspocus. Agents then reach it only through MCP, where they can read it and add proposals](docs/images/architecture.svg)
 
Each deck is one Yjs document. People's browsers edit their copy directly, and
Hocuspocus keeps every copy in step over a WebSocket and saves it to disk.
Agents never get a socket to the document. They come in over MCP with a
token, and every tool either reads the deck or adds a proposal to its queue.
 
Only a person's **Accept** changes the deck. It saves a version, then applies
the proposal's edits in one Yjs transaction, so everyone sees it whole and one
Undo takes it back. Yjs is what makes this safe with many people and agents at
once. Edits merge without locks and every box carries a version so an edit
made against an old read becomes stale, and presence shows who is where
visually in the interface without having to touch the deck.
 
![How a suggestion flows: an agent reads, proposes, a card appears for everyone, and a person accepts it or rejects it with a note](docs/images/flow.svg)
 
The code is in three parts: `src/client` (the React editor), `src/server`
(sync, MCP, sign-in, export) and `src/shared` (the deck model, proposals,
renderer, linter, versions and box history, used by both). More in
[docs/architecture.md](docs/architecture.md).
 
## Testing and verification
 
`npm test` runs 583 tests accross 51 files! These include unit tests for each
module and also they include:
 
- Agents cant change the deck on their own. This is tested by using 1,500
  random and deliberately malicious agent calls, the deck never changed once.
- Nothing gets overwritten without anyone noticing. This is tested with 400
  rounds that test people and agents making edits from an out-of-date view of
  the deck.
- Everyone ends up seeing the same deck. Up to 1,000 randomized runs, each
  with 10,000 edits spread across 2 to 16 users, all eventually end up
  finishing in the same state (`npm run test:fuzz`).
- The whole app works together. These tests run the real server with live
  syncing and real agents connecting to it, including an app that signs in
  with OAuth.
- Other tests cover bad input and size limits, check that slides look the
  same in Redline and in exported PowerPoint files, and measure speed
  (`npm run bench:diff`).
 
`npm run lint` checks formatting, lint rules and types.
[docs/validation.md](docs/validation.md) describes every suite and how to run
it, and [CHECKLIST.md](CHECKLIST.md) says how each feature in the
[spec](mvp_spec.md) was checked.
 
## How it was built
 
Redline was built with a few different agents, but mostly Claude Code. Agents
worked in parallel git worktrees, a separate review agent read each change,
and the tests ran before anything was merged. I did this by having one master
agent manage many other agents. Checking their progress, relaying
instructions, and merging their output after independently verifying it. I
would also have an agent make a document with before and after screenshots of
each part of the site for each new feature, which helped me see if anything
previously done had now broken.
 
I also tested local models for some early changes, but they were slow on my
laptop and hard to get working well on larger tasks.
 
After a while I added GitHub Actions to run the tests automatically in CI. I think building this out initially and more robustly, maybe with an agent review too, would have been very helpful. Especially if there were collaborators.
 
During development I also took time to test different skills and agentic
programming methods.
 
- I started with spec-driven design using
  [github/spec-kit](https://github.com/github/spec-kit).
- I trialed writing code with
  [DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail), which
  pushes the agent to write as little code as possible and marks each
  shortcut with a `ponytail:` comment, and
  [JuliusBrussee/caveman](https://github.com/JuliusBrussee/caveman), which has
  the agent reply in very short, basic caveman speech to save tokens. I
  didn't notice anything particularly useful from either, so I dropped them.
- I attempted to use Claude Code GitHub Actions
  ([anthropics/claude-code-action](https://github.com/anthropics/claude-code-action))
  to run Claude in the repo's workflows alongside the tests, though I
  encountered errors and couldn't figure it out on my IU GitHub. However, I
  did get it working on my non-IU GitHub.

 *The original ReadME was added in an earlier commit by Claude, though I wrote this one from scratch once I had finsihed the project.