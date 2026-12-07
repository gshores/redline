import {
  decisionsBetween,
  describeChange,
  describeElement,
  diffDecks,
  diffHighlights,
  inTimeOrder,
  type ElementDiff,
  type SlideDiff,
  slideChanged,
  slidePosition,
  slideTitle,
  suggestionsByTarget,
  type TableDiff,
} from "./compare";
import { cellName, type Slide } from "./deck";
import type { Proposal } from "./proposals";
import { escapeXml as escape, renderSlideSvg } from "./render";
import type { Version } from "./versions";

export interface ReportInput {
  deckName: string;
  from: Version;
  to: Version;
  proposals: Proposal[];
  generatedAt?: number;
  // A picture's /api/images link as a data URL, so the file stands alone.
  inlineImage?: (src: string) => string | null;
}

export function formatTime(time: number): string {
  return new Date(time).toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function describeVersion(v: Version): string {
  if (v.id === "now") return `the current deck (${formatTime(v.createdAt)})`;
  return `“${escape(v.name)}” (saved by ${escape(v.savedBy)}, ${formatTime(v.createdAt)})`;
}

function plural(count: number, one: string, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

// Anyone with the deck open can write anything into a proposal, and escaping
// alone would still let a color carry other styles into the page.
function agentName(p: Proposal): string {
  const style = /^#[0-9a-f]{6}$/i.test(p.agent.color)
    ? ` style="color:${p.agent.color}"`
    : "";
  return `<b${style}>${escape(p.agent.name)}</b>`;
}

function decision(p: Proposal): string {
  const when = p.decidedAt ? `, ${formatTime(p.decidedAt)}` : "";
  return `${escape(p.status)} by ${escape(p.decidedBy ?? "someone")}${when}`;
}

function suggestedBy(suggestions: Proposal[] | undefined): string {
  return (suggestions ?? [])
    .map(
      (p) =>
        `<div class="by">Suggested by ${agentName(p)}: “${escape(p.summary)}” · ${decision(p)}</div>`,
    )
    .join("");
}

function render(
  slide: Slide,
  highlights: Record<string, string>,
  inlineImage: ReportInput["inlineImage"],
): string {
  const pictures = inlineImage
    ? {
        ...slide,
        elements: slide.elements.map((el) =>
          el.type === "image" && el.src
            ? { ...el, src: inlineImage(el.src) ?? el.src }
            : el,
        ),
      }
    : slide;
  return renderSlideSvg(pictures, { highlights });
}

function elementChange(
  el: ElementDiff,
  byTarget: Map<string, Proposal[]>,
): string {
  const box = describeElement(el.kind === "added" ? el.after : el.before);
  const details =
    el.kind === "changed"
      ? `<ul>${el.changes.map((c) => `<li>${escape(describeChange(c))}</li>`).join("")}</ul>`
      : "";
  return `<li class="${el.kind}"><b>${escape(box)}</b> ${el.kind}${details}${suggestedBy(byTarget.get(el.id))}</li>`;
}

function slideSection(
  slide: SlideDiff,
  byTarget: Map<string, Proposal[]>,
  inlineImage: ReportInput["inlineImage"],
): string {
  const highlights = diffHighlights(slide);
  const figures = [
    slide.before
      ? `<figure><figcaption>Before</figcaption>${render(slide.before, highlights.before, inlineImage)}</figure>`
      : "",
    slide.after
      ? `<figure><figcaption>After</figcaption>${render(slide.after, highlights.after, inlineImage)}</figure>`
      : "",
  ].join("");
  const status = [
    slide.kind === "unchanged" ? "" : slide.kind,
    slide.moved ? "moved" : "",
  ]
    .filter(Boolean)
    .join(", ");
  const title = slideTitle(slide.after ?? slide.before);
  // A whole slide added or removed is shown by its picture; listing every
  // box on it again says nothing more.
  const boxes =
    slide.kind === "changed"
      ? slide.elements.map((el) => elementChange(el, byTarget)).join("")
      : "";
  const fields = slide.changes
    .map((c) => `<li class="changed">Slide ${escape(describeChange(c))}</li>`)
    .join("");
  const list =
    boxes || fields ? `<ul class="changes">${fields}${boxes}</ul>` : "";
  return `<article class="slide ${slide.kind}">
<h3>${escape(slidePosition(slide))} <span class="status">${status}</span>${title ? ` <span class="title">${escape(title)}</span>` : ""}</h3>
${suggestedBy(byTarget.get(slide.id))}
<div class="pair">${figures}</div>
${list}
</article>`;
}

function tableSection(table: TableDiff): string {
  const renamed = table.renamedFrom
    ? ` (renamed from “${escape(table.renamedFrom)}”)`
    : "";
  const cells = table.cells
    .map(
      (c) =>
        `<li>${cellName(c.row, c.col)}: ${escape(JSON.stringify(c.before))} → ${escape(JSON.stringify(c.after))}</li>`,
    )
    .join("");
  return `<li><b>${escape(table.name)}</b> ${table.kind}${renamed}${cells ? `<ul>${cells}</ul>` : ""}</li>`;
}

function summary(
  slides: SlideDiff[],
  tables: TableDiff[],
  decided: Proposal[],
) {
  const count = (kind: SlideDiff["kind"]) =>
    slides.filter((s) => s.kind === kind).length;
  const boxes = slides
    .filter((s) => s.kind === "changed")
    .reduce((n, s) => n + s.elements.length, 0);
  const accepted = decided.filter((p) => p.status === "accepted").length;
  const parts = [
    `${plural(count("changed"), "slide")} changed`,
    `${count("added")} added`,
    `${count("removed")} removed`,
    `${slides.filter((s) => s.moved).length} moved`,
  ];
  return `<ul class="summary">
<li>${parts.join(", ")}</li>
<li>${plural(boxes, "box", "boxes")} added, removed or changed on slides that stayed</li>
<li>${plural(accepted, "suggestion")} accepted, ${decided.length - accepted} rejected</li>
<li>${plural(tables.length, "source table")} changed</li>
</ul>`;
}

// A standalone HTML page of everything that changed between two versions:
// each changed slide before and after, drawn by the one renderer, what
// changed on it, and the agents' suggestions decided in between.
export function reviewReport(input: ReportInput): string {
  const [from, to] = inTimeOrder(input.from, input.to);
  const diff = diffDecks(from.deck, to.deck);
  const decided = decisionsBetween(input.proposals, from, to);
  const byTarget = suggestionsByTarget(decided);
  const changed = diff.slides.filter(slideChanged);
  const unchanged = diff.slides.filter((s) => !slideChanged(s));
  const untimed = input.proposals.filter(
    (p) => p.status !== "pending" && p.decidedAt === undefined,
  ).length;

  const decisions = decided.length
    ? `<table class="decisions">
<tr><th>Decided</th><th>Agent</th><th>Suggestion</th><th>Decision</th><th>Proposed</th></tr>
${decided
  .map(
    (p) =>
      `<tr><td>${formatTime(p.decidedAt!)}</td><td>${agentName(p)}</td><td>${escape(p.summary)}</td><td class="${escape(p.status)}">${escape(p.status)} by ${escape(p.decidedBy ?? "someone")}</td><td>${formatTime(p.createdAt)}</td></tr>`,
  )
  .join("\n")}
</table>`
    : `<p>No suggestions were accepted or rejected in this range.</p>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Review report: ${escape(input.deckName)}</title>
<style>
body { font: 14px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif; color: #111827; max-width: 1100px; margin: 32px auto; padding: 0 24px; }
h1 { margin-bottom: 4px; }
.range, .note { color: #4b5563; }
table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #e5e7eb; vertical-align: top; }
td.accepted { color: #15803d; }
td.rejected { color: #b91c1c; }
.slide { border: 1px solid #e5e7eb; border-radius: 8px; padding: 12px 16px; margin: 16px 0; break-inside: avoid; }
.slide h3 { margin: 0 0 8px; }
.status { font-size: 12px; font-weight: 600; text-transform: uppercase; color: #b45309; }
.slide.added .status { color: #15803d; }
.slide.removed .status { color: #b91c1c; }
.title { font-weight: 400; color: #6b7280; }
.pair { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
figure { margin: 0; }
figcaption { font-size: 12px; color: #6b7280; }
figure svg { display: block; width: 100%; height: auto; border: 1px solid #d1d5db; }
.changes li.added > b { color: #15803d; }
.changes li.removed > b { color: #b91c1c; }
.changes li.changed > b { color: #b45309; }
.by { font-size: 13px; color: #374151; }
</style>
</head>
<body>
<h1>Review report: ${escape(input.deckName)}</h1>
<p class="range">From ${describeVersion(from)} to ${describeVersion(to)}. Made by Redline on ${formatTime(input.generatedAt ?? Date.now())}.</p>
${summary(diff.slides, diff.tables, decided)}
<h2>Suggestions decided</h2>
${decisions}
<p class="note">Agents can only suggest. A change with no suggestion under it was made by a person in the editor; Redline doesn't record which person.${untimed ? ` ${plural(untimed, "older decision")} from before Redline recorded decision times ${untimed === 1 ? "isn't" : "aren't"} listed.` : ""}</p>
<h2>Slides</h2>
${changed.length ? changed.map((s) => slideSection(s, byTarget, input.inlineImage)).join("\n") : "<p>No slide changed.</p>"}
${unchanged.length ? `<p class="note">Unchanged: ${unchanged.map((s) => `slide ${s.afterIndex! + 1}`).join(", ")}.</p>` : ""}
<h2>Source tables</h2>
${diff.tables.length ? `<ul>${diff.tables.map(tableSection).join("")}</ul>` : "<p>No source table changed.</p>"}
</body>
</html>
`;
}
