// What the bench times. Every scenario loads the code it times through
// ctx.load, from whichever folder holds it, so the same scenarios run on the
// working copy and on the code at any git ref. A scenario whose code isn't
// there (an older ref) fails, and is reported as n/a.
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Y from "yjs";
import type * as AppModule from "../src/server/app";
import type * as ExportModule from "../src/server/export";
import type * as AnimationLintModule from "../src/shared/animationLint";
import type * as AnimationsModule from "../src/shared/animations";
import type * as AnimationXmlModule from "../src/shared/animationXml";
import type * as ImportModule from "../src/shared/importPptx";
import type * as LintModule from "../src/shared/lint";
import type * as MotionModule from "../src/shared/motion";
import type * as RenderModule from "../src/shared/render";
import type * as FramesModule from "../src/shared/transitionFrames";
import type * as TransitionsModule from "../src/shared/transitions";
import type * as TransitionXmlModule from "../src/shared/transitionXml";
import type * as XmlModule from "../src/shared/xml";
import type * as FuzzModule from "../tests/fuzz";
import { rng } from "../tests/random";
import {
  agentsDeck,
  animatedDeck,
  BIG,
  bigDeck,
  claude,
  copyOf,
  grownDeck,
  type Load,
  loadModel,
  manyProposals,
  partsSlide,
  proposeOne,
  versionedDeck,
} from "./fixtures";

// Timed: `run` is called over and over; `before`, if given, runs untimed
// before each call. `once` runs it a single time with no warm-up, for
// scenarios that take seconds.
export interface Timed {
  run: () => unknown;
  before?: () => unknown;
  once?: boolean;
}

// Measured once per run, like a file size.
interface Value {
  value: number;
  unit: string;
}

export type Measure = Timed | Value;

export interface Context {
  load: Load;
  quick: boolean;
  // Built once and shared by the scenarios of one group.
  shared<T>(key: string, build: () => T | Promise<T>): Promise<T>;
  // Runs once the group's scenarios are done.
  cleanup(fn: () => unknown): void;
}

interface Scenario {
  group: string;
  name: string;
  measure: (ctx: Context) => Measure | Promise<Measure>;
}

export const scenarios: Scenario[] = [];
function add(
  group: string,
  name: string,
  measure: (ctx: Context) => Measure | Promise<Measure>,
) {
  scenarios.push({ group, name, measure });
}

const KB = 1024;
const MB = 1024 * 1024;

const model = (ctx: Context) => ctx.shared("model", () => loadModel(ctx.load));

// Frees what can be freed, when node runs with --expose-gc.
const collect = () => (globalThis as { gc?: () => void }).gc?.();

// ---- The big deck: the core model functions ----

const big = (ctx: Context) =>
  ctx.shared("big", async () => {
    const m = await model(ctx);
    const { doc, tables } = bigDeck(m);
    const deck = m.deck.readDeck(doc);
    return {
      m,
      doc,
      tables,
      deck,
      update: Y.encodeStateAsUpdate(doc),
      lastBox: deck.slides.at(-1)!.elements.at(-1)!,
      linked: deck.slides
        .flatMap((s) => s.elements)
        .find((el) => el.links.length > 0)!,
    };
  });

const core = (name: string, measure: (ctx: Context) => Promise<Measure>) =>
  add("core", name, measure);

