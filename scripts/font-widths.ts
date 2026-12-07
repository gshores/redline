// Writes src/shared/fontWidths.ts: how wide each character is in the open
// fonts Redline measures text with. Run it once when the fonts or the
// characters change:
//
//   npx tsx scripts/font-widths.ts <folder with the .ttf files>
//   npx prettier --write src/shared/fontWidths.ts
//
// The fonts come with LibreOffice and most Linux distributions (on Windows,
// LibreOffice puts them in C:\Windows\Fonts). The table holds only advance
// widths, nothing of the outlines. The table in the repo was made from these
// versions; licenses are from each font's name table:
//
// - Liberation Sans, Serif and Mono 2.1.5 (Red Hat): SIL Open Font License
//   1.1. Same widths as Arial, Times New Roman and Courier New. (Liberation
//   Sans Narrow is left out: it is still 1.07, under the older GPL-based
//   Liberation license. Arial Narrow is exactly 0.82 of Arial's width, so
//   Liberation Sans scaled does instead.)
// - Carlito 1.103 (tyPoland Lukasz Dziedzic): SIL Open Font License 1.1. Same
//   widths as Calibri.
// - Caladea 1.002 (Huerta Tipografica): Apache License 2.0. Same widths as
//   Cambria, to within 1/1000 em (it has 1000 units to the em, Cambria 2048).
// - DejaVu Sans 2.37: Bitstream Vera license (free to copy and change), DejaVu
//   changes public domain. The stand-in for Verdana, which Vera was drawn to
//   match.
//
// With a second folder that has the Microsoft fonts too, it checks that the
// open fonts really have the same widths, and prints the scale that makes
// each stand-in as wide as the font it stands in for, style by style (these
// are the scales in METRICS in src/shared/render.ts):
//
//   npx tsx scripts/font-widths.ts <open fonts> --check <Microsoft fonts>
//
// Nothing from the Microsoft fonts goes into the table.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The characters measured. Anything else is measured as a stand-in width in
// src/shared/render.ts.
const RANGES: [number, number][] = [
  [0x20, 0x7e],
  [0xa0, 0x17f],
  [0x2010, 0x2026],
  [0x2030, 0x2030],
  [0x2032, 0x2033],
  [0x2039, 0x203a],
  [0x20ac, 0x20ac],
  [0x2122, 0x2122],
  [0x2190, 0x2193],
  [0x2212, 0x2212],
  [0x25aa, 0x25aa],
];

// Each family's four files: regular, bold, italic, bold italic.
const FAMILIES: Record<string, string[]> = {
  "Liberation Sans": [
    "LiberationSans-Regular",
    "LiberationSans-Bold",
    "LiberationSans-Italic",
    "LiberationSans-BoldItalic",
  ],
  "Liberation Serif": [
    "LiberationSerif-Regular",
    "LiberationSerif-Bold",
    "LiberationSerif-Italic",
    "LiberationSerif-BoldItalic",
  ],
  "Liberation Mono": [
    "LiberationMono-Regular",
    "LiberationMono-Bold",
    "LiberationMono-Italic",
    "LiberationMono-BoldItalic",
  ],
  Carlito: [
    "Carlito-Regular",
    "Carlito-Bold",
    "Carlito-Italic",
    "Carlito-BoldItalic",
  ],
  Caladea: [
    "Caladea-Regular",
    "Caladea-Bold",
    "Caladea-Italic",
    "Caladea-BoldItalic",
  ],
  "DejaVu Sans": [
    "DejaVuSans",
    "DejaVuSans-Bold",
    "DejaVuSans-Oblique",
    "DejaVuSans-BoldOblique",
  ],
};

// For --check: the Microsoft file each open file should match.
const MICROSOFT: Record<string, string[]> = {
  "Liberation Sans": ["arial", "arialbd", "ariali", "arialbi"],
  "Liberation Serif": ["times", "timesbd", "timesi", "timesbi"],
  "Liberation Mono": ["cour", "courbd", "couri", "courbi"],
  Carlito: ["calibri", "calibrib", "calibrii", "calibriz"],
  Caladea: ["cambria.ttc", "cambriab", "cambriai", "cambriaz"],
};

