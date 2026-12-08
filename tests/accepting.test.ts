import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  addElement,
  addSlide,
  elementVersion,
  getElement,
  readDeck,
  setAnimations,
  setBackground,
  setTransition,
  updateElement,
} from "../src/shared/deck";
import { animationsWithDefaults } from "../src/shared/animations";
import { touchedSlides } from "../src/shared/preview";
import {
  acceptProposal,
  addProposal,
  getProposal,
  type ProposalOp,
  type ProposedChange,
  proposalsMap,
  rejectProposal,
  reviseProposal,
  staleReason,
  watchAccepts,
  withdrawProposal,
} from "../src/shared/proposals";
import { transitionWithDefaults } from "../src/shared/transitions";

const claude = { name: "Claude", color: "#f97316" };
const sam = { name: "Sam", color: "#a855f7" };

function deck(slideCount = 1) {
  const doc = new Y.Doc();
  const slideIds = Array.from({ length: slideCount }, () => addSlide(doc));
  const boxId =
    addElement(doc, slideIds[0], { type: "text", text: "Old" }) ?? "";
  const version = () => elementVersion(getElement(doc, boxId)!);
  return { doc, slideId: slideIds[0], slideIds, boxId, version };
}

const steps = (...elementIds: string[]) =>
  animationsWithDefaults(
    elementIds.map((elementId) => ({ elementId, effect: "fade" })),
  );

describe("slide-wide edits are held like box edits", () => {
  it("holds an agent's animations after a person changed the slide's", () => {
    const { doc, slideId, boxId } = deck();
    const p = addProposal(doc, claude, "Animate", {
      kind: "setAnimations",
      slideId,
      animations: steps(boxId, boxId),
    });
    // The person adds their own step before anyone decides.
    setAnimations(doc, slideId, steps(boxId));
    expect(acceptProposal(doc, p.id, "Alex")).toEqual({
      ok: false,
      reason:
        "Someone changed the slide's animations after the agent read them.",
    });
    expect(readDeck(doc).slides[0].animations).toHaveLength(1);
    // Apply anyway still works.
    expect(acceptProposal(doc, p.id, "Alex", { overrideStale: true }).ok).toBe(
      true,
    );
    expect(readDeck(doc).slides[0].animations).toHaveLength(2);
  });

  const cases: [
    string,
    (slideId: string) => ProposalOp,
    (d: Y.Doc, slideId: string) => void,
  ][] = [
    [
      "transition",
      (slideId) => ({
        kind: "setTransition",
        slideId,
        transition: transitionWithDefaults({ type: "push" }),
      }),
      (d, slideId) =>
        setTransition(d, slideId, transitionWithDefaults({ type: "fade" })),
    ],
    [
      "background",
      (slideId) => ({ kind: "setBackground", slideId, color: "#f8fafc" }),
      (d, slideId) => setBackground(d, slideId, "#fff7ed"),
    ],
  ];
  it.each(cases)(
    "holds an agent's %s after a person changed it",
    (name, op, personEdit) => {
      const { doc, slideId } = deck();
      const p = addProposal(doc, claude, name, op(slideId));
      expect(staleReason(doc, p.op)).toBeNull();
      personEdit(doc, slideId);
      expect(staleReason(doc, p.op)).toBe(
        `Someone changed the slide's ${name} after the agent read it.`,
      );
      expect(acceptProposal(doc, p.id, "Alex").ok).toBe(false);
    },
  );

  it("still accepts a slide-wide edit proposed before versions were kept", () => {
    const { doc, slideId } = deck();
    const p = addProposal(doc, claude, "Bg", {
      kind: "setBackground",
      slideId,
      color: "#000000",
    });
    expect(p.op).toHaveProperty("baseVersion");
    proposalsMap(doc).set(p.id, {
      ...p,
      op: { kind: "setBackground", slideId, color: "#000000" },
    });
    setBackground(doc, slideId, "#fff7ed");
    expect(acceptProposal(doc, p.id, "Alex").ok).toBe(true);
    expect(readDeck(doc).slides[0].background).toBe("#000000");
  });
});

