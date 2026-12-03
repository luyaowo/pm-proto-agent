import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

// 零依赖生成 512x512 品牌图标 PNG（供 macOS iconutil 打包 .app 图标）
const outPath = process.argv[2];
if (!outPath) process.exit(1);

const size = 512;
const raw = Buffer.alloc((size * 4 + 1) * size);
const rOuter = 112;
const pad = 28;
const min = pad, max = size - pad;

function inRoundedRect(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = x < x0 + r ? x0 + r : (x > x1 - r ? x1 - r : x);
  const cy = y < y0 + r ? y0 + r : (y > y1 - r ? y1 - r : y);
  const dx = x - cx, dy = y - cy;
  return dx * dx + dy * dy <= r * r;
}

for (let y = 0; y < size; y++) {
  const rowStart = y * (size * 4 + 1);
  raw[rowStart] = 0;
  for (let x = 0; x < size; x++) {
    const idx = rowStart + 1 + x * 4;
    if (!inRoundedRect(x, y, min, min, max, max, rOuter)) continue;
    // 蓝色背景渐变 (#3b82f6 -> #215acc)
    const t = (x + y) / (size * 2);
    let r = Math.round(59 - t * 26);
    let g = Math.round(130 - t * 40);
    let b = Math.round(246 - t * 42);
    // 顶部横块 + 左下块 + 右下块（与工作台 brandmark 一致）
    const topBlock = inRoundedRect(x, y, 120, 128, 392, 224, 24);
    const leftBlock = inRoundedRect(x, y, 120, 256, 242, 384, 24);
    const rightBlock = inRoundedRect(x, y, 270, 256, 392, 384, 24);
    if (topBlock) {
      r = 255; g = 255; b = 255;
    } else if (leftBlock) {
      r = Math.round(r * 0.14 + 255 * 0.86);
      g = Math.round(g * 0.14 + 255 * 0.86);
      b = Math.round(b * 0.14 + 255 * 0.86);
    } else if (rightBlock) {
      r = Math.round(r * 0.42 + 255 * 0.58);
      g = Math.round(g * 0.42 + 255 * 0.58);
      b = Math.round(b * 0.42 + 255 * 0.58);
    }
    raw[idx] = r; raw[idx + 1] = g; raw[idx + 2] = b; raw[idx + 3] = 255;
  }
}

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
ihdr[8] = 8; ihdr[9] = 6;
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 6 })),
  chunk('IEND', Buffer.alloc(0))
]);
writeFileSync(outPath, png);
