// Доска «Итоги встреч»: дата и тип встречи, 3–5 тезисов, новые сверху.
// Данные — раздел meetings ленты скрама (collector.parseMeetings). Ленты нет — «итогов пока нет», без ошибок.
// доска — отдельная секция стены слева от «Доски задач»,
// на одной линии с ней, лицом к залу встреч и к общему виду. Секция — коробка (препятствие для шага щипком и прохода),
// экран — на её лицевой (+z) стороне. Проход за стену ведёт теперь вокруг стола QA (узел mb_around в layout.json): щель у края секции уже человека.
import * as THREE from "three";

export const MEETINGS_BOARD = Object.freeze({ name: "screen_meetings", wallName: "env_Meetings_wall", wall: "env_Kanban_screen_wall",
  w: 1536, h: 848, sectionW: 1.9, screenW: 1.78, centerY: 1.55 });

/**
 * Секция стены и экран слева от стены «Доски задач» (по её габаритам — работает в окружениях high и medium).
 * Нет стены (заглушка) — null. mesh — уже созданный экран (при смене качества переносится вместе с холстом и секцией).
 */
export function placeMeetingsBoard(env, mesh = null) {
  const wall = env && env.byName ? env.byName(MEETINGS_BOARD.wall) : null;
  if (!wall || !env.group) return null;
  env.group.updateWorldMatrix(true, true);
  const box = new THREE.Box3().setFromObject(wall);
  if (box.isEmpty()) return null;
  const W = MEETINGS_BOARD.sectionW, D = Math.max(0.08, box.max.z - box.min.z), H = box.max.y - box.min.y;
  let section = mesh && mesh.userData.section;
  if (!section) {
    // ровный светлый цвет панели «Доски задач» (её текстура на коробке растягивается)
    section = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0xdccfb9, roughness: 0.9, metalness: 0 }));
    section.name = MEETINGS_BOARD.wallName; section.castShadow = true; section.receiveShadow = true;
  }
  if (!mesh) {
    mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: 0x1b2230 }));
    mesh.name = MEETINGS_BOARD.name;
  }
  mesh.userData.section = section; section.userData.screen = mesh; // щипок/касание по секции — к экрану
  const cx = box.min.x - W / 2, cz = (box.min.z + box.max.z) / 2;
  section.scale.set(W, H, D);
  env.group.add(section);
  section.position.copy(env.group.worldToLocal(new THREE.Vector3(cx, box.min.y + H / 2, cz)));
  const sw = MEETINGS_BOARD.screenW, sh = sw * MEETINGS_BOARD.h / MEETINGS_BOARD.w;
  mesh.scale.set(sw, sh, 1);
  mesh.rotation.set(0, 0, 0);                    // лицом к +z: к залу встреч и к камере общего вида
  env.group.add(mesh);
  mesh.position.copy(env.group.worldToLocal(new THREE.Vector3(cx, Math.min(MEETINGS_BOARD.centerY, box.max.y - sh / 2 - 0.1), box.max.z + 0.006)));
  section.updateMatrixWorld(true); mesh.updateMatrixWorld(true);
  return mesh;
}

const TYPE_RU = { retro: "Ретро", review: "Разбор", status: "Статус", brainstorm: "Брейншторм", other: "Встреча" };
const TYPE_COLOR = { retro: "#B48CF0", review: "#5DA9F6", status: "#5BD08F", brainstorm: "#F5B342", other: "#9AA1AA" };

/** feed (feedFromState) → модель доски: до 4 встреч, у каждой — заголовок и тезисы. */
export function meetingsModel(feed) {
  const list = feed && Array.isArray(feed.meetings) ? feed.meetings : [];
  const items = [];
  for (const m of list) {
    if (!m || typeof m !== "object") continue;
    const type = TYPE_RU[m.type] ? m.type : "other";
    const typeRu = TYPE_RU[type];
    const date = typeof m.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(m.date) ? `${+m.date.slice(8, 10)}.${m.date.slice(5, 7)}` : "";
    const t = typeof m.title === "string" ? m.title.trim() : "";
    const title = t && !t.toLowerCase().startsWith(typeRu.toLowerCase()) ? t : "";
    const points = (Array.isArray(m.points) ? m.points : []).filter((p) => typeof p === "string" && p.trim()).slice(0, 5);
    items.push({ type, typeRu, color: TYPE_COLOR[type], date, title, points, draft: m.draft === true });
    if (items.length >= 4) break;
  }
  const total = list.filter((m) => m && typeof m === "object").length;
  return { available: Boolean(feed), empty: items.length === 0, items, total };
}

