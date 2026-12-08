import { useState } from "react";
import type * as Y from "yjs";
import {
  type AnimationStep,
  clickNumbers,
  defaultStep,
  type EffectClass,
  effectLabel,
  EFFECT_TYPES,
  EFFECTS,
  type EffectType,
  MAX_TIME,
  paragraphCount,
  timeline,
  TRIGGER_LABELS,
  TRIGGERS,
  type Trigger,
} from "../shared/animations";
import {
  newId,
  setAnimations,
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  type Slide,
} from "../shared/deck";
import { NAMES } from "./Inspector";

const CLASSES: { cls: EffectClass; label: string }[] = [
  { cls: "entrance", label: "Entrance" },
  { cls: "emphasis", label: "Emphasis" },
  { cls: "exit", label: "Exit" },
  { cls: "path", label: "Motion path" },
];

// What the pane calls a box: its name, else its first line of text, else
// its kind.
function boxName(slide: Slide, id: string): string {
  const el = slide.elements.find((e) => e.id === id);
  if (!el) return "A deleted box";
  const text = el.text.split("\n")[0].trim();
  return (
    el.name ||
    (text
      ? text.length > 28
        ? `${text.slice(0, 28)}…`
        : text
      : NAMES[el.type])
  );
}

// Where each step sits in its click, in ms: from its first part's start
// to its last part's end.
function spans(slide: Slide) {
  const out = slide.animations.map(() => ({ start: Infinity, end: 0 }));
  for (const click of timeline(slide))
    for (const part of click.parts) {
      const span = out[part.step];
      span.start = Math.min(span.start, part.start);
      span.end = Math.max(span.end, part.end);
    }
  return out;
}

// The click and moment a step starts at, for "Play from here".
export function startOf(slide: Slide, step: number) {
  const clicks = timeline(slide);
  for (const [c, click] of clicks.entries()) {
    const part = click.parts.find((p) => p.step === step);
    if (part) return { click: c, t: part.start };
  }
  return { click: 0, t: 0 };
}

