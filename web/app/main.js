// Страница офиса: сборка всех частей рантайма. Рантайм (часть B), 2.12.2026.
// Отладка (ТЗ «Для проверяемости»): ?time=HH:MM ?weather=clear|cloud|rain|snow|fog ?quality=high|medium ?debug=1 ?camera=overview|lounge|work
import * as THREE from "three";
import { Stage } from "./stage.js";
import { normalizeLayout } from "./layout.js";
import { buildGraph } from "./pathfind.js";
import { People } from "./people.js";
import { behaviorFor } from "../scene/behavior.js";
import { MannequinBody } from "./bodies.js";
import { buildPlaceholderEnv } from "./placeholders.js";
import { loadGltf, prepareEnv, loadPeople } from "./assets.js";
import { installOfficeLook } from "./look_office.js";
import { LabelLayer } from "./labelsdom.js";
import { Card } from "./card.js";
import { macWait } from "./cardmodel.js";
import { CameraRig } from "./camera.js";
import { Screens } from "./screens.js";
import { MEETINGS_BOARD, placeMeetingsBoard } from "./meetingsboard.js";
import { connect, post, openChat } from "./data.js";
import { FPS_CAP, frameDue, decideQuality, fpsStats } from "./quality.js";
import { configureLocale, localeConfig } from "../data/locale.js";
import { detectLang, saveLang, setLang, installTranslator } from "../ui/i18n.js";
import { localInstant, localClock, solarElevation, lightingFor, pickWeather, WEATHER_KINDS } from "./timeofday.js";

const $ = (id) => document.getElementById(id);
const Q = new URLSearchParams(location.search);
const ov = {
  time: Q.get("time"), weather: WEATHER_KINDS.includes(Q.get("weather")) ? Q.get("weather") : null,
  quality: ["high", "medium"].includes(Q.get("quality")) ? Q.get("quality") : null, camera: Q.get("camera"), debug: Q.get("debug") === "1",
};
const BUILD = "runtime-2026-12-02";

function toast(text) {
  const t = $("toast"); t.textContent = text; t.hidden = false;
  clearTimeout(toast.h); toast.h = setTimeout(() => { t.hidden = true; }, 3500);
}
function banner(text) { const b = $("banner"); b.hidden = !text; b.textContent = text || ""; }

// отладочные записи (к/с, снимок, трасса): заголовок токена оболочки, если есть, иначе cookie входа /?t=
// 3.12 W1: ошибки страницы — в fps.log (поле err), чтобы видеть, что ломается в WKWebView оболочки
const PAGE_ERRS = [];
const pushErr = (m) => { PAGE_ERRS.push(String(m).slice(0, 300)); if (PAGE_ERRS.length > 5) PAGE_ERRS.shift(); };
addEventListener("error", (e) => pushErr(`error: ${e.message} @${(e.filename || "").split("/").pop()}:${e.lineno}`));
addEventListener("unhandledrejection", (e) => pushErr(`reject: ${e.reason && (e.reason.stack || e.reason.message) || e.reason}`));
async function dbgPost(path, body) {
  const headers = { "content-type": "application/json" };
  if (typeof window.__OFFICE_TOKEN === "string") headers["x-office-token"] = window.__OFFICE_TOKEN;
  try { const r = await fetch(path, { method: "POST", credentials: "same-origin", cache: "no-store", headers, body: JSON.stringify(body) }); return r.ok; }
  catch { return false; }
}

// язык: ?lang=ru|en → сохранённый выбор → язык браузера; английский — перевод видимых строк (ui/i18n.js)
const LANG = ["ru", "en"].includes(Q.get("lang")) ? Q.get("lang") : detectLang();
setLang(LANG);
installTranslator(document);

