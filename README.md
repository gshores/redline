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
the left, the slide in the middle, and a side panel on the right with five
tabs:

- **Format**: the selected box's settings and history, or the slide's
  background when nothing is selected.
- **Claude**: Ask Claude and the suggestions waiting for you.
- **Checks**: what the linter found.
- **Tables**: the source tables.
- **Versions**: saved versions of the deck.

Picking a box opens Format. A slide's suggestion count in the slide list opens
Claude, and its red flag (or the checks count in the status bar) opens Checks.
The Claude and Checks tabs show their counts, so new suggestions and failing
checks are seen from any tab, and a pulsing dot on the Claude tab says when an
agent is at work or suggestions came in that you haven't looked at. Who's here
stays out of the tabs: people and agents show along the top, as dots on the
slides they're on, and as outlines on the canvas.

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
  border, rounded corners and linked numbers in the Format tab. Drag the
  circle above a box to rotate it (Shift snaps to 15°), and drag either end
  of a line or arrow to move it. With nothing selected, the tab sets the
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

## Transitions

With no box selected, the Format tab picks the transition that plays as the
slide comes on: every one of PowerPoint's, in its Subtle, Exciting and
Dynamic content groups, with its effect options and length. Changing it plays
it on the slide, and resting the pointer on any effect in the gallery plays
that one without choosing it. **Preview** plays it again, and **Apply to all** sets it on
every slide. A slide with a transition has a mark under its number in the
slide list; click it to play. The slide show plays each slide's transition
as you move forward, and the first slide's from black.

- **Morph** moves and changes boxes between a slide and the one before: a
  box pairs with the box of the same **Name** (in the Format tab), or else
  with one of the same kind and text. Its position, size, rotation, colors,
  text size and transparency blend; other boxes fade out and in.
- **Custom 3D** is Redline's own: the new slide swings in from a tilt, turn,
  spin and depth you set. PowerPoint can't play custom transitions, so the
  exported file plays the PowerPoint transition you pick instead.
- **From code** is a transition written from scratch, usually by an agent:
  JavaScript that draws every frame on a canvas, given pictures of the old
  and new slides. Anything an agent can describe and draw works, like a slide
  that crumples into tiles that fly together into solid 3D letters of a word,
  swing round, then burst into the next slide. The code runs in a worker
  inside a sandboxed iframe whose policy allows no network, so it can't reach
  the page, the deck or anywhere else. If it fails or stops drawing, the slide
  says why and the new slide comes on. The review card plays it and shows
  its code before you accept. PowerPoint can't play code, so the exported
  file plays the PowerPoint transition it names instead, and Redline's own
  import reads the code back. An agent's 3D letters code ran at 120 frames a
  second (8.3 ms a frame, 95th percentile 9.6 ms) at 1280 × 720 in Chrome,
  off the page's main thread.
- **Airplane** and **Origami** fold the old slide like paper along creases:
  Airplane folds the nose corners in, folds the slide in half and the wings
  out, then flies off; Origami folds the four corners in, then in half.

Redline draws its own version of each transition, close to PowerPoint's but
not frame for frame. The export writes the transition itself, so PowerPoint
plays its own. Agents propose transitions with `propose_slide_transition`, or
`set_transition` in a change set, and `list_transitions` lists them; a person
can play a proposed one from its card before accepting it.

## Animations

The **Animations** list in the Format tab holds the slide's steps, played in
order. Select a box and click **Add animation** to pick one of PowerPoint's
entrance, emphasis, exit or motion path effects; resting the pointer on an
effect plays it. Each step starts on a click, with the step before or after
it, and has its own options, delay and length; a box with several
paragraphs can bring them in one at a time. **Play all** and **Play from
here** play the steps on the slide, and the slide show plays them on each
click. The Checks tab flags steps for boxes that are gone, boxes brought in
or taken out twice, and text that plays over other text at the same moment.

Agents propose a slide's steps with `propose_slide_animations`, or a
`set_animations` edit in a change set, and `list_animations` lists the
effects. `render_motion_frames` draws a slide at moments through its
animations or its transition, so an agent can check its work first. The
export writes the steps as PowerPoint does, and an import reads them back and
says how many effects it skipped.

## Import .pptx

Click **Import** or drop a .pptx file on the slide. Its slides are added after
the current one in a single step, so one Undo takes them all back. Redline
reads text boxes, placeholders with the look they inherit from the layout and
master, bullets and numbering with their levels, shapes, lines and arrows,
groups, pictures, rotation, flips, transparency, theme colors, backgrounds,
speaker notes, slide transitions and animations, and Morph's "!!" box names, and scales the slides to fit. It leaves out tables and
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
every agent with a token, and **Revoke** stops one right away. Escape or a
click outside closes it.

