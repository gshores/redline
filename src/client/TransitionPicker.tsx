import { useRef, useState } from "react";
import type * as Y from "yjs";
import {
  setTransition,
  setTransitionEverywhere,
  type Slide,
} from "../shared/deck";
import {
  type CodeTransition,
  type Custom3d,
  DEFAULT_CODE,
  DEFAULT_CUSTOM,
  defaultTransition,
  describeTransition,
  type Fallback,
  FALLBACK_TYPES,
  MAX_CODE_NAME,
  MAX_DURATION,
  MAX_SOURCE,
  type Transition,
  TRANSITION_TYPES,
  TRANSITIONS,
  type TransitionType,
  transitionWithDefaults,
} from "../shared/transitions";

const GROUPS = ["Subtle", "Exciting", "Dynamic content", "Redline only"];

const ANGLES: { key: "rotateX" | "rotateY" | "rotateZ"; label: string }[] = [
  { key: "rotateX", label: "Tilt" },
  { key: "rotateY", label: "Turn" },
  { key: "rotateZ", label: "Spin" },
];

// How long the pointer rests on an effect before it plays, so passing over
// the gallery doesn't start a dozen previews.
const HOVER_MS = 250;

// What PowerPoint will play, said plainly, since only some of it is exact.
function exportNote(t: Transition): string {
  if (t.type === "none") return "";
  const fallback = t.custom?.fallback ?? t.code?.fallback;
  if (fallback)
    return `Redline only. PowerPoint can't play it, so the exported file plays ${TRANSITIONS[fallback].label} instead. Redline reads it back as it was.`;
  if (t.type === "morph")
    return "Boxes with the same name on this slide and the one before move and change between them. Unnamed boxes pair when they're the same kind with the same text. PowerPoint plays it as Morph.";
  return "PowerPoint plays this transition as itself. Redline's preview is close, not frame for frame.";
}

function FallbackSelect({
  value,
  onChange,
}: {
  value: Fallback;
  onChange: (fallback: Fallback) => void;
}) {
  return (
    <label>
      In PowerPoint, plays
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as Fallback)}
      >
        {FALLBACK_TYPES.map((type) => (
          <option key={type} value={type}>
            {TRANSITIONS[type].label}
          </option>
        ))}
      </select>
    </label>
  );
}

// A code transition's source, edited as a draft and saved with a button,
// since half-typed code can't play.
function CodeEditor({
  source,
  onSave,
}: {
  source: string;
  onSave: (source: string) => void;
}) {
  const [draft, setDraft] = useState(source);
  return (
    <label>
      Code
      <textarea
        className="code-source"
        rows={12}
        spellCheck={false}
        maxLength={MAX_SOURCE}
        value={draft}
        placeholder={`function frame(t, scene) {
  // Draw on scene.canvas, from scene.from to scene.to.
}`}
        onChange={(e) => setDraft(e.target.value)}
      />
      <button disabled={draft === source} onClick={() => onSave(draft)}>
        Save and play
      </button>
    </label>
  );
}

