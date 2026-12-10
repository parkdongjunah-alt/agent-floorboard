#!/usr/bin/env node
// Замер нагрузки сборщика на живых данных (только чтение):
// 1) холодный цикл; 2) догрузка истории до конца; 3) N циклов с паузой как у сервера (2,5 с) — доля процессора.
//   node perf.mjs [секунд=60]
import { createCollector } from './collector.js';
import { createNodeIO, dataRoot, teamPath } from '../../server/node-io.mjs';

const secs = Math.max(10, +process.argv[2] || 60);
const col = createCollector(createNodeIO({ logFile: null, cacheDir: null }), { home: dataRoot(), teamPath: teamPath(), cronScanCycleBytes: 0 });

// 0) указатель заданий: разовый проход по всем журналам, как в фоне сервера (куски 4 МБ, паузы 100 мс), без кэша
await col.cycle();
const sizes = col.cronStatus().map((e) => e.size - (e.regionStart || 0));
const cpuA = process.cpuUsage(); const wA = Date.now();
const cron = await col.cronScanAll(100);
const cpuB = process.cpuUsage(cpuA);
const cronPass = { files: sizes.length, bytesMB: Math.round(cron.bytes / 1e5) / 10, largestMB: Math.round(Math.max(...sizes) / 1e5) / 10, wallSec: Math.round((Date.now() - wA) / 100) / 10,
  cpuSec: Math.round((cpuB.user + cpuB.system) / 1e5) / 10, cpuPercentOfOneCore: Math.round(((cpuB.user + cpuB.system) / 1000) / (Date.now() - wA) * 1000) / 10 };
const q = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };

let s = await col.cycle();
const cold = s.cycle;
let n = 0, bytes = 0, ms = 0;
const t0 = Date.now();
while (s.cycle.backfillPending && n < 500) { s = await col.cycle(); n++; bytes += s.cycle.bytesRead; ms += s.cycle.ms; }
const backfill = { cycles: n, bytes, ms: Math.round(ms), wallMs: Date.now() - t0 };

const per = [], perBytes = [];
const cpu0 = process.cpuUsage(); const w0 = process.hrtime.bigint();
const until = Date.now() + secs * 1000;
while (Date.now() < until) {
  s = await col.cycle();
  per.push(s.cycle.ms); perBytes.push(s.cycle.bytesRead);
  await new Promise((r) => setTimeout(r, 2500));
}
const cpu = process.cpuUsage(cpu0); const wall = Number(process.hrtime.bigint() - w0) / 1e6;
console.log(JSON.stringify({
  cronPass, cold, backfill,
  steady: { cycles: per.length, msP50: q(per, 0.5), msMax: Math.max(...per), bytesP50: q(perBytes, 0.5), bytesMax: Math.max(...perBytes),
    cpuPercent: Math.round(((cpu.user + cpu.system) / 1000 / wall) * 1000) / 10, wallSec: Math.round(wall / 1000) },
  agents: s.agents.length,
}, null, 1));