describe("two people accepting different proposals at once", () => {
  // The sync server and two editors, each with a copy of the deck.
  function network(setUp: (hub: Y.Doc) => void) {
    const hub = new Y.Doc();
    setUp(hub);
    watchAccepts(hub);
    const copy = () => {
      const d = new Y.Doc();
      Y.applyUpdate(d, Y.encodeStateAsUpdate(hub));
      return d;
    };
    const send = (from: Y.Doc, to: Y.Doc) =>
      Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)));
    return { hub, a: copy(), b: copy(), send };
  }

  function race(second: "a" | "b") {
    const { doc: base, boxId, version } = deck();
    let p = "";
    let q = "";
    const net = network((hub) => {
      Y.applyUpdate(hub, Y.encodeStateAsUpdate(base));
      p = addProposal(hub, claude, "(A)", {
        kind: "updateElement",
        elementId: boxId,
        baseVersion: version(),
        changes: { text: "(A)" },
      }).id;
      q = addProposal(hub, sam, "(B) in red", {
        kind: "updateElement",
        elementId: boxId,
        baseVersion: version(),
        changes: { text: "(B)", color: "#b91c1c" },
      }).id;
    });
    const { hub, a, b, send } = net;
    // Each accepts on their own screen before seeing the other's.
    expect(acceptProposal(a, p, "Alex").ok).toBe(true);
    expect(acceptProposal(b, q, "Jordan").ok).toBe(true);
    const [first, last] = second === "b" ? [a, b] : [b, a];
    send(first, hub);
    send(last, hub);
    // Agents read the server's copy, which never shows the loser accepted.
    const loser = second === "b" ? q : p;
    expect(getProposal(hub, loser)?.status).toBe("pending");
    send(hub, a);
    send(hub, b);
    return { ...net, p, q, boxId };
  }

  it("keeps the first accept whole and holds the second", () => {
    const { hub, a, b, p, q, boxId } = race("b");
    for (const d of [hub, a, b]) {
      expect(getElement(d, boxId)).toMatchObject({ text: "(A)" });
      expect(getElement(d, boxId)?.color).not.toBe("#b91c1c");
      expect(getProposal(d, p)?.status).toBe("accepted");
      expect(getProposal(d, q)?.status).toBe("pending");
      expect(staleReason(d, getProposal(d, q)!.op)).toBe(
        "Someone changed the box after the agent read it.",
      );
    }
    expect(readDeck(a)).toEqual(readDeck(hub));
    expect(readDeck(b)).toEqual(readDeck(hub));
  });

  it("keeps all of the first accept when it changed more", () => {
    const { hub, a, b, p, q, boxId } = race("a");
    for (const d of [hub, a, b]) {
      expect(getElement(d, boxId)).toMatchObject({
        text: "(B)",
        color: "#b91c1c",
      });
      expect(getProposal(d, q)?.status).toBe("accepted");
      expect(getProposal(d, p)?.status).toBe("pending");
    }
  });

  it("takes back the whole of a losing change set", () => {
    const { doc: base, slideId, boxId, version } = deck();
    let p = "";
    let q = "";
    const { hub, a, b, send } = network((hub) => {
      Y.applyUpdate(hub, Y.encodeStateAsUpdate(base));
      p = addProposal(hub, claude, "Delete", {
        kind: "deleteElement",
        elementId: boxId,
        baseVersion: version(),
      }).id;
      q = addProposal(hub, sam, "Animate and add a slide", {
        kind: "changeSet",
        ops: [
          { kind: "setAnimations", slideId, animations: steps(boxId) },
          { kind: "setBackground", slideId, color: "#000000" },
          {
            kind: "updateElement",
            elementId: boxId,
            baseVersion: version(),
            changes: { text: "New" },
          },
          { kind: "addSlide" },
        ],
      }).id;
    });
    expect(acceptProposal(b, q, "Jordan").ok).toBe(true);
    expect(acceptProposal(a, p, "Alex").ok).toBe(true);
    send(a, hub);
    send(b, hub);
    send(hub, a);
    send(hub, b);
    for (const d of [hub, a, b]) {
      const { slides } = readDeck(d);
      expect(slides).toHaveLength(1);
      expect(slides[0].elements).toHaveLength(0);
      expect(slides[0].animations).toHaveLength(0);
      expect(slides[0].background).toBe("#ffffff");
      expect(getProposal(d, q)?.status).toBe("pending");
    }
  });

  it("puts back a deleted box when the delete lost", () => {
    const { doc: base, boxId, version } = deck();
    let p = "";
    let q = "";
    const { hub, a, b, send } = network((hub) => {
      Y.applyUpdate(hub, Y.encodeStateAsUpdate(base));
      p = addProposal(hub, claude, "Rename", {
        kind: "updateElement",
        elementId: boxId,
        baseVersion: version(),
        changes: { text: "Kept" },
      }).id;
      q = addProposal(hub, sam, "Delete", {
        kind: "deleteElement",
        elementId: boxId,
        baseVersion: version(),
      }).id;
    });
    acceptProposal(a, p, "Alex");
    acceptProposal(b, q, "Jordan");
    send(a, hub);
    send(b, hub);
    send(hub, a);
    send(hub, b);
    for (const d of [hub, a, b]) {
      expect(getElement(d, boxId)?.text).toBe("Kept");
      expect(getProposal(d, q)?.status).toBe("pending");
    }
  });

  it("leaves an accept made after seeing the other one alone", () => {
    const { doc: base, slideId, boxId } = deck();
    let p = "";
    let q = "";
    const { hub, a, b, send } = network((hub) => {
      Y.applyUpdate(hub, Y.encodeStateAsUpdate(base));
      const animate = (who: typeof claude, n: number) =>
        addProposal(hub, who, `${n} steps`, {
          kind: "setAnimations",
          slideId,
          animations: steps(...Array(n).fill(boxId)),
        }).id;
      p = animate(claude, 1);
      q = animate(sam, 2);
    });
    acceptProposal(a, p, "Alex");
    send(a, hub);
    send(hub, b);
    // Jordan saw Alex's accept, so it's a deliberate override.
    expect(acceptProposal(b, q, "Jordan").ok).toBe(false);
    expect(acceptProposal(b, q, "Jordan", { overrideStale: true }).ok).toBe(
      true,
    );
    send(b, hub);
    expect(getProposal(hub, q)?.status).toBe("accepted");
    expect(readDeck(hub).slides[0].animations).toHaveLength(2);
  });

  it("puts deleted boxes back in their places", () => {
    let slideId = "";
    let ids: string[] = [];
    let p = "";
    let q = "";
    const { hub, a, b, send } = network((hub) => {
      slideId = addSlide(hub);
      ids = ["a", "X", "b", "Y", "c"].map(
        (text) => addElement(hub, slideId, { type: "text", text }) ?? "",
      );
      const version = (id: string) => elementVersion(getElement(hub, id)!);
      p = addProposal(hub, claude, "Red Y", {
        kind: "updateElement",
        elementId: ids[3],
        baseVersion: version(ids[3]),
        changes: { color: "#ff0000" },
      }).id;
      q = addProposal(hub, sam, "Delete X and Y", {
        kind: "changeSet",
        ops: [ids[1], ids[3]].map((elementId) => ({
          kind: "deleteElement" as const,
          elementId,
          baseVersion: version(elementId),
        })),
      }).id;
    });
    acceptProposal(a, p, "Alex");
    acceptProposal(b, q, "Jordan");
    send(a, hub);
    send(b, hub);
    expect(getProposal(hub, q)?.status).toBe("pending");
    // Box order is stacking order, so it has to come back as it was.
    expect(readDeck(hub).slides[0].elements.map((el) => el.text)).toEqual([
      "a",
      "X",
      "b",
      "Y",
      "c",
    ]);
  });

  it("puts back the transition a losing accept replaced", () => {
    let slideId = "";
    let p = "";
    let q = "";
    const fade = transitionWithDefaults({ type: "fade" });
    const { hub, a, b, send } = network((hub) => {
      slideId = addSlide(hub);
      setTransition(hub, slideId, fade);
      p = addProposal(hub, claude, "Push in", {
        kind: "setTransition",
        slideId,
        transition: transitionWithDefaults({ type: "push" }),
      }).id;
      q = addProposal(hub, sam, "Push in and go dark", {
        kind: "changeSet",
        ops: [
          {
            kind: "setTransition",
            slideId,
            transition: transitionWithDefaults({ type: "wipe" }),
          },
          { kind: "setBackground", slideId, color: "#0f172a" },
        ],
      }).id;
    });
    acceptProposal(a, p, "Alex");
    acceptProposal(b, q, "Jordan");
    send(a, hub);
    send(b, hub);
    expect(getProposal(hub, q)?.status).toBe("pending");
    const slide = readDeck(hub).slides[0];
    expect(slide.transition.type).toBe("push");
    expect(slide.background).toBe("#ffffff");
    // Held as stale, so it can't go in over the winner by accident.
    expect(staleReason(hub, getProposal(hub, q)!.op)).toMatch(/transition/);
  });

  it("keeps the winner's animation on the box it added", () => {
    let slideId = "";
    let p = "";
    let q = "";
    const { hub, a, b, send } = network((hub) => {
      slideId = addSlide(hub);
      const boxId = addElement(hub, slideId, { type: "text", text: "x" });
      p = addProposal(hub, claude, "Add and animate", {
        kind: "changeSet",
        ops: [
          {
            kind: "addElement",
            slideId,
            ref: "new",
            element: { type: "text", text: "New" },
          },
          { kind: "setAnimations", slideId, animations: steps("new") },
        ],
      }).id;
      q = addProposal(hub, sam, "Animate", {
        kind: "setAnimations",
        slideId,
        animations: steps(boxId ?? ""),
      }).id;
    });
    acceptProposal(a, p, "Alex");
    acceptProposal(b, q, "Jordan");
    send(a, hub);
    send(b, hub);
    expect(getProposal(hub, q)?.status).toBe("pending");
    const slide = readDeck(hub).slides[0];
    const added = slide.elements.find((el) => el.text === "New");
    expect(slide.animations.map((step) => step.elementId)).toEqual([added?.id]);
  });

  it("also takes back an accept built on the one taken back", () => {
    let x = "";
    let y = "";
    let w = "";
    let l = "";
    const { hub, a, b, send } = network((hub) => {
      const slideId = addSlide(hub);
      x = addElement(hub, slideId, { type: "text", text: "X" }) ?? "";
      y = addElement(hub, slideId, { type: "text", text: "Y" }) ?? "";
      const version = (id: string) => elementVersion(getElement(hub, id)!);
      w = addProposal(hub, claude, "W", {
        kind: "updateElement",
        elementId: y,
        baseVersion: version(y),
        changes: { text: "W" },
      }).id;
      l = addProposal(hub, sam, "L", {
        kind: "changeSet",
        ops: [y, x].map((elementId) => ({
          kind: "updateElement" as const,
          elementId,
          baseVersion: version(elementId),
          changes: { text: "L" },
        })),
      }).id;
    });
    acceptProposal(a, w, "Alex");
    acceptProposal(b, l, "Jordan");
    // Jordan goes on to accept another edit to X before hearing back.
    const q = addProposal(b, claude, "Q", {
      kind: "updateElement",
      elementId: x,
      baseVersion: elementVersion(getElement(b, x)!),
      changes: { text: "Q" },
    }).id;
    expect(acceptProposal(b, q, "Jordan").ok).toBe(true);
    send(a, hub);
    send(b, hub);
    expect(getProposal(hub, l)?.status).toBe("pending");
    expect(getProposal(hub, q)?.status).toBe("pending");
    expect(getElement(hub, x)?.text).toBe("X");
    expect(getElement(hub, y)?.text).toBe("W");
  });

  it("isn't stopped by entries that claim each other", () => {
    const { doc: base, boxId, version } = deck();
    let p = "";
    let q = "";
    const { hub, a, b, send } = network((hub) => {
      Y.applyUpdate(hub, Y.encodeStateAsUpdate(base));
      p = addProposal(hub, claude, "(A)", {
        kind: "updateElement",
        elementId: boxId,
        baseVersion: version(),
        changes: { text: "(A)" },
      }).id;
      q = addProposal(hub, sam, "(B)", {
        kind: "updateElement",
        elementId: boxId,
        baseVersion: version(),
        changes: { text: "(B)" },
      }).id;
    });
    acceptProposal(a, p, "Alex");
    acceptProposal(b, q, "Jordan");
    // A broken client marks two accepts as built on each other.
    const accepted = getProposal(b, q)!;
    for (const [id, other] of [
      [q, "x"],
      ["x", q],
    ])
      proposalsMap(b).set(id, {
        ...accepted,
        id,
        basis: { [`box ${boxId}`]: "", other },
      });
    send(a, hub);
    send(b, hub);
    expect(getProposal(hub, p)?.status).toBe("accepted");
    expect(getElement(hub, boxId)?.text).toBe("(A)");
  });
});