core("readDeck", async (ctx) => {
  const { m, doc } = await big(ctx);
  return { run: () => m.deck.readDeck(doc) };
});
core("lintDeck", async (ctx) => {
  const { deck } = await big(ctx);
  const lint = await ctx.load<typeof LintModule>("src/shared/lint.ts");
  return { run: () => lint.lintDeck(deck) };
});
core("renderSlideSvg (every slide)", async (ctx) => {
  const { deck } = await big(ctx);
  const render = await ctx.load<typeof RenderModule>("src/shared/render.ts");
  return { run: () => deck.slides.forEach((s) => render.renderSlideSvg(s)) };
});
core("getElement (last box)", async (ctx) => {
  const { m, doc, lastBox } = await big(ctx);
  return { run: () => m.deck.getElement(doc, lastBox.id) };
});
core("elementVersion (every box)", async (ctx) => {
  const { m, deck } = await big(ctx);
  return {
    run: () =>
      deck.slides.forEach((s) => s.elements.forEach(m.deck.elementVersion)),
  };
});
core("updateElement (last box)", async (ctx) => {
  const { m, update, lastBox } = await big(ctx);
  const doc = copyOf(update);
  return { run: () => m.deck.updateElement(doc, lastBox.id, { x: 10 }) };
});
core("setCell", async (ctx) => {
  const { m, update, tables } = await big(ctx);
  const doc = copyOf(update);
  return { run: () => m.deck.setCell(doc, tables[0], 1, 1, "4600000") };
});
core("refreshNumber", async (ctx) => {
  const { m, update, linked } = await big(ctx);
  const doc = copyOf(update);
  return { run: () => m.links.refreshNumber(doc, linked.id, 0) };
});
core("listProposals", async (ctx) => {
  const { m, doc } = await big(ctx);
  return { run: () => m.proposals.listProposals(doc) };
});
core("listVersions", async (ctx) => {
  const { m, doc } = await big(ctx);
  return { run: () => m.versions.listVersions(doc) };
});
core("versionDifferences (every version)", async (ctx) => {
  const { m, doc } = await big(ctx);
  return {
    run: () => {
      const now = m.deck.readDeck(doc);
      m.versions
        .listVersions(doc)
        .forEach((v) => m.versions.versionDifferences(v.deck, now));
    },
  };
});
core("editor update (all of the above it needs)", async (ctx) => {
  const { m, doc } = await big(ctx);
  const lint = await ctx.load<typeof LintModule>("src/shared/lint.ts");
  const render = await ctx.load<typeof RenderModule>("src/shared/render.ts");
  // The work done in App.tsx, ReviewPanel.tsx and VersionsPanel.tsx on
  // every change to the document, before React draws.
  return {
    run: () => {
      const deck = m.deck.readDeck(doc);
      const proposals = m.proposals.listProposals(doc);
      const pending = proposals.filter((p) => p.status === "pending");
      const issues = lint.lintDeck(deck);
      const highlights: Record<string, string> = {};
      for (const issue of issues) highlights[issue.elementId] = "#dc2626";
      const thumbs = deck.slides.map((s) => render.renderSlideSvg(s));
      const canvas = render.renderSlideSvg(deck.slides[0], { highlights });
      // ReviewPanel looks each suggestion's box up in the deck it read.
      const boxes = new Map<string, unknown>();
      for (const slide of deck.slides)
        for (const el of slide.elements)
          if (!boxes.has(el.id)) boxes.set(el.id, el);
      const review = pending.map((p) => [
        m.proposals.staleReason(doc, p.op),
        p.op.kind === "updateElement" ? boxes.get(p.op.elementId) : null,
      ]);
      const versions = m.versions
        .listVersions(doc)
        .map((v) => m.versions.versionDifferences(v.deck, deck));
      return [thumbs.length, canvas.length, review.length, versions.length];
    },
  };
});
core("MCP read_deck payload", async (ctx) => {
  const { m, doc } = await big(ctx);
  return {
    run: () =>
      JSON.stringify(
        m.deck.readDeck(doc).slides.map((s) =>
          s.elements.map((el) => ({
            ...el,
            version: m.deck.elementVersion(el),
          })),
        ),
      ),
  };
});
core("saveVersion (auto, at the cap)", async (ctx) => {
  const { m, update } = await big(ctx);
  const doc = copyOf(update);
  return {
    run: () => m.versions.saveVersion(doc, "bench", "Jordan", { auto: true }),
  };
});
core("addProposal + acceptProposal", async (ctx) => {
  const { m, update, lastBox } = await big(ctx);
  const doc = copyOf(update);
  return {
    run: () => {
      const el = m.deck.getElement(doc, lastBox.id)!;
      const p = m.proposals.addProposal(doc, claude, "bench", {
        kind: "updateElement",
        elementId: el.id,
        baseVersion: m.deck.elementVersion(el),
        changes: { y: (el.y + 1) % 300 },
      });
      m.proposals.acceptProposal(doc, p.id, "Jordan");
    },
  };
});
core("restoreVersion", async (ctx) => {
  const { m, update } = await big(ctx);
  const doc = copyOf(update);
  const target = m.versions.listVersions(doc).at(-1)!.id;
  return { run: () => m.versions.restoreVersion(doc, target, "Jordan") };
});
core("heap: big deck loaded (MB)", async (ctx) => {
  const { m, update } = await big(ctx);
  collect();
  const before = process.memoryUsage().heapUsed;
  const doc = copyOf(update);
  const loaded = { doc, deck: m.deck.readDeck(doc) };
  collect();
  const used = process.memoryUsage().heapUsed - before;
  // Let go only now, so the collection above couldn't free it.
  loaded.doc.destroy();
  return { value: used / MB, unit: "MB" };
});
core("big deck file (KB)", async (ctx) => {
  const { update } = await big(ctx);
  return { value: update.length / KB, unit: "KB" };
});

