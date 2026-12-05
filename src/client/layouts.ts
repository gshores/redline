import { type ElementFields } from "../shared/deck";

type Box = Partial<ElementFields> & { type: "text" };

// Empty text boxes, placed the way PowerPoint's own layouts place them. The
// editor shows an empty text box as a dashed outline to type into.
const title = (
  y: number,
  h: number,
  size: number,
  more: Partial<ElementFields> = {},
): Box => ({
  x: 60,
  y,
  w: 840,
  h,
  text: "",
  fontSize: size,
  bold: true,
  color: "#111827",
  valign: "bottom",
  ...more,
  type: "text",
});

const body = (x: number, w: number): Box => ({
  type: "text",
  x,
  y: 140,
  w,
  h: 360,
  text: "",
  fontSize: 26,
  color: "#1f2937",
  list: "bullet",
});

const subtitle = (y: number): Box => ({
  type: "text",
  x: 60,
  y,
  w: 840,
  h: 60,
  text: "",
  fontSize: 26,
  color: "#4b5563",
  align: "center",
});

export const LAYOUTS: { name: string; boxes: Box[] }[] = [
  {
    name: "Title slide",
    boxes: [title(140, 120, 54, { align: "center" }), subtitle(280)],
  },
  { name: "Title and content", boxes: [title(30, 90, 40), body(60, 840)] },
  {
    name: "Section header",
    boxes: [
      title(170, 120, 48),
      { ...subtitle(300), align: "left", valign: "top" },
    ],
  },
  {
    name: "Two content",
    boxes: [title(30, 90, 40), body(60, 410), body(490, 410)],
  },
  { name: "Title only", boxes: [title(30, 90, 40)] },
  { name: "Blank", boxes: [] },
];