describe("an accept racing another decision", () => {
  // The sync server, running watchAccepts, and people's editors with fixed
  // client ids, since Yjs settles two writes to one key by client id.
  function server() {
    const hub = new Y.Doc();
    hub.clientID = 1000;
    const slideId = addSlide(hub);
    const boxId = addElement(hub, slideId, { type: "text", text: "Old" }) ?? "";
    watchAccepts(hub);
    const person = (clientID: number) => {
      const d = new Y.Doc();
      d.clientID = clientID;
      pull(d);
      return d;
    };
    const push = (from: Y.Doc) =>
      Y.applyUpdate(hub, Y.encodeStateAsUpdate(from, Y.encodeStateVector(hub)));
    const pull = (to: Y.Doc) =>
      Y.applyUpdate(to, Y.encodeStateAsUpdate(hub, Y.encodeStateVector(to)));
    const update = (changes: Record<string, unknown>, who = claude) =>
      addProposal(hub, who, "Edit", {
        kind: "updateElement",
        elementId: boxId,
        baseVersion: elementVersion(getElement(hub, boxId)!),
        changes,
      }).id;
    const text = (d: Y.Doc) => getElement(d, boxId)?.text;
    return { hub, slideId, boxId, person, push, pull, update, text };
  }

  it.each([
    [1, 2, "accept first"],
    [2, 1, "accept first"],
    [1, 2, "reject first"],
    [2, 1, "reject first"],
  ])(
    "records an accept a reject raced as accepted (ids %i and %i, %s)",
    (annId, bobId, order) => {
      const { hub, person, push, pull, update, text } = server();
      const p = update({ text: "New" });
      const ann = person(annId);
      const bob = person(bobId);
      acceptProposal(ann, p, "Ann");
      rejectProposal(bob, p, "Bob", "No");
      if (order === "accept first") {
        push(ann);
        push(bob);
      } else {
        push(bob);
        push(ann);
      }
      pull(ann);
      pull(bob);
      for (const d of [hub, ann, bob]) {
        expect(text(d)).toBe("New");
        expect(getProposal(d, p)).toMatchObject({
          status: "accepted",
          decidedBy: "Ann",
        });
        expect(getProposal(d, p)?.note).toBeUndefined();
      }
      // Nobody can now reject it, or accept it again.
      expect(rejectProposal(bob, p, "Bob").ok).toBe(false);
    },
  );

  it("records an accept the agent's withdraw raced as accepted", () => {
    const { hub, person, push, pull, update, text } = server();
    const p = update({ text: "New" });
    const ann = person(1);
    acceptProposal(ann, p, "Ann");
    expect(withdrawProposal(hub, p, claude).ok).toBe(true);
    push(ann);
    pull(ann);
    for (const d of [hub, ann]) {
      expect(text(d)).toBe("New");
      expect(getProposal(d, p)?.status).toBe("accepted");
    }
  });

  it("doesn't apply a revision made while the version before was accepted", () => {
    const { hub, slideId, person, push, pull } = server();
    const add: ProposalOp = {
      kind: "addElement",
      slideId,
      element: { type: "text", text: "Added" },
    };
    const p = addProposal(hub, claude, "Add", add).id;
    const ann = person(1);
    acceptProposal(ann, p, "Ann");
    const v2 = reviseProposal(hub, claude, p, "Add v2", add);
    if (!v2.ok) throw new Error(v2.reason);
    push(ann);
    const bob = person(2);
    for (const d of [hub, bob]) {
      expect(getProposal(d, p)?.status).toBe("accepted");
      expect(getProposal(d, v2.proposal.id)).toMatchObject({
        status: "withdrawn",
        note: "The version it revises was accepted at the same moment.",
      });
    }
    expect(acceptProposal(bob, v2.proposal.id, "Bob")).toEqual({
      ok: false,
      reason: "Already withdrawn.",
    });
    pull(ann);
    const added = (d: Y.Doc) =>
      readDeck(d).slides[0].elements.filter((el) => el.text === "Added");
    expect(added(hub)).toHaveLength(1);
  });

  it("takes back one of two versions of a proposal accepted at once", () => {
    const { hub, slideId, person, push, pull } = server();
    const add: ProposalOp = {
      kind: "addElement",
      slideId,
      element: { type: "text", text: "Added" },
    };
    const p = addProposal(hub, claude, "Add", add).id;
    const ann = person(1);
    const v2 = reviseProposal(hub, claude, p, "Add v2", add);
    if (!v2.ok) throw new Error(v2.reason);
    const bob = person(2);
    // Ann still sees the first version, Bob the second.
    acceptProposal(ann, p, "Ann");
    expect(acceptProposal(bob, v2.proposal.id, "Bob").ok).toBe(true);
    push(ann);
    push(bob);
    pull(ann);
    pull(bob);
    for (const d of [hub, ann, bob]) {
      expect(
        readDeck(d).slides[0].elements.filter((el) => el.text === "Added"),
      ).toHaveLength(1);
      expect(getProposal(d, p)?.status).toBe("accepted");
      expect(getProposal(d, v2.proposal.id)?.status).toBe("withdrawn");
    }
  });

  it("takes back a second accept of a loser that arrives after the first", () => {
    const { hub, slideId, boxId, person, push } = server();
    const w = addProposal(hub, claude, "W", {
      kind: "updateElement",
      elementId: boxId,
      baseVersion: elementVersion(getElement(hub, boxId)!),
      changes: { text: "W" },
    }).id;
    const p = addProposal(hub, sam, "P", {
      kind: "changeSet",
      ops: [
        {
          kind: "updateElement",
          elementId: boxId,
          baseVersion: elementVersion(getElement(hub, boxId)!),
          changes: { color: "#ff0000" },
        },
        { kind: "addElement", slideId, element: { type: "text", text: "P" } },
      ],
    }).id;
    const wendy = person(3);
    const ann = person(2);
    const bob = person(1);
    acceptProposal(wendy, w, "Wendy");
    acceptProposal(ann, p, "Ann");
    acceptProposal(bob, p, "Bob");
    push(wendy);
    push(ann);
    push(bob);
    const slide = readDeck(hub).slides[0];
    expect(getProposal(hub, p)?.status).toBe("pending");
    expect(slide.elements.map((el) => el.text)).toEqual(["W"]);
    expect(slide.elements[0].color).not.toBe("#ff0000");
  });
});

