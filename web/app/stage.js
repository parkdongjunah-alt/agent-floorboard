// Сцена: рендерер, свет, небо за окнами, осадки, пост-обработка, уровень графики. Рантайм (часть B), 2.12.2026.
// Вид — по образцу W3 look.js (проверен на этом Mac): тон Neutral, мягкий ключевой свет сбоку, bloom только на самом ярком (порог 0,86).
// Небо видно только сквозь стёкла окон (трафарет): вокруг зала — тёмно-синий фон, как на концептах.
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { QUALITY } from "./quality.js";

export const BG = 0x161d29;
const WINDOW_RE = /(^|[_\s-])(win|window|окно)[^/]*glass|glass[_\s-]?clear|window[_\s-]?glass/i;

export function isWindowGlass(obj) {
  const n = obj.name || "";
  const m = obj.material && !Array.isArray(obj.material) ? obj.material.name || "" : "";
  return WINDOW_RE.test(n) || /^glass[_\s-]?clear/i.test(m) || /window/i.test(m) || obj.userData.windowGlass === true;
}

export class Stage {
  constructor(container, { quality = "high", tone = "neutral" } = {}) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, stencil: true, powerPreference: "high-performance", preserveDrawingBuffer: false });
    const r = this.renderer;
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = { aces: THREE.ACESFilmicToneMapping, agx: THREE.AgXToneMapping }[tone] || THREE.NeutralToneMapping;
    r.toneMappingExposure = 1.0;
    // 3.12 (W1): живая сцена с env_high темнее концептов 01/05 — общий подъём экспозиции; ?exposure=0.8…1.6 — для подбора и QA
    const qe = Number(new URLSearchParams((globalThis.location && globalThis.location.search) || "").get("exposure"));
    this.baseExposure = Number.isFinite(qe) && qe >= 0.5 && qe <= 2 ? qe : 1.18;
    r.shadowMap.enabled = false;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(r.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(BG);
    this.camera = new THREE.PerspectiveCamera(35, 1, 0.1, 400);

    // свет: окружение (мягко для людей) + полусфера + ключ сбоку + заливка
    const pmrem = new THREE.PMREMGenerator(r);
    this.envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    this.scene.environment = this.envTex;
    this.scene.environmentIntensity = 0.55;
    this.hemi = new THREE.HemisphereLight(0xfff4e6, 0x4a3a2c, 0.9);
    this.scene.add(this.hemi);
    this.key = new THREE.DirectionalLight(0xfff1e0, 1.6);
    this.key.position.set(-9, 14, -8);
    this.key.target.position.set(0, 0, 0);
    this.scene.add(this.key, this.key.target);
    this.fill = new THREE.DirectionalLight(0xdbe6ff, 0.35);
    this.fill.position.set(8, 6, 10);
    this.scene.add(this.fill);

    this.windowGroup = new THREE.Group();
    this.windowGroup.name = "windows";
    this.scene.add(this.windowGroup);
    this._buildSky();
    this.weather = null;
    this.qualityName = null;
    this.composer = null;
    this.size = { w: 1, h: 1 };
    this.setQuality(quality);
  }

  // ─── небо за окнами: процедурное (градиент, облачность, город, огни ночью); фото неба A — подмешивается, если есть ───
  _buildSky() {
    const uniforms = {
      uDay: { value: 1 }, uDusk: { value: 0 }, uNight: { value: 0 }, uOvercast: { value: 0 }, uFog: { value: 0 },
      uTime: { value: 0 }, uTexDay: { value: null }, uTexEve: { value: null }, uHasTex: { value: 0 }, uGlow: { value: 1 },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms, side: THREE.BackSide, depthWrite: false, depthTest: false, transparent: true,
      stencilWrite: true, stencilRef: 1, stencilFunc: THREE.EqualStencilFunc,
      stencilFail: THREE.KeepStencilOp, stencilZFail: THREE.KeepStencilOp, stencilZPass: THREE.KeepStencilOp,
      vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }`,
      fragmentShader: `
        varying vec3 vDir;
        uniform float uDay, uDusk, uNight, uOvercast, uFog, uTime, uHasTex, uGlow;
        uniform sampler2D uTexDay, uTexEve;
        float h1(float x){ return fract(sin(x*127.1)*43758.5453); }
        float h2(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); }
        float noise(vec2 p){ vec2 i=floor(p), f=fract(p); vec2 u=f*f*(3.-2.*f);
          return mix(mix(h2(i),h2(i+vec2(1,0)),u.x), mix(h2(i+vec2(0,1)),h2(i+vec2(1,1)),u.x), u.y); }
        void main(){
          vec3 d = normalize(vDir);
          float el = d.y;                               // −1..1
          float az = atan(d.x, d.z);                    // −π..π
          // небо: день / закат / ночь
          vec3 dayTop = vec3(0.36,0.58,0.92), dayHor = vec3(0.78,0.86,0.95);
          vec3 duskTop = vec3(0.22,0.25,0.48), duskHor = vec3(0.98,0.58,0.36);
          vec3 nightTop = vec3(0.015,0.025,0.06), nightHor = vec3(0.07,0.09,0.16);
          float t = clamp(el*1.6, 0., 1.);
          vec3 sky = uDay*mix(dayHor, dayTop, t) + uDusk*mix(duskHor, duskTop, pow(t,.7)) + uNight*mix(nightHor, nightTop, t);
          // облака
          float c = noise(vec2(az*3.0 + uTime*0.004, el*6.0)) * 0.6 + noise(vec2(az*9.0 - uTime*0.006, el*14.0)) * 0.4;
          float cloud = smoothstep(0.55 - uOvercast*0.5, 0.95, c) * smoothstep(-0.02, 0.25, el);
          vec3 cloudCol = mix(vec3(0.92,0.93,0.95), vec3(0.55,0.58,0.63), uOvercast) * (uDay + uDusk*0.75) + vec3(0.05,0.06,0.09)*uNight;
          sky = mix(sky, cloudCol, clamp(cloud*0.85 + uOvercast*0.55, 0., 0.95));
          // фото неба от A (если есть): равнопромежуточная проекция
          if (uHasTex > 0.5) {
            vec2 uv = vec2(az/(6.2831853)+0.5, clamp(el*0.5+0.5, 0., 1.));
            vec3 tex = mix(texture2D(uTexDay, uv).rgb, texture2D(uTexEve, uv).rgb, clamp(uDusk + uNight, 0., 1.));
            tex *= mix(1.0, 0.5, uNight); // W3 3.12: ночью город за окном виден, не чёрный
            sky = mix(sky, tex, 0.85);
          }
          // город: силуэты домов по азимуту, ночью — окна
          float cell = floor(az * 38.0);
          float bh = 0.03 + h1(cell)*0.16 + step(0.86, h1(cell+7.))*0.12;
          float far = 0.02 + h1(floor(az*90.)+3.)*0.07;
          vec3 city = vec3(0.0);
          float isCity = 0.;
          if (uHasTex < 0.5) {
            vec3 farCol = mix(vec3(0.55,0.62,0.72), vec3(0.06,0.07,0.11), uNight + uDusk*0.5);
            if (el < far) { sky = mix(sky, farCol, 0.65); }
            if (el < bh) {
              isCity = 1.;
              vec3 wall = mix(vec3(0.42,0.44,0.49), vec3(0.035,0.04,0.06), uNight) * (1.0 - 0.25*h1(cell+3.));
              wall = mix(wall, vec3(0.55,0.36,0.3), uDusk*0.35);
              vec2 g = vec2(fract(az*38.0*7.0), fract(el*90.0));
              float win = step(0.25, g.x)*step(g.x, 0.75)*step(0.3, g.y)*step(g.y, 0.75);
              float lit = step(0.55, h2(vec2(floor(az*38.0*7.0), floor(el*90.0))));
              wall += win*lit*vec3(1.0,0.78,0.45)*(uNight*1.4 + uDusk*0.6);
              city = wall;
            }
          }
          vec3 col = mix(sky, city, isCity);
          // туман и пасмурность приглушают даль
          col = mix(col, vec3(0.66,0.68,0.71)*(uDay+uDusk*0.6) + vec3(0.06,0.07,0.09)*uNight, uFog*0.75);
          gl_FragColor = vec4(col * uGlow, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    mat.toneMapped = true;
    this.skyUniforms = uniforms;
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(80, 48, 24), mat);
    this.sky.renderOrder = 2;
    this.sky.frustumCulled = false;
    this.sky.name = "sky";
    this.scene.add(this.sky);
  }

  /** Стекло окна: маска трафарета (без цвета) + видимое стекло поверх неба. Исходный меш остаётся маской. */
  makeWindow(mesh) {
    if (mesh.userData.__window) return;
    mesh.userData.__window = true;
    const mask = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, transparent: true, side: THREE.DoubleSide,
      stencilWrite: true, stencilRef: 1, stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: THREE.ReplaceStencilOp });
    mesh.material = mask;
    mesh.renderOrder = 1;
    const glass = new THREE.Mesh(mesh.geometry, new THREE.MeshStandardMaterial({ color: 0xcfe0ea, transparent: true, opacity: 0.12,
      roughness: 0.05, metalness: 0.0, depthWrite: false, side: THREE.DoubleSide, envMapIntensity: 0.6 }));
    (this.glassMats ||= []).push(glass.material);
    glass.renderOrder = 3;
    glass.name = (mesh.name || "window") + "_pane";
    glass.raycast = () => {};
    mesh.add(glass);
    mesh.raycast = () => {};
  }

  setSkyTextures(day, eve) {
    if (!day && !eve) return;
    this.skyUniforms.uTexDay.value = day || eve;
    this.skyUniforms.uTexEve.value = eve || day;
    this.skyUniforms.uHasTex.value = 1;
  }

  // ─── осадки за окнами (только «высокий»): частицы в кольце снаружи стен, видны лишь сквозь стёкла (тот же трафарет) ───
  setWeather(kind, bounds) {
    const want = this.quality.particles && (kind === "rain" || kind === "snow") ? kind : null;
    if (this.weather && this.weather.kind === want) return;
    if (this.weather) { this.scene.remove(this.weather.obj); this.weather.obj.geometry.dispose(); this.weather.obj.material.dispose(); this.weather = null; }
    if (!want) return;
    const b = bounds;
    const N = want === "rain" ? 2600 : 1800;
    const pos = new Float32Array(N * (want === "rain" ? 6 : 3));
    const seeds = [];
    const rnd = (a, c) => a + Math.random() * (c - a);
    for (let i = 0; i < N; i++) {
      // точка снаружи зала: 0,6–7 м за любой стеной
      let x, z;
      for (;;) {
        x = rnd(b.min.x - 7, b.max.x + 7); z = rnd(b.min.z - 7, b.max.z + 2);
        const inside = x > b.min.x - 0.6 && x < b.max.x + 0.6 && z > b.min.z - 0.6 && z < b.max.z + 0.6;
        if (!inside) break;
      }
      seeds.push({ x, z, y: rnd(0, 9), v: want === "rain" ? rnd(7, 10) : rnd(0.5, 1.1), ph: Math.random() * 6.28 });
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const common = { transparent: true, depthWrite: false, depthTest: false, stencilWrite: true, stencilRef: 1, stencilFunc: THREE.EqualStencilFunc,
      stencilZPass: THREE.KeepStencilOp };
    const obj = want === "rain"
      ? new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0xbfd2e6, opacity: 0.45, ...common }))
      : new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xffffff, size: 0.07, opacity: 0.9, sizeAttenuation: true, ...common }));
    obj.renderOrder = 2.5;
    obj.frustumCulled = false;
    this.scene.add(obj);
    this.weather = { kind: want, obj, seeds, pos };
  }

  _stepWeather(dt) {
    const w = this.weather;
    if (!w) return;
    const p = w.pos;
    const rain = w.kind === "rain";
    for (let i = 0; i < w.seeds.length; i++) {
      const s = w.seeds[i];
      s.y -= s.v * dt;
      if (s.y < -0.2) s.y += 9;
      if (rain) {
        const o = i * 6;
        p[o] = s.x; p[o + 1] = s.y; p[o + 2] = s.z; p[o + 3] = s.x - 0.03; p[o + 4] = s.y + 0.35; p[o + 5] = s.z;
      } else {
        s.ph += dt;
        const o = i * 3;
        p[o] = s.x + Math.sin(s.ph * 0.9) * 0.25; p[o + 1] = s.y; p[o + 2] = s.z + Math.cos(s.ph * 0.7) * 0.2;
      }
    }
    w.obj.geometry.attributes.position.needsUpdate = true;
  }

  /** Свет по времени суток и погоде (lightingFor из timeofday.js). Плавность — у вызывающего. */
  applyLighting(L) {
    const u = this.skyUniforms;
    u.uDay.value = L.day; u.uDusk.value = L.dusk; u.uNight.value = L.night; u.uOvercast.value = L.overcast;
    u.uFog.value = L.kind === "fog" ? 1 : 0;
    u.uGlow.value = 0.35 + 0.75 * L.windowGlow;
    this.renderer.toneMappingExposure = L.exposure * this.baseExposure;
    const t = L.tint;
    this.key.color.setRGB(t[0], t[1], t[2]);
    this.key.intensity = 0.45 + 1.25 * L.day + 0.5 * L.dusk;
    this.hemi.intensity = 0.55 + 0.35 * L.day + 0.15 * L.interior;
    this.scene.environmentIntensity = 0.42 + 0.18 * L.day;
    for (const m of this.glassMats || []) m.envMapIntensity = 0.6 + 0.4 * L.night; // стекло ночью ~1,0
  }

  setQuality(name) {
    const q = QUALITY[name] ? name : "high";
    this.qualityName = q;
    this.quality = QUALITY[q];
    // ?dpr=1 — потолок плотности пикселей для замера «было / стало»
    const ovr = Number(new URLSearchParams((globalThis.location && location.search) || "").get("dpr"));
    const cap = ovr > 0 && ovr <= 2 ? Math.min(ovr, this.quality.pixelRatioMax) : this.quality.pixelRatioMax;
    const dpr = Math.min(window.devicePixelRatio || 1, cap);
    this.renderer.setPixelRatio(dpr);
    if (this.composer) { this.composer.dispose(); this.composer = null; }
    if (this.quality.bloom) {
      const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, stencilBuffer: true, depthBuffer: true, samples: 4 });
      this.composer = new EffectComposer(this.renderer, rt);
      this.composer.addPass(new RenderPass(this.scene, this.camera));
      this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.32, 0.5, 0.86);
      this.composer.addPass(this.bloom);
      this.composer.addPass(new OutputPass());
    }
    this.resize(true);
    if (this.weather && !this.quality.particles) this.setWeather(null);
  }

  resize(force = false) {
    const w = Math.max(1, this.container.clientWidth), h = Math.max(1, this.container.clientHeight);
    if (!force && w === this.size.w && h === this.size.h) return false;
    this.size = { w, h };
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.composer) {
      this.composer.setPixelRatio(this.renderer.getPixelRatio());
      this.composer.setSize(w, h);
      if (this.bloom) this.bloom.resolution.set(w / 2, h / 2);
    }
    return true;
  }

  render(dt, timeSec) {
    this.skyUniforms.uTime.value = timeSec;
    this._stepWeather(dt);
    if (this.composer) this.composer.render(dt);
    else this.renderer.render(this.scene, this.camera);
  }
}
