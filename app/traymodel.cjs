// Модель меню трея для оболочки Electron: тот же контракт /tray.json, что у Swift-оболочки (mac/src/Tray.swift).
// Без Electron — чтобы проверять node --test. Неверный пункт → исключение (меню не строим), неизвестное действие → пункт выключен.
'use strict';

const MAX_ITEMS = 400;
const CHAT_ID = /^local_[A-Za-z0-9-]{1,64}$/;
const ROLE = /^[A-Za-z0-9_-]{1,40}$/;
const len = (s) => [...String(s)].length;

/** Действие пункта → {type, args} или null (неизвестное или неверное). */
function parseAction(a) {
  if (!a || typeof a !== 'object' || typeof a.type !== 'string') return null;
  const args = a.args && typeof a.args === 'object' ? a.args : {};
  switch (a.type) {
    case 'openOffice': return { type: 'openOffice' };
    case 'toggleScreenMode': return { type: 'toggleScreenMode' };
    case 'openChat':
      return typeof args.hostSessionId === 'string' && CHAT_ID.test(args.hostSessionId) ? { type: 'openChat', hostSessionId: args.hostSessionId } : null;
    case 'answer':
      if (typeof args.qid !== 'string' || !args.qid || len(args.qid) > 40) return null;
      if (typeof args.option !== 'string' || !args.option || len(args.option) > 300) return null;
      return { type: 'answer', qid: args.qid, option: args.option };
    case 'focusAgent':
      return typeof args.role === 'string' && ROLE.test(args.role) ? { type: 'focusAgent', role: args.role } : null;
    default: return null;
  }
}

function parseItems(list, depth, counter) {
  if (depth > 4) throw new Error('слишком глубоко');
  if (!Array.isArray(list)) throw new Error('menu');
  const out = [];
  for (const o of list) {
    if (++counter.n > MAX_ITEMS) throw new Error('слишком много пунктов');
    if (!o || typeof o !== 'object' || typeof o.type !== 'string') throw new Error('пункт без type');
    if (o.type === 'separator') { out.push({ kind: 'separator' }); continue; }
    if (o.type !== 'normal' && o.type !== 'submenu') throw new Error('type ' + o.type);
    if (typeof o.label !== 'string' || len(o.label) > 60) throw new Error('label');
    const action = o.action !== undefined ? parseAction(o.action) : null;
    const sub = o.type === 'submenu' ? parseItems(o.submenu, depth + 1, counter) : [];
    out.push({
      kind: o.type, label: o.label,
      enabled: (o.enabled !== false) && (o.type === 'submenu' || o.action === undefined || action !== null),
      checked: o.checked === true, action, submenu: sub,
    });
  }
  return out;
}

/** Разобрать ответ /tray.json. */
function parseTray(root) {
  if (!root || typeof root !== 'object') throw new Error('не объект');
  if (typeof root.title !== 'string' || len(root.title) > 30) throw new Error('title');
  if (typeof root.toolTip !== 'string' || len(root.toolTip) > 100) throw new Error('toolTip');
  const items = parseItems(root.menu, 0, { n: 0 });
  const n = root.notify && typeof root.notify === 'object' ? root.notify : {};
  const notes = [];
  for (const it of Array.isArray(n.items) ? n.items : []) {
    if (it && Number.isInteger(it.seq) && typeof it.text === 'string' && it.text) notes.push({ seq: it.seq, text: [...it.text].slice(0, 300).join('') });
  }
  return {
    title: root.title, toolTip: root.toolTip, items, screenMode: root.screenMode === true,
    notifyEpoch: typeof n.epoch === 'string' ? n.epoch : '', notifySeq: Number.isInteger(n.seq) ? n.seq : 0, notifications: notes,
    signature: JSON.stringify({ title: root.title, toolTip: root.toolTip, menu: root.menu, screenMode: root.screenMode === true }),
  };
}

/**
 * Какие уведомления показать. Первый ответ и смена epoch (сервер перезапущен) — только запоминаем, ничего не показываем:
 * старые «ждёт вас» не всплывают пачкой при запуске.
 */
function newNotifications(prev, model) {
  if (!prev || prev.epoch !== model.notifyEpoch) return { show: [], next: { epoch: model.notifyEpoch, seq: model.notifySeq } };
  const show = model.notifications.filter((x) => x.seq > prev.seq).sort((a, b) => a.seq - b.seq).slice(-3);
  return { show, next: { epoch: model.notifyEpoch, seq: Math.max(prev.seq, model.notifySeq) } };
}

/** Тело POST /action для действий, которые выполняет сервер; null — действие выполняет сама оболочка. */
function serverBody(action) {
  if (!action) return null;
  if (action.type === 'answer') return { type: 'answer', args: { qid: action.qid, option: action.option }, source: 'tray' };
  if (action.type === 'focusAgent') return { type: 'focusAgent', args: { role: action.role }, source: 'tray' };
  if (action.type === 'toggleScreenMode') return { type: 'toggleScreenMode', source: 'tray' };
  return null;
}

/** Ссылка на чат агента в приложении Claude или null. */
function chatUrl(id) { return typeof id === 'string' && CHAT_ID.test(id) ? 'claude://code/continue?session=' + id : null; }

/** Язык программы по системе: русскоязычные системы → ru, иначе en (как web/ui/i18n.js). */
function langFor(locale) {
  const l = String(locale || '').toLowerCase().split(/[-_]/)[0];
  return ['ru', 'uk', 'be', 'kk', 'ky', 'uz', 'tg', 'hy', 'az'].includes(l) ? 'ru' : 'en';
}

module.exports = { parseTray, parseAction, newNotifications, serverBody, chatUrl, langFor, MAX_ITEMS };