// ---- Agents' tool calls, end to end through the real server ----

const TOKENS = ["Claude", "Waiter 1", "Waiter 2", "Waiter 3", "Waiter 4"].map(
  (name, i) => ({ name, token: `rl_bench_${i}`, color: "#f97316" }),
);

async function connect(url: string, token: string) {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport } =
    await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const client = new Client({ name: "bench-agent", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>,
  timeout = 60_000,
) {
  const result = await client.callTool({ name, arguments: args }, undefined, {
    timeout,
  });
  const content = result.content as { type: string; text: string }[];
  if (result.isError) throw new Error(`${name}: ${content[0]?.text}`);
  return content;
}

const server = (ctx: Context) =>
  ctx.shared("server", async () => {
    const m = await model(ctx);
    const { createApp } = await ctx.load<typeof AppModule>("src/server/app.ts");
    const { doc, previewId } = agentsDeck(m);
    const dataDir = mkdtempSync(join(tmpdir(), "redline-bench-"));
    mkdirSync(join(dataDir, "decks"));
    const file = Y.encodeStateAsUpdate(doc);
    writeFileSync(join(dataDir, "decks", "bench.ydoc"), file);
    writeFileSync(join(dataDir, "decks", "waiting.ydoc"), file);
    writeFileSync(
      join(dataDir, "tokens.json"),
      JSON.stringify(
        TOKENS.map(({ name, token, color }) => ({
          id: name,
          name,
          color,
          hash: createHash("sha256").update(token).digest("hex"),
          createdAt: 0,
        })),
      ),
    );
    const app = createApp({ dataDir, origin: "http://127.0.0.1" });
    app.httpServer.listen(0, "127.0.0.1");
    await new Promise((resolve) => app.httpServer.once("listening", resolve));
    const { port } = app.httpServer.address() as AddressInfo;
    const url = `http://127.0.0.1:${port}/mcp`;
    const agent = await connect(url, TOKENS[0].token);
    ctx.cleanup(async () => {
      await agent.close();
      app.sync.hocuspocus.closeConnections();
      app.httpServer.closeAllConnections();
      await new Promise((resolve) => app.httpServer.close(resolve));
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
    });
    return {
      m,
      app,
      url,
      agent,
      previewId,
      slides: m.deck.readDeck(doc).slides,
    };
  });

const agentCall = (
  name: string,
  tool: string,
  args: (s: Awaited<ReturnType<typeof server>>) => Record<string, unknown>,
) =>
  add("agents", `agent: ${name}`, async (ctx) => {
    const s = await server(ctx);
    const input = { deck: "bench", ...args(s) };
    return { run: () => call(s.agent, tool, input) };
  });

agentCall("read_deck (60 slides)", "read_deck", () => ({}));
agentCall("list_proposals (300)", "list_proposals", () => ({}));
agentCall("preview_proposal (20 edits)", "preview_proposal", (s) => ({
  proposalId: s.previewId,
}));
agentCall("lint_deck", "lint_deck", () => ({}));
agentCall("render_slide", "render_slide", () => ({ slide: 30 }));
add("agents", "agent: propose_change_set (20 edits)", async (ctx) => {
  const s = await server(ctx);
  const edits = s.slides.slice(0, 20).map((slide, i) => ({
    kind: "update_box",
    boxId: slide.elements[1].id,
    baseVersion: s.m.deck.elementVersion(slide.elements[1]),
    changes: { text: `Benchmark edit ${i}`, y: 100 },
  }));
  return {
    // Rejected again before the next, so the agent never runs into its
    // limit on waiting proposals and the deck stays the same size.
    before: () =>
      s.app.sync.decks.withDeck("bench", (doc) => {
        for (const p of s.m.proposals.listProposals(doc))
          if (p.status === "pending" && p.summary === "Benchmark set")
            s.m.proposals.rejectProposal(doc, p.id, "Jordan");
      }),
    run: () =>
      call(s.agent, "propose_change_set", {
        deck: "bench",
        summary: "Benchmark set",
        edits,
      }),
  };
});
add(
  "agents",
  "agent: render_slide while 4 agents wait_for_request",
  async (ctx) => {
    const s = await server(ctx);
    const waiters = await Promise.all(
      TOKENS.slice(1).map((t) => connect(s.url, t.token)),
    );
    let stopped = false;
    const waiting = waiters.map(async (client) => {
      while (!stopped)
        await call(
          client,
          "wait_for_request",
          { deck: "waiting", seconds: 55 },
          120_000,
        ).catch(() => {});
    });
    ctx.cleanup(async () => {
      stopped = true;
      await Promise.all(waiters.map((c) => c.close()));
      await Promise.all(waiting);
    });
    // Every wait has read its deck at least once.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return {
      run: () => call(s.agent, "render_slide", { deck: "bench", slide: 30 }),
    };
  },
);

