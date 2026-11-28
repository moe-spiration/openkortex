import { open } from "node:fs/promises";

/*
 * Tier 1 metadata of a picture: camera, date taken and size, read from the first 64 KB (JPEG APP1
 * EXIF, PNG IHDR). No library, no model call, never the whole file. The caller never reads an
 * online-only file (that would make OneDrive download it).
 */

export interface PhotoMeta {
  make?: string;
  model?: string;
  /** ISO date-time of the shot (EXIF DateTimeOriginal, no time zone). */
  taken_at?: string;
  width?: number;
  height?: number;
}

export const EXIF_HEAD_BYTES = 64 * 1024;

const TAGS: Record<number, keyof PhotoMeta | "exif_ifd"> = {
  0x010f: "make",
  0x0110: "model",
  0x8769: "exif_ifd",
  0x9003: "taken_at",
  0xa002: "width",
  0xa003: "height",
};

function readIfd(buf: Uint8Array, tiff: number, offset: number, le: boolean, out: PhotoMeta, depth = 0): void {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const at = tiff + offset;
  if (depth > 2 || at + 2 > buf.length) return;
  const count = view.getUint16(at, le);
  for (let i = 0; i < count && i < 256; i++) {
    const e = at + 2 + i * 12;
    if (e + 12 > buf.length) return;
    const tag = TAGS[view.getUint16(e, le)];
    if (!tag) continue;
    const type = view.getUint16(e + 2, le);
    const n = view.getUint32(e + 4, le);
    if (tag === "exif_ifd") {
      readIfd(buf, tiff, view.getUint32(e + 8, le), le, out, depth + 1);
      continue;
    }
    if (type === 2) {
      const start = n <= 4 ? e + 8 : tiff + view.getUint32(e + 8, le);
      if (start + n > buf.length) continue;
      const s = new TextDecoder("latin1").decode(buf.subarray(start, start + n)).replace(/\0+$/, "").trim();
      if (!s) continue;
      if (tag === "taken_at") {
        const m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(s);
        if (m && m[1] !== "0000") out.taken_at = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
      } else if (tag === "make" || tag === "model") out[tag] = s.slice(0, 80);
    } else if (tag === "width" || tag === "height") {
      const v = type === 3 ? view.getUint16(e + 8, le) : type === 4 ? view.getUint32(e + 8, le) : 0;
      if (v > 0) out[tag] = v;
    }
  }
}

/** Photo metadata from the head of a JPEG or PNG; {} for anything else or a broken file. */
export function photoMetaFrom(head: Uint8Array): PhotoMeta {
  const out: PhotoMeta = {};
  try {
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
    // PNG: signature + IHDR (width, height).
    if (head.length >= 24 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) {
      out.width = view.getUint32(16);
      out.height = view.getUint32(20);
      return out;
    }
    if (head.length < 4 || head[0] !== 0xff || head[1] !== 0xd8) return out;
    let p = 2;
    while (p + 4 <= head.length) {
      if (head[p] !== 0xff) break;
      const marker = head[p + 1]!;
      const len = view.getUint16(p + 2);
      if (marker === 0xe1 && p + 10 <= head.length && new TextDecoder("latin1").decode(head.subarray(p + 4, p + 10)) === "Exif\0\0") {
        const tiff = p + 10;
        const le = head[tiff] === 0x49;
        readIfd(head, tiff, view.getUint32(tiff + 4, le), le, out);
        return out;
      }
      if (marker === 0xda || marker === 0xd9) break;
      p += 2 + len;
    }
  } catch {
    // broken header: no metadata
  }
  return out;
}

/** Reads the head of a local picture and returns its metadata ({} on any error). */
export async function readPhotoMeta(absPath: string): Promise<PhotoMeta> {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(absPath, "r");
    const buf = new Uint8Array(EXIF_HEAD_BYTES);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    return photoMetaFrom(buf.subarray(0, bytesRead));
  } catch {
    return {};
  } finally {
    await handle?.close().catch(() => {});
  }
}
