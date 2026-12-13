// Reads the time a photo was taken and its GPS position from a JPEG's EXIF block, before the browser resizes it
// (a canvas copy has no EXIF). Small on purpose: only DateTimeOriginal (+ its offset) and the GPS position.

export interface ExifInfo { takenAt: Date | null; lat: number | null; lng: number | null }

const NONE: ExifInfo = { takenAt: null, lat: null, lng: null };

export async function readExif(file: Blob): Promise<ExifInfo> {
  try {
    const buf = await file.slice(0, 256 * 1024).arrayBuffer();
    return parseExif(new DataView(buf));
  } catch {
    return NONE;
  }
}

export function parseExif(view: DataView): ExifInfo {
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return NONE;
  let i = 2;
  while (i + 4 < view.byteLength) {
    if (view.getUint8(i) !== 0xff) return NONE;
    const marker = view.getUint8(i + 1);
    const len = view.getUint16(i + 2);
    if (marker === 0xe1 && i + 10 < view.byteLength && view.getUint32(i + 4) === 0x45786966 /* "Exif" */) {
      return readTiff(view, i + 10);
    }
    if (marker === 0xda) return NONE; // image data starts: no EXIF before it
    i += 2 + len;
  }
  return NONE;
}

function readTiff(view: DataView, start: number): ExifInfo {
  const little = view.getUint16(start) === 0x4949;
  const u16 = (o: number) => view.getUint16(start + o, little);
  const u32 = (o: number) => view.getUint32(start + o, little);
  const entries = (ifd: number) => {
    const out = new Map<number, { type: number; count: number; valueAt: number }>();
    if (!ifd || start + ifd + 2 > view.byteLength) return out;
    const n = u16(ifd);
    for (let k = 0; k < n; k++) {
      const e = ifd + 2 + k * 12;
      if (start + e + 12 > view.byteLength) break;
      const type = u16(e + 2);
      const count = u32(e + 4);
      const size = ({ 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 } as Record<number, number>)[type] ?? 1;
      out.set(u16(e), { type, count, valueAt: size * count > 4 ? u32(e + 8) : e + 8 });
    }
    return out;
  };
  const ascii = (t?: { count: number; valueAt: number }) => {
    if (!t) return null;
    let s = '';
    for (let k = 0; k < t.count && start + t.valueAt + k < view.byteLength; k++) {
      const ch = view.getUint8(start + t.valueAt + k);
      if (!ch) break;
      s += String.fromCharCode(ch);
    }
    return s;
  };
  const rationals = (t?: { count: number; valueAt: number }) => {
    if (!t) return null;
    const out: number[] = [];
    for (let k = 0; k < t.count; k++) {
      const den = u32(t.valueAt + k * 8 + 4);
      out.push(den ? u32(t.valueAt + k * 8) / den : 0);
    }
    return out;
  };

  const ifd0 = entries(u32(4));
  const exifIfd = ifd0.get(0x8769);
  const exif = exifIfd ? entries(u32(exifIfd.valueAt)) : new Map();
  const when = ascii(exif.get(0x9003)) ?? ascii(ifd0.get(0x0132));
  const offset = ascii(exif.get(0x9011));
  let takenAt: Date | null = null;
  const m = when && /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(when);
  if (m) {
    const [, y, mo, d, h, mi, s] = m.map(Number) as number[];
    if (offset && /^[+-]\d{2}:\d{2}$/.test(offset)) {
      takenAt = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${offset}`);
    } else {
      takenAt = new Date(y!, mo! - 1, d!, h!, mi!, s!); // the phone's local time
    }
    if (Number.isNaN(takenAt.getTime()) || y! < 1990) takenAt = null;
  }

  let lat: number | null = null;
  let lng: number | null = null;
  const gpsIfd = ifd0.get(0x8825);
  if (gpsIfd) {
    const gps = entries(u32(gpsIfd.valueAt));
    const la = rationals(gps.get(0x0002));
    const lo = rationals(gps.get(0x0004));
    if (la?.length === 3 && lo?.length === 3) {
      lat = (la[0]! + la[1]! / 60 + la[2]! / 3600) * (ascii(gps.get(0x0001)) === 'S' ? -1 : 1);
      lng = (lo[0]! + lo[1]! / 60 + lo[2]! / 3600) * (ascii(gps.get(0x0003)) === 'W' ? -1 : 1);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) { lat = null; lng = null; }
    }
  }
  return { takenAt, lat, lng };
}
