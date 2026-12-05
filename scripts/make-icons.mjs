// Generates the Velvet brand icons (PNG) into public/icons/ — no image tools needed.
// The mark: a gold "V" on deep plum, with rounded corners for the "any" icons
// and a full-bleed version for maskable/Apple.
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}
function png(w, h, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const stride = w * 4;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const clamp01 = (v) => Math.max(0, Math.min(1, v));
function segDist(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const L2 = dx * dx + dy * dy;
  let t = L2 ? ((px - x1) * dx + (py - y1) * dy) / L2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

const BG = [32, 24, 39]; // deep plum  #201827
const GOLD = [230, 200, 135]; // champagne  #e6c887

function makeIcon(size, { vScale = 0.6, rounded = true, fullBleed = false }) {
  const buf = Buffer.alloc(size * size * 4);
  const r = size * 0.225;
  const s = size * vScale;
  const top = (size - s) / 2;
  const armW = s * 0.13;
  const cx = size / 2;
  const w2 = s * 0.34;
  const xl = cx - w2;
  const xr = cx + w2;
  // the "N" monogram: left vertical, diagonal, right vertical
  const segs = [
    [xl, top, xl, top + s],
    [xl, top, xr, top + s],
    [xr, top, xr, top + s],
  ];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      let bgA = 1;
      if (rounded) {
        const dx = Math.max(Math.abs(px - size / 2) - (size / 2 - r), 0);
        const dy = Math.max(Math.abs(py - size / 2) - (size / 2 - r), 0);
        bgA = clamp01(r - Math.hypot(dx, dy) + 0.5);
      }
      if (fullBleed) bgA = 1;
      const d = Math.min(...segs.map(([x1, y1, x2, y2]) => segDist(px, py, x1, y1, x2, y2)));
      const vA = clamp01(armW / 2 - d + 0.5) * (bgA > 0 ? 1 : 0);
      // composite gold V over plum background
      const i = (y * size + x) * 4;
      const cr = BG[0] * (1 - vA) + GOLD[0] * vA;
      const cg = BG[1] * (1 - vA) + GOLD[1] * vA;
      const cb = BG[2] * (1 - vA) + GOLD[2] * vA;
      buf[i] = Math.round(cr);
      buf[i + 1] = Math.round(cg);
      buf[i + 2] = Math.round(cb);
      buf[i + 3] = Math.round(255 * (fullBleed ? 1 : Math.max(bgA, vA)));
    }
  }
  return png(size, size, buf);
}

const outDir = path.resolve('public', 'icons');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'icon-512.png'), makeIcon(512, { vScale: 0.6, rounded: true }));
fs.writeFileSync(path.join(outDir, 'icon-512-maskable.png'), makeIcon(512, { vScale: 0.5, rounded: false, fullBleed: true }));
fs.writeFileSync(path.join(outDir, 'icon-192.png'), makeIcon(192, { vScale: 0.6, rounded: true }));
fs.writeFileSync(path.join(outDir, 'apple-touch-icon.png'), makeIcon(180, { vScale: 0.6, rounded: false, fullBleed: true }));
console.log('icons written to public/icons/');
