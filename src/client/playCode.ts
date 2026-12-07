import { SLIDE_HEIGHT, SLIDE_WIDTH, type Slide } from "../shared/deck";
import { renderSlideSvg } from "../shared/render";

// Plays a transition written as code (see CodeTransition). The code comes
// from agents, so it never runs in the page: a sandboxed iframe with its own
// opaque origin and a policy that allows no network starts a worker from
// the code, hands it an OffscreenCanvas and pictures of both slides, and
// asks it for each frame. The worker inherits the iframe's policy, can't
// reach the page or navigate anywhere, and dies with the iframe.

// The worker's side, after the transition's own code: run setup once, then
// draw each frame the iframe asks for, and say how it went.
const WORKER_END = `
;(() => {
  let scene;
  self.onmessage = ({ data }) => {
    try {
      if (data.scene) {
        scene = data.scene;
        if (typeof frame !== "function")
          throw new Error("The code must define function frame(t, scene).");
        if (typeof setup === "function") setup(scene);
        postMessage({ ready: true });
      } else {
        frame(data.t, scene);
        postMessage({ drawn: data.t });
      }
    } catch (error) {
      postMessage({ error: String((error && error.stack) || error) });
    }
  };
})();
`;

// The iframe's page: our code only. It keeps time and passes frames on.
const RUNNER = `<!doctype html>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:; style-src 'unsafe-inline'">
<style>html,body{margin:0;height:100%;overflow:hidden;background:#000}canvas{display:block;width:100%;height:100%}</style>
<canvas></canvas>
<script>
onmessage = (e) => {
  if (e.source !== parent || !e.data.source) return;
  const { source, end, width, height, from, to, duration, seed } = e.data;
  const tell = (m) => parent.postMessage(m, "*");
  const canvas = document.querySelector("canvas");
  canvas.width = width;
  canvas.height = height;
  const offscreen = canvas.transferControlToOffscreen();
  const url = URL.createObjectURL(new Blob([source, end], { type: "text/javascript" }));
  const worker = new Worker(url);
  worker.onerror = (error) => {
    error.preventDefault();
    tell({ error: error.message || "The code failed to load." });
  };
  let start = 0;
  let waiting = false;
  const next = (now) => {
    if (waiting) return requestAnimationFrame(next);
    const t = Math.min(1, (now - start) / duration);
    waiting = true;
    worker.postMessage({ t });
    if (t < 1) requestAnimationFrame(next);
  };
  worker.onmessage = ({ data }) => {
    if (data.error) return tell({ error: data.error });
    if (data.ready) {
      tell({ ready: true });
      start = performance.now();
      return requestAnimationFrame(next);
    }
    waiting = false;
    tell(data.drawn === 1 ? { done: true } : { alive: true });
  };
  const transfer = [offscreen, from, to].filter(Boolean);
  worker.postMessage({ scene: { canvas: offscreen, width, height, from, to, duration, seed } }, transfer);
};
</script>`;

// How long the code may go without drawing a frame before it's stopped.
const PATIENCE = 3000;

// A picture link in an SVG drawn as an image never loads, so pictures go in
// as data URLs.
async function inlineImages(svg: string): Promise<string> {
  const links = [...new Set(svg.match(/\/api\/images\/[0-9a-f]+\.\w+/g))];
  let out = svg;
  for (const link of links) {
    try {
      const blob = await (await fetch(link)).blob();
      const url = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.readAsDataURL(blob);
      });
      out = out.split(`"${link}"`).join(`"${url}"`);
    } catch {
      // A picture that won't load leaves a gap, as in the editor.
    }
  }
  return out;
}

async function picture(
  slide: Slide | null,
  width: number,
  height: number,
): Promise<ImageBitmap | null> {
  if (!slide) return null;
  const svg = await inlineImages(renderSlideSvg(slide));
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return await createImageBitmap(image, {
      resizeWidth: width,
      resizeHeight: height,
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Plays the code in `stage`, then calls onDone. Code that fails shows why
// on the slide for a moment first. Returns what stops it.
export function playCode(
  stage: HTMLElement,
  from: Slide | null,
  to: Slide,
  source: string,
  duration: number,
  seed: number,
  onDone: () => void,
): () => void {
  const ratio = window.devicePixelRatio || 1;
  const width = Math.round((stage.clientWidth || SLIDE_WIDTH) * ratio);
  const height = Math.round((stage.clientHeight || SLIDE_HEIGHT) * ratio);
  // The old slide stays up until the code draws.
  const still = document.createElement("div");
  still.className = "transition-layer";
  still.innerHTML = from ? renderSlideSvg(from) : "";
  const frame = document.createElement("iframe");
  frame.className = "transition-layer transition-code";
  frame.setAttribute("sandbox", "allow-scripts");
  frame.srcdoc = RUNNER;
  stage.append(frame, still);

  let stopped = false;
  let watchdog = 0;
  let failed = 0;
  const finish = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(watchdog);
    onDone();
  };
  const fail = (message: string) => {
    if (stopped || failed) return;
    clearTimeout(watchdog);
    const note = document.createElement("div");
    note.className = "transition-error";
    note.textContent = `This transition's code failed: ${message.split("\n")[0]}`;
    stage.replaceChildren(note);
    failed = window.setTimeout(finish, 2500);
  };
  const patience = () => {
    clearTimeout(watchdog);
    watchdog = window.setTimeout(
      () => fail("it stopped drawing frames."),
      PATIENCE,
    );
  };
  const listen = (e: MessageEvent) => {
    if (e.source !== frame.contentWindow) return;
    const data = e.data as {
      ready?: boolean;
      done?: boolean;
      error?: string;
    };
    if (data.error) return fail(data.error);
    patience();
    if (data.ready) still.remove();
    if (data.done) finish();
  };
  window.addEventListener("message", listen);

  const loaded = new Promise((resolve) => (frame.onload = resolve));
  Promise.all([
    picture(from, width, height),
    picture(to, width, height),
    loaded,
  ]).then(
    ([fromImage, toImage]) => {
      if (stopped) return;
      patience();
      frame.contentWindow?.postMessage(
        {
          source,
          end: WORKER_END,
          width,
          height,
          from: fromImage,
          to: toImage,
          duration,
          seed,
        },
        "*",
        [fromImage, toImage].filter((b): b is ImageBitmap => b !== null),
      );
    },
    () => fail("the slides couldn't be drawn."),
  );
  return () => {
    stopped = true;
    clearTimeout(watchdog);
    clearTimeout(failed);
    window.removeEventListener("message", listen);
  };
}
