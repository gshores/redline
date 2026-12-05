export const MAX_LEVEL = 8;

// Moves each paragraph that the range from `start` to `end` touches one list
// level in or out, by adding or taking away a leading tab. Gives back the new
// text and where the range is in it.
export function indentParagraphs(
  text: string,
  start: number,
  end: number,
  delta: 1 | -1,
) {
  let from = 0;
  let newStart = start;
  let newEnd = end;
  const lines = text.split("\n").map((line) => {
    const at = from;
    from += line.length + 1;
    if (at > end || at + line.length < start) return line;
    const tabs = /^\t*/.exec(line)![0].length;
    if (delta === 1 && tabs < MAX_LEVEL) {
      if (start >= at) newStart++;
      if (end >= at) newEnd++;
      return `\t${line}`;
    }
    if (delta === -1 && tabs > 0) {
      if (start > at) newStart--;
      if (end > at) newEnd--;
      return line.slice(1);
    }
    return line;
  });
  return { text: lines.join("\n"), start: newStart, end: newEnd };
}