// ---- Suggestions at scale ----

const many = (ctx: Context) =>
  ctx.shared("many", async () => {
    const m = await model(ctx);
    return { m, doc: manyProposals(m) };
  });

add("proposals", "listProposals (1,000)", async (ctx) => {
  const { m, doc } = await many(ctx);
  return { run: () => m.proposals.listProposals(doc) };
});
add(
  "proposals",
  "proposalChain of each of 1,000 (as list_proposals does)",
  async (ctx) => {
    const { m, doc } = await many(ctx);
    const all = m.proposals.listProposals(doc);
    return {
      run: () => all.map((p) => m.proposals.proposalChain(all, p.id)),
    };
  },
);

for (const count of [20, 60, 150]) {
  const group = `accept-${count}`;
  const label = `40 slides, ${count} versions`;
  const fixture = (ctx: Context) =>
    ctx.shared("doc", async () => {
      const m = await model(ctx);
      return { m, doc: versionedDeck(m, count), r: rng(count) };
    });
  // What one accept costs, measured on a suggestion put up just before.
  const once = async (ctx: Context) =>
    ctx.shared("once", async () => {
      const { m, doc, r } = await fixture(ctx);
      const id = proposeOne(m, doc, r);
      const before = Y.encodeStateAsUpdate(doc).length;
      let sent = 0;
      const listen = (update: Uint8Array) => (sent += update.length);
      doc.on("update", listen);
      m.proposals.acceptProposal(doc, id, "Jordan");
      doc.off("update", listen);
      return { added: Y.encodeStateAsUpdate(doc).length - before, sent };
    });
  add(group, `accept: file KB (${label})`, async (ctx) => {
    const { doc } = await fixture(ctx);
    return { value: Y.encodeStateAsUpdate(doc).length / KB, unit: "KB" };
  });
  add(group, `accept: KB added to the file (${label})`, async (ctx) => ({
    value: (await once(ctx)).added / KB,
    unit: "KB",
  }));
  add(group, `accept: KB sent to each client (${label})`, async (ctx) => ({
    value: (await once(ctx)).sent / KB,
    unit: "KB",
  }));
  add(group, `accept: acceptProposal (${label})`, async (ctx) => {
    const { m, doc, r } = await fixture(ctx);
    let id = "";
    return {
      before: () => (id = proposeOne(m, doc, r)),
      run: () => m.proposals.acceptProposal(doc, id, "Jordan"),
    };
  });
  add(group, `accept: encodeStateAsUpdate (${label})`, async (ctx) => {
    const { doc } = await fixture(ctx);
    return { run: () => Y.encodeStateAsUpdate(doc) };
  });
  add(group, `accept: peak heap over 20 accepts (${label})`, async (ctx) => {
    const { m, doc, r } = await fixture(ctx);
    collect();
    const start = process.memoryUsage().heapUsed;
    let peak = start;
    for (let i = 0; i < 20; i++) {
      m.proposals.acceptProposal(doc, proposeOne(m, doc, r), "Jordan");
      peak = Math.max(peak, process.memoryUsage().heapUsed);
    }
    return { value: (peak - start) / MB, unit: "MB" };
  });
}

// ---- How the deck file grows as suggestions are accepted ----

