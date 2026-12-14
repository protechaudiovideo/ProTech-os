// Reads a zip in the browser one entry at a time, without loading the whole file: the list of entries comes from the
// zip's central directory (at its end), and each entry is sliced out of the File and inflated as a stream (fflate).
// Used to restore product manual PDFs from a whole-library zip of several hundred MB (manual-restore-dialog.tsx).
import { Inflate } from "fflate";

export interface ZipEntry {
  path: string;
  /** Uncompressed size. */
  size: number;
  compressedSize: number;
  method: number;
  crc32: number;
  /** Where the entry's local header starts. */
  offset: number;
  encrypted: boolean;
}

const EOCD = 0x06054b50;
const EOCD64 = 0x06064b50;
const EOCD64_LOCATOR = 0x07064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

async function bytes(file: Blob, start: number, end: number): Promise<DataView> {
  return new DataView(await file.slice(start, end).arrayBuffer());
}

const u64 = (v: DataView, at: number) => Number(v.getBigUint64(at, true));

function decodeName(raw: Uint8Array, utf8Flag: boolean): string {
  try {
    return new TextDecoder("utf-8", { fatal: !utf8Flag }).decode(raw);
  } catch {
    // Not UTF-8 and not flagged: old zips use the DOS code page; Latin-1 keeps plain names readable.
    return Array.from(raw, (b) => String.fromCharCode(b)).join("");
  }
}

/** Every entry in the zip (folders included), read from its central directory. */
export async function readZipEntries(file: Blob): Promise<ZipEntry[]> {
  if (file.size < 22) throw new Error("That file is not a zip.");
  const tailStart = Math.max(0, file.size - (65535 + 22));
  const tail = await bytes(file, tailStart, file.size);
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === EOCD) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("That file is not a zip (or it is damaged).");
  let count = tail.getUint16(eocd + 10, true);
  let cdSize = tail.getUint32(eocd + 12, true);
  let cdOffset = tail.getUint32(eocd + 16, true);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const locAt = eocd - 20;
    if (locAt < 0 || tail.getUint32(locAt, true) !== EOCD64_LOCATOR) throw new Error("That zip could not be read.");
    const eocd64At = u64(tail, locAt + 8);
    const rec = await bytes(file, eocd64At, eocd64At + 56);
    if (rec.getUint32(0, true) !== EOCD64) throw new Error("That zip could not be read.");
    count = u64(rec, 32);
    cdSize = u64(rec, 40);
    cdOffset = u64(rec, 48);
  }
  const cd = await bytes(file, cdOffset, cdOffset + cdSize);
  const entries: ZipEntry[] = [];
  let at = 0;
  for (let n = 0; n < count && at + 46 <= cd.byteLength; n++) {
    if (cd.getUint32(at, true) !== CENTRAL) throw new Error("That zip could not be read.");
    const flags = cd.getUint16(at + 8, true);
    const method = cd.getUint16(at + 10, true);
    const crc32 = cd.getUint32(at + 16, true);
    let compressedSize = cd.getUint32(at + 20, true);
    let size = cd.getUint32(at + 24, true);
    const nameLen = cd.getUint16(at + 28, true);
    const extraLen = cd.getUint16(at + 30, true);
    const commentLen = cd.getUint16(at + 32, true);
    let offset = cd.getUint32(at + 42, true);
    const name = decodeName(new Uint8Array(cd.buffer, cd.byteOffset + at + 46, nameLen), (flags & 0x800) !== 0);
    // Zip64 sizes and offsets live in extra field 0x0001, in this order, only for the values that overflowed.
    let x = at + 46 + nameLen;
    const extraEnd = x + extraLen;
    while (x + 4 <= extraEnd) {
      const id = cd.getUint16(x, true);
      const len = cd.getUint16(x + 2, true);
      if (id === 0x0001) {
        let p = x + 4;
        if (size === 0xffffffff) { size = u64(cd, p); p += 8; }
        if (compressedSize === 0xffffffff) { compressedSize = u64(cd, p); p += 8; }
        if (offset === 0xffffffff) { offset = u64(cd, p); p += 8; }
      }
      x += 4 + len;
    }
    entries.push({ path: name, size, compressedSize, method, crc32, offset, encrypted: (flags & 1) !== 0 });
    at = extraEnd + commentLen;
  }
  return entries;
}

let crcTable: Uint32Array | null = null;
function crc32Update(crc: number, data: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[i] = c >>> 0;
    }
  }
  let c = crc ^ 0xffffffff;
  for (let i = 0; i < data.length; i++) c = crcTable[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** One entry's contents, as a Blob of `type`. Checks the size and checksum the zip recorded. */
export async function readZipEntry(file: Blob, entry: ZipEntry, type = "application/octet-stream"): Promise<Blob> {
  if (entry.encrypted) throw new Error("This file is password-protected in the zip.");
  if (entry.method !== 0 && entry.method !== 8) throw new Error("This file uses a zip compression that cannot be read here.");
  const local = await bytes(file, entry.offset, entry.offset + 30);
  if (local.getUint32(0, true) !== LOCAL) throw new Error("The zip is damaged at this file.");
  const start = entry.offset + 30 + local.getUint16(26, true) + local.getUint16(28, true);
  const raw = file.slice(start, start + entry.compressedSize);
  const parts: Uint8Array[] = [];
  let crc = 0;
  let total = 0;
  const keep = (chunk: Uint8Array) => {
    total += chunk.length;
    if (total > entry.size) throw new Error("The zip is damaged at this file.");
    crc = crc32Update(crc, chunk);
    parts.push(chunk);
  };
  const reader = raw.stream().getReader();
  if (entry.method === 0) {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      keep(value);
    }
  } else {
    const inflate = new Inflate();
    inflate.ondata = (chunk) => keep(chunk);
    let pending: Uint8Array | null = null;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (pending) inflate.push(pending, false);
      pending = value;
    }
    inflate.push(pending ?? new Uint8Array(0), true);
  }
  if (total !== entry.size || crc !== entry.crc32) throw new Error("The zip is damaged at this file.");
  return new Blob(parts as BlobPart[], { type });
}
