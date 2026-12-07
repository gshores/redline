import type * as Y from "yjs";
import {
  setTransition,
  setTransitionEverywhere,
  type Slide,
} from "../shared/deck";
import {
  type Custom3d,
  DEFAULT_CUSTOM,
  defaultTransition,
  FALLBACK_TYPES,
  MAX_DURATION,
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

// What PowerPoint will play, said plainly, since only some of it is exact.
function exportNote(t: Transition): string {
  if (t.type === "none") return "";
  if (t.type === "custom3d")
    return `Redline only. PowerPoint can't play custom transitions, so the exported file plays ${TRANSITIONS[t.custom!.fallback].label} instead.`;
  if (t.type === "morph")
    return "Boxes with the same name on this slide and the one before move and change between them. Unnamed boxes pair when they're the same kind with the same text. PowerPoint plays it as Morph.";
  return "PowerPoint plays this transition as itself. Redline's preview is close, not frame for frame.";
}

// The slide's transition: PowerPoint's list, its effect options and
// length, played on the slide as it changes, like PowerPoint's preview.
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
  const { options } = TRANSITIONS[t.type];

  return (
    <div className="transition-picker">
      <h4>Transition</h4>
      <label className="field">
        Plays as this slide comes on
        <select
          value={t.type}
          onChange={(e) => {
            const next = defaultTransition(e.target.value as TransitionType);
            setTransition(doc, slide.id, next);
            onPlay(next);
          }}
        >
          {GROUPS.map((group) => (
            <optgroup key={group} label={group}>
              {TRANSITION_TYPES.filter(
                (type) => TRANSITIONS[type].group === group,
              ).map((type) => (
                <option key={type} value={type}>
                  {TRANSITIONS[type].label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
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
          <label>
            In PowerPoint, plays
            <select
              value={t.custom.fallback}
              onChange={(e) =>
                setCustom({ fallback: e.target.value as Custom3d["fallback"] })
              }
            >
              {FALLBACK_TYPES.map((type) => (
                <option key={type} value={type}>
                  {TRANSITIONS[type].label}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {t.type !== "none" && <p className="hint">{exportNote(t)}</p>}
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
    </div>
  );
}