describe("taking back a late accept", () => {
  function setUp() {
    const hub = new Y.Doc();
    hub.clientID = 1000;
    const slideId = addSlide(hub);
    const boxId = addElement(hub, slideId, { type: "text", text: "Old" }) ?? "";
    watchAccepts(hub);
    const offline = new Y.Doc();
    offline.clientID = 1;
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(hub));
    const update = (doc: Y.Doc, who: typeof claude, text: string) =>
      addProposal(doc, who, text, {
        kind: "updateElement",
        elementId: boxId,
        baseVersion: elementVersion(getElement(doc, boxId)!),
        changes: { text },
      }).id;
    const reconnect = () =>
      Y.applyUpdate(
        hub,
        Y.encodeStateAsUpdate(offline, Y.encodeStateVector(hub)),
      );
    return { hub, offline, boxId, update, reconnect };
  }

  it("keeps what a person wrote over the winner since", () => {
    const { hub, offline, boxId, update, reconnect } = setUp();
    const a = update(hub, claude, "A");
    const b = update(hub, sam, "B");
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(hub));
    acceptProposal(offline, b, "Olu");
    acceptProposal(hub, a, "Alex");
    updateElement(hub, boxId, { text: "Pat typed this" });
    reconnect();
    expect(getProposal(hub, b)?.status).toBe("pending");
    expect(getElement(hub, boxId)?.text).toBe("Pat typed this");
  });

  it("applies again the accepts built on the winner since", () => {
    const { hub, offline, boxId, update, reconnect } = setUp();
    const p1 = update(hub, claude, "P1");
    const p2 = update(hub, sam, "P2");
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(hub));
    acceptProposal(offline, p2, "Olga");
    acceptProposal(hub, p1, "Ann");
    const p4 = update(hub, claude, "P4");
    acceptProposal(hub, p4, "Bob");
    reconnect();
    expect(getProposal(hub, p2)?.status).toBe("pending");
    expect(getProposal(hub, p4)?.status).toBe("accepted");
    expect(getElement(hub, boxId)?.text).toBe("P4");
    expect(hub.getMap("lastAccepted").get(`box ${boxId}`)).toBe(p4);
  });
});