// The slide's transition: PowerPoint's gallery, where resting on an effect
// plays it on the slide and clicking picks it, then its effect options and
// length, played on the slide as they change.
export function TransitionPicker({
  doc,
  slide,
  onPlay,
}: {
  doc: Y.Doc;
  slide: Slide;
  onPlay: (transition: Transition) => void;
}) {
  const t = slide.transition;
  const change = (next: Partial<Transition>) => {
    const updated = transitionWithDefaults({ ...t, ...next });
    setTransition(doc, slide.id, updated);
    onPlay(updated);
  };
  const setCustom = (next: Partial<Custom3d>) =>
    change({ custom: { ...(t.custom ?? DEFAULT_CUSTOM), ...next } });
  const setCode = (next: Partial<CodeTransition>, play = true) => {
    const updated = transitionWithDefaults({
      ...t,
      code: { ...(t.code ?? DEFAULT_CODE), ...next },
    });
    setTransition(doc, slide.id, updated);
    if (play) onPlay(updated);
  };
  const { options } = TRANSITIONS[t.type];
  const hover = useRef<ReturnType<typeof setTimeout>>(undefined);
  const stopHover = () => clearTimeout(hover.current);
  const pick = (type: TransitionType) => {
    stopHover();
    const next = defaultTransition(type);
    setTransition(doc, slide.id, next);
    onPlay(next);
  };

  return (
    <div className="transition-picker">
      <h4>Transition</h4>
      <p className="transition-now">{describeTransition(t)}</p>
      <div className="actions">
        <button disabled={t.type === "none"} onClick={() => onPlay(t)}>
          Preview
        </button>
        <button
          title="Use this transition on every slide"
          onClick={() => setTransitionEverywhere(doc, t)}
        >
          Apply to all
        </button>
      </div>
      {t.type !== "none" && (
        <div className="grid">
          {options.length > 0 && (
            <label>
              Effect
              <select
                value={t.option}
                onChange={(e) => change({ option: e.target.value })}
              >
                {options.map(([token, label]) => (
                  <option key={token} value={token}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Seconds
            <input
              type="number"
              min={0}
              max={MAX_DURATION / 1000}
              step={0.25}
              value={t.duration / 1000}
              onChange={(e) => {
                const seconds = Number(e.target.value);
                if (Number.isFinite(seconds) && seconds >= 0)
                  change({ duration: Math.round(seconds * 1000) });
              }}
            />
          </label>
        </div>
      )}
      {t.type === "custom3d" && t.custom && (
        <div className="custom-3d">
          {ANGLES.map(({ key, label }) => (
            <label key={key}>
              {label} {t.custom![key]}°
              <input
                type="range"
                min={-180}
                max={180}
                step={5}
                value={t.custom![key]}
                onChange={(e) => setCustom({ [key]: Number(e.target.value) })}
              />
            </label>
          ))}
          <label>
            Depth {t.custom.depth} px
            <input
              type="range"
              min={-1000}
              max={600}
              step={20}
              value={t.custom.depth}
              onChange={(e) => setCustom({ depth: Number(e.target.value) })}
            />
          </label>
          <FallbackSelect
            value={t.custom.fallback}
            onChange={(fallback) => setCustom({ fallback })}
          />
        </div>
      )}
      {t.type === "code" && t.code && (
        <div className="custom-3d">
          <p className="hint">
            Written from scratch, usually by an agent: ask one for any effect
            you can describe. It runs walled off from the page and the network.
          </p>
          <label>
            Name
            <input
              value={t.code.name}
              maxLength={MAX_CODE_NAME}
              onChange={(e) => setCode({ name: e.target.value }, false)}
            />
          </label>
          <CodeEditor
            key={slide.id}
            source={t.code.source}
            onSave={(source) => setCode({ source })}
          />
          <FallbackSelect
            value={t.code.fallback}
            onChange={(fallback) => setCode({ fallback })}
          />
        </div>
      )}
      {t.type !== "none" && <p className="hint">{exportNote(t)}</p>}
      <p className="hint">
        Rest the pointer on an effect to see it on this slide; click to use it.
      </p>
      <div className="transition-gallery" onMouseLeave={stopHover}>
        {GROUPS.map((group) => (
          <div key={group} role="group" aria-label={group}>
            <div className="gallery-group">{group}</div>
            <div className="gallery-grid">
              {TRANSITION_TYPES.filter(
                (type) => TRANSITIONS[type].group === group,
              ).map((type) => (
                <button
                  key={type}
                  aria-pressed={t.type === type}
                  onClick={() => pick(type)}
                  onMouseEnter={() => {
                    stopHover();
                    // Code has nothing to play until someone writes it.
                    if (type !== "none" && (type !== "code" || t.code?.source))
                      hover.current = setTimeout(
                        () =>
                          onPlay(type === t.type ? t : defaultTransition(type)),
                        HOVER_MS,
                      );
                  }}
                >
                  {TRANSITIONS[type].label}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
