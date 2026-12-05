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
  upload: "M10 13V3.5M6 7.5l4-4 4 4M3.5 13v3.5h13V13",
  download: "M10 3.5V13M6 9l4 4 4-4M3.5 13v3.5h13V13",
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