// Found by tests/properties.test.ts: Yjs keeps one of two records written
// at once, and before this the deck could keep a rejected proposal's edit.
describe("two people deciding the same proposal at once", () => {
  // The server and two editors, given client ids so each order of the two
  // records being kept is tried.
  function race(ids: [number, number]) {
    const { doc: base, slideId, boxId, version } = deck();
    const hub = new Y.Doc();
    Y.applyUpdate(hub, Y.encodeStateAsUpdate(base));
    const p = addProposal(hub, claude, "Bold title and a note", {
      kind: "changeSet",
      ops: [
        {
          kind: "updateElement",
          elementId: boxId,
          baseVersion: version(),
          changes: { text: "New", bold: true },
        },
        { kind: "addElement", slideId, element: { type: "rect" } },
      ],
    }).id;
    watchAccepts(hub);
    const [a, b] = ids.map((id) => {
      const d = new Y.Doc();
      d.clientID = id;
      Y.applyUpdate(d, Y.encodeStateAsUpdate(hub));
      return d;
    });
    const send = (from: Y.Doc, to: Y.Doc) =>
      Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)));
    const settle = () => {
      send(a, hub);
      send(b, hub);
      send(hub, a);
      send(hub, b);
      expect(readDeck(a)).toEqual(readDeck(hub));
      expect(readDeck(b)).toEqual(readDeck(hub));
    };
    return { hub, a, b, p, boxId, settle };
  }

  for (const ids of [
    [1, 2],
    [2, 1],
  ] as [number, number][])
    it(`never keeps the edit of a proposal that reads as rejected (ids ${ids})`, () => {
      const { hub, a, b, p, boxId, settle } = race(ids);
      expect(acceptProposal(a, p, "Alex").ok).toBe(true);
      expect(rejectProposal(b, p, "Jordan", "no").ok).toBe(true);
      settle();
      const status = getProposal(hub, p)?.status;
      const box = getElement(hub, boxId);
      const boxes = readDeck(hub).slides[0].elements.length;
      if (status === "accepted") {
        expect(box).toMatchObject({ text: "New", bold: true });
        expect(boxes).toBe(2);
      } else {
        expect(status).toBe("rejected");
        expect(box).toMatchObject({ text: "Old", bold: false });
        expect(boxes).toBe(1);
      }
    });

  for (const ids of [
    [1, 2],
    [2, 1],
  ] as [number, number][])
    it(`records every part two people took at once (ids ${ids})`, () => {
      const { hub, a, b, p, boxId, settle } = race(ids);
      expect(acceptProposal(a, p, "Alex", { take: ["1:text"] }).ok).toBe(true);
      expect(acceptProposal(b, p, "Jordan", { take: ["1:bold"] }).ok).toBe(
        true,
      );
      settle();
      const record = getProposal(hub, p)!;
      expect(record.status).toBe("accepted");
      expect(record.acceptedParts).toEqual(["1:text", "1:bold"]);
      expect(getElement(hub, boxId)).toMatchObject({ text: "New", bold: true });
      expect(readDeck(hub).slides[0].elements).toHaveLength(1);
    });
});

