// Заглушка офиса до сдачи ассетов A: раскладка (по схеме layout.json контракта) и мебель-коробки для отрисовки.
// Автор — рантайм (часть B), 2.12.2026. Координаты three.js/glTF: метры, Y вверх; перевод из сцены Blender концепта:
// three = (bx, bz, −by), rotY = поворот Blender вокруг Z. rotY места — куда смотрит человек (0 — к +Z, к зрителю общего плана).
// Все точки на полу (y = 0): высоту сиденья даёт клип/поза, а не точка (для A: так же, или pos.y = высота сиденья).
// Из этого файла собираются web/assets/layout.placeholder.json и env_placeholder.glb (tools/make_placeholder.mjs).

const PI = Math.PI;
const P = (x, z, rotY = 0) => ({ pos: [round(x), 0, round(z)], rotY: round(rotY) });
function round(v) { return Math.round(v * 1000) / 1000; }
const face = (x, z, tx, tz) => P(x, z, Math.atan2(tx - x, tz - z)); // стоит в (x,z) и смотрит на (tx,tz)

// ───────── столы (центр столешницы, размер, поворот) ─────────
export const DESKS = {
  "manager-glass": { c: [-8.3, -3.35], size: [1.6, 0.8], rotY: 0 },
  detective: { c: [-3.2, -3.5], size: [1.6, 0.8], rotY: 0 },
  artist: { c: [0.3, -3.5], size: [1.6, 0.8], rotY: 0 },
  monitors: { c: [4.6, -3.6], size: [1.8, 0.8], rotY: PI / 2 },
  workshop: { c: [9.55, -5.0], size: [2.2, 0.8], rotY: PI / 2 },
  kanban: { c: [4.3, 0.15], size: [1.0, 0.6], rotY: 0 },
  qa: { c: [-3.4, 0.9], size: [1.6, 0.8], rotY: 0, covered: true },
  "qa-temp": { c: [-5.4, 0.9], size: [1.6, 0.8], rotY: 0 },
};

const seatOf = { "manager-glass": [-8.3, -4.1], detective: [-3.2, -4.13], artist: [0.3, -4.09], monitors: [3.96, -3.6],
  workshop: [8.85, -5.0], kanban: [4.3, 0.72], qa: [-3.4, 0.27], "qa-temp": [-5.4, 0.27] };

const internPts = {
  "manager-glass": [[-7.3, -2.45], [-8.25, -2.45], [-6.2, -2.55], [-6.3, -3.4], [-6.3, -4.4], [-7.4, -5.4]],
  detective: [[-4.0, -2.75], [-3.2, -2.7], [-2.4, -2.75], [-3.6, -2.3], [-2.8, -2.3], [-2.0, -2.3]],
  artist: [[-0.5, -2.75], [0.3, -2.7], [1.1, -2.75], [-0.1, -2.3], [0.7, -2.3], [1.5, -2.3]],
  monitors: [[5.45, -4.3], [5.45, -3.6], [5.45, -2.9], [6.1, -3.95], [6.1, -3.25], [6.1, -4.65]],
  workshop: [[8.05, -5.85], [7.45, -5.5], [7.35, -4.9], [6.75, -5.2], [6.75, -4.5], [6.8, -5.9]],
  kanban: [[5.3, 0.0], [5.3, 0.7], [5.9, 0.35], [5.9, -0.35], [6.5, 0.0], [6.5, 0.7]],
  qa: [[-2.6, -0.55], [-3.4, -0.6], [-4.2, -0.55], [-3.0, -1.1], [-3.8, -1.1], [-2.2, -1.15]],
  "qa-temp": [[-5.0, -0.5], [-5.8, -0.55], [-4.8, -1.1], [-5.6, -1.15], [-6.2, 1.8], [-5.4, 1.8]],
};

