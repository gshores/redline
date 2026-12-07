import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import express from "express";
import { writeFileAtomically } from "./files";

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
// All pictures together, so uploads can't fill the disk.
export const MAX_IMAGE_STORAGE = 2 * 1024 * 1024 * 1024;

const TYPES = {
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
} as const;
type Extension = keyof typeof TYPES;

const NAME = /^[0-9a-f]{64}\.(png|jpg|gif|webp)$/;
// A box's src for a stored picture.
export const IMAGE_SRC = /^\/api\/images\/[0-9a-f]{64}\.(png|jpg|gif|webp)$/;

// What kind of picture the bytes are, from how they start. Anything else
// (SVG included, which could carry script) is turned away.
export function imageKind(bytes: Uint8Array): Extension | null {
  const starts = (...b: number[]) => b.every((x, i) => bytes[i] === x);
  if (starts(0x89, 0x50, 0x4e, 0x47)) return "png";
  if (starts(0xff, 0xd8, 0xff)) return "jpg";
  if (starts(0x47, 0x49, 0x46, 0x38)) return "gif";
  const text = (from: number, to: number) =>
    String.fromCharCode(...bytes.subarray(from, to));
  if (text(0, 4) === "RIFF" && text(8, 12) === "WEBP") return "webp";
  return null;
}

// Pictures are stored once each, named by a hash of their bytes, so boxes and
// saved versions only hold a short /api/images/<name> link.
export function createImages(dataDir: string, maxStorage = MAX_IMAGE_STORAGE) {
  const dir = join(dataDir, "images");
  mkdirSync(dir, { recursive: true });
  let stored = readdirSync(dir).reduce(
    (total, name) => total + statSync(join(dir, name)).size,
    0,
  );

  const save = (bytes: Buffer): string | "full" | null => {
    const kind = imageKind(bytes);
    if (!kind) return null;
    const name = `${createHash("sha256").update(bytes).digest("hex")}.${kind}`;
    const file = join(dir, name);
    if (!existsSync(file)) {
      if (stored + bytes.length > maxStorage) return "full";
      // A picture cut short would be kept, since its name is already taken.
      writeFileAtomically(file, bytes);
      stored += bytes.length;
    }
    return `/api/images/${name}`;
  };

  // For export: the picture as "image/png;base64,...", as pptxgenjs takes it.
  const read = (src: string): string | null => {
    const name = src.replace(/^\/api\/images\//, "");
    if (!NAME.test(name) || !existsSync(join(dir, name))) return null;
    const type = TYPES[name.split(".")[1] as Extension];
    return `${type};base64,${readFileSync(join(dir, name)).toString("base64")}`;
  };

  const router = express.Router();
  router.post(
    "/api/images",
    express.raw({ type: () => true, limit: MAX_IMAGE_BYTES }),
    (req, res) => {
      const src = Buffer.isBuffer(req.body) ? save(req.body) : null;
      if (!src) {
        res.status(415).json({ error: "Use a PNG, JPEG, GIF or WebP image." });
        return;
      }
      if (src === "full") {
        res.status(507).json({ error: "There's no room left for pictures." });
        return;
      }
      res.json({ src });
    },
  );
  router.get("/api/images/:name", (req, res) => {
    const name = req.params.name;
    if (!NAME.test(name) || !existsSync(join(dir, name))) {
      res.status(404).end();
      return;
    }
    res
      .type(TYPES[name.split(".")[1] as Extension])
      .set("X-Content-Type-Options", "nosniff")
      .set("Cache-Control", "public, max-age=31536000, immutable")
      .send(readFileSync(join(dir, name)));
  });

  return { router, read };
}
