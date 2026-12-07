import { describe, expect, it } from "vitest";
import { dismisses } from "../src/client/dismiss";
import {
  claudeTabLive,
  tabAfterSelect,
  workingAgents,
} from "../src/client/sideTabs";

describe("side panel tabs", () => {
  it("brings up Format when a person picks a box", () => {
    expect(tabAfterSelect("claude", null, "a")).toBe("format");
    expect(tabAfterSelect("versions", null, "a")).toBe("format");
  });

  it("brings up Format when a person picks a different box", () => {
    expect(tabAfterSelect("claude", "a", "b")).toBe("format");
  });

  it("stays put when the box clicked is already selected, as in a drag", () => {
    expect(tabAfterSelect("claude", "a", "a")).toBe("claude");
  });

  it("stays put when the selection is cleared", () => {
    expect(tabAfterSelect("format", "a", null)).toBe("format");
    expect(tabAfterSelect("checks", "a", null)).toBe("checks");
  });
});

describe("the Claude tab's live dot", () => {
  const seen = new Set(["a"]);

  it("shows which agents are working, from any other tab", () => {
    expect(claudeTabLive("format", [], seen, ["Claude", "Writer"])).toBe(
      "Claude, Writer working",
    );
  });

  it("counts an agent only listening for asks as not working", () => {
    const agent = (name: string, activity: "listening" | "proposing") => ({
      clientId: name.length,
      user: { name, color: "#000000" },
      agent: true as const,
      activity,
    });
    const peers = [
      agent("Claude", "listening"),
      agent("Writer", "proposing"),
      { clientId: 9, user: { name: "Gabe", color: "#000000" } },
    ];
    expect(workingAgents(peers)).toEqual(["Writer"]);
    expect(
      claudeTabLive("format", [], seen, workingAgents(peers.slice(0, 1))),
    ).toBeNull();
  });

  it("shows suggestions that came in since the Claude tab was open", () => {
    expect(claudeTabLive("checks", ["a", "b"], seen, [])).toBe(
      "New suggestions",
    );
  });

  it("stays off once every pending suggestion has been seen", () => {
    expect(claudeTabLive("format", ["a"], seen, [])).toBeNull();
    expect(claudeTabLive("format", [], seen, [])).toBeNull();
  });

  it("isn't needed while the Claude tab is open", () => {
    expect(claudeTabLive("claude", ["b"], seen, ["Claude"])).toBeNull();
  });
});

describe("popover closing", () => {
  const popover = {} as Node;
  const inside = { contains: (node: Node | null) => node === popover };
  const key = (key: string) => ({ type: "keydown", key, target: null });
  const press = (target: unknown) => ({
    type: "pointerdown",
    target: target as EventTarget,
  });

  it("closes on Escape", () => {
    expect(dismisses(key("Escape"), inside)).toBe(true);
  });

  it("stays open for other keys, so its fields can be typed in", () => {
    expect(dismisses(key("a"), inside)).toBe(false);
    expect(dismisses(key("Enter"), inside)).toBe(false);
  });

  it("closes on a press outside it, and stays open for one inside", () => {
    expect(dismisses(press({}), inside)).toBe(true);
    expect(dismisses(press(popover), inside)).toBe(false);
  });
});
