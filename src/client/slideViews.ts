import type { Deck, Slide } from "../shared/deck";
import { type LintIssue, lintSlide } from "../shared/lint";
import {
  baseSlide,
  previewSlide,
  type Touched,
  touchedSlides,
} from "../shared/preview";
import { opsOf, type ProposedChange } from "../shared/proposals";
import { renderSlideSvg } from "../shared/render";

interface Warned {
  // The deck's own slides the proposal touched, and their numbers, when the
  // warnings were worked out. A new slide has none.
  slides: (Slide | undefined)[];
  numbers: number[];
  // The tables, when a box involved is linked to them; else null, since
  // typing in a table with hundreds of suggestions waiting would otherwise
  // relint every card on each key.
  tables: string | null;
  issues: LintIssue[];
}

const linked = (slide: Slide) => slide.elements.some((el) => el.links.length);

const sameIssue = (i: LintIssue) => `${i.elementId} ${i.kind} ${i.message}`;

// Each slide's issues and thumbnail, kept for as long as readDeck hands back
// the same object for the slide, which it does until something on the slide
// changes. So typing in a box relints and redraws only its own slide, which
// on a big deck is most of the editor's work on each change. A slide's issues
// also depend on its number and on the tables its numbers are linked to.
export function slideViews() {
  const thumbnails = new WeakMap<Slide, string>();
  let checked = new WeakMap<Slide, { number: number; issues: LintIssue[] }>();
  // Proposals are the same objects until they're decided, so each card's
  // warnings are only worked out again when a slide it touches changes.
  const warned = new WeakMap<ProposedChange, Warned>();
  let tables = "";
  return (deck: Deck) => {
    const nowTables = JSON.stringify(deck.tables);
    if (nowTables !== tables) {
      tables = nowTables;
      checked = new WeakMap();
    }
    const lintOf = (slide: Slide, number: number) => {
      let found = checked.get(slide);
      if (found?.number !== number) {
        found = { number, issues: lintSlide(deck, slide, number) };
        checked.set(slide, found);
      }
      return found.issues;
    };
    const issues = deck.slides.flatMap((slide, i) => lintOf(slide, i + 1));
    // As readDeck's callers find a slide: the first with its id.
    const byId = new Map<string, Slide>();
    for (const s of deck.slides) if (!byId.has(s.id)) byId.set(s.id, s);

    // The warnings accepting the proposal would add. Like lint_deck after
    // accepting, but only the slides it touches are linted, and a slide's
    // warnings from before come from the cache above.
    const newIssues = (
      change: ProposedChange,
      touched: Touched[] = touchedSlides(deck, change),
    ): LintIssue[] => {
      const slides = touched.map((t) => byId.get(t.id));
      const numbers = touched.map((t) => t.number);
      const was = warned.get(change);
      if (
        was &&
        (was.tables === null || was.tables === tables) &&
        was.slides.length === slides.length &&
        was.slides.every((s, i) => s === slides[i]) &&
        was.numbers.every((n, i) => n === numbers[i])
      )
        return was.issues;
      const deleted = new Set(
        opsOf(change).flatMap((op) =>
          op.kind === "deleteElement" ? [op.elementId] : [],
        ),
      );
      let usesTables = false;
      const found = touched.flatMap((t, i) => {
        const slide = slides[i] ?? baseSlide(deck, t.id);
        const had = new Set(
          (slides[i] ? lintOf(slide, t.number) : []).map(sameIssue),
        );
        const shown = previewSlide(slide, change) ?? slide;
        const after = {
          ...shown,
          elements: shown.elements.filter((el) => !deleted.has(el.id)),
        };
        if (linked(slide) || linked(after)) usesTables = true;
        return lintSlide(deck, after, t.number).filter(
          (issue) => !had.has(sameIssue(issue)),
        );
      });
      warned.set(change, {
        slides,
        numbers,
        tables: usesTables ? tables : null,
        issues: found,
      });
      return found;
    };

    return {
      issues,
      thumbnails: deck.slides.map((slide) => {
        let svg = thumbnails.get(slide);
        if (svg === undefined) {
          svg = renderSlideSvg(slide);
          thumbnails.set(slide, svg);
        }
        return svg;
      }),
      newIssues,
    };
  };
}
