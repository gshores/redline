// Which agents are "mine" is kept per browser, in localStorage, since
// Redline has no accounts. The editor and the page that allows an app both
// read and write these keys, so they live here.
export const MINE_KEY = "redline-mine";
// The name a person gave themselves in the editor, so the page that allows
// an app can suggest "<name>'s Claude".
export const NAME_KEY = "redline-name";

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

// Anything could be in storage, so only a list of names counts.
export function readMine(storage: Storage): string[] {
  try {
    const saved: unknown = JSON.parse(storage.getItem(MINE_KEY) ?? "[]");
    return Array.isArray(saved)
      ? saved.filter((name): name is string => typeof name === "string")
      : [];
  } catch {
    return [];
  }
}

export function markMine(
  storage: Storage,
  name: string,
  mine: boolean,
): string[] {
  const names = readMine(storage).filter((n) => n !== name);
  if (mine) names.push(name);
  storage.setItem(MINE_KEY, JSON.stringify(names));
  return names;
}
