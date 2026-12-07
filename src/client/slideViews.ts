import type { Deck, Slide } from "../shared/deck";
import { type LintIssue, lintSlide } from "../shared/lint";
import { renderSlideSvg } from "../shared/render";

// Each slide's issues and thumbnail, kept for as long as readDeck hands back
// the same object for the slide, which it does until something on the slide
// changes. So typing in a box relints and redraws only its own slide, which
// on a big deck is most of the editor's work on each change. A slide's issues
// also depend on its number and on the tables its numbers are linked to.
export function slideViews() {
  const thumbnails = new WeakMap<Slide, string>();
  let checked = new WeakMap<Slide, { number: number; issues: LintIssue[] }>();
  let tables = "";
  return (deck: Deck) => {
    const nowTables = JSON.stringify(deck.tables);
    if (nowTables !== tables) {
      tables = nowTables;
      checked = new WeakMap();
    }
    const issues = deck.slides.flatMap((slide, i) => {
      let found = checked.get(slide);
      if (found?.number !== i + 1) {
        found = { number: i + 1, issues: lintSlide(deck, slide, i + 1) };
        checked.set(slide, found);
      }
      return found.issues;
    });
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
    };
  };
}
