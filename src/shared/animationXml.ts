import {
  type AnimationStep,
  animationsWithDefaults,
  EFFECT_TYPES,
  EFFECTS,
  ENTRANCE_OF,
  type EffectType,
  timeline,
  type Trigger,
} from "./animations";
import { SLIDE_HEIGHT, SLIDE_WIDTH, type Slide } from "./deck";
import { PRESET_PATHS } from "./motion";
import { child, children, type XmlNode } from "./xml";

// How a slide's animations are written in its XML: <p:timing>, with the
// main sequence's clicks, the steps in each, and each effect's behaviors.
// Every preset id, subtype, behavior and formula here is what PowerPoint
// itself wrote when we added each effect over COM and saved.

type PresetClass = "entr" | "exit" | "emph" | "path";

interface Preset {
  class: PresetClass;
  id: number;
  subtype: number;
}

const SIDE_SUBTYPES: Record<string, number> = {
  top: 1,
  right: 2,
  bottom: 4,
  left: 8,
  "top-right": 3,
  "bottom-right": 6,
  "bottom-left": 12,
  "top-left": 9,
};
const SPLIT_SUBTYPES: Record<string, number> = {
  "vertical-in": 21,
  "vertical-out": 37,
  "horizontal-in": 26,
  "horizontal-out": 42,
};
const SPLIT_FILTERS: Record<string, string> = {
  "vertical-in": "barn(inVertical)",
  "vertical-out": "barn(outVertical)",
  "horizontal-in": "barn(inHorizontal)",
  "horizontal-out": "barn(outHorizontal)",
};
const WIPE_FILTERS: Record<string, string> = {
  top: "wipe(up)",
  right: "wipe(right)",
  bottom: "wipe(down)",
  left: "wipe(left)",
};
const SHAPE_IDS: Record<string, number> = {
  circle: 6,
  box: 4,
  diamond: 8,
  plus: 13,
};
const PATH_IDS: Record<string, Record<string, number>> = {
  lines: { down: 42, up: 64, left: 35, right: 63 },
  arcs: { down: 37, up: 44, left: 51, right: 58 },
};
const EMPHASIS_IDS: Partial<Record<EffectType, number>> = {
  pulse: 26,
  colorPulse: 19,
  teeter: 32,
  spin: 8,
  growShrink: 6,
  transparency: 9,
};

// The entrance an exit plays backward, with the option it would have.
// Float Out's options say which way it moves, so they swap.
function asEntrance(step: Pick<AnimationStep, "effect" | "option">) {
  const exit = EFFECTS[step.effect].class === "exit";
  const effect = exit ? ENTRANCE_OF[step.effect]! : step.effect;
  const swap: Record<string, string> = { up: "down", down: "up" };
  const option = exit && effect === "floatIn" ? swap[step.option] : step.option;
  return { effect, option, exit };
}

export function presetOf(
  step: Pick<AnimationStep, "effect" | "option">,
): Preset {
  const cls = EFFECTS[step.effect].class;
  if (cls === "emphasis")
    return { class: "emph", id: EMPHASIS_IDS[step.effect]!, subtype: 0 };
  if (cls === "path")
    return {
      class: "path",
      id: PATH_IDS[step.effect]?.[step.option] ?? 0,
      subtype: 0,
    };
  const { effect, option, exit } = asEntrance(step);
  const at = (id: number, subtype = 0): Preset => ({
    class: exit ? "exit" : "entr",
    id,
    subtype,
  });
  switch (effect) {
    case "flyIn":
      return at(2, SIDE_SUBTYPES[option]);
    case "floatIn":
      return at(option === "down" ? 47 : 42);
    case "split":
      return at(16, SPLIT_SUBTYPES[option]);
    case "wipe":
      return at(22, SIDE_SUBTYPES[option]);
    case "shape": {
      const [kind, way] = option.split("-");
      return at(SHAPE_IDS[kind], way === "out" ? 32 : 16);
    }
    case "wheel":
      return at(21, Number(option));
    case "randomBars":
      return at(14, option === "vertical" ? 5 : 10);
    case "growTurn":
      return at(31);
    case "zoom":
      return at(53, exit ? 32 : 16);
    case "swivel":
      return at(45);
    case "bounce":
      return at(26);
    case "fade":
      return at(10);
    default:
      return at(1);
  }
}

// Writes one effect's behaviors. Ids go in document order, as PowerPoint
// numbers them, so each node takes its id before its children are written.
class Writer {
  private last = 0;
  id() {
    return ++this.last;
  }

  visibility(target: string, show: boolean, at: number) {
    return `<p:set><p:cBhvr><p:cTn id="${this.id()}" dur="1" fill="hold"><p:stCondLst><p:cond delay="${at}"/></p:stCondLst></p:cTn>${target}<p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="${show ? "visible" : "hidden"}"/></p:to></p:set>`;
  }

