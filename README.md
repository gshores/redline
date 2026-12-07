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

## Host it for a group

To let people edit together from anywhere, run Redline on a machine they can
reach with `npm start` and set two things:

```sh
REDLINE_PASSCODE="pick something long" PUBLIC_URL=https://redline.example.com npm start
```

In PowerShell:

```powershell
$env:REDLINE_PASSCODE = "pick something long"; $env:PUBLIC_URL = "https://redline.example.com"; npm start
```

- `npm start` builds the editor and serves only that. `npm run dev` serves
  the project's source as you edit it, which is for working on Redline, not
  for sharing it.

- `REDLINE_PASSCODE` puts a passcode page in front of the editor, its API and
  live sync. Share it with your group. Signing in lasts 30 days, and changing
  the passcode signs everyone out. Agents skip it and use their own tokens.
- `PUBLIC_URL` is the address people open. **Connect Claude** gives out
  commands that point there, and the server only answers to that name and
  localhost.
- Use https, so the passcode isn't sent in the clear, and so apps like the
  Claude app and ChatGPT can sign in (see below). On your own computer,
  `cloudflared tunnel --url http://localhost:4321` gives you an https address
  for as long as it runs. On a hosting service, keep `data/` on a disk that
  survives restarts, or set `REDLINE_DATA` to one.

## Editing

The editor is laid out like PowerPoint: a ribbon along the top, slides down
the left, the slide in the middle, and the format panel on the right.

- The ribbon has **Slides** (new slide from a layout, duplicate, delete),
  **Insert** (text box, a gallery of shapes, lines and arrows, picture),
  **Font** (font, size, bigger, smaller, bold, italic, underline,
  strikethrough, color), **Paragraph** (bullets, numbering, list level, line
  spacing, left, center, right; top, middle, bottom), **Arrange** (front,
  back, forward, backward, center on the slide, rotate, flip), **Slide Show**
  and **PowerPoint** (import and export).
- **New slide** offers PowerPoint's layouts: title slide, title and content,
  section header, two content, title only and blank. Their empty text boxes
  show as dashed outlines in the editor; double-click one to type.
- In a bulleted or numbered box, each line is a paragraph. Tab and
  Shift+Tab, while typing, move a paragraph a level in or out.
- Select a box to set its position, size and rotation, fill, transparency,
  border, rounded corners and linked numbers in the format panel. Drag the
  circle above a box to rotate it (Shift snaps to 15°), and drag either end
  of a line or arrow to move it. With nothing selected, the panel sets the
  slide's background.
- Speaker notes go in the box under the slide.
- **Present**, or F5, shows the deck full screen from the first slide, and
  Shift+F5 from this one. Arrow keys, Space or a click move on; Escape
  stops.
- **Undo** and **Redo**, or Ctrl+Z and Ctrl+Shift+Z (or Ctrl+Y), take back and
  redo your own changes: edits, accepts and rejects. Other people's edits are
  never undone, and saved versions stay saved.