describe("where new slides go", () => {
  const newSlides = (positions: number[]): ProposedChange => ({
    kind: "changeSet",
    ops: positions.map((position) => ({
      kind: "addSlide",
      index: position - 1,
    })),
  });
  const order = (doc: Y.Doc, ids: Record<string, string>) =>
    readDeck(doc).slides.map(
      (s) => Object.entries(ids).find(([, id]) => id === s.id)?.[0] ?? "new",
    );

  it("keeps two change sets from interleaving", () => {
    const { doc, slideIds } = deck(3);
    const first = addProposal(doc, claude, "Part 1", newSlides([2, 3]));
    const second = addProposal(doc, claude, "Part 2", newSlides([3, 4]));
    acceptProposal(doc, first.id, "Alex");
    // The card numbers the second set's slides where they will land.
    expect(
      touchedSlides(readDeck(doc), second.op).map((t) => t.number),
    ).toEqual([5, 6]);
    acceptProposal(doc, second.id, "Alex");
    const ids = { s1: slideIds[0], s2: slideIds[1], s3: slideIds[2] };
    for (const [i, id] of getProposal(doc, first.id)!.createdIds!.entries())
      Object.assign(ids, { [`a${i + 1}`]: id });
    for (const [i, id] of getProposal(doc, second.id)!.createdIds!.entries())
      Object.assign(ids, { [`b${i + 1}`]: id });
    expect(order(doc, ids)).toEqual(["s1", "a1", "a2", "s2", "b1", "b2", "s3"]);
  });

  it("keeps slides added at the end in the order they're accepted", () => {
    const { doc, slideIds } = deck(2);
    const first = addProposal(doc, claude, "Part 1", newSlides([3, 4]));
    const second = addProposal(doc, claude, "Part 2", newSlides([3]));
    acceptProposal(doc, first.id, "Alex");
    acceptProposal(doc, second.id, "Alex");
    const ids: Record<string, string> = { s1: slideIds[0], s2: slideIds[1] };
    getProposal(doc, first.id)!.createdIds!.forEach(
      (id, i) => (ids[`a${i + 1}`] = id),
    );
    ids.b1 = getProposal(doc, second.id)!.createdIds![0];
    expect(order(doc, ids)).toEqual(["s1", "s2", "a1", "a2", "b1"]);
  });

  it("keeps the order of the slides taken from a set", () => {
    const { doc, slideIds } = deck(2);
    const p = addProposal(doc, claude, "Three", newSlides([2, 3, 4]));
    acceptProposal(doc, p.id, "Alex", { take: ["1", "3"] });
    const [n1, n3] = getProposal(doc, p.id)!.createdIds!;
    expect(readDeck(doc).slides.map((s) => s.id)).toEqual([
      slideIds[0],
      n1,
      n3,
      slideIds[1],
    ]);
  });

  it("still places a slide by number in a proposal from before", () => {
    const { doc, slideIds } = deck(3);
    const p = addProposal(doc, claude, "Old", { kind: "addSlide", index: 1 });
    proposalsMap(doc).set(p.id, { ...p, op: { kind: "addSlide", index: 1 } });
    addSlide(doc, { index: 0 });
    acceptProposal(doc, p.id, "Alex");
    expect(readDeck(doc).slides[1].id).toBe(
      getProposal(doc, p.id)!.createdIds![0],
    );
    expect(readDeck(doc).slides[2].id).toBe(slideIds[0]);
  });
});