  filter(way: "in" | "out", filter: string, dur: number, target: string) {
    return `<p:animEffect transition="${way}" filter="${filter}"><p:cBhvr><p:cTn id="${this.id()}" dur="${dur}"/>${target}</p:cBhvr></p:animEffect>`;
  }

  anim(
    attr: string,
    values: [string, string, string?][],
    dur: number,
    target: string,
    options: { additive?: boolean; hold?: boolean } = {},
  ) {
    const val = (v: string) =>
      /^-?[\d.]+$/.test(v)
        ? `<p:fltVal val="${v}"/>`
        : `<p:strVal val="${v}"/>`;
    const tavs = values
      .map(
        ([tm, v, fmla]) =>
          `<p:tav tm="${tm}"${fmla ? ` fmla="${fmla}"` : ""}><p:val>${val(v)}</p:val></p:tav>`,
      )
      .join("");
    return `<p:anim calcmode="lin" valueType="num"><p:cBhvr${options.additive ? ' additive="base"' : ""}><p:cTn id="${this.id()}" dur="${dur}"${options.hold ? ' fill="hold"' : ""}/>${target}<p:attrNameLst><p:attrName>${attr}</p:attrName></p:attrNameLst></p:cBhvr><p:tavLst>${tavs}</p:tavLst></p:anim>`;
  }

  // A run of behaviors as PowerPoint wrote them for a `base` ms effect,
  // with "@" for the target, timed for `dur` ms instead. Each behavior's
  // start and end are scaled, not its length, so the last one still ends
  // at exactly `dur`.
  raw(template: string, base: number, dur: number, target: string) {
    const scale = (ms: number) => Math.round((ms * dur) / base);
    return template
      .replace(
        / dur="(\d+)"([^>]*>)(?:<p:stCondLst><p:cond delay="(\d+)"\/>)?/g,
        (_, length: string, rest: string, delay?: string) => {
          const start = Number(delay ?? 0);
          const at = scale(start);
          return ` dur="${scale(start + Number(length)) - at}"${rest}${delay === undefined ? "" : `<p:stCondLst><p:cond delay="${at}"/>`}`;
        },
      )
      .replace(/<p:cTn /g, () => `<p:cTn id="${this.id()}" `)
      .replace(/@/g, target);
  }
}

const SWIVEL_OUT_WIDTHS = [
  "ppt_w",
  "0.92*ppt_w",
  "0.71*ppt_w",
  "0.38*ppt_w",
  "0",
  "-0.38*ppt_w",
  "-0.71*ppt_w",
  "-0.92*ppt_w",
  "-ppt_w",
  "-0.92*ppt_w",
  "-0.71*ppt_w",
  "-0.38*ppt_w",
  "0",
  "0.38*ppt_w",
  "0.71*ppt_w",
  "0.92*ppt_w",
  "ppt_w",
  "0.92*ppt_w",
  "0.71*ppt_w",
  "0.38*ppt_w",
  "0",
];

const HOP_FILTER =
  "0, 0; 0.125,0.2665; 0.25,0.4; 0.375,0.465; 0.5,0.5;  0.625,0.535; 0.75,0.6; 0.875,0.7335; 1,1";
const TENTHS = Array.from({ length: 11 }, (_, i) => i * 10000);