/** Перенос по словам в ширину maxW; слишком длинное слово режется. */
export function wrapLines(ctx, text, maxW) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = "";
  for (const w of words) {
    const t = cur ? cur + " " + w : w;
    if (ctx.measureText(t).width <= maxW) { cur = t; continue; }
    if (cur) lines.push(cur);
    cur = w;
    while (ctx.measureText(cur).width > maxW && cur.length > 1) {
      let k = cur.length - 1;
      while (k > 1 && ctx.measureText(cur.slice(0, k)).width > maxW) k--;
      lines.push(cur.slice(0, k)); cur = cur.slice(k);
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

/** Рисует доску. screenMode («показ экрана») — тексты тезисов прячутся, остаются даты и типы. */
export function drawMeetings(ctx, model, { w, h, screenMode = false } = {}) {
  const FONT = '"Inter", "Helvetica Neue", Arial, sans-serif';
  ctx.save();
  ctx.clearRect(0, 0, w, h);
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, "#1B2230"); g.addColorStop(1, "#121821");
  ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = "rgba(255,255,255,0.10)"; ctx.lineWidth = 4; ctx.strokeRect(2, 2, w - 4, h - 4);

  const pad = 40;
  ctx.fillStyle = "#E9EDF3"; ctx.font = `700 44px ${FONT}`; ctx.textBaseline = "alphabetic";
  ctx.fillText("Итоги встреч", pad, 72);
  ctx.fillStyle = "rgba(233,237,243,0.45)"; ctx.font = `500 24px ${FONT}`;
  const sub = "новые сверху";
  ctx.fillText(sub, w - pad - ctx.measureText(sub).width, 70);
  ctx.fillStyle = "rgba(255,255,255,0.12)"; ctx.fillRect(pad, 94, w - pad * 2, 2);

  if (model.empty) {
    ctx.fillStyle = "rgba(233,237,243,0.55)"; ctx.font = `500 34px ${FONT}`;
    const t = "итогов пока нет";
    ctx.fillText(t, (w - ctx.measureText(t).width) / 2, h / 2 + 12);
    ctx.restore();
    return;
  }

  // две колонки: новые — сверху левой, дальше сверху правой
  const top = 120, gap = 32, colW = (w - pad * 2 - gap) / 2, bottom = h - 58; // снизу — строка «+ ещё N»
  const cols = [{ x: pad, y: top }, { x: pad + colW + gap, y: top }];
  const PT = 25, LH = 33, FIRST = 84, GAPB = 18; // FIRST — от верха карточки до первой строки тезиса
  const cardH = (pts) => (screenMode ? FIRST + 16 : FIRST + pts.reduce((s, l) => s + l.length * LH + 8, 0) - LH - 8 + 18);
  let ci = 0, shown = 0;
  for (const it of model.items) {
    ctx.font = `500 ${PT}px ${FONT}`;
    const pts = screenMode ? [] : it.points.map((p) => wrapLines(ctx, p, colW - 52));
    let need = cardH(pts) + GAPB;
    let col = cols[ci];
    // не влезает — сначала урезаем до 3 тезисов, потом следующая колонка; в пустой колонке — до 1 тезиса
    const fit = (c, min) => { const p = pts.slice(); while (p.length > min && c.y + cardH(p) + GAPB > bottom) p.pop(); return c.y + cardH(p) + GAPB <= bottom ? p : null; };
    let got = fit(col, Math.min(3, pts.length));
    if (!got && ci === 0 && col.y > top) { ci = 1; col = cols[1]; got = fit(col, Math.min(3, pts.length)); }
    if (!got && col.y === top) got = fit(col, 1) || pts.slice(0, 1);
    if (!got) break;                             // в колонке уже есть встречи — следующая не влезает
    pts.length = 0; pts.push(...got); need = cardH(pts) + GAPB;
    const x = col.x; let y = col.y;
    ctx.fillStyle = "rgba(255,255,255,0.045)"; roundRect(ctx, x, y, colW, need - GAPB, 16); ctx.fill();
    ctx.fillStyle = it.color; roundRect(ctx, x, y, 8, need - GAPB, 4); ctx.fill();
    // заголовок: тип (цветом) · дата · название
    ctx.font = `700 28px ${FONT}`; ctx.fillStyle = it.color;
    let hx = x + 26; const hy = y + 40;
    ctx.fillText(it.typeRu, hx, hy); hx += ctx.measureText(it.typeRu).width + 14;
    ctx.fillStyle = "#E9EDF3";
    if (it.date) { ctx.fillText(it.date, hx, hy); hx += ctx.measureText(it.date).width + 14; }
    ctx.font = `500 24px ${FONT}`; ctx.fillStyle = "rgba(233,237,243,0.6)";
    let tail = it.title + (it.draft ? (it.title ? " · " : "") + "черновик" : "");
    while (tail && hx + ctx.measureText(tail).width > x + colW - 16) tail = tail.slice(0, -2).trimEnd() + "…";
    if (tail && tail !== "…") ctx.fillText(tail, hx, hy);
    y += FIRST;
    ctx.font = `500 ${PT}px ${FONT}`;
    if (screenMode) {
      ctx.fillStyle = "rgba(233,237,243,0.45)"; ctx.fillText("тексты скрыты", x + 26, y + 6);
    } else {
      for (const lines of pts) {
        ctx.fillStyle = it.color; ctx.beginPath(); ctx.arc(x + 34, y - 8, 5, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = "#DCE2EA";
        for (const l of lines) { ctx.fillText(l, x + 50, y); y += LH; }
        y += 8;
      }
    }
    col.y += need;
    shown++;
  }
  const more = Math.max(0, (Number(model.total) || model.items.length) - shown);
  if (more > 0) {
    ctx.font = `500 24px ${FONT}`; ctx.fillStyle = "rgba(233,237,243,0.55)";
    const t = `+ ещё ${more}`;
    ctx.fillText(t, w - pad - ctx.measureText(t).width, h - 22);
  }
  ctx.restore();
}