- Arrow keys move the selected box by 1 px, or 10 px with Shift. Ctrl+B,
  Ctrl+I and Ctrl+U set bold, italic and underline, Ctrl+] and Ctrl+[ make
  the text bigger and smaller, Ctrl+D duplicates the box, Delete removes it,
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
master, bullets and numbering with their levels, shapes, lines and arrows,
groups, pictures, rotation, flips, transparency, theme colors, backgrounds
and speaker notes, and scales the slides to fit. It leaves out tables and
charts and says how many it skipped.

## Connect Claude Code

The first time it starts, the server prints a `claude mcp add` command with
a token. After that, click **Connect Claude** in the editor to make a token
under your own name:

```sh
claude mcp add --transport http redline http://localhost:4321/mcp --header "Authorization: Bearer <token>"
```

A token is shown only when it's made: `data/tokens.json` keeps a hash of
each, so the file alone can't sign an agent in. **Connect Claude** also lists
every agent with a token, and **Revoke** stops one right away.

Claude gets tools to read the deck (all of it or one slide) and source
tables, render a slide, lint, and propose edits. None of them change the
deck: proposals wait in the editor's Suggestions panel until a person accepts
or rejects them. If someone
changed a box after Claude read it, Claude's edit to that box is held as stale.

**Reject** can carry a short reason ("too wordy", "keep the brand blue"):
type it and press Enter, or just press Enter to reject without one. Claude
finds proposals rejected with a note through `list_proposals` with
`needsRevision`, and sends a better version with `revises` set to the one it
replaces. The card then shows the newest version on top, the note that led to
it, and the earlier versions folded underneath. Only the agent that made a
proposal can revise it, and revising one that's still pending replaces it, so
there's never more than one live version of the same edit to accept.

For a bigger change, like restructuring a section across several slides,
Claude can send related edits together with `propose_change_set`. The set is
one card in the Suggestions panel: its summary, each edit numbered, and a
button for every slide it touches, new slides included. Hover the card to
preview all its edits on the canvas, and click a slide's button to step to it.
Accept applies every edit in one transaction with one saved version, Reject
discards them all, and one Undo takes the whole set back. If any edit is stale,
the whole set is held and the card says which edit. A slide the set adds can be
named with a `ref`, so later edits in the set can put boxes on it.

While Claude works you can see where it's looking, the way you see another
person's cursor: its name and what it's doing ("Claude · reading") in the
row of people at the top, a dot on the slide it's on, and an outline in its
color around the box it's suggesting a change to (or the whole slide, when
it reads one). It fades and goes away 20 seconds after Claude's last tool
call. This uses Yjs awareness, so it is never a deck change and never shows
up in versions.

## Connect the Claude app or ChatGPT

When Redline runs at an https address (see Host it for a group), apps that
take MCP servers as custom connectors can sign in through the browser instead
of using a token. **Connect Claude** shows the address to add, ending in
`/mcp`. The app then opens a Redline page: sign in with the passcode if
asked, check the app's name and where it sends you back to, pick the name its
suggestions show under, and click **Allow**. That makes an ordinary agent
token, listed in **Connect Claude**, which **Revoke** stops.

The apps reach Redline from their own servers, so `localhost` won't do; a
`cloudflared` tunnel will. ChatGPT only lets some plans add connectors whose
tools can change things, so check yours.

## Ask Claude from the editor

Type a request in the **Ask Claude** panel, such as "make this slide
punchier", and pick what it's about: the whole deck, the current slide or the
selected box. The request is saved with the deck, and a connected Claude
picks it up over MCP: `wait_for_request` waits up to 55 seconds for a new
one, `list_requests` lists them, `claim_request` tells people who's on it,
and `finish_request` marks it done with a note. Claude answers with ordinary
suggestions that carry the request's id, so they show under the request in
the Ask Claude panel and say which request they're for in Suggestions. The
request itself never changes the deck; a person still accepts or rejects
each suggestion, and can close a request no one picked up.

Claude can't be woken by the server, so **Connect Claude** also shows a
prompt that has it loop on `wait_for_request`. Claude Code keeps looping until
you stop it; in the Claude app or ChatGPT it answers while that chat runs.

## Source tables and the linter

Edit cells in the **Source tables** panel. Select a box and use **Linked
numbers** in the inspector to tie a number to a cell. When a cell changes,
every slide using it is flagged in **Checks**, with a button to put the new
value in.

A link stores only the cell and the format ($4.6M, $4,600,000, 4,600,000,
62% or as typed). Which number in the box is the linked one is worked out
from the text every time the linter runs, so a person's edit, an accepted
suggestion or an undo can't leave a link pointing at old text. Accepting a
suggestion needs no link update for the same reason.

The linter reads every number in a box that has a link and checks it this
way:

- **A number shows the cell** when it's the value the link's format shows,
  to the digits the format shows, and the cell's value to the digits the
  number shows itself. So `$4,600,000`, `4,600,000` and `4600000` all show a
  $4.6M link, and `1240` shows 1,240; `$5M` and `$4.62M` don't show $4.6M.
  A bare number can stand for money or a percent (`62` shows 62%), but `$`
  and `%` must match the format. `K`, `M`, `B`, "thousand", "million" and
  "billion" are read.
- **Each link needs a number of its own.** If none shows the cell, the box
  is flagged. The number that stands where the cell's value should be is the
  unlinked one written the same way (money, percent or a plain count)
  closest in size, within ten times, passing over values from the source
  tables. "Use …" puts the cell's value in its place, or adds it at the end
  if there's none.