for (const code of [false, true]) {
  const group = `growth-${code}`;
  const label = code ? "40 slides, code transitions" : "40 slides";
  const files = (ctx: Context) =>
    ctx.shared("files", async () => grownDeck(await model(ctx), code));
  for (const n of [0, 20, 60]) {
    add(
      group,
      `growth: file KB after ${n} accepts (${label})`,
      async (ctx) => ({
        value: (await files(ctx)).get(n)!.length / KB,
        unit: "KB",
      }),
    );
    add(
      group,
      `growth: encodeStateAsUpdate after ${n} accepts (${label})`,
      async (ctx) => {
        const doc = copyOf((await files(ctx)).get(n)!);
        return { run: () => Y.encodeStateAsUpdate(doc) };
      },
    );
  }
  add(
    group,
    `growth: load the file after 60 accepts (${label})`,
    async (ctx) => {
      const file = (await files(ctx)).get(60)!;
      return { run: () => copyOf(file) };
    },
  );
}

// ---- What an open editor works out on every change ----

for (const code of [false, true]) {
  const label = code ? "40 slides, code transitions" : "40 slides";
  add(
    "editor",
    `editor: per-edit work after 20 accepts (${label})`,
    async (ctx) => {
      const m = await model(ctx);
      const doc = copyOf(grownDeck(m, code).get(20)!);
      const lint = await ctx.load<typeof LintModule>("src/shared/lint.ts");
      const render = await ctx.load<typeof RenderModule>(
        "src/shared/render.ts",
      );
      // App.tsx's work: lintDeck runs lintAnimations on every slide.
      return {
        run: () => {
          const deck = m.deck.readDeck(doc);
          return [
            m.proposals.listProposals(doc),
            m.versions.listVersions(doc),
            lint.lintDeck(deck),
            deck.slides.map((s) => render.renderSlideSvg(s)),
          ];
        },
      };
    },
  );
}

// ---- Animations: a slide with many by-paragraph steps ----

for (const parts of [1000, 4000, 16000]) {
  const group = `animations-${parts}`;
  const label = `${parts / 1000}k parts`;
  const slide = (ctx: Context) =>
    ctx.shared("slide", async () => partsSlide(await model(ctx), parts));
  const animations = (ctx: Context) =>
    ctx.load<typeof AnimationsModule>("src/shared/animations.ts");
  const motion = (ctx: Context) =>
    ctx.load<typeof MotionModule>("src/shared/motion.ts");
  add(group, `animations: lintAnimations (${label})`, async (ctx) => {
    const s = await slide(ctx);
    const { lintAnimations } = await ctx.load<typeof AnimationLintModule>(
      "src/shared/animationLint.ts",
    );
    return { run: () => lintAnimations(s, 1) };
  });
  add(group, `animations: timeline (${label})`, async (ctx) => {
    const s = await slide(ctx);
    const { timeline } = await animations(ctx);
    return { run: () => timeline(s) };
  });
  add(group, `animations: clickNumbers (${label})`, async (ctx) => {
    const s = await slide(ctx);
    const { clickNumbers } = await animations(ctx);
    return { run: () => clickNumbers(s) };
  });
  add(group, `animations: slideMotion mid-click (${label})`, async (ctx) => {
    const s = await slide(ctx);
    const clicks = (await animations(ctx)).timeline(s);
    const { slideMotion } = await motion(ctx);
    const click = clicks.length >> 1;
    return { run: () => slideMotion(s, click, clicks[click].duration / 2) };
  });
  add(group, `animations: slideAtStart (${label})`, async (ctx) => {
    const s = await slide(ctx);
    const { slideAtStart } = await motion(ctx);
    return { run: () => slideAtStart(s) };
  });
}

// ---- Transitions, and animation and transition XML ----

const animated = (ctx: Context) =>
  ctx.shared("animated", async () => {
    const m = await model(ctx);
    return m.deck.readDeck(animatedDeck(m, { code: false })).slides;
  });

// Older refs keep transitionFrames in src/client, so bench:diff against them
// still times it.
const frames = (ctx: Context) =>
  ctx
    .load<typeof FramesModule>("src/shared/transitionFrames.ts")
    .catch(() =>
      ctx.load<typeof FramesModule>("src/client/transitionFrames.ts"),
    );