export const LAYOUT = {
  version: 1,
  placeholder: true,
  bounds: { min: [-10, 0, -6.5], max: [10, 4, 6.5] },
  cameras: {
    overview: { pos: [-2.6, 15.6, 18.9], target: [0, 0.4, -0.2], fov: 35 },
    lounge: { pos: [-4.6, 2.2, 6.4], target: [-8.2, 0.8, 2.8], fov: 44 },
    work: { pos: [-1.45, 2.3, 0.9], target: [-1.45, 1.0, -4.2], fov: 44 },
  },
  desks: {
    "manager-glass": { seat: P(...seatOf["manager-glass"], 0), stand: P(-6.4, -5.6, PI), plate: "Plate_manager-glass" },
    detective: { seat: P(...seatOf.detective, 0), stand: P(-2.0, -4.45, PI), plate: "Plate_detective" },
    artist: { seat: P(...seatOf.artist, 0), stand: P(-0.75, -4.5, PI), plate: "Plate_artist" },
    monitors: { seat: P(...seatOf.monitors, PI / 2), stand: P(3.9, -2.45, PI / 2), plate: "Plate_monitors" },
    workshop: { seat: P(...seatOf.workshop, PI / 2), stand: P(8.8, -3.75, PI / 2), plate: "Plate_workshop" },
    kanban: { seat: P(...seatOf.kanban, PI), stand: face(3.3, 0.62, 1.3, -0.05), plate: "Plate_kanban" },
    qa: { seat: P(...seatOf.qa, 0), stand: face(-2.2, 0.3, -3.4, 0.9), plate: "Plate_qa" },
    "qa-temp": { seat: P(...seatOf["qa-temp"], 0), stand: face(-6.3, 0.3, -5.4, 0.9), plate: "Plate_qa-temp" },
  },
  zones: {
    lounge: {
      spots: {
        sofa: [P(-9.35, 3.6, PI / 2), P(-3.6, 5.55, PI)],
        hookah: [P(-7.6, 2.3, 0), P(-6.45, 3.6, -PI / 2), P(-7.6, 4.9, PI)],
        "coffee-machine": [P(-8.6, -0.75, -PI / 2), face(-8.55, 0.05, -9.4, -0.75), face(-8.55, -1.55, -9.4, -0.75)],
        "foosball-table": [P(0.05, 4.22, 0), P(0.75, 4.22, 0), P(0.05, 5.78, PI), P(0.75, 5.78, PI)],
        stand: [P(-9.25, 5.65, -PI / 2), face(-8.45, 5.95, -9.25, 5.65), face(-2.1, 4.3, 0.4, 5.0), face(2.2, 4.4, 0.4, 5.0)],
      },
    },
    "voice-booth": { spots: { mic: [P(8.95, 5.5, PI / 2)] } },
    "render-room": { spots: { console: [P(6.2, 6.05, PI)], queue: [face(5.7, 4.05, 5.7, 5.0), face(5.0, 4.05, 5.0, 5.0), face(4.3, 4.05, 4.3, 5.0)] } },
    "studio-screen": { spots: { screen: [P(8.4, -0.2, PI / 2)] } },
    meeting: {
      spots: {
        table: [P(0.55, 0.85, 0), P(1.3, 0.8, 0), P(2.05, 0.85, 0), P(0.55, 2.55, PI), P(1.3, 2.6, PI), P(2.05, 2.55, PI)],
      },
    },
    away: { spots: { door: [P(-1.2, 6.3, 0)] } },
  },
  waypoints: {
    nodes: {
      mgr_back: [-7.0, 0, -4.55], mgr_in: [-6.75, 0, -2.9], mgr_door: [-6.75, 0, -1.7],
      a1: [-4.6, 0, -1.9], writer1_back: [-4.55, 0, -4.35], a2: [-1.45, 0, -1.9], if_back: [-1.45, 0, -4.35],
      a3: [3.2, 0, -1.9], an_side: [3.3, 0, -3.6], a4: [6.2, 0, -1.9], a5: [7.6, 0, -1.9], writer3_side: [7.8, 0, -4.4],
      st: [7.6, 0, -0.2], r1: [7.6, 0, 1.5], sc: [3.6, 0, 1.5], r2: [7.65, 0, 3.6], booth_out: [7.65, 0, 5.55], booth_in: [8.5, 0, 5.55],
      q: [5.0, 0, 3.4], la3: [3.4, 0, 3.4], rr_out: [4.5, 0, 5.95], rr_in: [5.6, 0, 5.95],
      la_fb: [0.4, 0, 3.4], la2: [-1.45, 0, 3.4], qa: [-1.9, 0, 0.0], door_in: [-1.3, 0, 5.6], fb_s: [0.4, 0, 6.3],
      a2b: [0.9, 0, -1.9], mon_e: [6.3, 0, -3.4], k_e: [5.6, 0, 1.5], m_a: [-0.6, 0, 0.28], m_c: [1.3, 0, 0.28],
      la1: [-3.6, 0, 3.4], nook_w: [-5.0, 0, 4.4], lw_s: [-5.8, 0, 2.9], lw_m: [-6.9, 0, 0.9], qa_back: [-6.5, 0, -0.1],
      cf: [-7.6, 0, -0.75], lo_n: [-8.5, 0, 1.8], lo_f: [-8.5, 0, 3.6], lo_s: [-8.6, 0, 5.0],
    },
    edges: [
      ["mgr_back", "mgr_in"], ["mgr_in", "mgr_door"], ["mgr_door", "a1"], ["a1", "a2"], ["a1", "writer1_back"], ["a2", "if_back"],
      ["a2", "a2b"], ["a2b", "a3"], ["a4", "mon_e"], ["a3", "an_side"], ["a3", "a4"], ["a4", "a5"], ["a5", "writer3_side"], ["a5", "st"], ["st", "r1"], ["r1", "k_e"], ["k_e", "sc"], ["m_a", "m_c"], ["m_a", "qa"],
      ["r1", "r2"], ["r2", "booth_out"], ["booth_out", "booth_in"], ["r2", "q"], ["q", "la3"], ["la3", "sc"], ["la3", "rr_out"],
      ["rr_out", "rr_in"], ["la3", "la_fb"], ["la_fb", "la2"], ["la2", "qa"], ["qa", "a2"], ["la2", "door_in"], ["door_in", "fb_s"],
      ["la2", "la1"], ["la1", "nook_w"], ["la1", "lw_s"], ["lw_s", "nook_w"], ["lw_s", "lw_m"], ["lw_m", "qa_back"], ["qa_back", "mgr_door"],
      ["lw_m", "mgr_door"], ["cf", "mgr_door"], ["cf", "qa_back"], ["cf", "lo_n"], ["lo_n", "lw_m"], ["lo_n", "lo_f"], ["lo_f", "lo_s"],
    ],
  },
  screens: { kanban: "Screen_kanban", inbox: "Screen_inbox", calendar: "Screen_calendar" },
  interns: Object.fromEntries(Object.entries(internPts).map(([d, pts]) => [d, pts.map(([x, z]) => face(x, z, ...seatOf[d]))])),
  anim: { walkSpeed: 1.3 },
};