Claude gets tools to read the deck (all of it or one slide) and source
tables, render a slide, lint, and propose edits. None of them change the
deck: proposals wait under Suggestions in the editor's Claude tab until a person
accepts or rejects them. If someone
changed a box after Claude read it, Claude's edit to that box is held as stale.
The same goes for a slide's background, transition and animations, which an
edit replaces whole: if someone changed them after Claude proposed, it's held.
A new slide goes after the slide it was proposed after, so slides another
suggestion adds first don't split up a set's slides.

`measure_text` lays out text the way the renderer does, without a deck: it
tells Claude where each line breaks, how wide each line is and how tall the
box must be. Its description spells out the layout rules (padding, line
height, bullet indent, baselines, wrapping), taken from the renderer's own
numbers.

On a big deck, Claude reads `read_deck` with `outline` first (one line per
slide: number, id, title, box count), then only the `slides` it needs. Boxes
leave out fields at their usual values. Instead of reading the deck again to
see what changed, `wait_for_deck_change` returns as soon as a slide, box or
source table changes (an accepted proposal counts), with the slides that
changed; given the `deckVersion` from its last read, it doesn't miss a change
made between calls. Boxes Claude adds or updates can carry `links` to
source-table cells, the same links people make in the editor, so its numbers
are checked by the linter too; a link to a table or cell that doesn't exist is
refused. A field a tool doesn't know is refused rather than dropped.
`list_proposals` can list only Claude's own (`mine`) or one `status`, and lists
each proposal briefly unless asked for `detail`.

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
one card in Suggestions: its summary, each edit numbered, and a
button for every slide it touches, new slides included. Hover the card to
preview all its edits on the canvas, and click a slide's button to step to it.
Accept applies every edit in one transaction with one saved version, Reject
discards them all, and one Undo takes the whole set back. If any edit is stale,
the whole set is held and the card says which edit. A slide the set adds can be
named with a `ref`, so later edits in the set can put boxes on it or set its
background. A set holds up to 500 edits: room to restyle several slides at
once (one slide redesign took an agent 76), while a set still fits in one
1 MB request and a person can read its card. A bigger restyle goes in one set
per section.

You don't have to take a suggestion whole. When a card holds more than one
change (several properties of a box, or several edits in a set), each has a
checkbox, and the preview shows only the ticked ones. Untick what you don't
want and **Accept 2 of 3** applies the rest in one transaction, with one saved
version and one Undo. Position (x and y), size (w and h) and flips go
together, so a box is never half moved. Ticking an edit that puts something on
a slide the set adds ticks that slide too. A stale edit in a set can be left
out instead of applied anyway; a stale box update is still held even if you
only take changes the other edit didn't touch, because the box's version
covers the whole box. What you leave is dropped rather than left waiting. The
history, the box's history, the saved version's name, and `list_proposals` and
`wait_for_decision` (`taken` and `left`, by edit number) say what was taken
and what was left, so Claude can propose the rest again if it still matters.

Claude can check its work before anyone decides. `preview_proposal` takes one
of its pending proposals, or edits it hasn't sent yet (a dry run), and returns
the SVG of every slide it touches as they'd look once accepted, plus the lint
warnings it would add and clear. Every propose tool also returns the warnings
its proposal would add, so text running past its box is caught and fixed with
a revision before a person says yes. The preview is worked out on a copy of
the deck read from the document (`proposedDeck` in `src/shared/preview.ts`,
the same code as the editor's hover preview), so it never changes the deck.

Claude can also:

- see every deck it can reach with `list_decks`, and how many requests and
  proposals wait on each;
- wait for a decision with `wait_for_decision`, which returns as soon as a
  person accepts or rejects one of its proposals (up to 55 seconds), with any
  note, instead of calling `list_proposals` over and over;
- set a slide's background color (`propose_slide_background`, or a
  `set_background` edit in a change set) instead of drawing a box over the
  whole slide;
- add picture boxes and swap a picture box's picture, but only with pictures
  already in the deck (an image `src` from `read_deck`). Any other address is
  refused, so nothing from outside the image store reaches a slide.

While Claude works you can see where it's looking, the way you see another
person's cursor: its name and what it's doing ("Claude · reading") in the
row of people at the top, a dot on the slide it's on, and an outline in its
color around the box it's suggesting a change to (or the whole slide, when
it reads one). It fades and goes away 20 seconds after Claude's last tool
call. This uses Yjs awareness, so it is never a deck change and never shows
up in versions.

Several people and agents working at once stay in view outside the side
panel:

