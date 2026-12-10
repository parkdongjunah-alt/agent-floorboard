#!/usr/bin/env node
// Печатает текущее живое состояние всех агентов (JSON). Только чтение.
//   node live.mjs            — полный JSON состояния
//   node live.mjs --brief    — коротко: имя, состояние, действие, план, помощники
//   node live.mjs --cycles 3 — ровно столько циклов (по умолчанию — пока не догрузится история, ≤ 100 циклов)
//   node live.mjs --cold     — один холодный цикл (только хвосты журналов, без прохода по заданиям)
//   node live.mjs --debug    — внутренняя отладка сборщика (без сырых байтов), только локально
//   OFFICE_DATA_ROOT=<папка> — тестовая копия вместо домашней папки
import { createCollector } from './collector.js';
import { createNodeIO, dataRoot, teamPath } from '../../server/node-io.mjs';

const args = process.argv.slice(2);
const brief = args.includes('--brief');
const ci = args.indexOf('--cycles');
const cycles = args.includes('--cold') ? 1 : ci >= 0 ? Math.max(1, +args[ci + 1] || 1) : 0; // 0 — до конца догрузки

const io = createNodeIO();
const col = createCollector(io, { home: dataRoot(), teamPath: teamPath(), cronCache: true, debug: args.includes('--debug') });
// задания по времени: довести разовый проход по журналам до конца (с кэшем — только новые байты)
if (!args.includes('--cold')) { await col.cycle(); await col.cronScanAll(); }
let state;
const perCycle = [];
for (let i = 0; cycles ? i < cycles : i < 100; i++) {
  state = await col.cycle();
  if (perCycle.length < 3 || !state.cycle.backfillPending) perCycle.push(state.cycle);
  if (!cycles && !state.cycle.backfillPending) break;
}
if (brief) {
  const t = state.generatedAtMs;
  const ago = (x) => (x ? Math.round((t - x) / 1000) + ' с' : '—');
  const rows = state.agents.map((a) => ({
    name: a.name, state: a.state, since: ago(a.since), status: a.sessionStatus,
    activity: a.activity ? a.activity.kind + ' · ' + a.activity.label : null,
    plan: a.plan ? a.plan.done + '/' + a.plan.total + (a.plan.current ? ' · ' + a.plan.current : '') : null,
    helpers: a.subagents ? a.subagents.items.map((h) => (h.description || 'помощник') + (h.activity ? ' [' + h.activity.kind + ': ' + h.activity.label + ']' : '')) : [],
    question: a.question ? a.question.source : null,
    scheduled: a.scheduled ? a.scheduled.slice(0, 3).map((j) => j.nextLabel + ' ' + j.title) : [],
    lastEvent: ago(a.lastEventAt),
  }));
  console.log(JSON.stringify({ generatedAt: state.generatedAt, buildId: state.buildId, cycles: perCycle, agents: rows,
    inbox: state.inbox.map((q) => ({ id: q.id, source: q.source, owner: q.owner, note: q.note })),
    shared: state.shared, errors: state.errors }, null, 1));
} else {
  console.log(JSON.stringify(state, null, 1));
}