const BOUNCE_IN = `<p:animEffect transition="in" filter="wipe(down)"><p:cBhvr><p:cTn dur="580"><p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn>@</p:cBhvr></p:animEffect><p:anim calcmode="lin" valueType="num"><p:cBhvr><p:cTn dur="1822" tmFilter="0,0; 0.14,0.36; 0.43,0.73; 0.71,0.91; 1.0,1.0"><p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn>@<p:attrNameLst><p:attrName>ppt_x</p:attrName></p:attrNameLst></p:cBhvr><p:tavLst><p:tav tm="0"><p:val><p:strVal val="#ppt_x-0.25"/></p:val></p:tav><p:tav tm="100000"><p:val><p:strVal val="#ppt_x"/></p:val></p:tav></p:tavLst></p:anim><p:anim calcmode="lin" valueType="num"><p:cBhvr><p:cTn dur="664" tmFilter="0.0,0.0; 0.25,0.07; 0.50,0.2; 0.75,0.467; 1.0,1.0"><p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn>@<p:attrNameLst><p:attrName>ppt_y</p:attrName></p:attrNameLst></p:cBhvr><p:tavLst><p:tav tm="0" fmla="#ppt_y-sin(pi*$)/3"><p:val><p:fltVal val="0.5"/></p:val></p:tav><p:tav tm="100000"><p:val><p:fltVal val="1"/></p:val></p:tav></p:tavLst></p:anim><p:anim calcmode="lin" valueType="num"><p:cBhvr><p:cTn dur="664" tmFilter="0, 0; 0.125,0.2665; 0.25,0.4; 0.375,0.465; 0.5,0.5;  0.625,0.535; 0.75,0.6; 0.875,0.7335; 1,1"><p:stCondLst><p:cond delay="664"/></p:stCondLst></p:cTn>@<p:attrNameLst><p:attrName>ppt_y</p:attrName></p:attrNameLst></p:cBhvr><p:tavLst><p:tav tm="0" fmla="#ppt_y-sin(pi*$)/9"><p:val><p:fltVal val="0"/></p:val></p:tav><p:tav tm="100000"><p:val><p:fltVal val="1"/></p:val></p:tav></p:tavLst></p:anim><p:anim calcmode="lin" valueType="num"><p:cBhvr><p:cTn dur="332" tmFilter="0, 0; 0.125,0.2665; 0.25,0.4; 0.375,0.465; 0.5,0.5;  0.625,0.535; 0.75,0.6; 0.875,0.7335; 1,1"><p:stCondLst><p:cond delay="1324"/></p:stCondLst></p:cTn>@<p:attrNameLst><p:attrName>ppt_y</p:attrName></p:attrNameLst></p:cBhvr><p:tavLst><p:tav tm="0" fmla="#ppt_y-sin(pi*$)/27"><p:val><p:fltVal val="0"/></p:val></p:tav><p:tav tm="100000"><p:val><p:fltVal val="1"/></p:val></p:tav></p:tavLst></p:anim><p:anim calcmode="lin" valueType="num"><p:cBhvr><p:cTn dur="164" tmFilter="0, 0; 0.125,0.2665; 0.25,0.4; 0.375,0.465; 0.5,0.5;  0.625,0.535; 0.75,0.6; 0.875,0.7335; 1,1"><p:stCondLst><p:cond delay="1656"/></p:stCondLst></p:cTn>@<p:attrNameLst><p:attrName>ppt_y</p:attrName></p:attrNameLst></p:cBhvr><p:tavLst><p:tav tm="0" fmla="#ppt_y-sin(pi*$)/81"><p:val><p:fltVal val="0"/></p:val></p:tav><p:tav tm="100000"><p:val><p:fltVal val="1"/></p:val></p:tav></p:tavLst></p:anim>${squash([650, 1312, 1642, 1808])}`;

const BOUNCE_OUT = `<p:animEffect transition="out" filter="wipe(down)"><p:cBhvr><p:cTn dur="180" accel="50000"><p:stCondLst><p:cond delay="1820"/></p:stCondLst></p:cTn>@</p:cBhvr></p:animEffect><p:anim calcmode="lin" valueType="num"><p:cBhvr><p:cTn dur="1822" tmFilter="0,0; 0.14,0.31; 0.43,0.73; 0.71,0.91; 1.0,1.0"><p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn>@<p:attrNameLst><p:attrName>ppt_x</p:attrName></p:attrNameLst></p:cBhvr><p:tavLst><p:tav tm="0"><p:val><p:strVal val="ppt_x"/></p:val></p:tav><p:tav tm="100000"><p:val><p:strVal val="#ppt_x+0.25"/></p:val></p:tav></p:tavLst></p:anim><p:anim calcmode="lin" valueType="num"><p:cBhvr><p:cTn dur="178"><p:stCondLst><p:cond delay="1822"/></p:stCondLst></p:cTn>@<p:attrNameLst><p:attrName>ppt_x</p:attrName></p:attrNameLst></p:cBhvr><p:tavLst><p:tav tm="0"><p:val><p:strVal val="ppt_x"/></p:val></p:tav><p:tav tm="100000"><p:val><p:strVal val="ppt_x"/></p:val></p:tav></p:tavLst></p:anim>${hops(
  [
    0,
    664,
    "0.0,0.0;0.25,0.07;0.50,0.2;0.75,0.467;1.0,1.0",
    [
      "ppt_y",
      "ppt_y+0.026",
      "ppt_y+0.052",
      "ppt_y+0.078",
      "ppt_y+0.103",
      "ppt_y+0.151",
      "ppt_y+0.196",
      "ppt_y+0.236",
      "ppt_y+0.270",
      "ppt_y+0.297",
      "ppt_y+0.317",
      "ppt_y+0.329",
      "ppt_y+0.333",
    ],
    [
      0, 5000, 10000, 15000, 20000, 30000, 40000, 50000, 60000, 70000, 80000,
      90000, 100000,
    ],
  ],
  [
    664,
    664,
    HOP_FILTER,
    arc("0.034", "0.065", "0.090", "0.106", "0.111"),
    TENTHS,
  ],
  [
    1324,
    332,
    HOP_FILTER,
    arc("0.011", "0.022", "0.030", "0.035", "0.037"),
    TENTHS,
  ],
  [
    1656,
    164,
    HOP_FILTER,
    arc("0.004", "0.007", "0.010", "0.012", "0.0123"),
    TENTHS,
  ],
)}<p:anim calcmode="lin" valueType="num"><p:cBhvr><p:cTn dur="180" accel="50000"><p:stCondLst><p:cond delay="1820"/></p:stCondLst></p:cTn>@<p:attrNameLst><p:attrName>ppt_y</p:attrName></p:attrNameLst></p:cBhvr><p:tavLst><p:tav tm="0"><p:val><p:strVal val="ppt_y"/></p:val></p:tav><p:tav tm="100000"><p:val><p:strVal val="ppt_y+ppt_h"/></p:val></p:tav></p:tavLst></p:anim>${squash([620, 1312, 1642, 1808])}`;

