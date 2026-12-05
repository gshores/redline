import type * as Y from "yjs";
import { addElement, SLIDE_HEIGHT, SLIDE_WIDTH } from "../shared/deck";

// Sends a picture to the server and gives back its src, or null if the
// server can't use it.
export async function uploadImage(file: Blob): Promise<string | null> {
  const res = await fetch("/api/images", { method: "POST", body: file });
  if (!res.ok) return null;
  return ((await res.json()) as { src: string }).src;
}

// Puts a picture on the slide at its own shape, no bigger than half the slide
// and centered on it. Gives back the new box's id, or null if the picture
// couldn't be used.
export async function addImage(
  doc: Y.Doc,
  slideId: string,
  file: File,
): Promise<string | null> {
  const src = await uploadImage(file);
  if (!src) return null;
  const bitmap = await createImageBitmap(file).catch(() => null);
  const natural = { w: bitmap?.width ?? 400, h: bitmap?.height ?? 300 };
  bitmap?.close();
  const fit = Math.min(
    1,
    SLIDE_WIDTH / 2 / natural.w,
    SLIDE_HEIGHT / 2 / natural.h,
  );
  const w = Math.max(20, Math.round(natural.w * fit));
  const h = Math.max(20, Math.round(natural.h * fit));
  return addElement(doc, slideId, {
    type: "image",
    src,
    w,
    h,
    x: Math.round((SLIDE_WIDTH - w) / 2),
    y: Math.round((SLIDE_HEIGHT - h) / 2),
  });
}