add(
  "transitions",
  "transitions: transitionPlan + 30 frames, every type",
  async (ctx) => {
    const { transitionPlan } = await frames(ctx);
    const { TRANSITION_TYPES, defaultTransition } = await ctx.load<
      typeof TransitionsModule
    >("src/shared/transitions.ts");
    const transitions = TRANSITION_TYPES.map(defaultTransition);
    return {
      run: () => {
        for (const t of transitions) {
          const plan = transitionPlan(t, 960, 12345);
          for (let i = 0; i < 30; i++) plan.frame(i / 29);
        }
      },
    };
  },
);
add(
  "transitions",
  "transitions: morphFrame (40 slides, each pair)",
  async (ctx) => {
    const slides = await animated(ctx);
    const { morphFrame } = await frames(ctx);
    return {
      run: () => slides.slice(1).map((s, i) => morphFrame(slides[i], s, 0.5)),
    };
  },
);

// The XML the export adds to each slide, as export.ts writes it.
const slideXml = (ctx: Context) =>
  ctx.shared("xml", async () => {
    const slides = await animated(ctx);
    const { timingXml } = await ctx.load<typeof AnimationXmlModule>(
      "src/shared/animationXml.ts",
    );
    const { transitionXml } = await ctx.load<typeof TransitionXmlModule>(
      "src/shared/transitionXml.ts",
    );
    const shapes = slides.map(
      (s) =>
        new Map(
          s.elements.map((el, i) => [
            el.id,
            [{ spid: i + 2, text: el.type === "text" }],
          ]),
        ),
    );
    const write = () =>
      slides.map(
        (s, i) => transitionXml(s.transition) + timingXml(s, shapes[i]),
      );
    return { slides, write, xml: write() };
  });

add(
  "transitions",
  "xml: transition + animation export (40 slides)",
  async (ctx) => {
    const { write } = await slideXml(ctx);
    return { run: write };
  },
);
add(
  "transitions",
  "xml: transition + animation import (40 slides)",
  async (ctx) => {
    const { slides, xml } = await slideXml(ctx);
    const { parseXml } = await ctx.load<typeof XmlModule>("src/shared/xml.ts");
    const { slideAnimations } = await ctx.load<typeof AnimationXmlModule>(
      "src/shared/animationXml.ts",
    );
    const { slideTransition } = await ctx.load<typeof TransitionXmlModule>(
      "src/shared/transitionXml.ts",
    );
    const boxes = slides.map(
      (s) => new Map(s.elements.map((el, i) => [String(i + 2), el.id])),
    );
    return {
      run: () =>
        xml.map((x, i) => {
          const root = parseXml(`<p:sld><p:cSld/>${x}</p:sld>`).children[0];
          return [slideAnimations(root, boxes[i]), slideTransition(root)];
        }),
    };
  },
);

// ---- PowerPoint files ----

const pptx = (name: string, deck: (ctx: Context) => Promise<unknown>) => {
  const file = (ctx: Context) =>
    ctx.shared(`file ${name}`, async () => {
      const { exportPptx } = await ctx.load<typeof ExportModule>(
        "src/server/export.ts",
      );
      const d = (await deck(ctx)) as Parameters<typeof exportPptx>[0];
      return { d, exportPptx, bytes: await exportPptx(d) };
    });
  add("pptx", `pptx: exportPptx (${name})`, async (ctx) => {
    const { d, exportPptx } = await file(ctx);
    return { run: () => exportPptx(d) };
  });
  add("pptx", `pptx: importPptx (${name})`, async (ctx) => {
    const { bytes } = await file(ctx);
    const { readPptx } = await ctx.load<typeof ImportModule>(
      "src/shared/importPptx.ts",
    );
    return { run: () => readPptx(bytes, async () => null) };
  });
};
pptx(`big deck, ${BIG.slides} slides`, async (ctx) => (await big(ctx)).deck);
pptx("40 slides, animated", async (ctx) => {
  const m = await model(ctx);
  return m.deck.readDeck(animatedDeck(m, { code: true }));
});

// ---- Convergence fuzzing ----

add(
  "fuzz",
  "fuzz: 2,000 ops on each of 6 seeds (1 with --quick)",
  async (ctx) => {
    const { runSeed } = await ctx.load<typeof FuzzModule>("tests/fuzz.ts");
    const seeds = ctx.quick ? 1 : 6;
    return {
      once: true,
      run: () => {
        for (let seed = 1; seed <= seeds; seed++) runSeed(seed, 2000);
      },
    };
  },
);
