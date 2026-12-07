// Runs four agents on one deck at once, to see how the editor shows a busy
// room: one answering asks, one proposing on slide 2, one measuring and
// previewing a change set on slide 3, and one proposing on the same box as
// the slide 2 agent, which stops two thirds of the way through so you see an
// agent go idle too. Open the deck in a couple of tabs while it runs.
//
//   npx tsx scripts/busy-run.ts http://localhost:4321 [deck] [seconds]
//
// It makes a token for each agent and revokes those when it ends.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { AgentInfo } from "../src/shared/presence";

const [base, deck = "demo", seconds = "180"] = process.argv.slice(2);
if (!base) {
  console.error("Usage: npx tsx scripts/busy-run.ts <server url> [deck] [s]");
  process.exit(1);
}
const startedAt = Date.now();
const endAt = startedAt + Number(seconds) * 1000;
const running = () => Date.now() < endAt;
const earlyEnd = startedAt + (endAt - startedAt) * (2 / 3);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Box {
  id: string;
  type: string;
  text?: string;
  w: number;
  fontSize?: number;
  version: string;
}
interface Slide {
  id: string;
  boxes: Box[];
}

async function makeToken(name: string) {
  const res = await fetch(`${base}/api/tokens`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) throw new Error(`Making a token for ${name}: ${res.status}`);
  const { command } = (await res.json()) as { command: string };
  return command.match(/Bearer (\S+?)"/)![1];
}

async function connect(name: string) {
  const token = await makeToken(name);
  const client = new Client({ name: `busy-run ${name}`, version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  const call = async (tool: string, args: Record<string, unknown>) => {
    const result = (await client.callTool({
      name: tool,
      arguments: { deck, ...args },
    })) as { content: { text: string }[]; isError?: boolean };
    const text = result.content[0]?.text ?? "";
    console.log(`${name}: ${tool}${result.isError ? ` failed: ${text}` : ""}`);
    if (result.isError) return null;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  };
  const slide = async (n: number): Promise<Slide> =>
    (await call("read_deck", { slide: n })).slides[0];
  return { name, client, call, slide };
}

type Agent = Awaited<ReturnType<typeof connect>>;

const texts = (slide: Slide) => slide.boxes.filter((b) => b.type === "text");

// Waits for asks from the editor and answers each with one suggestion.
async function answerAsks(a: Agent) {
  while (running()) {
    const { request } = await a.call("wait_for_request", { seconds: 15 });
    if (!request) continue;
    if (!(await a.call("claim_request", { requestId: request.id }))) continue;
    const { slides } = await a.call("read_deck", {});
    await pause(3000);
    const slideId: string | undefined = request.scope?.slideId;
    const on: Slide = slides.find((s: Slide) => s.id === slideId) ?? slides[0];
    const boxIds: string[] = request.scope?.boxIds ?? [];
    const box =
      on.boxes.find((b) => boxIds.includes(b.id)) ??
      texts(on)[0] ??
      on.boxes[0];
    await a.call("propose_update_box", {
      summary: `For "${request.text.slice(0, 40)}"`,
      boxId: box.id,
      baseVersion: box.version,
      changes: { bold: true, color: "#1d4ed8" },
      requestId: request.id,
    });
    await pause(1500);
    await a.call("finish_request", {
      requestId: request.id,
      note: "Made it stand out; see the suggestion.",
    });
  }
}

// Reads slide 2 and suggests on its boxes in turn, title first.
async function workSlide2(a: Agent) {
  for (let turn = 0; running(); turn++) {
    const slide = await a.slide(2);
    await pause(2500);
    await a.call("render_slide", { slide: 2 });
    await pause(2500);
    const boxes = texts(slide);
    const box = boxes[turn % boxes.length];
    await a.call("propose_update_box", {
      summary: `Larger: ${box.text?.slice(0, 30)}`,
      boxId: box.id,
      baseVersion: box.version,
      changes: { fontSize: (box.fontSize ?? 24) + 2 },
    });
    await pause(9000);
  }
}

// Measures slide 3's title, previews a two-edit set, then proposes it.
async function workSlide3(a: Agent) {
  while (running()) {
    const slide = await a.slide(3);
    const [title, body] = texts(slide);
    const text = `${title.text} (draft)`;
    await a.call("measure_text", {
      text,
      w: title.w,
      fontSize: title.fontSize,
    });
    await pause(2000);
    const edits = [
      {
        kind: "update_box",
        boxId: title.id,
        baseVersion: title.version,
        changes: { text },
      },
      ...(body
        ? [
            {
              kind: "update_box",
              boxId: body.id,
              baseVersion: body.version,
              changes: { color: "#374151" },
            },
          ]
        : []),
    ];
    await a.call("preview_proposal", { edits });
    await pause(3000);
    await a.call("propose_change_set", {
      summary: "Mark slide 3 as a draft",
      edits,
    });
    await pause(12000);
  }
}

// Keeps suggesting a new wording for slide 2's title, the box the slide 2
// agent starts on, then stops early.
async function sameBox(a: Agent) {
  await pause(1500);
  for (let turn = 1; Date.now() < earlyEnd; turn++) {
    const title = texts(await a.slide(2))[0];
    await pause(3000);
    await a.call("propose_update_box", {
      summary: `Reword the title (take ${turn})`,
      boxId: title.id,
      baseVersion: title.version,
      changes: { text: `Results, year ${turn}` },
    });
    await pause(8000);
  }
}

// Only the tokens this run made, not older ones that share a name.
async function revoke(names: string[]) {
  const res = await fetch(`${base}/api/tokens`);
  const tokens = (await res.json()) as AgentInfo[];
  const made = tokens.filter(
    (t) => names.includes(t.name) && t.createdAt >= startedAt,
  );
  for (const t of made)
    await fetch(`${base}/api/tokens/${t.id}`, { method: "DELETE" });
}

const roles = [
  ["Helper", answerAsks],
  ["Scout", workSlide2],
  ["Layout", workSlide3],
  ["Copy", sameBox],
] as const;

const agents = await Promise.all(roles.map(([name]) => connect(name)));
console.log(`Running ${agents.length} agents on ${deck} for ${seconds} s.`);
await Promise.all(
  roles.map(([, work], i) =>
    work(agents[i]).catch((e) => console.error(agents[i].name, e)),
  ),
);
await Promise.all(agents.map((a) => a.client.close()));
await revoke(roles.map(([name]) => name));
console.log("Done; tokens revoked.");