// Bounce's squash as it lands: flattened to 60, 80, 90 and 95% in turn.
function squash(at: number[]): string {
  return at
    .map(
      (ms, i) =>
        `<p:animScale><p:cBhvr><p:cTn dur="26"><p:stCondLst><p:cond delay="${ms}"/></p:stCondLst></p:cTn>@</p:cBhvr><p:to x="100000" y="${[60000, 80000, 90000, 95000][i]}"/></p:animScale><p:animScale><p:cBhvr><p:cTn dur="166" decel="50000"><p:stCondLst><p:cond delay="${ms + 26}"/></p:stCondLst></p:cTn>@</p:cBhvr><p:to x="100000" y="100000"/></p:animScale>`,
    )
    .join("");
}

// One hop of Bounce Out, up and back down through these heights.
function arc(...up: string[]): string[] {
  const rise = up.map((h) => `ppt_y-${h}`);
  return ["ppt_y", ...rise, ...rise.slice(0, -1).reverse(), "ppt_y"];
}

function hops(...list: [number, number, string, string[], number[]][]): string {
  return list
    .map(
      ([delay, dur, filter, values, times]) =>
        `<p:anim calcmode="lin" valueType="num"><p:cBhvr><p:cTn dur="${dur}" tmFilter="${filter}"><p:stCondLst><p:cond delay="${delay}"/></p:stCondLst></p:cTn>@<p:attrNameLst><p:attrName>ppt_y</p:attrName></p:attrNameLst></p:cBhvr><p:tavLst>${values.map((v, i) => `<p:tav tm="${times[i]}"><p:val><p:strVal val="${v}"/></p:val></p:tav>`).join("")}</p:tavLst></p:anim>`,
    )
    .join("");
}

const PULSE = `<p:animEffect transition="out" filter="fade"><p:cBhvr><p:cTn dur="500" tmFilter="0, 0; .2, .5; .8, .5; 1, 0"/>@</p:cBhvr></p:animEffect><p:animScale><p:cBhvr><p:cTn dur="250" autoRev="1" fill="hold"/>@</p:cBhvr><p:by x="105000" y="105000"/></p:animScale>`;

const TEETER = [
  [120000, 100, 0],
  [-240000, 200, 200],
  [240000, 200, 400],
  [-240000, 200, 600],
  [120000, 200, 800],
]
  .map(
    ([by, dur, delay]) =>
      `<p:animRot by="${by}"><p:cBhvr><p:cTn dur="${dur}" fill="hold"><p:stCondLst><p:cond delay="${delay}"/></p:stCondLst></p:cTn>@<p:attrNameLst><p:attrName>r</p:attrName></p:attrNameLst></p:cBhvr></p:animRot>`,
  )
  .join("");

function colorPulse(color: string): string {
  const to = `<p:to><a:srgbClr val="${color.slice(1).toUpperCase()}"/></p:to>`;
  const set = (attr: string, value: string) =>
    `<p:set><p:cBhvr><p:cTn dur="500" fill="hold"/>@<p:attrNameLst><p:attrName>${attr}</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="${value}"/></p:to></p:set>`;
  return `<p:animClr clrSpc="rgb" dir="cw"><p:cBhvr override="childStyle"><p:cTn dur="500" fill="hold"/>@<p:attrNameLst><p:attrName>style.color</p:attrName></p:attrNameLst></p:cBhvr>${to}</p:animClr><p:animClr clrSpc="rgb" dir="cw"><p:cBhvr><p:cTn dur="500" fill="hold"/>@<p:attrNameLst><p:attrName>fillcolor</p:attrName></p:attrNameLst></p:cBhvr>${to}</p:animClr>${set("fill.type", "solid")}${set("fill.on", "true")}`;
}

// A custom path in PowerPoint's form: slide widths and heights from where
// the box is.
export function customPathString(points: [number, number][]): string {
  const f = (n: number) => String(Math.round(n * 10000) / 10000);
  return `M ${points.map(([x, y]) => `${f(x / SLIDE_WIDTH)} ${f(y / SLIDE_HEIGHT)}`).join(" L ")} E`;
}