- **A second number for the same thing is flagged** once every link in the
  box is found: an unlinked number written the same way as a linked one and
  within a quarter of its size (0.8 to 1.25 times), like `1,340` next to a
  linked `1,240`. There's no one-click fix for it; a person decides which
  words to keep.
- **Left alone:** years (1900 to 2099, written without a comma), numbers
  that are part of a name (`FY2026`, `Q3`, `3x`), numbers written another
  way (`up 4%` next to a count), numbers far from every linked one in size
  (`14 countries` next to 1,240 customers), and any value that's in a source
  table (`up from $3.9M last year`). A comparison that isn't in a table, like
  "1,240 customers, up from 1,100", is flagged; add it to the table (and link
  it, if it should be watched) to clear it.

## Versions

The **Versions** panel saves a named copy of the deck: its slides and source
tables. Open a version to see its slides (the ones that differ from now are
outlined) and restore it. Redline also saves a version before each accepted
suggestion and before each restore, so both can be undone. It keeps the 20
latest automatic versions and every named one. Agents can't save or restore
versions.

## Box history

Select a box and the **History** section under its format panel shows who
last changed each property (text, position, size, colors, font and so on),
when, and how: a person's own edit, or an agent's suggestion with the agent
and the person who accepted it. Click a change that came from a suggestion to
see the suggestion. **Earlier changes** lists the box's last 10 changes.

It's kept in the deck's Yjs document beside the slides, written in the same
transaction as each change, so it syncs to everyone, goes back with undo and
redo, and stays with a box when it or its slide moves or a version is
restored (a restore is credited only with the properties it changed). A
duplicate keeps the original's history. Edits by one person within 30 seconds
count as one change, so a drag or a burst of typing is written once. Agents
don't see it when they read the deck.

## Export

**Export** downloads the deck as a PowerPoint file, with fonts and text
styles, PowerPoint's own bullets and numbering, alignment and spacing,
shapes, lines and arrows, borders, rounded corners, rotation, flips,
transparency, pictures, backgrounds and speaker notes.

## Known limits

- **One shared passcode, not accounts.** Everyone who has the passcode can
  edit, and the editor shows the name each person picks, not who they are.
  Without `REDLINE_PASSCODE`, anyone who can reach the server can edit and
  make agent tokens.
- **Caps on what one person can use up.** A server makes at most 500 decks,
  keeps at most 2 GB of pictures and 50 agent tokens, and closes a live-sync
  connection that sends more than 16 MB at once. Past those, it says no
  instead of filling the disk or running out of memory.
- **Agent tokens work on every deck** on the server, not just one.
- **App sign-ins don't expire.** An app that signed in keeps its token until
  someone revokes it, and a sign-in that's half done when the server restarts
  has to be started again from the app.
- **Stale checks see what the accepting person sees.** If someone else's edit
  to a box is still on its way over the network at the moment a suggestion is
  accepted, Yjs keeps one of the two, just as when two people type into the
  same box at once.
- **A restore replaces the whole deck.** An edit someone makes while a restore
  is still on its way to them is lost, and a pending suggestion for a box the
  restore changed is held as stale.
- **Box history is kept from when it was added.** Boxes from before then, and
  ones the server makes (like the demo deck), show "Not recorded" until
  someone changes them. If two people change the same box at the same moment,
  each property's last change is right but one of their two entries can drop
  out of Earlier changes. Changing which boxes are in front isn't recorded.
- **Moving a slide puts in a copy of it.** Yjs lists can't move items, so
  an edit someone makes to that slide while the move is on its way to them is
  lost, and if two people move the same slide at the same moment it shows up
  twice (delete one).
- **One look per box.** A box has one font, size, color and list style for
  all its text. Imports take the one most of the text uses, so mixed styles
  within a box (a bold word, a heading line above bullets) are lost.
- **Imports are close, not exact.** Tables and charts are skipped, curved
  and elbow connectors come in as straight lines, and fonts a browser
  doesn't have are drawn with a fallback, so lines may wrap a little
  differently. The linter may flag imported text that overflows its box.
- **Exported line breaks are fixed.** The export breaks lines where Redline
  does, so it matches the editor; a line PowerPoint wraps comes back as two
  lines if the file is imported again. Linked numbers go out as plain text,
  since PowerPoint has no source tables.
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
