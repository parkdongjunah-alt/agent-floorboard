// Помощники тестов: синтетические журналы Claude Code и тестовая домашняя папка.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createCollector } from '../collector.js';
import { createNodeIO } from '../../../server/node-io.mjs';

export const CWD = '/Users/me/Claude/project';
export const PROJ = '-Users-me-Claude-project';
export const CANARY = 'CANARY qa.canary@example.invalid sk-ant-CANARYFAKE0000 ghp_CANARYFAKE0000 AKIACANARYFAKE00 Bearer CANARYFAKE';

let seq = 0;
export const iso = (ms) => new Date(ms).toISOString();

/** Синтетический журнал сессии. Все методы возвращают this или id инструмента. */
export class J {
  constructor(sid) { this.sid = sid; this.lines = []; }
  raw(o) { this.lines.push(JSON.stringify(o)); return this; }
  base(type, t, extra = {}) {
    ++seq;
    return { parentUuid: randomUUID(), isSidechain: false, type, uuid: randomUUID(),
      timestamp: iso(t), sessionId: this.sid, cwd: CWD, version: '2.1.330', ...extra };
  }
  title(v) { return this.raw({ type: 'custom-title', customTitle: v, sessionId: this.sid }); }
  /** blocks: [{type:'text'|'thinking'|'tool_use', …}] */
  asst(t, blocks, { mid, stop = null, usage } = {}) {
    const d = this.base('assistant', t);
    d.message = { id: mid || 'msg_' + (++seq), role: 'assistant', type: 'message', model: 'claude-opus-5-5', stop_reason: stop, content: blocks,
      ...(usage ? { usage } : {}) };
    this.raw(d); return d.uuid;
  }
  text(t, text, opts = {}) { return this.asst(t, [{ type: 'text', text }], { stop: 'end_turn', ...opts }); }
  think(t, text = 'мысли ' + CANARY, opts = {}) { return this.asst(t, [{ type: 'thinking', thinking: text, signature: 'x' }], { stop: 'tool_use', ...opts }); }
  /** tool_use; возвращает id. opts.mid — общий id сообщения для параллельных вызовов. */
  tool(t, name, input, opts = {}) {
    const id = opts.id || 'toolu_' + (++seq).toString().padStart(6, '0') + 'x';
    const uuid = this.asst(t, [{ type: 'tool_use', id, name, input }], { mid: opts.mid, stop: 'tool_use' });
    this._lastUuid = uuid;
    return id;
  }
  result(t, id, { content = 'результат ' + CANARY, tur, err = false, src } = {}) {
    const d = this.base('user', t, { sourceToolAssistantUUID: src || this._lastUuid || null });
    d.message = { role: 'user', content: [{ tool_use_id: id, type: 'tool_result', content, ...(err ? { is_error: true } : {}) }] };
    if (tur !== undefined) d.toolUseResult = tur; else d.toolUseResult = { stdout: content, stderr: '' };
    return this.raw(d);
  }
  call(t, name, input, res = {}) { const id = this.tool(t, name, input); this.result(t + 1000, id, res); return id; }
  human(t, text = 'ответ пользователя ' + CANARY) {
    const d = this.base('user', t, { origin: { kind: 'human' }, promptSource: 'user' });
    d.message = { role: 'user', content: text };
    return this.raw(d);
  }
  peer(t, from, text = 'письмо ' + CANARY) {
    const d = this.base('user', t, { origin: { kind: 'peer', from, name: 'Сосед', body: 'тело ' + CANARY }, promptSource: 'system', isMeta: true });
    d.message = { role: 'user', content: '<cross-session-message>' + text + '</cross-session-message>' };
    return this.raw(d);
  }
  taskNote(t, taskId, toolUseId, status = 'completed') {
    const d = this.base('user', t, { origin: { kind: 'task-notification', producer: 'session-task' }, promptSource: 'system' });
    d.message = { role: 'user', content: `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>${toolUseId}</tool-use-id>\n<status>${status}</status>\n<summary>Agent finished</summary>\n<result>итог ${CANARY}</result>\n</task-notification>` };
    return this.raw(d);
  }
  cronFire(t, prompt) {
    const d = this.base('user', t, { isMeta: true, promptSource: 'system' });
    d.message = { role: 'user', content: prompt };
    return this.raw(d);
  }
  noise(t) {
    this.raw({ type: 'last-prompt', lastPrompt: 'ПРИВАТНЫЙ ' + CANARY, sessionId: this.sid });
    this.raw({ type: 'api-request', sessionId: this.sid, id: 'r1', timestamp: iso(t), params: { system: CANARY } });
    this.raw({ type: 'api-request-blob', sessionId: this.sid, hash: 'h', message: { role: 'user', content: [{ type: 'text', text: CANARY }] } });
    this.raw({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(t), sessionId: this.sid, content: 'очередь ' + CANARY });
    this.raw({ type: 'file-history-snapshot', messageId: 'm', snapshot: { x: CANARY } });
    return this;
  }
  toString() { return this.lines.join('\n') + '\n'; }
}