// For --check: fonts with no open font of the same widths, the open font
// they are measured with instead, and their four files. A font without a
// bold or italic is drawn from the one it has, so that file is repeated.
const STAND_INS: [string, string, string[]][] = [
  [
    "Arial Narrow",
    "Liberation Sans",
    ["ARIALN", "ARIALNB", "ARIALNI", "ARIALNBI"],
  ],
  ["Verdana", "DejaVu Sans", ["verdana", "verdanab", "verdanai", "verdanaz"]],
  ["Tahoma", "Liberation Sans", ["tahoma", "tahomabd", "tahoma", "tahomabd"]],
  [
    "Segoe UI",
    "Liberation Sans",
    ["segoeui", "segoeuib", "segoeuii", "segoeuiz"],
  ],
  [
    "Trebuchet MS",
    "Liberation Sans",
    ["trebuc", "trebucbd", "trebucit", "trebucbi"],
  ],
  ["Impact", "Liberation Sans", ["impact", "impact", "impact", "impact"]],
  [
    "Georgia",
    "Liberation Serif",
    ["georgia", "georgiab", "georgiai", "georgiaz"],
  ],
  ["Garamond", "Liberation Serif", ["GARA", "GARABD", "GARAIT", "GARAIT"]],
  [
    "Consolas",
    "Liberation Mono",
    ["consola", "consolab", "consolai", "consolaz"],
  ],
];

// Text to compare stand-ins on: the kind of words slides have.
const SAMPLES = [
  "Quarterly revenue grew 14% to $2.4M, led by the Northeast region.",
  "VP of Technology, Aperture Partners",
  "Next steps: hire two engineers and ship the pilot by March 31.",
  "THE QUICK BROWN FOX JUMPS OVER THE LAZY DOG",
  "Our mission: make every meeting shorter, clearer and kinder.",
];

// Widths are stored in 1/2048 em, two characters each.
const UNITS = 2048;
const DIGITS =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

interface Font {
  unitsPerEm: number;
  advance: (code: number) => number | undefined;
  name: (id: number) => string;
}

// Just enough of TrueType to read advance widths: the table directory, head,
// hhea, hmtx, cmap (format 4) and name.
function readFont(path: string): Font {
  const data = readFileSync(path);
  // A collection (.ttc): use its first font.
  const start =
    data.toString("latin1", 0, 4) === "ttcf" ? data.readUInt32BE(12) : 0;
  const tables = new Map<string, number>();
  const count = data.readUInt16BE(start + 4);
  for (let i = 0; i < count; i++) {
    const at = start + 12 + i * 16;
    tables.set(data.toString("latin1", at, at + 4), data.readUInt32BE(at + 8));
  }
  const table = (tag: string) => {
    const at = tables.get(tag);
    if (at === undefined) throw new Error(`${path} has no ${tag} table`);
    return at;
  };
  const unitsPerEm = data.readUInt16BE(table("head") + 18);
  const metrics = data.readUInt16BE(table("hhea") + 34);
  const hmtx = table("hmtx");
  const advanceOf = (glyph: number) =>
    data.readUInt16BE(hmtx + 4 * Math.min(glyph, metrics - 1));

  const cmap = table("cmap");
  let format4 = -1;
  for (let i = 0; i < data.readUInt16BE(cmap + 2); i++) {
    const at = cmap + 4 + i * 8;
    const platform = data.readUInt16BE(at);
    const encoding = data.readUInt16BE(at + 2);
    const sub = cmap + data.readUInt32BE(at + 4);
    if (
      platform === 3 &&
      (encoding === 1 || encoding === 0) &&
      data.readUInt16BE(sub) === 4
    )
      format4 = sub;
  }
  if (format4 < 0) throw new Error(`${path} has no Unicode cmap`);
  const segments = data.readUInt16BE(format4 + 6) / 2;
  const ends = format4 + 14;
  const starts = ends + 2 * segments + 2;
  const deltas = starts + 2 * segments;
  const offsets = deltas + 2 * segments;
  const glyphOf = (code: number) => {
    for (let s = 0; s < segments; s++) {
      if (code > data.readUInt16BE(ends + 2 * s)) continue;
      const first = data.readUInt16BE(starts + 2 * s);
      if (code < first) return 0;
      const delta = data.readInt16BE(deltas + 2 * s);
      const offset = data.readUInt16BE(offsets + 2 * s);
      if (offset === 0) return (code + delta) & 0xffff;
      const glyph = data.readUInt16BE(
        offsets + 2 * s + offset + 2 * (code - first),
      );
      return glyph === 0 ? 0 : (glyph + delta) & 0xffff;
    }
    return 0;
  };

  const name = (id: number) => {
    const at = table("name");
    const strings = at + data.readUInt16BE(at + 4);
    for (let i = 0; i < data.readUInt16BE(at + 2); i++) {
      const rec = at + 6 + i * 12;
      if (data.readUInt16BE(rec) !== 3 || data.readUInt16BE(rec + 6) !== id)
        continue;
      const from = strings + data.readUInt16BE(rec + 10);
      const bytes = data.subarray(from, from + data.readUInt16BE(rec + 8));
      return Buffer.from(bytes).swap16().toString("utf16le");
    }
    return "";
  };

  return {
    unitsPerEm,
    advance: (code) => {
      const glyph = glyphOf(code);
      return glyph === 0 ? undefined : advanceOf(glyph);
    },
    name,
  };
}