// ───────── мебель-коробки: {name, kind, c:[x,y,z] центр, s:[w,h,d], rotY, mat} ─────────
// name — как у мешей A (для QA: препятствия в поясе роста; «chair/sofa/stool» — сидячие)
export function buildProps() {
  const out = [];
  const box = (name, kind, x, y, z, w, h, d, rotY = 0, mat = "oak") => out.push({ name, kind, c: [x, y, z], s: [w, h, d], rotY, mat });
  const rot = (dx, dz, a) => [dx * Math.cos(a) + dz * Math.sin(a), -dx * Math.sin(a) + dz * Math.cos(a)];

  // столы, стулья, мониторы, таблички
  for (const [id, d] of Object.entries(DESKS)) {
    const [cx, cz] = d.c, [w, dd] = d.size, a = d.rotY;
    if (d.covered) {
      box(`Desk_${id}_sheet`, "sheet", cx, 0.4, cz, w + 0.15, 0.8, dd + 0.15, a, "linen");
    } else {
      box(`Desk_${id}_top`, "desktop", cx, 0.735, cz, w, 0.03, dd, a, "oak");
      for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        const [lx, lz] = rot(sx * (w / 2 - 0.06), sz * (dd / 2 - 0.06), a);
        box(`Desk_${id}_leg`, "leg", cx + lx, 0.36, cz + lz, 0.05, 0.72, 0.05, a, "steel");
      }
    }
    // f — куда смотрит сидящий (от сиденья к столу); табличка — на дальнем от него краю, лицом к гостям
    const seat = seatOf[id];
    const f = Math.atan2(cx - seat[0], cz - seat[1]);
    const fx = Math.sin(f), fz = Math.cos(f);
    out.push({ name: `Plate_${id}`, kind: "plate", c: [cx + fx * (dd / 2 - 0.08), d.covered ? 0.87 : 0.81, cz + fz * (dd / 2 - 0.08)], s: [0.3, 0.12, 0.02], rotY: f, mat: "plate" });
    if (!d.covered) {
      box(`Chair_${id}_seat`, "chairseat", seat[0], 0.45, seat[1], 0.46, 0.06, 0.46, f, "fabricDark");
      if (id !== "workshop") box(`Chair_${id}_back`, "chairback", seat[0] - fx * 0.21, 0.75, seat[1] - fz * 0.21, 0.44, 0.5, 0.05, f, "fabricDark");
      box(`Chair_${id}_post`, "leg", seat[0], 0.22, seat[1], 0.05, 0.44, 0.05, 0, "steel");
      // монитор на столе, экраном к сидящему
      if (id !== "kanban") box(`Monitor_${id}`, "monitor", cx + fx * 0.15, 1.0, cz + fz * 0.15, 0.62, 0.38, 0.03, f, "screen");
      else box(`Laptop_${id}`, "monitor", cx + fx * 0.05, 0.86, cz + fz * 0.05, 0.34, 0.22, 0.02, f, "screen");
    }
  }
  // кабинет менеджера: стеклянные стены, шкаф, календарь
  box("Glass_mgr_front_a", "glasswall", -8.6, 1.45, -2.2, 2.8, 2.9, 0.04, 0, "glassPart");
  box("Glass_mgr_front_b", "glasswall", -5.95, 1.45, -2.2, 0.7, 2.9, 0.04, 0, "glassPart");
  box("Glass_mgr_side", "glasswall", -5.6, 1.45, -4.35, 0.04, 2.9, 4.3, 0, "glassPart");
  box("Cabinet_mgr", "cabinet", -9.65, 0.375, -4.5, 0.45, 0.75, 1.2, 0, "oak");
  out.push({ name: "Screen_calendar", kind: "screenplane", c: [-7.85, 1.75, -6.37], s: [2.4, 1.35, 0.02], rotY: 0, mat: "white" });
  // доска улик W1, раскадровки W2
  box("Board_evidence", "board", -3.2, 1.55, -4.85, 2.2, 1.3, 0.05, 0, "cork");
  box("Board_evidence_leg", "leg", -4.2, 0.45, -4.85, 0.04, 0.9, 0.04, 0, "steel");
  box("Board_evidence_leg2", "leg", -2.2, 0.45, -4.85, 0.04, 0.9, 0.04, 0, "steel");
  box("Board_storyboard", "board", 0.3, 1.6, -4.85, 2.4, 1.5, 0.05, 0, "felt");
  box("Board_storyboard_leg", "leg", -0.8, 0.45, -4.85, 0.04, 0.9, 0.04, 0, "steel");
  box("Board_storyboard_leg2", "leg", 1.4, 0.45, -4.85, 0.04, 0.9, 0.04, 0, "steel");
  // мастерская W3: макет и принтер
  box("W3_diorama", "prop", 9.6, 0.79, -5.5, 0.55, 0.06, 0.8, 0, "grass");
  box("W3_printer", "prop", 9.6, 0.95, -4.3, 0.44, 0.4, 0.44, 0, "plasticDark");
  // доска задач в переговорной (экран на белой стене)
  box("Kanban_wall", "wall", 1.3, 1.3, -0.12, 3.3, 2.6, 0.12, 0, "white");
  out.push({ name: "Screen_kanban", kind: "screenplane", c: [1.3, 1.55, -0.05], s: [2.9, 1.63, 0.02], rotY: 0, mat: "screen" });
  // переговорная: стол-эллипс и шесть стульев
  out.push({ name: "Meeting_table", kind: "ellipse", c: [1.3, 0.74, 1.7], s: [2.7, 0.04, 1.2], rotY: 0, mat: "oak" });
  box("Meeting_table_leg", "leg", 1.3, 0.37, 1.7, 1.4, 0.7, 0.12, 0, "steel");
  for (const p of LAYOUT.zones.meeting.spots.table) {
    const [x, , z] = p.pos;
    box("Chair_meeting_seat", "chairseat", x, 0.45, z, 0.46, 0.06, 0.46, p.rotY, "leather");
    box("Chair_meeting_back", "chairback", x - Math.sin(p.rotY) * 0.21, 0.78, z - Math.cos(p.rotY) * 0.21, 0.44, 0.6, 0.05, p.rotY, "leather");
  }
  // экран «Ждёт вас» на правой стене + тумба
  out.push({ name: "Screen_inbox", kind: "screenplane", c: [9.86, 2.1, -1.0], s: [3.0, 1.75, 0.02], rotY: -Math.PI / 2, mat: "screen" });
  box("Inbox_bezel", "prop", 9.92, 2.1, -1.0, 0.06, 1.85, 3.1, 0, "plasticDark");
  box("Inbox_console", "cabinet", 9.75, 0.25, -1.0, 0.45, 0.5, 2.4, 0, "oak");
  // стеллаж с книгами у правой стены
  box("Shelf_books", "shelf", 9.78, 1.11, 2.75, 0.4, 2.22, 2.7, 0, "oak");
  // лаунж: диван, столик с кальяном, пуфы, кофемашина, второй диван с журнальным столиком, настольный футбол
  box("Sofa_main", "sofa", -9.45, 0.42, 3.6, 0.9, 0.84, 2.0, 0, "leather");
  box("Hookah_table", "table", -7.6, 0.24, 3.6, 0.8, 0.48, 0.8, 0, "oak");
  box("Hookah", "prop", -7.6, 0.75, 3.55, 0.18, 0.55, 0.18, 0, "hookah");
  box("Stool_pouf_n", "stool", -7.6, 0.21, 2.3, 0.5, 0.42, 0.5, 0, "fabricWarm");
  box("Stool_pouf_e", "stool", -6.45, 0.21, 3.6, 0.5, 0.42, 0.5, 0, "fabricWarm");
  box("Stool_pouf_s", "stool", -7.6, 0.21, 4.9, 0.5, 0.42, 0.5, 0, "fabricWarm");
  box("Coffee_cart", "cabinet", -9.42, 0.45, -0.75, 0.5, 0.9, 0.9, 0, "steel");
  box("Coffee_machine", "prop", -9.42, 1.08, -0.75, 0.42, 0.36, 0.48, 0, "metal");
  box("Sofa_nook", "sofa", -3.6, 0.4, 5.6, 2.0, 0.8, 0.8, 0, "fabricBlue");
  box("Nook_table", "table", -3.6, 0.26, 4.6, 0.6, 0.52, 0.6, 0, "oak");
  box("Foosball", "table", 0.4, 0.85, 5.0, 1.4, 0.22, 0.76, 0, "woodDark");
  box("Foosball_legs", "leg", 0.4, 0.37, 5.0, 1.2, 0.74, 0.6, 0, "woodDark");
  // кабина озвучки (стекло, вход слева), микрофон и табурет
  box("Booth_wall_back", "glasswall", 8.05 + 0.95, 1.2, 4.5, 1.9, 2.4, 0.04, 0, "glassPart");
  box("Booth_wall_left_a", "glasswall", 8.05, 1.2, 4.82, 0.04, 2.4, 0.64, 0, "glassPart");
  box("Booth_wall_left_b", "glasswall", 8.05, 1.2, 6.2, 0.04, 2.4, 0.3, 0, "glassPart");
  box("Booth_foam", "prop", 9.92, 1.2, 5.42, 0.06, 2.0, 1.8, 0, "foam");
  box("Booth_mic_stand", "prop", 9.4, 0.75, 5.5, 0.05, 1.5, 0.05, 0, "steel");
  box("Stool_booth", "stool", 8.95, 0.33, 5.5, 0.38, 0.66, 0.38, 0, "plasticDark");
  out.push({ name: "Booth_onair", kind: "onair", c: [8.9, 2.55, 6.36], s: [0.36, 0.12, 0.04], rotY: 0, mat: "onair" });
  // монтажная: стекло (вход слева), две стойки серверов
  box("Render_wall_back", "glasswall", 6.2, 1.25, 4.6, 2.2, 2.5, 0.04, 0, "glassPart");
  box("Render_wall_left_a", "glasswall", 5.1, 1.25, 5.1, 0.04, 2.5, 1.0, 0, "glassPart");
  box("Render_wall_right", "glasswall", 7.3, 1.25, 5.47, 0.04, 2.5, 1.75, 0, "glassPart");
  box("Rack_a", "rack", 5.85, 1.0, 5.1, 0.62, 2.0, 0.9, 0, "rack");
  box("Rack_b", "rack", 6.55, 1.0, 5.1, 0.62, 2.0, 0.9, 0, "rack");
  // растения
  for (const [x, z, s] of [[-9.45, -6.0, 1.2], [-4.95, -6.0, 1.3], [9.45, 0.95, 1.3], [-6.0, 6.05, 1.35], [3.3, -5.95, 1.1], [8.9, -6.05, 1.1]]) {
    out.push({ name: "Plant_pot", kind: "pot", c: [x, 0.22 * s, z], s: [0.44 * s, 0.44 * s, 0.44 * s], rotY: 0, mat: "terracotta" });
    out.push({ name: "Plant_leaves", kind: "leaves", c: [x, 0.85 * s, z], s: [0.8 * s, 0.9 * s, 0.8 * s], rotY: 0, mat: "leaves" });
  }
  // ковры (плоские — не препятствия)
  out.push({ name: "Rug_work", kind: "rug", c: [-1.45, 0.006, -3.15], s: [6.6, 0.012, 2.5], rotY: 0, mat: "rugWork" });
  out.push({ name: "Rug_analyst", kind: "rug", c: [4.25, 0.006, -3.6], s: [2.6, 0.012, 2.6], rotY: 0, mat: "rugWork" });
  out.push({ name: "Rug_meeting", kind: "rug", c: [1.3, 0.006, 1.75], s: [4.2, 0.012, 3.0], rotY: 0, mat: "rugMeet" });
  out.push({ name: "Rug_lounge", kind: "rug", c: [-8.0, 0.006, 3.6], s: [3.6, 0.012, 3.4], rotY: 0, mat: "rugLounge" });
  out.push({ name: "Rug_nook", kind: "rug", c: [-3.6, 0.006, 5.0], s: [3.0, 0.012, 2.1], rotY: 0, mat: "rugMeet" });
  out.push({ name: "Rug_mgr", kind: "rug", c: [-8.0, 0.006, -4.1], s: [3.4, 0.012, 3.0], rotY: 0, mat: "rugWork" });
  return out;
}

// ───────── стены зала с окнами ─────────
// Окна: задняя стена (z = −6,5) от x = −5,6 до 10, подоконник 0,6, верх 3,6; левая (x = −10) от z = −2,2 до 6,5, подоконник 0,9.
export const ROOM = {
  w: 20, d: 13, h: 4, t: 0.25,
  windows: [
    { axis: "x", fixed: -6.5, a0: -5.6, a1: 10, sill: 0.6, top: 3.6, name: "WinBack" },
    { axis: "z", fixed: -10, a0: -2.2, a1: 6.5, sill: 0.9, top: 3.6, name: "WinLeft" },
  ],
  solid: [
    { axis: "x", fixed: -6.5, a0: -10, a1: -5.6, mat: "brick", name: "Wall_back_mgr" },
    { axis: "z", fixed: -10, a0: -6.5, a1: -2.2, mat: "plaster", name: "Wall_left_mgr" },
    { axis: "z", fixed: 10, a0: -6.5, a1: 6.5, mat: "brick", name: "Wall_right" },
  ],
};