- The header shows everyone in the deck: people by name, and each agent with
  what it's doing and where ("Sam's Claude · proposing on slide 5 · on Gabe's
  ask"). An agent in `wait_for_request` shows as "listening for asks", with a
  breathing dot, and goes away about 10 seconds after its wait ends. Only when
  the strip doesn't fit do people shrink to initials and agents to one chip
  ("2 working, 1 listening"), which still shows each agent's color.
- Each slide thumbnail shows who is on it, people as round initials and
  agents as square ones, and is ringed in the color of an agent working there.
- On the canvas, each agent's outline and name tag sit on the box or slide it
  works on: dashed while it reads or checks, solid while it proposes, with a
  pulse each time it acts. Tags on the same box stack above it, tags for a
  whole slide stack at its bottom left, and they keep their size however
  small the slide is drawn, so several agents on one slide stay readable.
- A suggestion that comes in shows a note over the canvas ("Sam's Claude
  suggested on slide 2: …") and flashes the slides it landed on. Click the
  note to go there. Only each agent's newest note shows, two at most, with
  "+3 more" when more came in, so the notes don't cover the slide.
- **Ask Claude** says who is listening for asks. While the only listener is
  answering one, it says so instead of warning that nobody will hear.

Clicking an agent's chip in the header opens the **Agents** panel, which
shows every agent with a token: working now (its slide, what it's doing and
the ask it's on, or the deck it's working in), listening for asks, when it
was last active, or never used, and how many of its suggestions wait on this
deck. Click one to go to the slide it's on. The server remembers each token's last tool call and saves
`lastUsedAt` to `data/tokens.json` at most once a minute per token, so
**Connect Claude** can show how long ago each agent was used and tokens
nobody uses stand out. Tokens from before this was added show as never used
until their next call.

Agents get bright colors, so their outlines show on any slide; names on them
are written dark where white wouldn't read. A new token takes a color no
other token has while one is free.

To see a busy deck, run four scripted agents against a server, then open the
deck in a couple of tabs as different people:

```sh
npx tsx scripts/busy-run.ts http://localhost:4321 demo 180
```

One answers asks from Ask Claude, one suggests on slide 2, one measures,
previews and proposes a change set on slide 3, and one suggests on the same
box as the slide 2 agent and stops early, to show an agent going idle. The
script makes a token for each and revokes them when it ends.

## Text measuring

Lines wrap using each font's real character widths, not a guess. The widths
come from open fonts with the same widths as the fonts decks use: Liberation
Sans for Arial and Helvetica, Liberation Serif for Times New Roman, Liberation
Mono for Courier New, Carlito for Calibri and Caladea for Cambria (to within
1/1000 em a letter), each in
regular, bold, italic and bold italic. Liberation and Carlito are under the
SIL Open Font License, Caladea under Apache 2.0. Only their widths are kept,
in `src/shared/fontWidths.ts`, made by `scripts/font-widths.ts` (which says
how to run it again and how it was checked against Microsoft's fonts).

Fonts with no open twin are measured with a stand-in scaled to their average
width, so their lines can be a few percent off: Verdana (DejaVu Sans), Tahoma,
Segoe UI, Trebuchet MS and Impact (Liberation Sans), Georgia and Garamond
(Liberation Serif), Consolas (Liberation Mono) and Arial Narrow (exactly 0.82
of Arial). Fonts Redline doesn't know are measured as Arial, which browsers
draw them with when they don't have them.

Lines break at spaces and after a hyphen inside a word, and a word too long
for a line breaks between letters, as browsers and PowerPoint do. Kerning and
ligatures are left out of the widths, and the editor turns them off too, so
what you see on the slide and while typing breaks where Redline says. The
export keeps those breaks and turns PowerPoint's own wrapping off.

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

Type a request in **Ask Claude**, in the Claude tab, such as "make this slide
punchier", and pick what it's about: the whole deck, the current slide or the
selected box. The request is saved with the deck, and a connected Claude
picks it up over MCP: `wait_for_request` waits up to 55 seconds for a new
one, `list_requests` lists them, `claim_request` tells people who's on it,
and `finish_request` marks it done with a note. Claude answers with ordinary
suggestions that carry the request's id, so they show under the request in
Ask Claude and say which request they're for in Suggestions. The
request itself never changes the deck; a person still accepts or rejects
each suggestion, and can close a request no one picked up.

Claude can't be woken by the server, so **Connect Claude** also has a prompt,
under **Have it answer Ask Claude requests**, that has it loop on
`wait_for_request`. Claude Code keeps looping until
you stop it; in the Claude app or ChatGPT it answers while that chat runs.

**Ask** picks who it's for: any agent, or one connected agent by name. An
agent only sees, waits for and can claim requests for it or for anyone;
claiming someone else's, or proposing with its id, is refused and says whose
it is. The card says who it's waiting for.

## Your own agents, and filtering suggestions

Redline has no accounts, so each browser keeps its own list of agents that are
**mine** (in localStorage). An agent becomes mine when you make its token in
**Connect Claude**, or when you click **Allow** for an app in this browser;
that page also suggests "<your name>'s Claude" once you've set your name in
the editor. The star beside each agent in **Connect Claude** marks or unmarks
it. Your agents come first, starred, in the Ask choice.

The Suggestions panel can show everyone's suggestions, only mine, or one
agent's, each with how many, and only the ones that touch the open slide.
The same filter decides which boxes are outlined on the canvas, and which
agents count toward the badges on the slide thumbnails (those keep counting
every slide, so you can still find suggestions elsewhere). When the filter
hides anything, the panel says "3 of 7 shown · Show all". The choice is
remembered in this browser.

## Source tables and the linter

Edit cells in the **Tables** tab. Select a box and use **Linked
numbers** in the inspector to tie a number to a cell. When a cell changes,
every slide using it is flagged in the **Checks** tab, with a button to put the new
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

The **Versions** tab saves a named copy of the deck: its slides and source
tables. Open a version to see its slides (the ones that differ from now are
outlined) and restore it. Redline also saves a version before each accepted
suggestion and before each restore, so both can be undone. It keeps the 20
latest automatic versions and every named one. Agents can't save or restore
versions.

**Compare versions** (or **Compare with now** on a version) puts any two versions, or a
version and the current deck, side by side, or as a before/after toggle. Added,
removed and changed boxes are outlined, each change is listed property by
property (old → new), and the agent suggestion behind it is named, with who
accepted it and when. The arrow keys step through only the slides that
changed. **Download report** saves the same comparison as one standalone HTML
file: every suggestion accepted or rejected in the range, with its agent,
summary, who decided and when, and each changed slide drawn before and after.
It opens in any browser and can be emailed or attached as it is.

**History** (in a slide's ⋯ menu, or **History of slide N** in the Versions
tab) shows one slide through the saved versions: only the versions where it
looks different, newest first, each with who saved it, when, and the accepted
suggestion that changed it. Tick one version to see it beside the slide as it
is now, or two to see them side by side, with changed boxes outlined. **Restore
this slide** puts back just that slide, in one transaction, after saving a
version, and leaves every other slide and the source tables as they are.

## Box history

Select a box and the **History** section in the Format tab shows who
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
transparency, pictures, backgrounds, speaker notes, slide transitions and
animations.
Each transition is written as PowerPoint writes it, with a fade (or the same
older transition) for versions of PowerPoint before it. Boxes Morph pairs get
the same "!!" name, so PowerPoint pairs the boxes Redline does.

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
  same box at once. Two suggestions for the same box or slide property
  accepted at the same moment on different screens don't mix: the server
  keeps the one that reached it first and puts the other back as pending,
  held as stale, so its agent is never told it went in.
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
  lost. If two people move the same slide or box at the same moment, or
  restore at the same moment, everyone sees the same one copy of it.
- **One look per box.** A box has one font, size, color and list style for
  all its text. Imports take the one most of the text uses, so mixed styles
  within a box (a bold word, a heading line above bullets) are lost.
- **Imports are close, not exact.** Tables and charts are skipped, and curved
  and elbow connectors come in as straight lines. The linter may flag
  imported text that overflows its box.
- **Text in stand-in fonts is measured closely, not exactly.** Verdana,
  Tahoma, Segoe UI, Trebuchet MS, Impact, Georgia, Garamond and Consolas
  have no open font with the same widths (see Text measuring), so their
  lines can be a few percent longer or shorter than drawn (Impact and
  Garamond italic up to about 15%). A viewer without a deck's font, or its
  open twin, sees a fallback font that may be wider or narrower than the
  lines were measured for. Kerning is left out, so text in PowerPoint, which
  kerns large text, can come out a little narrower than in Redline.
- **The text box you type in can wrap lists differently.** While you type,
  the browser wraps the text itself. In a list, a wrapped line of a nested
  paragraph starts at the first level there instead of under its own text,
  and in a centered or right-aligned list the box doesn't show the bullets,
  so those lines can break in other places until you click away. Plain text
  and the first level of a left-aligned list break where the slide does,
  except, rarely (about 1 paragraph in 350), a line that comes within a
  hundredth of a pixel of the edge, where Chrome's own rounding decides.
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
- `npm run bench` times the core parts on large decks,
  `npm run bench:diff -- <git ref>` times that ref against the working copy,
  and `npm run bench:compare -- <git ref>` checks that the two behave the
  same. See `bench/README.md` and `PERFORMANCE.md`.