export function mkRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'office-test-'));
  fs.mkdirSync(path.join(root, '.claude/sessions'), { recursive: true });
  fs.mkdirSync(path.join(root, '.claude/projects', PROJ), { recursive: true });
  fs.mkdirSync(path.join(root, '.office-agents/signals/heavy_queue'), { recursive: true });
  fs.mkdirSync(path.join(root, '.office-agents/signals'), { recursive: true });
  fs.mkdirSync(path.join(root, '.office-agents/signals'), { recursive: true });
  fs.mkdirSync(path.join(root, 'office-agents/web/data'), { recursive: true });
  return root;
}

export function rmRoot(root) { try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* */ } }

export function journalPath(root, sid) { return path.join(root, '.claude/projects', PROJ, sid + '.jsonl'); }
export function writeJournal(root, j) { fs.writeFileSync(journalPath(root, j.sid), j.toString()); return journalPath(root, j.sid); }
export function appendJournal(root, sid, text) { fs.appendFileSync(journalPath(root, sid), text); }

export function writeSession(root, s) {
  const d = { pid: s.pid ?? process.pid, sessionId: s.sid, cwd: s.cwd || CWD, startedAt: s.startedAt ?? Date.now() - 3600e3,
    procStart: s.procStart, version: '2.1.330', kind: 'interactive', entrypoint: 'claude-desktop', hostSessionId: s.host,
    messagingSocketPath: '/tmp/x-' + CANARY + '.sock', name: s.name || 'Сессия', updatedAt: s.updatedAt ?? Date.now(),
    status: s.status || 'busy', statusUpdatedAt: s.statusUpdatedAt ?? Date.now(), bridgeSessionId: 'bridge-' + CANARY,
    ...(s.waitingFor ? { waitingFor: s.waitingFor } : {}) };
  if (d.procStart === undefined) delete d.procStart;
  fs.writeFileSync(path.join(root, '.claude/sessions', d.pid + '.json'), JSON.stringify(d));
  fs.writeFileSync(path.join(root, '.claude/sessions', d.pid + '.' + 'ab'.repeat(32) + '.key'), 'KEY ' + CANARY);
  return d;
}

export function writeTeam(root, agents, extra = {}) {
  const p = path.join(root, 'office-agents/web/data/team.example.json');
  fs.writeFileSync(p, JSON.stringify({ agents, ...extra }));
  return p;
}

export function makeCollector(root, opts = {}) {
  const io = createNodeIO({ logFile: null, trace: true, cacheDir: opts.cacheDir ?? null });
  if (opts.ioPatch) Object.assign(io, opts.ioPatch);
  const col = createCollector(io, { home: root, teamPath: path.join(root, 'office-agents/web/data/team.example.json'), debug: true, ...opts.cfg });
  return { io, col };
}

/** Живой посторонний процесс (sleep) — для проверки «pid жив». */
export function spawnSleeper() {
  const p = spawn('sleep', ['600'], { detached: true, stdio: 'ignore' });
  p.unref();
  return p;
}

export function agentOf(state, id) { return state.agents.find((a) => a.id === id); }

/** Нет ps (Windows): тесты, которым нужно время старта процесса, пропускаются; остальные получают ''. */
export const NO_PS = process.platform === 'win32' && 'на Windows нет ps (время старта процесса не проверяется)';
export function procStartOf(pid) {
  if (process.platform === 'win32') return '';
  return execFileSync(fs.existsSync('/bin/ps') ? '/bin/ps' : 'ps', ['-o', 'lstart=', '-p', String(pid)], { env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' } }).toString().trim();
}