// PowerPoint's gallery: pick an effect for the selected box. Hovering one
// plays it on the slide.
function EffectPicker({
  onPick,
  onHover,
}: {
  onPick: (effect: EffectType) => void;
  onHover: (effect: EffectType) => void;
}) {
  return (
    <div className="effect-picker">
      {CLASSES.map(({ cls, label }) => (
        <div key={cls} className={`effect-group ${cls}`}>
          <h5>{label}</h5>
          <div className="effects">
            {EFFECT_TYPES.filter((e) => EFFECTS[e].class === cls).map(
              (effect) => (
                <button
                  key={effect}
                  className={cls}
                  onMouseEnter={() => onHover(effect)}
                  onFocus={() => onHover(effect)}
                  onClick={() => onPick(effect)}
                >
                  {EFFECTS[effect].label}
                </button>
              ),
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

// The slide's animations in the order they play, like PowerPoint's
// Animation Pane: drag to reorder, pick when each starts and how long it
// takes, and play from any step.
export function AnimationPane({
  doc,
  slide,
  selectedId,
  onSelect,
  onPlay,
  onPreview,
}: {
  doc: Y.Doc;
  slide: Slide;
  selectedId: string | null;
  onSelect: (id: string) => void;
  // Plays the slide's animations from this step, or all of them.
  onPlay: (step: number) => void;
  // Plays one step alone, as a hover preview.
  onPreview: (step: AnimationStep) => void;
}) {
  const [picking, setPicking] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const steps = slide.animations;
  const numbers = clickNumbers(slide);
  const timing = spans(slide);
  const longest = Math.max(1, ...timing.map((s) => s.end));
  const selected = slide.elements.find((el) => el.id === selectedId) ?? null;

  const save = (next: AnimationStep[]) => setAnimations(doc, slide.id, next);
  const change = (i: number, fields: Partial<AnimationStep>) =>
    save(steps.map((s, k) => (k === i ? { ...s, ...fields } : s)));
  const move = (from: number, to: number) => {
    const next = [...steps];
    const [step] = next.splice(from, 1);
    next.splice(to > from ? to - 1 : to, 0, step);
    save(next);
  };
  const add = (effect: EffectType) => {
    if (!selected) return;
    const step = defaultStep(newId(), selected.id, effect);
    save([...steps, step]);
    setPicking(false);
    setOpenId(step.id);
    onPreview(step);
  };

  return (
    <section className="panel animation-pane">
      <h3>
        Animations
        {steps.length > 0 && (
          <button
            className="play-all"
            title="Play every step, one after another"
            onClick={() => onPlay(0)}
          >
            ▶ Play all
          </button>
        )}
      </h3>
      <button
        className="add-animation"
        disabled={!selected}
        aria-expanded={picking}
        title={
          selected
            ? "Pick an effect for the selected box. Hover one to see it."
            : "Select a box on the slide first."
        }
        onClick={() => setPicking(!picking)}
      >
        {selected
          ? `Add animation to ${boxName(slide, selected.id)}`
          : "Select a box to add an animation"}
      </button>
      {picking && selected && (
        <EffectPicker
          onPick={add}
          onHover={(effect) =>
            onPreview(defaultStep("preview", selected.id, effect))
          }
        />
      )}
      {steps.length === 0 ? (
        <p className="hint">
          Steps play in order. Each starts on a click, with the step before, or
          after it.
        </p>
      ) : (
        <ol className="steps">
          {steps.map((step, i) => {
            const cls = EFFECTS[step.effect].class;
            const open = openId === step.id;
            const el = slide.elements.find((e) => e.id === step.elementId);
            const span = timing[i];
            return (
              <li
                key={step.id}
                className={[
                  "step",
                  cls,
                  step.elementId === selectedId ? "mine" : "",
                  dropAt === i ? "drop-before" : "",
                  dropAt === steps.length && i === steps.length - 1
                    ? "drop-after"
                    : "",
                ].join(" ")}
                draggable
                onDragStart={(e) => {
                  setDragFrom(i);
                  e.dataTransfer.effectAllowed = "move";
                }}
                onDragOver={(e) => {
                  if (dragFrom === null) return;
                  e.preventDefault();
                  const box = e.currentTarget.getBoundingClientRect();
                  setDropAt(e.clientY > box.top + box.height / 2 ? i + 1 : i);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (
                    dragFrom !== null &&
                    dropAt !== null &&
                    dropAt !== dragFrom
                  )
                    move(dragFrom, dropAt);
                  setDragFrom(null);
                  setDropAt(null);
                }}
                onDragEnd={() => {
                  setDragFrom(null);
                  setDropAt(null);
                }}
              >
                {/* Not a <button>: Firefox won't start a drag on one, and
                    the row is what people drag. */}
                <div
                  className="step-row"
                  role="button"
                  tabIndex={0}
                  aria-expanded={open}
                  onClick={() => {
                    setOpenId(open ? null : step.id);
                    if (el) onSelect(el.id);
                  }}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter" && e.key !== " ") return;
                    e.preventDefault();
                    e.currentTarget.click();
                  }}
                >
                  <span
                    className="click-number"
                    title={
                      step.trigger === "onClick"
                        ? `Click ${numbers[i]}`
                        : TRIGGER_LABELS[step.trigger]
                    }
                  >
                    {step.trigger === "onClick" ? numbers[i] : ""}
                  </span>
                  <span className="step-name">
                    <b>{boxName(slide, step.elementId)}</b>
                    <span>{effectLabel(step)}</span>
                  </span>
                  <span
                    className="bar"
                    title={`${(span.start / 1000).toFixed(2)}–${(span.end / 1000).toFixed(2)} s into the click`}
                  >
                    <span
                      style={{
                        left: `${(span.start / longest) * 100}%`,
                        width: `max(3px, ${((span.end - span.start) / longest) * 100}%)`,
                      }}
                    />
                  </span>
                </div>
                {open && (
                  <div className="step-detail">
                    <div className="grid">
                      {EFFECTS[step.effect].options.length > 0 && (
                        <label>
                          Effect
                          <select
                            value={step.option}
                            onChange={(e) =>
                              change(i, { option: e.target.value })
                            }
                          >
                            {EFFECTS[step.effect].options.map(
                              ([token, label]) => (
                                <option key={token} value={token}>
                                  {label}
                                </option>
                              ),
                            )}
                          </select>
                        </label>
                      )}
                      <label>
                        Start
                        <select
                          value={step.trigger}
                          onChange={(e) =>
                            change(i, { trigger: e.target.value as Trigger })
                          }
                        >
                          {TRIGGERS.map((t) => (
                            <option key={t} value={t}>
                              {TRIGGER_LABELS[t]}
                            </option>
                          ))}
                        </select>
                      </label>
                      <Seconds
                        label="Delay"
                        ms={step.delay}
                        onChange={(delay) => change(i, { delay })}
                      />
                      {EFFECTS[step.effect].duration > 0 && (
                        <Seconds
                          label="Seconds"
                          ms={step.duration}
                          onChange={(duration) => change(i, { duration })}
                        />
                      )}
                      {step.effect === "colorPulse" && (
                        <label>
                          Color
                          <input
                            type="color"
                            value={step.color}
                            onChange={(e) =>
                              change(i, { color: e.target.value })
                            }
                          />
                        </label>
                      )}
                    </div>
                    {cls !== "path" && paragraphCount(el) > 1 && (
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={step.byParagraph}
                          onChange={(e) =>
                            change(i, { byParagraph: e.target.checked })
                          }
                        />
                        One paragraph at a time
                      </label>
                    )}
                    <div className="row">
                      <button onClick={() => onPlay(i)}>
                        ▶ Play from here
                      </button>
                      <button
                        disabled={i === 0}
                        aria-label="Move earlier"
                        onClick={() => move(i, i - 1)}
                      >
                        ↑
                      </button>
                      <button
                        disabled={i === steps.length - 1}
                        aria-label="Move later"
                        onClick={() => move(i, i + 2)}
                      >
                        ↓
                      </button>
                      <button
                        className="danger"
                        onClick={() => save(steps.filter((_, k) => k !== i))}
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

function Seconds({
  label,
  ms,
  onChange,
}: {
  label: string;
  ms: number;
  onChange: (ms: number) => void;
}) {
  return (
    <label>
      {label}
      <input
        type="number"
        min={0}
        max={MAX_TIME / 1000}
        step={0.25}
        value={ms / 1000}
        onChange={(e) => {
          const seconds = Number(e.target.value);
          if (Number.isFinite(seconds) && seconds >= 0)
            onChange(Math.round(seconds * 1000));
        }}
      />
    </label>
  );
}

// PowerPoint's numbered tags beside animated boxes: the click each step
// plays on, 0 for steps that play as the slide comes on.
export function AnimationBadges({ slide }: { slide: Slide }) {
  const numbers = clickNumbers(slide);
  const byBox = new Map<string, number[]>();
  slide.animations.forEach((step, i) => {
    const list = byBox.get(step.elementId) ?? [];
    if (!list.includes(numbers[i])) list.push(numbers[i]);
    byBox.set(step.elementId, list);
  });
  return (
    <div className="animation-badges" aria-hidden>
      {slide.elements.map((el) => {
        const list = byBox.get(el.id);
        if (!list) return null;
        return (
          <span
            key={el.id}
            style={{
              left: `${(el.x / SLIDE_WIDTH) * 100}%`,
              top: `${(el.y / SLIDE_HEIGHT) * 100}%`,
            }}
          >
            {list.join(", ")}
          </span>
        );
      })}
    </div>
  );
}