async function main() {
  const [rawLayout, strings] = await Promise.all([
    fetch("assets/layout.json", { cache: "no-store" }).then((r) => r.json()),
    fetch(`ui/strings.${LANG}.json`).then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
  ]);
  const { layout, warnings } = normalizeLayout(rawLayout);
  if (warnings.length) console.warn("layout.json:", warnings.slice(0, 10));
  const graph = buildGraph(layout.waypoints);

  let qualityPref = ov.quality || "auto";
  const stage = new Stage($("stage"), { quality: ov.quality || "high" });

  // окружение: свой уровень → заглушка A → коробки B
  let env = null;
  // 3.12 20:45: у пользователя env_high не загрузился (пустой пол) — повтор и запись причины, затем одна перезагрузка страницы
  const envWant = `env_${stage.qualityName}.glb`;
  for (const f of [envWant, envWant, "env_placeholder.glb"]) {
    try { env = prepareEnv(await loadGltf("assets/" + f), stage); env.file = f; break; }
    catch (err) { PAGE_ERRS.push(`env ${f}: ${(err && (err.message || err.type)) || err}`.slice(0, 300)); await new Promise((r) => setTimeout(r, 800)); }
  }
  if (!env || env.file !== envWant) {
    let tried = false; try { tried = sessionStorage.getItem("office.envReload") === "1"; sessionStorage.setItem("office.envReload", "1"); } catch {}
    if (!tried) { setTimeout(() => location.reload(), 1500); }
  } else { try { sessionStorage.removeItem("office.envReload"); } catch {} }
  if (!env) {
    const pe = buildPlaceholderEnv(stage.qualityName);
    for (const w of pe.windows) stage.makeWindow(w);
    env = { group: pe.group, windows: pe.windows, byName: (n) => pe.named.get(n) || null, file: "placeholder-boxes" };
  }
  stage.scene.add(env.group);
  // QA-44: передняя стена и потолок для тура (W2); при ошибке — временные плоскости
  let tourFront = null, tourCeil = null;
  try {
    const g = await loadGltf(`assets/env_tour_front${stage.qualityName === "high" ? "" : "_medium"}.glb`);
    tourFront = g.scene; tourFront.name = "env_tour_front"; tourFront.visible = false;
    tourCeil = tourFront.getObjectByName("tour_ceiling");
    tourFront.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.receiveShadow = false; } });
    // убраны шары над столом перед доской канбан
    tourFront.traverse((o) => { if (/^Tour_(Meet|W1|W2)_pendant/.test(o.name)) o.visible = false; });
    stage.scene.add(tourFront);
  } catch (err) { console.warn("env_tour_front", err); }
  const sky = await Promise.all(["sky_day.jpg", "sky_evening.jpg"].map((f) => new THREE.TextureLoader().loadAsync("assets/" + f).then((t) => { t.colorSpace = THREE.SRGBColorSpace; return t; }).catch(() => null)));
  stage.setSkyTextures(sky[0], sky[1]);

  // люди: персонажи A, иначе манекены
  let ppl = null;
  try { ppl = await loadPeople("assets/", { level: stage.qualityName }); } catch (e) { console.warn("персонажи не загрузились — манекены", e); pushErr(`people: ${(e && e.message) || e}`); }
  const pickGeo = new THREE.CylinderGeometry(0.32, 0.32, 1.8, 8).translate(0, 0.9, 0);
  const pickMat = new THREE.MeshBasicMaterial({ visible: false });
  const withPick = (body) => { const m = new THREE.Mesh(pickGeo, pickMat); m.name = "pick"; body.root.add(m); body.pick = m; return body; };
  const people = new People({
    scene: stage.scene, layout, graph,
    // цвет одежды — как у точки подписи (behaviorFor: team.json, иначе цвет канала)
    makeBody: (a) => { const c = a.color || behaviorFor(a, Date.now(), "office").color; return withPick(ppl ? ppl.makeBody({ ...a, color: c }) : new MannequinBody({ color: c, id: a.id })); },
    makeIntern: (i, a) => (ppl ? ppl.makeBody(a, { intern: true, idx: i }) : new MannequinBody({ id: `${a.id}#${i}`, intern: true })),
  });
  // 3.12 менеджер: свет W3 выключен до новой текстуры пятен и проверки QA; включить для пробы — ?look=1, насовсем — LOOK_ON = true
  const LOOK_ON = false;
  if (LOOK_ON || new URLSearchParams(location.search).get("look") === "1") try { installOfficeLook({ stage, people }); } catch (e) { pushErr(`look_office: ${(e && e.message) || e}`); } // W3 3.12: свет, контактные тени, пятна света

  stage.renderer.domElement.addEventListener("webglcontextlost", () => pushErr("webglcontextlost"));
  stage.renderer.domElement.addEventListener("webglcontextrestored", () => pushErr("webglcontextrestored"));
  { const gl = stage.renderer.getContext(); const dbg = gl.getExtension("WEBGL_debug_renderer_info"); pushErr(`info gl: ${dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)} · ${gl.getParameter(gl.VERSION)} · maxTex ${gl.getParameter(gl.MAX_TEXTURE_SIZE)} · ${innerWidth}x${innerHeight}@${devicePixelRatio}`); }
  const cam = new CameraRig(stage.camera, stage.renderer.domElement, layout);
  cam.obstacles = env.group; // QA-46: шаг щипком не сквозь стены
  cam.tourObstacles = tourFront; // Ж5: в туре видна передняя стена с плафонами — agentPose её учитывает
  const namedPose = (n) => (n && n.startsWith("agent:") ? (people.worldPos(n.slice(6)) ? cam.agentPose(people.worldPos(n.slice(6))) : cam.named("overview")) : cam.named(n || "overview"));
  cam.set(namedPose(ov.camera));

  const screens = new Screens(stage.renderer);
  const SCR = { kanban: [1024, 640], inbox: [1024, 640], calendar: [1024, 640] };
  for (const [k, [w, h]] of Object.entries(SCR)) screens.bind(k, env.byName(layout.screens[k]) || env.byName(`screen_${k}`), { w, h });
  for (const [d, desk] of Object.entries(layout.desks)) screens.bind(`plate:${d}`, env.byName(desk.plate) || env.byName(`plate_${d}`), { w: 512, h: 128, lit: true });
  screens.initPlates({ "qa-temp": "QA офиса" });
  // 4.12 вечер: доска «Итоги встреч» — секция стены слева от «Доски задач», лицом к залу (в заглушке стены нет — доски нет)
  { const mb = placeMeetingsBoard(env); if (mb) screens.bind("meetings", mb, { w: MEETINGS_BOARD.w, h: MEETINGS_BOARD.h, flipY: true }); }

  // 3.12 21:40: смена качества на лету (авто high→medium или выбор в настройках) — окружение того же уровня, без перезагрузки страницы.
  // Экраны и таблички переносятся на одноимённые меши нового окружения с тем же материалом (холст и содержимое сохраняются).
  let envSwapping = false;
  async function swapEnvFor(q) {
    const want = `env_${q}.glb`;
    if (envSwapping || !env || env.file === want || !/^env_(high|medium)\.glb$/.test(env.file || "")) return;
    envSwapping = true;
    try {
      const ne = prepareEnv(await loadGltf("assets/" + want), stage); ne.file = want;
      for (const s of screens.slots.values()) {
        const m = s.mesh && s.mesh.name ? ne.byName(s.mesh.name) : null;
        if (m) { m.material = s.mesh.material; s.mesh = m; }
        else if (s.mesh && s.mesh.name === MEETINGS_BOARD.name) placeMeetingsBoard(ne, s.mesh); // своя плоскость — переносим целиком
      }
      const old = env.group;
      stage.scene.add(ne.group); stage.scene.remove(old);
      env = ne; cam.obstacles = env.group; lightKey = "";
      old.traverse((o) => { if (o.isMesh) { o.geometry && o.geometry.dispose(); const ms = Array.isArray(o.material) ? o.material : [o.material]; for (const mt of ms) { if (!mt) continue; let keep = false; for (const sl of screens.slots.values()) if (sl.mesh.material === mt) keep = true; if (!keep) { for (const k of ["map", "emissiveMap", "normalMap", "roughnessMap", "metalnessMap", "aoMap", "alphaMap"]) mt[k] && mt[k].dispose(); mt.dispose(); } } } });
    } catch (err) { pushErr(`env swap ${want}: ${(err && err.message) || err}`); }
    finally { envSwapping = false; }
  }

  let state = null, screenMode = false, selected = null;
  const labels = new LabelLayer($("labels"), { onClick: (id0, dbl) => { const id = String(id0).split("#")[0]; if (dbl) { const p = people.worldPos(id); if (p) cam.tourTo(cam.agentPose(p)); } else openCard(id); } });
  const card = new Card($("card"), { strings, onAction: (a) => onAction(a) });
  function openCard(id) { selected = id; card.open(id); card.update(state, { nowMs: Date.now(), screenMode }); }
  let downAt = null;
  stage.renderer.domElement.addEventListener("pointerdown", (e) => { downAt = { x: e.clientX, y: e.clientY, t: performance.now() }; });
  const dragged = (e) => !downAt || Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 5 || performance.now() - downAt.t > 300; // тянули или держали — не клик
  const focusHit = () => { const hits = ray.intersectObject(env.group, true); for (const h of hits) { let o = h.object; while (o && !CameraRig.isFocusable(o.name)) o = o.parent; if (o && o.userData && o.userData.screen) o = o.userData.screen; if (o && o !== env.group) return { ...h, focus: o }; if (h.object.visible && h.object.isMesh && !(h.object.material && h.object.material.transparent)) return null; } return null; };
  // 3.12 v2: клик по агенту — карточка и подлёт; по доске/экрану/табличке — подлёт фронтально; по полу — ничего
  stage.renderer.domElement.addEventListener("click", (e) => {
    if (dragged(e)) return;
    const id = pickAt(e);
    if (id) { openCard(id); const p = lastPick || people.worldPos(id); if (p) { cam.tourTo(cam.agentPose(p)); if (cam.fly) cam.fly.board = true; } return; } // QA Ж6: щипок по инерции не обрывает подлёт к агенту // QA Ж5: к фигуре, которой коснулись
    const fh = focusHit();
    if (fh) { if (fh.focus) cam._pinchBoard(fh, 0, true); else { cam.tourTo(cam.surfacePose(fh), 0.9); if (cam.fly) cam.fly.board = true; } return; } // QA 4.12: тот же кадр, что у щипка // щипок во время подлёта его не обрывает
    const fp = floorAt(e);
    if (fp) { selected = null; card.close(); cam.tourTo(cam.walkToPose(fp), 0.75, false); return; }
    selected = null; card.close();
  });
  // пол под курсором: плоскость y=0 в пределах зала и ближайшее попадание по сцене — у пола (не стол, не стена)
  const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), fpTmp = new THREE.Vector3();
  const B = layout.bounds, bv = (v, i, k) => (Array.isArray(v) ? v[i] : v[k]);
  function floorAt(e, deep = true) {
    const r = stage.renderer.domElement.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, stage.camera);
    if (!ray.ray.intersectPlane(floorPlane, fpTmp)) return null;
    if (fpTmp.x < bv(B.min, 0, "x") + 0.3 || fpTmp.x > bv(B.max, 0, "x") - 0.3 || fpTmp.z < bv(B.min, 2, "z") + 0.3 || fpTmp.z > bv(B.max, 2, "z") - 0.3) return null;
    // на общем виде касание — только по видимому полу; в туре точку за преградой обрезает pathLimit ниже
    if (deep && cam.mode === "overview") { const h = ray.intersectObject(env.group, true).find((x) => x.object.visible && x.object.isMesh && !(x.object.material && x.object.material.transparent)); if (h && h.point.y > 0.15) return null; }
    const pt = fpTmp.clone();
    // QA-41: в туре переход по прямой — нельзя сквозь стены, стекло и мебель (луч на высоте 1,25 и 1,6 м)
    if (deep && cam.mode !== "overview") { const lim = pathLimit(stage.camera.position, pt); if (lim === false) return null; if (lim) return lim; }
    return pt;
  }
  /** Есть преграда — точка в 0,5 м перед ней (правило: касание ведёт к ближайшей точке перед преградой); слишком близко — null. */
  function pathLimit(from, to) {
    if (pathClear(from, to)) return null;
    const d = new THREE.Vector3(to.x - from.x, 0, to.z - from.z), len = d.length(); d.normalize();
    let near = len;
    for (const y of [1.25, 1.6]) { segRay.set(new THREE.Vector3(from.x, y, from.z), d); segRay.far = len; const h = segRay.intersectObject(env.group, true).find((x) => x.object.visible && x.object.isMesh); if (h) near = Math.min(near, h.distance); }
    const k = near - 0.5;
    return k > 0.6 ? new THREE.Vector3(from.x + d.x * k, 0, from.z + d.z * k) : false;
  }
  const segRay = new THREE.Raycaster();
  function pathClear(from, to) {
    for (const y of [1.25, 1.6]) {
      const a = new THREE.Vector3(from.x, y, from.z), b = new THREE.Vector3(to.x, y, to.z), d = b.clone().sub(a), len = d.length();
      if (len < 0.05) continue;
      segRay.set(a, d.normalize()); segRay.far = len;
      if (segRay.intersectObject(env.group, true).some((h) => h.object.visible && h.object.isMesh)) return false;
    }
    return true;
  }
  // 3.12: у сцены-«домика» нет передней стены (z = max) — в туре закрываем её стеной в цвет штукатурки, на общем виде прячем
  const frontWall = new THREE.Mesh(new THREE.PlaneGeometry(bv(B.max, 0, "x") - bv(B.min, 0, "x"), bv(B.max, 1, "y")), new THREE.MeshStandardMaterial({ color: 0xd8d1c4, roughness: 0.92, metalness: 0 }));
  frontWall.position.set((bv(B.max, 0, "x") + bv(B.min, 0, "x")) / 2, bv(B.max, 1, "y") / 2, bv(B.max, 2, "z") + 0.02);
  frontWall.rotation.y = Math.PI; frontWall.visible = false; frontWall.name = "rt_front_wall"; stage.scene.add(frontWall);
  // и потолок (его у «домика» тоже нет — над стенами в туре был тёмный фон, QA-44)
  const ceiling = new THREE.Mesh(new THREE.PlaneGeometry(bv(B.max, 0, "x") - bv(B.min, 0, "x") + 0.4, bv(B.max, 2, "z") - bv(B.min, 2, "z") + 0.4), new THREE.MeshBasicMaterial({ color: 0xb9b2a6, toneMapped: true }));
  ceiling.position.set((bv(B.max, 0, "x") + bv(B.min, 0, "x")) / 2, bv(B.max, 1, "y") - 0.01, (bv(B.max, 2, "z") + bv(B.min, 2, "z")) / 2);
  ceiling.rotation.x = Math.PI / 2; ceiling.visible = false; ceiling.name = "rt_ceiling"; stage.scene.add(ceiling);
  // кольцо-метка «сюда пойду» под курсором
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.22, 0.3, 40), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.75, depthWrite: false, toneMapped: false }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.02; ring.visible = false; ring.renderOrder = 5; stage.scene.add(ring);
  let ringT = 0;
  stage.renderer.domElement.addEventListener("pointermove", (e) => {
    if (e.buttons) { ring.visible = false; return; }
    const now = performance.now(); if (now - ringT < 110) return; ringT = now;
    const p = floorAt(e, true); // QA-42: кольцо — только там, куда касание действительно переведёт
    ring.visible = Boolean(p); if (p) ring.position.set(p.x, 0.02, p.z);
  });
  stage.renderer.domElement.addEventListener("pointerleave", () => { ring.visible = false; });
  stage.renderer.domElement.addEventListener("dblclick", (e) => {
    const id = pickAt(e); const p = id && people.worldPos(id);
    if (p) { cam.tourTo(cam.agentPose(p)); if (cam.fly) cam.fly.board = true; return; }
    // 3.12: доска, экран, табличка — фронтально; пол — к точке
    const hit = ray.intersectObject(env.group, true).find((h) => h.object.visible && h.object.isMesh && !(h.object.material && h.object.material.transparent && h.object.material.opacity < 0.5));
    if (hit && hit.point.y > 0.15) cam.tourTo(cam.surfacePose(hit), 0.9);
  });
  // подсказка по управлению при первом открытии (~5 с)
  { let seen = false; try { seen = localStorage.getItem("office.hint.nav3") === "1"; } catch {}
    if (!seen) { const d = document.createElement("div"); d.className = "nav-hint"; d.textContent = "Два пальца — осмотреться · Щипок — ближе · Касание по полу — перейти · Касание по доске — приблизить"; document.body.appendChild(d);
      setTimeout(() => d.classList.add("hide"), 5000); setTimeout(() => d.remove(), 5800); try { localStorage.setItem("office.hint.nav3", "1"); } catch {} } }
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  function pickAt(e) {
    const r = stage.renderer.domElement.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, stage.camera);
    const picks = [];
    for (const p of people.persons.values()) if (p.body.pick && p.body.root.visible) picks.push(p.body.pick);
    const hit = ray.intersectObjects(picks, false)[0];
    lastPick = hit ? hit.object.getWorldPosition(new THREE.Vector3()) : null; // QA Ж5: где фигура на самом деле
    return hit ? hit.object.parent.userData.personId || null : null;
  }
  let lastPick = null;

  async function onAction(a) {
    const agent = state && state.agents.find((x) => x.id === a.agentId);
    if (a.type === "openChat") { const r = openChat(agent && agent.hostSessionId); if (!r.ok) toast(r.text); return; }
    if (a.type === "focus") { const p = people.worldPos(a.agentId); if (p) cam.tourTo(cam.agentPose(p)); return; }
    if (a.type === "answer") {
      const r = await post("/action", { type: "answer", args: { qid: a.qid, option: a.option }, source: "page" });
      toast(r.ok ? "Ответ отправлен" : (r.body && r.body.error) || `не отправлено (${r.status})`);
    }
  }

  // панель: весь офис, к агенту, показать экран, качество
  $("btn-overview").onclick = () => cam.toOverview();
  const agentMenu = $("agent-menu");
  $("btn-agent").onclick = (e) => { e.stopPropagation(); agentMenu.hidden = !agentMenu.hidden; };
  $("btn-settings").onclick = (e) => { e.stopPropagation(); $("settings-menu").hidden = !$("settings-menu").hidden; };
  document.addEventListener("click", () => { agentMenu.hidden = true; $("settings-menu").hidden = true; });
  $("settings-menu").addEventListener("click", (e) => e.stopPropagation());
  for (const r of document.querySelectorAll('input[name="lang"]')) {
    r.checked = r.value === LANG;
    r.onchange = () => { if (r.checked && r.value !== LANG) { saveLang(r.value); location.reload(); } };
  }
  for (const r of document.querySelectorAll('input[name="quality"]')) {
    r.checked = r.value === qualityPref;
    r.onchange = () => { qualityPref = r.value; if (r.value !== "auto") { stage.setQuality(r.value); swapEnvFor(r.value); } else { qDecided = false; qStart = performance.now(); qIntervals.length = 0; qCost.length = 0; } updateQualityNote(); };
  }
  const updateQualityNote = () => { $("quality-note").textContent = `сейчас: ${stage.quality.label}${qualityPref === "auto" ? " (авто)" : ""}`; };
  $("btn-screen").onclick = async () => {
    const r = await post("/action", { type: "toggleScreenMode", source: "page" });
    if (!r.ok) setScreenMode(!screenMode); // без оболочки — только на этой странице
  };
  function setScreenMode(on) {
    screenMode = Boolean(on);
    labels.setScreenMode(screenMode);
    $("btn-screen").setAttribute("aria-pressed", String(screenMode));
    document.body.classList.toggle("screen-mode", screenMode);
    if (state) { screens.update(state, { screenMode }); card.update(state, { nowMs: Date.now(), screenMode }); } // экраны и карточка — тоже без текстов
  }
  function fillAgentMenu() {
    const key = (state.agents || []).map((a) => a.id).join(",");
    if (agentMenu.dataset.key === key) return;
    agentMenu.dataset.key = key; agentMenu.textContent = "";
    for (const a of state.agents) {
      const b = document.createElement("button"); b.type = "button"; b.textContent = a.shortName || a.name || a.id;
      b.onclick = () => { const p = people.worldPos(a.id); if (p) cam.tourTo(cam.agentPose(p)); agentMenu.hidden = true; };
      agentMenu.appendChild(b);
    }
  }

  // данные
  let lastStateAt = 0;
  function onState(s) {
    state = s; lastStateAt = Date.now();
    if (s && s.locale && JSON.stringify(s.locale) !== JSON.stringify(localeConfig())) { configureLocale(s.locale); lightKey = ""; } // пояс и город из team.json
    if (s.ui && typeof s.ui.screenMode === "boolean" && s.ui.screenMode !== screenMode) setScreenMode(s.ui.screenMode);
    people.reconcile(state, Date.now());
    for (const id of [...labels.items.keys()]) if (!people.persons.has(id.split("#")[0])) labels.remove(id);
    screens.update(state, { screenMode });
    card.update(state, { nowMs: Date.now(), screenMode });
    fillAgentMenu();
    $("boot").classList.add("gone");
  }
  const conn = connect({
    onState,
    onUi: (u) => { if (typeof u.screenMode === "boolean") setScreenMode(u.screenMode);
      if (u.focusAgent) { const p = people.worldPos(u.focusAgent); if (p) cam.tourTo(cam.agentPose(p)); } },
    onSnap: (r) => doSnap(r), onTrace: (r) => doTrace(r),
    onStatus: (st) => banner(st.ok ? "" : st.text),
  });

  // время суток и погода (раз в секунду)
  let lightKey = "";
  function stepClock() {
    const now = Date.now();
    const t = localInstant(now, ov.time);
    const w = pickWeather(ov.weather, state && state.weather);
    const L = lightingFor(solarElevation(t), w.kind || "clear");
    const k = `${L.elevation.toFixed(1)}|${w.kind}`;
    if (k !== lightKey) { lightKey = k; stage.applyLighting(L); stage.setWeather(w.kind, layout.bounds); }
    $("clock").textContent = localClock(t).text + (ov.time ? " (?time)" : "");
    $("weather").textContent = w.kind ? ` · ${{ clear: "ясно", cloud: "облачно", rain: "дождь", snow: "снег", fog: "туман" }[w.kind]}${w.temperature != null ? ` ${Math.round(w.temperature)}°` : ""}` : " · погода: нет данных";
    const age = lastStateAt ? Math.round((now - lastStateAt) / 1000) : null;
    $("fresh").textContent = age === null ? " · нет данных" : age > 30 ? ` · данные ${age} с назад` : "";
    if (state && now - (stepClock.lastRe || 0) > 1000) { stepClock.lastRe = now; people.reconcile(state, now); card.update(state, { nowMs: now, screenMode }); }
  }

  // кадры: ≤ 30 к/с, пауза в скрытом окне, авто-качество за первые 10 с, журнал к/с раз в 10 с
  const stamps = [], qIntervals = [], qCost = [];
  let qDecided = false, qWarm = false; // 3.12 W1: окно замера считается только пока страница видна (иначе скрытое на старте окно навсегда оставалось на «высоком»)
  let qStart = performance.now(), last = 0, lastT = performance.now(), visible = !document.hidden, fpsTimer = 0;
  document.addEventListener("visibilitychange", () => { visible = !document.hidden; if (visible) { lastT = performance.now(); last = 0; if (qualityPref === "auto" && !qDecided) { qWarm = false; qStart = performance.now(); qIntervals.length = 0; qCost.length = 0; } requestAnimationFrame(frame); } });
  const anchors = new Map();
  let hookAfterRender = null;
  const occluded = new Map(), occlRay = new THREE.Raycaster(); let occlT = 0;
  // 4.12 W1: доски, которые подписи не должны закрывать
  let boardMeshes = [], boardEnv = null;   // env меняется при смене качества (swapEnv) — список собирается заново
  const boardsNow = () => { if (boardEnv !== env.group) { boardEnv = env.group; boardMeshes = []; stage.scene.traverse((o) => { if (o.isMesh && /evidence_board|storyboard_wall|Kanban_screen_wall|^screen_(kanban|calendar|inbox|meetings)$/.test(o.name)) boardMeshes.push(o); }); } return boardMeshes; };
  let boardRects = [];
  const _bb = new THREE.Box3(), _v = new THREE.Vector3();
  // рамка самой панели: у доски на стойке (низ у пола) — только вершины выше 0,9 м от низа, без ножек; считается один раз
  const panelCache = new WeakMap();
  function panelBox(m, out) {
    let pb = panelCache.get(m);
    if (!pb) {
      m.updateWorldMatrix(true, false);
      const full = new THREE.Box3().setFromObject(m); pb = full.clone();
      const pos = m.geometry && m.geometry.attributes.position;
      if (pos && full.min.y < 0.3) {
        const cut = full.min.y + 0.9, v = new THREE.Vector3(); pb.makeEmpty();
        for (let i = 0; i < pos.count; i++) { v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld); if (v.y > cut) pb.expandByPoint(v); }
        if (pb.isEmpty()) pb.copy(full);
      }
      panelCache.set(m, pb);
    }
    return out.copy(pb);
  }
  function screenRects(meshes, vw, vh) {
    const out = [];
    for (const m of meshes) {
      if (!m.visible) continue;
      panelBox(m, _bb); let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, front = 0;
      for (let i = 0; i < 8; i++) {
        _v.set(i & 1 ? _bb.max.x : _bb.min.x, i & 2 ? _bb.max.y : _bb.min.y, i & 4 ? _bb.max.z : _bb.min.z).project(stage.camera);
        if (_v.z < 1) front++;
        const sx = (_v.x + 1) / 2 * vw, sy = (1 - _v.y) / 2 * vh;
        x0 = Math.min(x0, sx); y0 = Math.min(y0, sy); x1 = Math.max(x1, sx); y1 = Math.max(y1, sy);
      }
      if (front < 8) continue;                       // доска частично за камерой — рамка неверна, пропускаем
      if (x1 < 0 || y1 < 0 || x0 > vw || y0 > vh) continue;
      out.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
    }
    return out;
  }
  function frame(now) {
    if (!visible) return;
    requestAnimationFrame(frame);
    if (!frameDue(now, last, FPS_CAP)) return;
    const dt = Math.min(0.25, (now - lastT) / 1000); // медленная машина: шаг крупнее, но время сцены = настоящее (иначе ходьба медленнее 1,3 м/с)
    if (last) qIntervals.push(now - last);
    last = now; lastT = now;
    const c0 = performance.now();
    stage.resize();
    cam.update(dt);
    people.tick(dt);
    const { w, h } = stage.size;
    anchors.clear();
    for (const p of people.persons.values()) {
      const s = p.snap, a = p.agent, wnt = p.want || {};
      // 4.12: свободен, но задача в очереди heavy — «ждёт Mac: …» вместо «отдыхает» (без Zzz), метка загрузки — отдельным цветом
      const mw = a.guest ? null : macWait(a);
      const bubble = mw ? (mw.text.length > 40 ? mw.text.slice(0, 39) + "…" : mw.text) : wnt.bubble;
      labels.set(p.id, { name: a.shortName || a.name || a.id, color: wnt.color || a.color, bubble, badge: mw ? null : wnt.badge, state: a.state, load: a.load || null, mac: Boolean(mw), selected: selected === p.id });
      const hs = people.headScreen(p, stage.camera, w, h);
      anchors.set(p.id, { ...hs, visible: Boolean(s && s.visible && s.opacity > 0.3 && hs.onScreen && !occluded.get(p.id)) });
      // QA-37 (4.12, вариант Б): помощник — человек из команды, ростом ×0,9 и с меткой «стажёр», чтобы его не путали с агентом
      for (const it of p.interns || []) {
        const lid = `${p.id}#i${it.i}`;
        if (!it.alive || it.opacity <= 0.3 || !it.body || !it.body.headWorld) { anchors.set(lid, { x: 0, y: 0, onScreen: false, visible: false }); continue; }
        labels.set(lid, { name: "стажёр", color: wnt.color || a.color, state: "intern", intern: true });
        const ih = people.headScreen({ body: it.body }, stage.camera, w, h);
        anchors.set(lid, { ...ih, visible: Boolean(ih.onScreen && s && s.visible && !occluded.get(p.id)) });
      }
    }
    for (const id of [...labels.items.keys()]) if (id.includes("#i") && !anchors.has(id)) labels.remove(id);
    // ничто не должно закрывать доски: плашка агента за доской/стеной прячется (луч камера → голова, раз в 150 мс, только в туре)
    if (now - occlT > 150) {
      occlT = now; occluded.clear(); boardRects = screenRects(boardsNow(), w, h); // QA Ж4 (4.12): и на общем виде подписи не закрывают доски
      if (cam.mode !== "overview") {
        const cpos = stage.camera.position;
        for (const p of people.persons.values()) {
          const wp = people.worldPos(p.id); if (!wp) continue;
          const head = new THREE.Vector3(wp.x, (wp.y || 0) + 1.75, wp.z), dir = head.clone().sub(cpos), dist = dir.length();
          if (dist < 0.5) continue;
          occlRay.set(cpos, dir.normalize()); occlRay.far = dist - 0.35;
          const hit = occlRay.intersectObject(env.group, true).find((h) => h.object.visible && h.object.isMesh && !(h.object.material && h.object.material.transparent && h.object.material.opacity < 0.5));
          if (hit) occluded.set(p.id, true);
        }
      }
    }
    // 4.12 W1: в туре доски — препятствия для подписей (рамка доски на экране, раз в 150 мс вместе с лучами)
    labels.layout(anchors, w, h, dt, boardRects);
    // QA-47: тур-стена и потолок — только когда камера внутри зала и ниже потолка (на подлёте сверху потолок закрывал весь офис)
    const cp = stage.camera.position;
    const inHall = cam.mode !== "overview" && cp.y < bv(B.max, 1, "y") - 0.05 && cp.x > bv(B.min, 0, "x") && cp.x < bv(B.max, 0, "x") && cp.z > bv(B.min, 2, "z") && cp.z < bv(B.max, 2, "z");
    const lowCam = inHall && cp.y < 2.2; // потолок с балками и чашками — только когда глаза ниже него
    if (tourFront) { tourFront.visible = inHall; if (tourCeil) tourCeil.visible = lowCam; frontWall.visible = false; ceiling.visible = inHall && !lowCam; } // выше 2,2 м — гладкий потолок под самым верхом, чтобы вверху не было фона
    else { frontWall.visible = inHall; ceiling.visible = lowCam; }
    stage.render(dt, now / 1000);
    if (hookAfterRender) { const f = hookAfterRender; hookAfterRender = null; f(); }
    const cost = performance.now() - c0;
    stamps.push(now); while (stamps.length && now - stamps[0] > 11000) stamps.shift();
    if (qualityPref === "auto" && !qDecided && !qWarm && now - qStart > 4000) { qWarm = true; qStart = now; qIntervals.length = 0; qCost.length = 0; } // первые 4 с — компиляция шейдеров и загрузка текстур, в замер не берём
    if (qualityPref === "auto" && !qDecided && qWarm && now - qStart < 10500) {
      qCost.push(cost);
      if (now - qStart > 10000) { qDecided = true; const d = decideQuality({ intervals: qIntervals, cost: qCost, windowDone: true }); if (d.quality && d.quality !== stage.qualityName) { stage.setQuality(d.quality); lightKey = ""; swapEnvFor(d.quality); } updateQualityNote(); }
    }
    if (ov.debug) $("debug").textContent = `${BUILD} · ${env.file} · ${ppl ? "персонажи A: " + ppl.chars.join(",") : "манекены"} · ${stage.qualityName} · ${fpsStats(stamps, now, 2000).avg} к/с · кадр ${cost.toFixed(1)} мс · данные ${lastStateAt ? Math.round((Date.now() - lastStateAt) / 1000) + " с" : "—"}`;
  }
  $("debug").hidden = !ov.debug;
  setInterval(stepClock, 1000); stepClock();
  setInterval(() => { // журнал к/с: и в фоне (visible:false, avg 0) — так видно, что пауза работает
    fpsTimer++;
    const st = fpsStats(stamps, performance.now(), 10000);
    dbgPost("/fps", { at: new Date().toISOString(), avg: visible ? st.avg : 0, min: visible ? st.min : 0, quality: stage.qualityName, visible, err: PAGE_ERRS.splice(0).join(" | ") || undefined });
  }, 10000);
  updateQualityNote();
  requestAnimationFrame(frame);

  // ─── снимок холста по запросу сервера: применить параметры, дождаться кадра, снять, вернуть как было ───
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const nextRender = () => new Promise((r) => { hookAfterRender = () => r(stage.renderer.domElement.toDataURL("image/png")); });
  let snapBusy = false;
  const snapQueue = [];
  async function doSnap(req) {
    if (snapBusy) { if (snapQueue.length < 8) snapQueue.push(req); return; } // запросы подряд — по очереди, не теряются
    snapBusy = true;
    const { id, params = {} } = req;
    const saved = { time: ov.time, weather: ov.weather, quality: stage.qualityName, pref: qualityPref, screen: screenMode, pose: { pos: stage.camera.position.clone(), target: cam.controls.target.clone(), fov: stage.camera.fov }, mode: cam.mode };
    try {
      if (params.time) ov.time = params.time;
      if (WEATHER_KINDS.includes(params.weather)) ov.weather = params.weather;
      if (["high", "medium"].includes(params.quality)) { qualityPref = params.quality; stage.setQuality(params.quality); }
      if (params.screen) setScreenMode(params.screen === "on" || params.screen === "1");
      if (params.camera) cam.set(namedPose(params.camera));
      lightKey = ""; stepClock();
      if (!visible) { visible = true; requestAnimationFrame(frame); } // снимок и из фона (страница сама не видна)
      await wait(1200);
      const png = await Promise.race([nextRender(), wait(4000).then(() => stage.renderer.domElement.toDataURL("image/png"))]);
      await dbgPost("/snap", { id, png, params, quality: stage.qualityName, viewport: [stage.size.w, stage.size.h], labels: labels.snapshot(), build: BUILD, env: env.file, chars: ppl ? ppl.chars : "mannequin" });
    } finally {
      ov.time = saved.time; ov.weather = saved.weather; qualityPref = saved.pref;
      if (stage.qualityName !== saved.quality) stage.setQuality(saved.quality);
      setScreenMode(saved.screen);
      cam.set(saved.pose); if (saved.mode && saved.mode !== "overview") { cam._enterTour(); cam.camera.lookAt(cam.controls.target); }
      visible = !document.hidden;
      lightKey = ""; stepClock(); snapBusy = false;
      if (snapQueue.length) setTimeout(() => doSnap(snapQueue.shift()), 0);
    }
  }

  // ─── трасса движения для qa/trace_check.py: отсчёт каждые 200 мс ───
  let tracing = false;
  async function doTrace({ id, seconds = 30 }) {
    if (tracing) return; tracing = true;
    const dur = Math.min(120, Math.max(1, Number(seconds) || 30)) * 1000;
    const lines = [], t0 = performance.now();
    while (performance.now() - t0 < dur && lines.length < 1000) { // по времени, а не по числу отсчётов (таймеры на медленной машине опаздывают)
      const now = performance.now();
      const agents = [];
      for (const p of people.persons.values()) {
        const s = p.snap; if (!s) continue;
        const asg = p.assignment;
        agents.push({ id: p.id, state: p.agent.state, zone: p.want ? p.want.zone : null, spot: asg ? asg.key || asg.type : p.want && p.want.spot, pose: p.want ? p.want.pose : null,
          anim: p.body.clip || s.clip || null, pos: [+s.x.toFixed(3), 0, +s.z.toFixed(3)], rotY: +s.rotY.toFixed(3), moving: s.phase === "walk", visible: Boolean(s.visible),
          label: labels.last.get(p.id) || null });
      }
      lines.push({ t: Math.round(now - t0), fps: fpsStats(stamps, now, 2000).avg, quality: stage.qualityName, viewport: [stage.size.w, stage.size.h], agents });
      await wait(200);
    }
    await dbgPost("/trace", { id, lines });
    tracing = false;
  }
  window.__office = { THREE, stage, people, labels, cam, swapEnv: (q) => { stage.setQuality(q); return swapEnvFor(q); }, get envFile() { return env.file; }, get state() { return state; }, conn, snap: doSnap, trace: doTrace, get boardRects() { return boardRects; } };
}

main().catch((e) => { console.error(e); banner("Офис не открылся: " + (e && e.message ? e.message : e)); $("boot").classList.add("gone"); });
