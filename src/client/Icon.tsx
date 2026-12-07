// Small line icons, drawn on a 20x20 grid with the current text color.
const PATHS = {
  undo: "M7 5 3.5 8.5 7 12M4 8.5h8a4.5 4.5 0 0 1 0 9H9",
  redo: "M13 5l3.5 3.5L13 12M16 8.5H8a4.5 4.5 0 0 0 0 9h3",
  text: "M4 5V3.5h12V5M10 3.5v13M7.5 16.5h5",
  rect: "M3.5 5.5h13v9h-13z",
  ellipse:
    "M10 4.5c3.6 0 6.5 2.5 6.5 5.5s-2.9 5.5-6.5 5.5S3.5 13 3.5 10 6.4 4.5 10 4.5z",
  image: "M3.5 4.5h13v11h-13zM3.5 13l4-4 3.5 3.5 2-2 3.5 3.5M12.5 7.5h.01",
  more: "M5 10h.01M10 10h.01M15 10h.01",
  alignLeft: "M3.5 5h13M3.5 8.5h8M3.5 12h13M3.5 15.5h8",
  alignCenter: "M3.5 5h13M6 8.5h8M3.5 12h13M6 15.5h8",
  alignRight: "M3.5 5h13M8.5 8.5h8M3.5 12h13M8.5 15.5h8",
  top: "M3.5 3.5h13M7 7h6M7 10h6",
  middle: "M3.5 10h13M7 6.5h6M7 13.5h6",
  bottom: "M3.5 16.5h13M7 10h6M7 13h6",
  front: "M7.5 7.5h9v9h-9zM3.5 12.5v-9h9",
  forward: "M10 15.5v-11M6 8.5l4-4 4 4",
  backward: "M10 4.5v11M6 11.5l4 4 4-4",
  back: "M3.5 3.5h9v9h-9zM7.5 16.5h9v-9",
  centerAcross: "M10 3v14M5.5 7h9v6h-9z",
  centerDown: "M3 10h14M7 5.5h6v9H7z",
  up: "M10 15.5v-11M6 8.5l4-4 4 4",
  down: "M10 4.5v11M6 11.5l4 4 4-4",
  copy: "M7.5 7.5h9v9h-9zM12.5 7.5v-4h-9v9h4",
  trash: "M4 6h12M8 6V4h4v2M5.5 6l.8 10.5h7.4L14.5 6",
  plus: "M10 4v12M4 10h12",
  transition: "M8.5 5.5h8v9h-8zM3.5 8h3M3.5 11h3M4.5 14h2",
  animation: "M10.5 3.5h6v6h-6zM3.5 16.5l5-5M3.5 12.5l3-3M7.5 16.5l3-3",
  upload: "M10 13V3.5M6 7.5l4-4 4 4M3.5 13v3.5h13V13",
  download: "M10 3.5V13M6 9l4 4 4-4M3.5 13v3.5h13V13",
  shapes: "M3.5 9.5h7v7h-7zM13 3.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7z",
  triangle: "M10 4l6.5 11.5h-13z",
  diamond: "M10 3.5l6.5 6.5-6.5 6.5L3.5 10z",
  hexagon: "M6.5 4.5h7L17 10l-3.5 5.5h-7L3 10z",
  blockArrow: "M3.5 7.5h7v-3l6 5.5-6 5.5v-3h-7z",
  chevron: "M3.5 4.5h8l5 5.5-5 5.5h-8l5-5.5z",
  star: "M10 3.5l1.9 4.2 4.6.4-3.5 3 1.1 4.4L10 13.2l-4.1 2.3 1.1-4.4-3.5-3 4.6-.4z",
  line: "M4 16L16 4",
  arrow: "M4 16L16 4M9.5 4H16v6.5",
  bullets: "M3.5 5.5h1M3.5 10h1M3.5 14.5h1M7.5 5.5h9M7.5 10h9M7.5 14.5h9",
  numbering: "M3.5 4.5l1-.5v3.5M3 10h2l-2 2.5h2M7.5 5.5h9M7.5 10.5h9M7.5 15h9",
  indent: "M3.5 4.5h13M8.5 8.5h8M8.5 12h8M3.5 15.5h13M3.5 8l2.5 2-2.5 2",
  outdent: "M3.5 4.5h13M8.5 8.5h8M8.5 12h8M3.5 15.5h13M6 8l-2.5 2L6 12",
  spacing: "M9 5.5h7.5M9 10h7.5M9 14.5h7.5M5 4v12M3 6l2-2 2 2M3 14l2 2 2-2",
  rotate: "M15 10a5 5 0 1 1-2-4M13 3v3h3",
  flipH: "M10 3v14M8 5.5l-4.5 9H8zM12 5.5l4.5 9H12z",
  flipV: "M3 10h14M5.5 8l9-4.5V8zM5.5 12l9 4.5V12z",
  present: "M3.5 4.5h13v9h-13zM10 13.5v3M7 16.5h6M8.5 7l4 2-4 2z",
  layout: "M3.5 4.5h13v11h-13zM3.5 8h13M10 8v7.5",
  notes: "M5 3.5h10v13H5zM7.5 7h5M7.5 10h5M7.5 13h3",
  caret: "M6 8l4 4 4-4",
  history: "M3.5 10a6.5 6.5 0 1 0 2-4.7M3.5 3.5v3h3M10 6.5V10l2.5 1.5",
};

export type IconName = keyof typeof PATHS;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg
      className="icon"
      viewBox="0 0 20 20"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === "more" ? 2.6 : 1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
