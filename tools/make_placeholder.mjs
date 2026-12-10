#!/usr/bin/env node
// Собирает заглушку офиса для проверок без ассетов A (рантайм, часть B, 2.12.2026):
//   web/assets/layout.placeholder.json — раскладка по схеме контракта (п. 2) из web/app/placeholder-data.js;
//   web/assets/env_placeholder.glb     — те же коробки мебели и стены как меши (для qa/layout_check.py и trace_check.py --glb).
// Страница рисует заглушку сама (web/app/placeholders.js); этот glb она не грузит.
//   node tools/make_placeholder.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LAYOUT, buildProps, ROOM } from "../web/app/placeholder-data.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "web/assets");
fs.mkdirSync(OUT, { recursive: true });

// ── раскладка
fs.writeFileSync(path.join(OUT, "layout.placeholder.json"), JSON.stringify(LAYOUT, null, 1) + "\n");

// ── коробки: мебель + стены + пол
const boxes = [];
for (const p of buildProps()) {
  if (p.kind === "rug") continue; // ковры плоские: не препятствие, в glb не нужны
  boxes.push({ name: p.name, c: p.c, s: p.s, rotY: p.rotY || 0 });
}
const { h, t } = ROOM;
boxes.push({ name: "Floor", c: [0, -0.05, 0], s: [ROOM.w + 0.5, 0.1, ROOM.d + 0.5], rotY: 0 });
for (const w of ROOM.solid) {
  const len = w.a1 - w.a0, mid = (w.a0 + w.a1) / 2, off = w.fixed < 0 ? -t / 2 : t / 2;
  if (w.axis === "x") boxes.push({ name: w.name, c: [mid, h / 2, w.fixed + off], s: [len, h, t], rotY: 0 });
  else boxes.push({ name: w.name, c: [w.fixed + off, h / 2, mid], s: [t, h, len], rotY: 0 });
}
for (const w of ROOM.windows) {
  const len = w.a1 - w.a0, mid = (w.a0 + w.a1) / 2, off = w.fixed < 0 ? -t / 2 : t / 2;
  const seg = (name, y0, y1) => (w.axis === "x"
    ? boxes.push({ name, c: [mid, (y0 + y1) / 2, w.fixed + off], s: [len, y1 - y0, t], rotY: 0 })
    : boxes.push({ name, c: [w.fixed + off, (y0 + y1) / 2, mid], s: [t, y1 - y0, len], rotY: 0 }));
  seg(`${w.name}_below`, 0, w.sill);
  seg(`${w.name}_above`, w.top, h);
  seg(`${w.name}_glass`, w.sill, w.top);
}

// ── glb: один буфер, по мешу на коробку (8 вершин, 12 треугольников), узел с поворотом и сдвигом
const nodes = [], meshes = [], accessors = [], views = [];
const chunks = [];
let offset = 0;
const IDX = new Uint16Array([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0]);
const idxBuf = Buffer.from(IDX.buffer);
chunks.push(idxBuf);
views.push({ buffer: 0, byteOffset: 0, byteLength: idxBuf.length, target: 34963 });
offset += idxBuf.length;
accessors.push({ bufferView: 0, componentType: 5123, count: IDX.length, type: "SCALAR" });
for (const b of boxes) {
  const [w, hh, d] = b.s.map((v) => v / 2);
  const v = new Float32Array([-w, -hh, -d, w, -hh, -d, w, hh, -d, -w, hh, -d, -w, -hh, d, w, -hh, d, w, hh, d, -w, hh, d]);
  const buf = Buffer.from(v.buffer);
  chunks.push(buf);
  views.push({ buffer: 0, byteOffset: offset, byteLength: buf.length, target: 34962 });
  offset += buf.length;
  accessors.push({ bufferView: views.length - 1, componentType: 5126, count: 8, type: "VEC3", min: [-w, -hh, -d], max: [w, hh, d] });
  meshes.push({ name: b.name, primitives: [{ attributes: { POSITION: accessors.length - 1 }, indices: 0 }] });
  const q = [0, Math.sin(b.rotY / 2), 0, Math.cos(b.rotY / 2)];
  nodes.push({ name: b.name, mesh: meshes.length - 1, translation: b.c, rotation: q });
}
const bin = Buffer.concat(chunks);
const pad = (buf, ch) => (buf.length % 4 ? Buffer.concat([buf, Buffer.alloc(4 - (buf.length % 4), ch)]) : buf);
const gltf = {
  asset: { version: "2.0", generator: "office-agents placeholder (runtime B)" },
  scene: 0, scenes: [{ nodes: nodes.map((_, i) => i) }], nodes, meshes, accessors, bufferViews: views,
  buffers: [{ byteLength: bin.length }],
};
const json = pad(Buffer.from(JSON.stringify(gltf)), 0x20);
const binP = pad(bin, 0);
const total = 12 + 8 + json.length + 8 + binP.length;
const head = Buffer.alloc(12);
head.write("glTF", 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(total, 8);
const jh = Buffer.alloc(8); jh.writeUInt32LE(json.length, 0); jh.write("JSON", 4);
const bh = Buffer.alloc(8); bh.writeUInt32LE(binP.length, 0); bh.write("BIN\0", 4);
fs.writeFileSync(path.join(OUT, "env_placeholder.glb"), Buffer.concat([head, jh, json, bh, binP]));
console.log(`layout.placeholder.json и env_placeholder.glb (${boxes.length} коробок) → ${path.relative(ROOT, OUT)}/`);
