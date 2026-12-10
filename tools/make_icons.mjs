#!/usr/bin/env node
// Иконки программы без сторонних пакетов: PNG через zlib. Рисунок — стол с монитором.
//   app/icons/trayTemplate.png, trayTemplate@2x.png — macOS, чёрный шаблон с прозрачностью
//   app/icons/tray.png, tray@2x.png — Windows, светлый значок на прозрачном
//   build/icon.png (1024) — значок программы; electron-builder делает из него .icns и .ico
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
export function encodePNG(w, h, rgba) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4); }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

/** Покрытие точки фигурами (в долях 0..1), сглаживание 4×4. */
function draw(size, shapes, color, bg = null) {
  const px = Buffer.alloc(size * size * 4);
  const inside = (x, y) => shapes.some(([x0, y0, x1, y1, r = 0]) => {
    if (x < x0 || x > x1 || y < y0 || y > y1) return false;
    const cx = Math.min(Math.max(x, x0 + r), x1 - r), cy = Math.min(Math.max(y, y0 + r), y1 - r);
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r + 1e-12;
  });
  const inBg = bg ? (x, y) => { const [x0, y0, x1, y1, r] = bg.rect; const cx = Math.min(Math.max(x, x0 + r), x1 - r), cy = Math.min(Math.max(y, y0 + r), y1 - r); return x >= x0 && x <= x1 && y >= y0 && y <= y1 && (x - cx) ** 2 + (y - cy) ** 2 <= r * r; } : null;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let a = 0, b = 0;
    for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) {
      const u = (x + (sx + 0.5) / 4) / size, v = (y + (sy + 0.5) / 4) / size;
      if (inside(u, v)) a++; else if (inBg && inBg(u, v)) b++;
    }
    const i = (y * size + x) * 4, fa = a / 16, fb = b / 16;
    const cov = fa + fb;
    if (!cov) continue;
    for (let k = 0; k < 3; k++) px[i + k] = Math.round((color[k] * fa + (bg ? bg.color[k] * fb : 0)) / cov);
    px[i + 3] = Math.round(255 * Math.min(1, cov));
  }
  return encodePNG(size, size, px);
}

// стол с монитором и сидящим человеком: монитор, подставка, столешница, голова и плечи
const GLYPH = [
  [0.14, 0.14, 0.62, 0.50, 0.04], // монитор
  [0.34, 0.50, 0.42, 0.62],       // подставка
  [0.06, 0.62, 0.94, 0.72, 0.03], // столешница
  [0.12, 0.72, 0.20, 0.92],       // ножка
  [0.80, 0.72, 0.88, 0.92],       // ножка
  [0.70, 0.22, 0.86, 0.38, 0.08], // голова
  [0.64, 0.40, 0.92, 0.62, 0.10], // плечи
];
const inset = (s, k, o) => s.map(([x0, y0, x1, y1, r = 0]) => [o + x0 * k, o + y0 * k, o + x1 * k, o + y1 * k, r * k]);

export function makeIcons(root = ROOT) {
  const icons = path.join(root, 'app', 'icons'); fs.mkdirSync(icons, { recursive: true });
  const build = path.join(root, 'build'); fs.mkdirSync(build, { recursive: true });
  fs.writeFileSync(path.join(icons, 'trayTemplate.png'), draw(16, GLYPH, [0, 0, 0]));
  fs.writeFileSync(path.join(icons, 'trayTemplate@2x.png'), draw(32, GLYPH, [0, 0, 0]));
  fs.writeFileSync(path.join(icons, 'tray.png'), draw(16, GLYPH, [235, 238, 245]));
  fs.writeFileSync(path.join(icons, 'tray@2x.png'), draw(32, GLYPH, [235, 238, 245]));
  fs.writeFileSync(path.join(build, 'icon.png'), draw(1024, inset(GLYPH, 0.62, 0.19), [245, 240, 228], { rect: [0.08, 0.08, 0.92, 0.92, 0.18], color: [43, 58, 92] }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) { makeIcons(); console.log('icons: app/icons, build/icon.png'); }