function behaviors(w: Writer, step: AnimationStep, target: string): string {
  const dur = step.duration;
  const cls = EFFECTS[step.effect].class;
  if (cls === "path") {
    const path =
      step.effect === "customPath"
        ? customPathString(step.path ?? [[0, 0]])
        : PRESET_PATHS[step.effect][step.option];
    return `<p:animMotion origin="layout" path="${path}" pathEditMode="relative" ptsTypes=""><p:cBhvr><p:cTn id="${w.id()}" dur="${dur}" fill="hold"/>${target}<p:attrNameLst><p:attrName>ppt_x</p:attrName><p:attrName>ppt_y</p:attrName></p:attrNameLst></p:cBhvr></p:animMotion>`;
  }
  if (cls === "emphasis") {
    switch (step.effect) {
      case "pulse":
        return w.raw(PULSE, 500, dur, target);
      case "colorPulse":
        return w.raw(colorPulse(step.color ?? "#ed7d31"), 500, dur, target);
      case "teeter":
        return w.raw(TEETER, 1000, dur, target);
      case "spin":
        return `<p:animRot by="${Number(step.option) * 60000}"><p:cBhvr><p:cTn id="${w.id()}" dur="${dur}" fill="hold"/>${target}<p:attrNameLst><p:attrName>r</p:attrName></p:attrNameLst></p:cBhvr></p:animRot>`;
      case "growShrink": {
        const by = Number(step.option) * 1000;
        return `<p:animScale><p:cBhvr><p:cTn id="${w.id()}" dur="${dur}" fill="hold"/>${target}</p:cBhvr><p:by x="${by}" y="${by}"/></p:animScale>`;
      }
      default: {
        const opacity = String(1 - Number(step.option) / 100);
        return `<p:set><p:cBhvr><p:cTn id="${w.id()}" dur="indefinite"/>${target}<p:attrNameLst><p:attrName>style.opacity</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="${opacity}"/></p:to></p:set><p:animEffect filter="image" prLst="opacity: ${opacity}"><p:cBhvr rctx="IE"><p:cTn id="${w.id()}" dur="indefinite"/>${target}</p:cBhvr></p:animEffect>`;
      }
    }
  }
  const { effect, option, exit } = asEntrance(step);
  // Entrances show the box first; exits hide it as they end.
  const show = exit ? "" : w.visibility(target, true, 0);
  const way = exit ? "out" : "in";
  const fade = () => w.filter(way, "fade", dur, target);
  const hide = () =>
    exit ? w.visibility(target, false, Math.max(0, dur - 1)) : "";
  // Entrances move from somewhere to where the box is ("#ppt_x"); exits
  // from where it is ("ppt_x") to somewhere.
  const move = (attr: string, away: string) =>
    w.anim(
      attr,
      exit
        ? [
            ["0", attr],
            ["100000", away.replace(/#/g, "")],
          ]
        : [
            ["0", away],
            ["100000", `#${attr}`],
          ],
      dur,
      target,
      { additive: true, hold: !exit },
    );
  const grow = (attr: string, from: string, to: string) =>
    w.anim(
      attr,
      exit
        ? [
            ["0", to.replace(/#/g, "")],
            ["100000", from],
          ]
        : [
            ["0", from],
            ["100000", to],
          ],
      dur,
      target,
      { hold: !exit },
    );
  switch (effect) {
    case "appear":
      return exit ? w.visibility(target, false, 0) : show;
    case "fade":
      return show + fade() + hide();
    case "flyIn": {
      const x = option.includes("left")
        ? "0-#ppt_w/2"
        : option.includes("right")
          ? "1+#ppt_w/2"
          : "#ppt_x";
      const y = option.includes("top")
        ? "0-#ppt_h/2"
        : option.includes("bottom")
          ? "1+#ppt_h/2"
          : "#ppt_y";
      return show + move("ppt_x", x) + move("ppt_y", y) + hide();
    }
    case "floatIn": {
      const shift = option === "down" ? "-.1" : "+.1";
      const values = (attr: string, by = ""): [string, string][] =>
        exit
          ? [
              ["0", attr],
              ["100000", `${attr}${by}`],
            ]
          : [
              ["0", `#${attr}${by}`],
              ["100000", `#${attr}`],
            ];
      const plain = (attr: string, by?: string) =>
        w.anim(attr, values(attr, by), dur, target, { hold: !exit });
      return (
        show +
        fade() +
        plain("ppt_x") +
        plain("ppt_y", exit ? (shift === "+.1" ? "-.1" : "+.1") : shift) +
        hide()
      );
    }
    case "split":
      return show + w.filter(way, SPLIT_FILTERS[option], dur, target) + hide();
    case "wipe":
      return show + w.filter(way, WIPE_FILTERS[option], dur, target) + hide();
    case "shape": {
      const [kind, inOut] = option.split("-");
      return show + w.filter(way, `${kind}(${inOut})`, dur, target) + hide();
    }
    case "wheel":
      return show + w.filter(way, `wheel(${option})`, dur, target) + hide();
    case "randomBars":
      return show + w.filter(way, `randombar(${option})`, dur, target) + hide();
    case "growTurn":
      return (
        show +
        grow("ppt_w", "0", "#ppt_w") +
        grow("ppt_h", "0", "#ppt_h") +
        w.anim(
          "style.rotation",
          exit
            ? [
                ["0", "0"],
                ["100000", "90"],
              ]
            : [
                ["0", "90"],
                ["100000", "0"],
              ],
          dur,
          target,
          { hold: !exit },
        ) +
        fade() +
        hide()
      );
    case "zoom":
      return (
        show +
        grow("ppt_w", "0", "#ppt_w") +
        grow("ppt_h", "0", "#ppt_h") +
        fade() +
        hide()
      );
    case "swivel":
      return exit
        ? fade() +
            w.anim(
              "ppt_w",
              SWIVEL_OUT_WIDTHS.map((v, i) => [String(i * 5000), v]),
              dur,
              target,
            ) +
            w.anim(
              "ppt_h",
              [
                ["0", "ppt_h"],
                ["100000", "ppt_h"],
              ],
              dur,
              target,
            ) +
            hide()
        : show +
            fade() +
            w.anim(
              "ppt_w",
              [
                ["0", "0", "#ppt_w*sin(2.5*pi*$)"],
                ["100000", "1"],
              ],
              dur,
              target,
              { hold: true },
            ) +
            w.anim(
              "ppt_h",
              [
                ["0", "#ppt_h"],
                ["100000", "#ppt_h"],
              ],
              dur,
              target,
              { hold: true },
            );
    case "bounce":
      return exit
        ? w.raw(BOUNCE_OUT, 2000, dur, target) + hide()
        : show + w.raw(BOUNCE_IN, 2000, dur, target);
  }
  return show + hide();
}

// One of a box's shapes in the exported slide: its id there, and whether
// it's a shape with text (which PowerPoint can build by paragraph) or a
// picture or line.
export interface ShapeTarget {
  spid: number;
  text: boolean;
}

const NODE_TYPES: Record<Trigger, string> = {
  onClick: "clickEffect",
  withPrevious: "withEffect",
  afterPrevious: "afterEffect",
};

// <p:timing> for the slide's animations, or "" if it has none. `shapes`
// gives the shapes each box became; a step on a box with none is left out.
export function timingXml(
  slide: Slide,
  shapes: Map<string, ShapeTarget[]>,
): string {
  const w = new Writer();
  // Each box's steps are numbered per shape, and PowerPoint lists each
  // (shape, number) it builds in bldLst.
  const groups = new Map<string, number>();
  const builds: string[] = [];
  const grpId = (
    spid: number,
    step: number,
    el: ShapeTarget,
    byParagraph: boolean,
    textBox: boolean,
  ) => {
    const key = `${spid} ${step}`;
    if (!groups.has(key)) {
      const n = [...groups.keys()].filter((k) =>
        k.startsWith(`${spid} `),
      ).length;
      groups.set(key, n);
      if (el.text)
        builds.push(
          `<p:bldP spid="${spid}" grpId="${n}"${byParagraph ? ' build="p"' : ""}${byParagraph && textBox ? "" : ' animBg="1"'}/>`,
        );
    }
    return groups.get(key)!;
  };
  // 1 and 2 are the root and the main sequence, written last.
  w.id();
  w.id();
  const clicks = timeline(slide)
    .map((click, c) => {
      const groupId = w.id();
      let subgroups = "";
      let open: { id: number; start: number; effects: string } | null = null;
      const close = () =>
        open
          ? `<p:par><p:cTn id="${open.id}" fill="hold"><p:stCondLst><p:cond delay="${open.start}"/></p:stCondLst><p:childTnLst>${open.effects}</p:childTnLst></p:cTn></p:par>`
          : "";
      for (const part of click.parts) {
        const step = slide.animations[part.step];
        const targets = shapes.get(part.elementId) ?? [];
        if (targets.length === 0) continue;
        if (!open || part.trigger !== "withPrevious") {
          subgroups += close();
          open = { id: w.id(), start: part.start - step.delay, effects: "" };
        }
        const preset = presetOf(step);
        const el = slide.elements.find((e) => e.id === part.elementId);
        const textBox = el?.type === "text";
        // What this part animates: the whole box, or one paragraph, with
        // the first paragraph bringing the box's shape and picture along.
        const pieces: { spid: number; target: string; shape: ShapeTarget }[] =
          [];
        for (const shape of targets) {
          const spTgt = (inner = "") =>
            `<p:tgtEl><p:spTgt spid="${shape.spid}"${inner ? `>${inner}</p:spTgt>` : "/>"}</p:tgtEl>`;
          if (part.paragraph === null || !shape.text) {
            if (part.paragraph === null || part.paragraph === 0)
              pieces.push({ spid: shape.spid, target: spTgt(), shape });
            continue;
          }
          if (part.paragraph === 0 && !textBox)
            pieces.push({ spid: shape.spid, target: spTgt("<p:bg/>"), shape });
          pieces.push({
            spid: shape.spid,
            target: spTgt(
              `<p:txEl><p:pRg st="${part.paragraph}" end="${part.paragraph}"/></p:txEl>`,
            ),
            shape,
          });
        }
        pieces.forEach((piece, k) => {
          const id = w.id();
          const group = grpId(
            piece.spid,
            part.step,
            piece.shape,
            part.paragraph !== null,
            textBox,
          );
          const nodeType = k === 0 ? NODE_TYPES[part.trigger] : "withEffect";
          const path =
            preset.class === "path" ? ' accel="50000" decel="50000"' : "";
          const fill = step.effect === "transparency" ? "" : ' fill="hold"';
          open!.effects += `<p:par><p:cTn id="${id}" presetID="${preset.id}" presetClass="${preset.class}" presetSubtype="${preset.subtype}"${path}${fill} grpId="${group}" nodeType="${nodeType}"><p:stCondLst><p:cond delay="${step.delay}"/></p:stCondLst><p:childTnLst>${behaviors(w, step, piece.target)}</p:childTnLst></p:cTn></p:par>`;
        });
      }
      subgroups += close();
      if (!subgroups) return "";
      // Steps before the first click start with the slide.
      const begin =
        c === 0 && !click.onClick
          ? '<p:cond evt="onBegin" delay="0"><p:tn val="2"/></p:cond>'
          : "";
      return `<p:par><p:cTn id="${groupId}" fill="hold"><p:stCondLst><p:cond delay="indefinite"/>${begin}</p:stCondLst><p:childTnLst>${subgroups}</p:childTnLst></p:cTn></p:par>`;
    })
    .join("");
  if (!clicks) return "";
  const slideCond = (evt: string) =>
    `<p:cond evt="${evt}" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond>`;
  return `<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>${clicks}</p:childTnLst></p:cTn><p:prevCondLst>${slideCond("onPrev")}</p:prevCondLst><p:nextCondLst>${slideCond("onNext")}</p:nextCondLst></p:seq></p:childTnLst></p:cTn></p:par></p:tnLst>${builds.length ? `<p:bldLst>${builds.join("")}</p:bldLst>` : ""}</p:timing>`;
}

// ---- Reading it back ----

const TRIGGERS_BY_NODE: Record<string, Trigger> = {
  clickEffect: "onClick",
  withEffect: "withPrevious",
  afterEffect: "afterPrevious",
};

// Every effect and option by the preset PowerPoint writes for it.
const BY_PRESET = new Map<string, { effect: EffectType; option: string }>();
for (const effect of EFFECT_TYPES) {
  const { options } = EFFECTS[effect];
  for (const [option] of options.length ? options : [["", ""]]) {
    const p = presetOf({ effect, option });
    const key =
      p.class === "emph" || p.class === "path"
        ? `${p.class} ${p.id}`
        : `${p.class} ${p.id} ${p.subtype}`;
    if (!BY_PRESET.has(key)) BY_PRESET.set(key, { effect, option });
  }
}

function descendants(node: XmlNode, name: string): XmlNode[] {
  return node.children.flatMap((c) => [
    ...(c.name === name ? [c] : []),
    ...descendants(c, name),
  ]);
}

const nearest = (value: number, tokens: string[]) =>
  tokens.reduce((best, t) =>
    Math.abs(Number(t) - value) < Math.abs(Number(best) - value) ? t : best,
  );

// The step an effect node is, without its box, or null if Redline has no
// effect like it.
function readEffect(
  effectTn: XmlNode,
): Omit<AnimationStep, "id" | "elementId" | "trigger" | "byParagraph"> | null {
  const cls = effectTn.attrs.presetClass;
  const id = effectTn.attrs.presetID;
  const key =
    cls === "emph" || cls === "path"
      ? `${cls} ${id}`
      : `${cls} ${id} ${effectTn.attrs.presetSubtype ?? "0"}`;
  const found =
    BY_PRESET.get(key) ??
    (cls === "path" ? { effect: "customPath" as const, option: "" } : null);
  if (!found) return null;
  let { option } = found;
  const ms = (v: string | undefined) => (v && /^\d+$/.test(v) ? Number(v) : 0);
  // How long it runs: until its last behavior ends, not counting the
  // instant it's shown or hidden.
  let duration = 0;
  for (const bhvr of descendants(effectTn, "p:cBhvr")) {
    const names = descendants(bhvr, "p:attrName").map((a) => a.text);
    if (names.includes("style.visibility")) continue;
    const tn = child(bhvr, "p:cTn");
    const delay = ms(child(tn, "p:stCondLst", "p:cond")?.attrs.delay);
    duration = Math.max(duration, delay + ms(tn?.attrs.dur));
  }
  if (found.effect === "transparency" || EFFECTS[found.effect].duration === 0)
    duration = EFFECTS[found.effect].duration;
  const tokens = EFFECTS[found.effect].options.map(([t]) => t);
  let color: string | undefined;
  let path: [number, number][] | undefined;
  if (found.effect === "spin") {
    const by = Number(descendants(effectTn, "p:animRot")[0]?.attrs.by ?? 0);
    option = nearest(by / 60000, tokens);
  } else if (found.effect === "growShrink") {
    const by = child(descendants(effectTn, "p:animScale")[0], "p:by");
    option = nearest(Number(by?.attrs.x ?? 150000) / 1000, tokens);
  } else if (found.effect === "transparency") {
    const to = descendants(effectTn, "p:strVal")[0]?.attrs.val;
    option = nearest((1 - Number(to ?? 0.5)) * 100, tokens);
  } else if (found.effect === "colorPulse") {
    const rgb = descendants(effectTn, "a:srgbClr")[0]?.attrs.val;
    if (rgb) color = `#${rgb.toLowerCase()}`;
  } else if (found.effect === "customPath") {
    const d = descendants(effectTn, "p:animMotion")[0]?.attrs.path ?? "";
    const numbers = (d.match(/-?[\d.]+(?:e-?\d+)?/g) ?? []).map(Number);
    // A curve's control points are left out; its end points are kept.
    const ends = d.match(/[MLC][^MLCZE]*/g) ?? [];
    path = [];
    let at = 0;
    for (const segment of ends) {
      const count = (segment.match(/-?[\d.]+(?:e-?\d+)?/g) ?? []).length;
      const [x, y] = numbers.slice(at + count - 2, at + count);
      at += count;
      if (x !== undefined && y !== undefined)
        path.push([x * SLIDE_WIDTH, y * SLIDE_HEIGHT]);
    }
  }
  return {
    effect: found.effect,
    option,
    delay: ms(child(effectTn, "p:stCondLst", "p:cond")?.attrs.delay),
    duration,
    ...(color ? { color } : {}),
    ...(path ? { path } : {}),
  };
}

// The slide's animations from its XML root. `boxes` maps a shape's id to
// the box it became. Effects Redline has none like, and ones on shapes that
// didn't become boxes, are counted in `skipped`.
export function slideAnimations(
  slide: XmlNode | undefined,
  boxes: Map<string, string>,
): { animations: AnimationStep[]; skipped: number } {
  const root = child(slide, "p:timing", "p:tnLst", "p:par", "p:cTn");
  const main = descendants(
    root ?? { name: "", attrs: {}, children: [], text: "" },
    "p:cTn",
  ).find((tn) => tn.attrs.nodeType === "mainSeq");
  const steps: AnimationStep[] = [];
  // A by-paragraph step is one node per paragraph, all with one grpId.
  const byGroup = new Map<string, AnimationStep>();
  let skipped = 0;
  for (const click of children(child(main, "p:childTnLst"), "p:par"))
    for (const sub of children(child(click, "p:cTn", "p:childTnLst"), "p:par"))
      for (const par of children(
        child(sub, "p:cTn", "p:childTnLst"),
        "p:par",
      )) {
        const tn = child(par, "p:cTn");
        if (!tn?.attrs.presetClass) continue;
        const spTgt = descendants(tn, "p:spTgt")[0];
        const elementId = boxes.get(spTgt?.attrs.spid ?? "");
        const effect = readEffect(tn);
        if (!effect || !elementId) {
          skipped++;
          continue;
        }
        const paragraph =
          spTgt && (child(spTgt, "p:txEl") || child(spTgt, "p:bg"));
        const key = `${spTgt?.attrs.spid} ${tn.attrs.grpId}`;
        const same = byGroup.get(key);
        if (paragraph && same && same.effect === effect.effect) {
          same.byParagraph = true;
          continue;
        }
        const step: AnimationStep = {
          id: `step${steps.length + 1}`,
          elementId,
          trigger: TRIGGERS_BY_NODE[tn.attrs.nodeType] ?? "onClick",
          byParagraph: false,
          ...effect,
        };
        steps.push(step);
        if (paragraph) byGroup.set(key, step);
      }
  return { animations: animationsWithDefaults(steps), skipped };
}