const codes = RANGES.flatMap(([from, to]) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i),
);

// A font's widths for every code, in 1/2048 em; 0 where it has no glyph.
function widthsOf(font: Font): number[] {
  return codes.map((code) => {
    const advance = font.advance(code);
    return advance === undefined
      ? 0
      : Math.round((advance * UNITS) / font.unitsPerEm);
  });
}

function encode(widths: number[]): string {
  return widths
    .map((w) => {
      if (w >= 64 * 64) throw new Error(`Width ${w} doesn't fit`);
      return DIGITS[w >> 6] + DIGITS[w & 63];
    })
    .join("");
}

const sampleWidth = (font: Font, text: string) =>
  [...text].reduce(
    (sum, ch) => sum + (font.advance(ch.codePointAt(0)!) ?? 0),
    0,
  ) / font.unitsPerEm;

function check(openDir: string, microsoftDir: string) {
  const file = (dir: string, name: string) =>
    join(dir, name.includes(".") ? name : `${name}.ttf`);
  for (const [family, files] of Object.entries(MICROSOFT)) {
    files.forEach((msName, style) => {
      const open = widthsOf(readFont(file(openDir, FAMILIES[family][style])));
      const ms = widthsOf(readFont(file(microsoftDir, msName)));
      // One unit apart is rounding, from fonts with 1000 units to the em.
      const differ = codes.filter(
        (_, i) => open[i] && ms[i] && Math.abs(open[i] - ms[i]) > 1,
      );
      console.log(
        `${FAMILIES[family][style]} vs ${msName}: ${differ.length} of ${codes.length} widths differ` +
          (differ.length
            ? ` (${differ.map((c) => String.fromCodePoint(c)).join("")})`
            : ""),
      );
    });
  }
  for (const [name, standIn, msFiles] of STAND_INS) {
    const scales = msFiles.map((msName, style) => {
      const real = readFont(file(microsoftDir, msName));
      const open = readFont(file(openDir, FAMILIES[standIn][style]));
      const total = (font: Font) =>
        SAMPLES.reduce((sum, text) => sum + sampleWidth(font, text), 0);
      const scale = total(real) / total(open);
      // How far off a line of each sample is with that scale.
      const worst = Math.max(
        ...SAMPLES.map((text) =>
          Math.abs(
            (scale * sampleWidth(open, text)) / sampleWidth(real, text) - 1,
          ),
        ),
      );
      return `${scale.toFixed(3)} (lines off by up to ${(worst * 100).toFixed(0)}%)`;
    });
    console.log(`${name} = ${standIn} x ${scales.join(", ")}`);
  }
}

function main() {
  const [dir, flag, microsoftDir] = process.argv.slice(2);
  if (!dir) throw new Error("Give the folder that has the .ttf files.");
  if (flag === "--check") return check(dir, microsoftDir);

  const lines: string[] = [];
  for (const [family, files] of Object.entries(FAMILIES)) {
    const fonts = files.map((f) => readFont(join(dir, `${f}.ttf`)));
    console.log(
      `${family}: ${fonts[0].name(5)}; ${fonts[0].name(13).split("\n")[0]}`,
    );
    const styles = fonts.map((font) => encode(widthsOf(font)));
    lines.push(
      `  ${JSON.stringify(family)}: [\n${styles.map((s) => `    ${JSON.stringify(s)},`).join("\n")}\n  ],`,
    );
  }
  const out = `// Generated by scripts/font-widths.ts from the open fonts it names; see
// there for where they come from and their licenses. Don't edit by hand.

// Each font's advance widths for regular, bold, italic and bold italic, in
// 1/${UNITS} em, two characters each from DIGITS, for the characters in RANGES
// in order. 0 means the font has no such character.
export const UNITS = ${UNITS};
export const DIGITS =
  ${JSON.stringify(DIGITS)};
export const RANGES: [number, number][] = ${JSON.stringify(RANGES)};
export const WIDTHS: Record<string, string[]> = {
${lines.join("\n")}
};
`;
  writeFileSync(
    join(import.meta.dirname, "..", "src", "shared", "fontWidths.ts"),
    out,
  );
}

main();
