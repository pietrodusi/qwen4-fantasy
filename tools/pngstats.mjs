// Minimal PNG decoder + image statistics for the visual QA harness.
// Zero dependencies: node:zlib only. 8-bit RGB/RGBA, non-interlaced.
import { inflateSync } from 'node:zlib';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Decode an 8-bit non-interlaced PNG (color types 2 = RGB, 6 = RGBA).
 * @param {Buffer} buffer whole-file bytes
 * @returns {{width: number, height: number, channels: number, data: Uint8Array}}
 */
export function decodePNG(buffer) {
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error('not a PNG (bad signature)');
  }

  let width = 0, height = 0, bitDepth = 0, colorType = 0;
  let interlace = 0;
  const idatChunks = [];
  let off = 8;

  while (off + 8 <= buffer.length) {
    const len = buffer.readUInt32BE(off);
    const type = buffer.toString('ascii', off + 4, off + 8);
    const dataStart = off + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > buffer.length) throw new Error(`truncated chunk ${type}`);

    if (type === 'IHDR') {
      width = buffer.readUInt32BE(dataStart);
      height = buffer.readUInt32BE(dataStart + 4);
      bitDepth = buffer[dataStart + 8];
      colorType = buffer[dataStart + 9];
      interlace = buffer[dataStart + 12];
    } else if (type === 'IDAT') {
      idatChunks.push(buffer.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    off = dataEnd + 4; // skip CRC
  }

  if (!width || !height) throw new Error('missing IHDR');
  if (bitDepth !== 8) throw new Error(`unsupported bit depth ${bitDepth} (need 8)`);
  if (colorType !== 2 && colorType !== 6) {
    throw new Error(`unsupported color type ${colorType} (need 2=RGB or 6=RGBA)`);
  }
  if (interlace !== 0) throw new Error(`interlaced PNGs unsupported (interlace=${interlace})`);
  if (idatChunks.length === 0) throw new Error('no IDAT chunks');

  const channels = colorType === 2 ? 3 : 4;
  const raw = inflateSync(Buffer.concat(idatChunks));

  const bytesPerRow = 1 + width * channels; // filter byte + pixel data
  if (raw.length < bytesPerRow * height) {
    throw new Error(`inflated data too small: ${raw.length} < ${bytesPerRow * height}`);
  }

  const out = new Uint8Array(width * height * channels);
  const prev = new Uint8Array(width * channels);
  const cur = new Uint8Array(width * channels);

  for (let y = 0; y < height; y++) {
    const rowStart = y * bytesPerRow;
    const filter = raw[rowStart];
    // Copy the raw scanline into `cur` (may be transformed in place below).
    cur.set(raw.subarray(rowStart + 1, rowStart + bytesPerRow));

    switch (filter) {
      case 0: // None
        break;
      case 1: { // Sub
        for (let x = channels; x < cur.length; x++) cur[x] = (cur[x] + cur[x - channels]) & 0xff;
        break;
      }
      case 2: // Up
        for (let x = 0; x < cur.length; x++) cur[x] = (cur[x] + prev[x]) & 0xff;
        break;
      case 3: { // Average
        for (let x = 0; x < cur.length; x++) {
          const left = x >= channels ? cur[x - channels] : 0;
          cur[x] = (cur[x] + ((left + prev[x]) >> 1)) & 0xff;
        }
        break;
      }
      case 4: { // Paeth
        for (let x = 0; x < cur.length; x++) {
          const a = x >= channels ? cur[x - channels] : 0;
          const b = prev[x];
          const c = x >= channels ? prev[x - channels] : 0;
          cur[x] = (cur[x] + paeth(a, b, c)) & 0xff;
        }
        break;
      }
      default:
        throw new Error(`unknown scanline filter ${filter} on row ${y}`);
    }

    out.set(cur, y * width * channels);
    prev.set(cur);
  }

  return { width, height, channels, data: out };
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Luminance statistics. Luminance = Rec.709 (0.2126R + 0.7152G + 0.0722B),
 * normalized to 0..1.
 * @param {{width: number, height: number, channels: number, data: Uint8Array}} img
 */
export function imageStats(img) {
  const { width: w, height: h, channels, data } = img;
  const n = w * h;

  // Precompute per-pixel luminance.
  const lum = new Float64Array(n);
  let sum = 0, max = 0;
  for (let i = 0; i < n; i++) {
    const o = i * channels;
    const l = (0.2126 * data[o] + 0.7152 * data[o + 1] + 0.0722 * data[o + 2]) / 255;
    lum[i] = l;
    sum += l;
    if (l > max) max = l;
  }

  // Quadrants (left = x*2 < w, top = y*2 < h).
  let tlS = 0, tlN = 0, trS = 0, trN = 0, blS = 0, blN = 0, brS = 0, brN = 0;
  // Center disk: radius = 10% of min(w,h)/2.
  const cx = w / 2, cy = h / 2;
  const centerR = 0.1 * (Math.min(w, h) / 2);
  let cS = 0, cN = 0;
  // Radial profile: 16 equal-width annuli, outermost reaching the corner radius.
  const maxR = Math.hypot(cx, cy);
  const ringS = new Float64Array(16);
  const ringN = new Float64Array(16);

  for (let y = 0; y < h; y++) {
    const dy = y + 0.5 - cy;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const l = lum[i];
      const dx = x + 0.5 - cx;

      if (x * 2 < w) {
        if (y * 2 < h) { tlS += l; tlN++; } else { blS += l; blN++; }
      } else {
        if (y * 2 < h) { trS += l; trN++; } else { brS += l; brN++; }
      }

      const d2 = dx * dx + dy * dy;
      if (d2 <= centerR * centerR) { cS += l; cN++; }

      const ring = Math.min(15, Math.floor((Math.sqrt(d2) / maxR) * 16));
      ringS[ring] += l;
      ringN[ring]++;
    }
  }

  const radialProfile = [];
  for (let i = 0; i < 16; i++) {
    radialProfile.push(ringN[i] > 0 ? ringS[i] / ringN[i] : 0);
  }

  return {
    width: w,
    height: h,
    meanLum: sum / n,
    maxLum: max,
    centerMeanLum: cN > 0 ? cS / cN : 0,
    quadrants: {
      tl: tlN > 0 ? tlS / tlN : 0,
      tr: trN > 0 ? trS / trN : 0,
      bl: blN > 0 ? blS / blN : 0,
      br: brN > 0 ? brS / brN : 0,
    },
    radialProfile,
  };
}