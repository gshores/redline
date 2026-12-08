import { describe, expect, it, vi } from "vitest";
import {
  applyAwarenessUpdate,
  Awareness,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import * as Y from "yjs";
import { unchangedWhileHidden } from "../src/client/SidePanel";
import { onOthersPresence } from "../src/client/useDeck";

describe("redrawing for presence", () => {
  it("when someone else's changes, not when its own pointer moves", () => {
    const mine = new Awareness(new Y.Doc());
    const theirs = new Awareness(new Y.Doc());
    const onChange = vi.fn();
    const stop = onOthersPresence(mine, onChange);

    mine.setLocalStateField("pointer", { x: 1, y: 2 });
    mine.setLocalStateField("pointer", { x: 3, y: 4 });
    expect(onChange).not.toHaveBeenCalled();

    theirs.setLocalStateField("pointer", { x: 5, y: 6 });
    const update = encodeAwarenessUpdate(theirs, [theirs.clientID]);
    applyAwarenessUpdate(mine, update, "server");
    expect(onChange).toHaveBeenCalledTimes(1);

    stop();
    theirs.setLocalStateField("pointer", { x: 7, y: 8 });
    applyAwarenessUpdate(
      mine,
      encodeAwarenessUpdate(theirs, [theirs.clientID]),
      "server",
    );
    expect(onChange).toHaveBeenCalledTimes(1);
    mine.destroy();
    theirs.destroy();
  });

  it("leaves others' pointer moves to the slide canvas", () => {
    const mine = new Awareness(new Y.Doc());
    const theirs = new Awareness(new Y.Doc());
    const onChange = vi.fn();
    onOthersPresence(mine, onChange, true);
    const send = () =>
      applyAwarenessUpdate(
        mine,
        encodeAwarenessUpdate(theirs, [theirs.clientID]),
        "server",
      );

    theirs.setLocalState({ user: { name: "Rae" }, slideId: "a" });
    send();
    expect(onChange).toHaveBeenCalledTimes(1);
    theirs.setLocalStateField("pointer", { x: 1, y: 2 });
    send();
    theirs.setLocalStateField("pointer", { x: 3, y: 4 });
    send();
    expect(onChange).toHaveBeenCalledTimes(1);
    theirs.setLocalStateField("slideId", "b");
    send();
    expect(onChange).toHaveBeenCalledTimes(2);
    // Gone, as when they close the deck.
    removeAwarenessStates(mine, [theirs.clientID], "server");
    expect(onChange).toHaveBeenCalledTimes(3);
    mine.destroy();
    theirs.destroy();
  });
});

describe("the side panel's tabs", () => {
  it("redraw only while they show, and once more as they're hidden", () => {
    const tab = (hidden: boolean) => ({ hidden });
    expect(unchangedWhileHidden(tab(true), tab(true))).toBe(true);
    expect(unchangedWhileHidden(tab(false), tab(false))).toBe(false);
    expect(unchangedWhileHidden(tab(false), tab(true))).toBe(false);
    expect(unchangedWhileHidden(tab(true), tab(false))).toBe(false);
  });
});
