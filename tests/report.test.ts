import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { currentVersion } from "../src/shared/compare";
import {
  addElement,
  addSlide,
  elementVersion,
  getElement,
  readDeck,
  setCell,
  updateElement,
} from "../src/shared/deck";
import {
  acceptProposal,
  addProposal,
  listProposals,
  rejectProposal,
} from "../src/shared/proposals";
import { formatTime, reviewReport } from "../src/shared/report";
import { seedDemoDeck } from "../src/shared/seed";
import { listVersions, saveVersion } from "../src/shared/versions";

const claude = { name: "Claude", color: "#f97316" };
const sam = { name: "Claude (Sam)", color: "#a855f7" };

beforeEach(() => vi.useFakeTimers({ now: new Date(2026, 11, 5, 9, 0) }));
afterEach(() => vi.useRealTimers());
const tick = () => vi.advanceTimersByTime(60_000);

// A start version, then one accepted and one rejected suggestion, a person's
// own edits, a new slide with a picture, and a source cell change.
function reviewedDeck() {
  const doc = new Y.Doc();
  seedDemoDeck(doc);
  saveVersion(doc, "Draft for Jordan", "Jordan");
  tick();
  const deck = readDeck(doc);
  const title = deck.slides[0].elements[0];
  const subtitle = deck.slides[0].elements[1];
  const version = elementVersion(getElement(doc, title.id)!);
  const accepted = addProposal(doc, claude, "Shorten the title", {
    kind: "updateElement",
    elementId: title.id,
    baseVersion: version,
    changes: { text: "FY2026 Review" },
  });
  const rejected = addProposal(doc, sam, "Make the <title> red", {
    kind: "updateElement",
    elementId: title.id,
    baseVersion: version,
    changes: { color: "#ff0000" },
  });
  tick();
  acceptProposal(doc, accepted.id, "Jordan");
  tick();
  rejectProposal(doc, rejected.id, "Priya");
  tick();
  updateElement(doc, subtitle.id, { y: 300 });
  const slideId = addSlide(doc);
  addElement(doc, slideId, {
    type: "image",
    src: "/api/images/abc.png",
    text: "",
  });
  setCell(doc, deck.tables[0].id, 1, 2, "4800000");
  tick();
  return { doc, title, subtitle, accepted, rejected };
}

function reportFor(doc: Y.Doc) {
  const from = listVersions(doc).find((v) => v.name === "Draft for Jordan")!;
  return reviewReport({
    deckName: "demo",
    from,
    to: currentVersion(readDeck(doc)),
    proposals: listProposals(doc),
    generatedAt: Date.now(),
    inlineImage: (src) =>
      src === "/api/images/abc.png" ? "data:image/png;base64,AAAA" : null,
  });
}

describe("review report", () => {
  it("lists every suggestion decided, who proposed it and who decided", () => {
    const { doc, accepted, rejected } = reviewedDeck();
    const html = reportFor(doc);
    const [a, r] = [accepted.id, rejected.id].map((id) =>
      listProposals(doc).find((p) => p.id === id)!,
    );

    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain("Review report: demo");
    expect(html).toContain("“Draft for Jordan” (saved by Jordan,");
    const rows = html.match(/<tr><td>.*<\/tr>/g)!;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain(formatTime(a.decidedAt!));
    expect(rows[0]).toContain(">Claude</b>");
    expect(rows[0]).toContain("Shorten the title");
    expect(rows[0]).toContain("accepted by Jordan");
    expect(rows[0]).toContain(formatTime(a.createdAt));
    expect(rows[1]).toContain(formatTime(r.decidedAt!));
    expect(rows[1]).toContain(">Claude (Sam)</b>");
    expect(rows[1]).toContain("rejected by Priya");
    // Agent text is escaped, not run.
    expect(rows[1]).toContain("Make the &lt;title&gt; red");
    expect(html).not.toContain("<title> red");
    expect(html).toContain("1 suggestion accepted, 1 rejected");
  });

  it("shows each changed slide before and after, with what changed and why", () => {
    const { doc } = reviewedDeck();
    const html = reportFor(doc);
    const slides = html.match(/<article class="slide[^]*?<\/article>/g)!;
    expect(slides).toHaveLength(2);

    const [first, added] = slides;
    expect(first).toContain("Slide 1");
    expect(first).toContain("<figcaption>Before</figcaption>");
    expect(first).toContain("<figcaption>After</figcaption>");
    expect(first.match(/<svg /g)).toHaveLength(2);
    expect(first).toContain(
      "text: &quot;FY2026 Business Review&quot; → &quot;FY2026 Review&quot;",
    );
    expect(first).toContain("y: 270 → 300");
    // The title change came from Claude's suggestion; the subtitle move
    // came from a person, so nothing is credited for it.
    expect(first.match(/Suggested by/g)).toHaveLength(1);
    expect(first).toMatch(
      /Text box &quot;FY2026 Business Review&quot;<\/b> changed[^]*Suggested by <b[^>]*>Claude<\/b>: “Shorten the title” · accepted by Jordan/,
    );
    // Changed boxes are outlined by the renderer on both sides.
    expect(first.match(/stroke="#d97706"/g)).toHaveLength(4);

    expect(added).toContain("added");
    expect(added).not.toContain("<figcaption>Before</figcaption>");
    expect(added).toContain('href="data:image/png;base64,AAAA"');

    expect(html).toContain("1 slide changed, 1 added, 0 removed, 0 moved");
    expect(html).toMatch(/Unchanged: slide 2, slide 3/);
    expect(html).toContain(
      "<b>Financials</b> changed<ul><li>C2: &quot;4600000&quot; → &quot;4800000&quot;</li>",
    );
  });

  it("escapes a status and leaves out a color that anyone could write in", () => {
    const { doc, accepted } = reviewedDeck();
    // Anyone with the deck open can write this into the shared map.
    const p = listProposals(doc).find((x) => x.id === accepted.id)!;
    doc.getMap("proposals").set(p.id, {
      ...p,
      status: "<img src=x onerror=alert(1)>",
      agent: { name: "Claude", color: "red;background:url(https://x.test)" },
    });
    const html = reportFor(doc);
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt; by Jordan");
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("x.test");
    expect(html).toContain('<b style="color:#a855f7">Claude (Sam)</b>');
  });

  it("leaves out suggestions decided outside the range", () => {
    const { doc } = reviewedDeck();
    saveVersion(doc, "After review", "Jordan");
    tick();
    const from = listVersions(doc).find((v) => v.name === "After review")!;
    const html = reviewReport({
      deckName: "demo",
      from: currentVersion(readDeck(doc)),
      to: from,
      proposals: listProposals(doc),
    });
    expect(html).toContain(
      "No suggestions were accepted or rejected in this range.",
    );
    expect(html).toContain("No slide changed.");
    expect(html).toContain("No source table changed.");
  });
});
