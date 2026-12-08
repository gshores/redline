import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { readDeck } from "../src/shared/deck";
import { addProposal, listProposals } from "../src/shared/proposals";
import {
  askAgent,
  CLAIM_IDLE_MS,
  claimRequest,
  closeRequest,
  finishRequest,
  isFor,
  listRequests,
  releaseAbandoned,
  reopenRequest,
} from "../src/shared/requests";
import { seedDemoDeck } from "../src/shared/seed";

const claude = { name: "Claude", color: "#f97316" };
const sam = { name: "Claude (Sam)", color: "#a855f7" };

function demo() {
  const doc = new Y.Doc();
  seedDemoDeck(doc);
  return doc;
}

describe("requests from the editor", () => {
  it("records what was asked, about what, and by whom", () => {
    const doc = demo();
    const slideId = readDeck(doc).slides[2].id;
    const request = askAgent(
      doc,
      "Make it punchier",
      { slideId, boxIds: ["b1"] },
      "Jordan",
    );
    expect(listRequests(doc)).toEqual([
      {
        id: request.id,
        text: "Make it punchier",
        scope: { slideId, boxIds: ["b1"] },
        askedBy: "Jordan",
        status: "open",
        createdAt: request.createdAt,
      },
    ]);
  });

  it("goes from open to claimed to done", () => {
    const doc = demo();
    const { id } = askAgent(doc, "Tighten the title", {}, "Jordan");
    expect(claimRequest(doc, id, claude)).toEqual({ ok: true });
    expect(listRequests(doc)[0]).toMatchObject({
      status: "claimed",
      claimedBy: claude,
    });
    // Claiming again is harmless, so an agent can retry.
    expect(claimRequest(doc, id, claude)).toEqual({ ok: true });
    expect(finishRequest(doc, id, claude, "Shortened it.")).toEqual({
      ok: true,
    });
    expect(listRequests(doc)[0]).toMatchObject({
      status: "done",
      note: "Shortened it.",
    });
    expect(claimRequest(doc, id, claude)).toEqual({
      ok: false,
      reason: "That request is already done.",
    });
  });

  it("keeps a second agent off a claimed request", () => {
    const doc = demo();
    const { id } = askAgent(doc, "Add a summary slide", {}, "Jordan");
    claimRequest(doc, id, claude);
    expect(claimRequest(doc, id, sam)).toEqual({
      ok: false,
      reason: "Claude is already working on it.",
    });
    expect(finishRequest(doc, id, sam)).toMatchObject({ ok: false });
    expect(listRequests(doc)[0].claimedBy).toEqual(claude);
    expect(claimRequest(doc, "nope", claude)).toEqual({
      ok: false,
      reason: "No such request.",
    });
  });

  it("can be for one agent, and only that agent can take it", () => {
    const doc = demo();
    const { id } = askAgent(doc, "Fix my slide", {}, "Sam", sam.name);
    const anyone = askAgent(doc, "Anything", {}, "Jordan");
    const find = (want: string) =>
      listRequests(doc).find((r) => r.id === want)!;
    const forSam = find(id);
    const forAnyone = find(anyone.id);
    expect(forSam.forAgent).toBe("Claude (Sam)");
    expect("forAgent" in forAnyone).toBe(false);
    expect(isFor(forSam, sam.name)).toBe(true);
    expect(isFor(forSam, claude.name)).toBe(false);
    expect(isFor(forAnyone, claude.name)).toBe(true);

    const refused = {
      ok: false,
      reason: "That request is for Claude (Sam), not Claude.",
    };
    expect(claimRequest(doc, id, claude)).toEqual(refused);
    expect(finishRequest(doc, id, claude)).toEqual(refused);
    expect(find(id).status).toBe("open");
    expect(claimRequest(doc, id, sam)).toEqual({ ok: true });
    expect(claimRequest(doc, anyone.id, claude)).toEqual({ ok: true });
  });

  it("lets a person close any request", () => {
    const doc = demo();
    const { id } = askAgent(doc, "Anything", {}, "Jordan");
    claimRequest(doc, id, claude);
    closeRequest(doc, id, "Riley");
    expect(listRequests(doc)[0]).toMatchObject({
      status: "done",
      note: "Closed by Riley.",
    });
  });

  it("links proposals to the request they answer", () => {
    const doc = demo();
    const { id } = askAgent(doc, "Add a slide", {}, "Jordan");
    addProposal(doc, claude, "New slide", { kind: "addSlide" }, id);
    addProposal(doc, claude, "Other", { kind: "addSlide" });
    // Both are made in the same millisecond, so their order isn't fixed.
    const answering = Object.fromEntries(
      listProposals(doc).map((p) => [p.summary, p.requestId]),
    );
    expect(answering).toEqual({ "New slide": id, Other: undefined });
  });

  it("never changes the deck", () => {
    const doc = demo();
    const before = JSON.stringify(readDeck(doc));
    const { id } = askAgent(doc, "Rewrite everything", {}, "Jordan");
    claimRequest(doc, id, claude);
    finishRequest(doc, id, claude, "Done.");
    const other = askAgent(doc, "And again", {}, "Jordan");
    closeRequest(doc, other.id, "Jordan");
    expect(JSON.stringify(readDeck(doc))).toBe(before);
    expect(listProposals(doc)).toEqual([]);
  });

  it("goes back in the queue once the agent on it has gone quiet", () => {
    const doc = demo();
    const now = 1_800_000_000_000;
    const busy = askAgent(doc, "Add a closing slide", {}, "Gabe");
    const quiet = askAgent(doc, "Add a thank-you slide", {}, "Gabe");
    const gone = askAgent(doc, "Fix the chart", {}, "Gabe");
    claimRequest(doc, busy.id, claude);
    claimRequest(doc, quiet.id, sam);
    claimRequest(doc, gone.id, { name: "Revoked", color: "#000000" });
    const lastActive = (name: string) =>
      name === claude.name
        ? now - CLAIM_IDLE_MS + 1
        : name === sam.name
          ? now - CLAIM_IDLE_MS
          : null;
    const before = Y.encodeStateVector(doc);
    releaseAbandoned(doc, lastActive, now);
    const status = Object.fromEntries(
      listRequests(doc).map((r) => [r.text, [r.status, r.claimedBy?.name]]),
    );
    expect(status).toEqual({
      "Add a closing slide": ["claimed", "Claude"],
      "Add a thank-you slide": ["open", undefined],
      "Fix the chart": ["open", undefined],
    });
    expect(listRequests(doc).find((r) => r.id === quiet.id)?.note).toBe(
      "Back in the queue: Claude (Sam) stopped working on it.",
    );
    // Another agent can take it now.
    expect(claimRequest(doc, quiet.id, claude)).toEqual({ ok: true });
    // Nothing to put back writes nothing.
    const after = Y.encodeStateVector(doc);
    releaseAbandoned(doc, () => now, now);
    expect(Y.encodeStateVector(doc)).toEqual(after);
    expect(after).not.toEqual(before);
  });

  it("can be asked again, for any agent to take", () => {
    const doc = demo();
    const { id } = askAgent(doc, "Punchier summary", {}, "Gabe");
    claimRequest(doc, id, claude);
    finishRequest(doc, id, claude, "Done.");
    reopenRequest(doc, id, "Jordan");
    expect(listRequests(doc)[0]).toMatchObject({
      status: "open",
      note: "Asked again by Jordan.",
    });
    expect(listRequests(doc)[0].claimedBy).toBeUndefined();
    expect(claimRequest(doc, id, sam)).toEqual({ ok: true });
  });
});
