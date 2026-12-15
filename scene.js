/* =============================================================================
 * scene.js — 3D animated host video scene (Three.js)
 * 1080x1920 portrait, deterministic timeline driven by window.setSceneTime(t)
 * ========================================================================== */

import * as THREE from 'three';

/* -------------------------------------------------- constants & helpers -- */
export const VIDEO_W = 1080;
export const VIDEO_H = 1920;
export const FPS = 30;
export const DURATION = 58.02;                 // seconds
export const NUM_FRAMES = Math.ceil(DURATION * FPS); // 1741

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, u) => a + (b - a) * u;
const smoothstep = (a, b, x) => {
  const u = clamp((x - a) / (b - a), 0, 1);
  return u * u * (3 - 2 * u);
};
const easeInOut = (u) => u * u * (3 - 2 * u);
const elasticOut = (x) => {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  return Math.pow(2, -10 * x) * Math.sin((x * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1;
};
const TAU = Math.PI * 2;

/* deterministic PRNG (only used during init, never per-frame) */
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/* ------------------------------------------------------------- SRT input -- */
const DEFAULT_SRT = `1
00:00:00,000 --> 00:00:04,200
ভাই শুধু পরিবারের একজন মানুষ নয়, সে হয়ে ওঠে সমাজের আস্থা

2
00:00:04,200 --> 00:00:07,600
আজ বলছি ৩টি এমন কাজ যা ফেরিশতাদের আমিন বানিয়ে দেয়

3
00:00:07,600 --> 00:00:11,000
শেষ পর্যন্ত থাকবেন, এটা আপনার জীবনই বদলে দেবে

4
00:00:11,000 --> 00:00:15,000
প্রথমটি — তাহাজ্জুদের নামাজ, রাতের শেষ প্রহরে উঠে পড়া

5
00:00:15,000 --> 00:00:18,500
দ্বিতীয়টি — গোপন দোয়া, [আরবি দোয়া]

6
00:00:18,500 --> 00:00:21,000
যে দোয়া কেউ জানে না, শুধু আল্লাহ জানেন

7
00:00:21,000 --> 00:00:24,500
তৃতীয়টি — গোপন সদকা, ডান হাতে দেওয়া দান

8
00:00:24,500 --> 00:00:27,000
এই তিনটি কাজই ফিরে আসে আপনার কাছেই

9
00:00:27,000 --> 00:00:31,500
যখন তুমি গোপনে দান করো, তখন ফেরিশতা বলে — আমিন

10
00:00:31,500 --> 00:00:35,500
তোমার জন্য দোয়া করে, তোমার পূর্বেই তোমাকে ক্ষমা চায়

11
00:00:35,500 --> 00:00:39,000
আর বলে — পৃথিবীতে তোমার মতো কেউ ছিল না

12
00:00:39,000 --> 00:00:42,500
তৃতীয় কাজটি খুবই সহজ — প্রতিদিন একটু সদকা

13
00:00:42,500 --> 00:00:45,000
ছোট্ট টাসবিহ, ছোট্ট বাক্স — কিন্তু বড় আশীর্বাদ

14
00:00:45,000 --> 00:00:48,500
ভাই, এই দুনিয়ায় কেউ থাকুক না তোমার পাশে

15
00:00:48,500 --> 00:00:51,000
হে আমার রব, আমার ভাইকে রাখো তোমার হেফাজতে

16
00:00:51,000 --> 00:00:54,000
আমিন

17
00:00:54,000 --> 00:00:58,000
ভিডিওটি ভালো লাগলে সাবস্ক্রাইব করুন — আল্লাহ হাফেজ`;

function parseSrtTime(str) {
  const m = str.match(/(\d+):(\d+):(\d+)[,.](\d+)/);
  if (!m) return 0;
  return (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) + (+m[4]) / 1000;
}

function parseSrt(text) {
  const cues = [];
  const blocks = String(text || '').replace(/\r/g, '').split(/\n\s*\n/);
  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l.trim() !== '');
    if (lines.length < 2) continue;
    let idx = 0;
    if (/^\d+$/.test(lines[0].trim())) idx = 1;
    const tm = lines[idx] || '';
    const m = tm.match(/(\d{1,2}:\d{2}:\d{2}[,.]\d{1,3})\s*-->\s*(\d{1,2}:\d{2}:\d{2}[,.]\d{1,3})/);
    if (!m) continue;
    const textLines = lines.slice(idx + 1);
    if (!textLines.length) continue;
    cues.push({
      start: parseSrtTime(m[1]),
      end: parseSrtTime(m[2]),
      text: textLines.join(' ').trim(),
    });
  }
  cues.sort((a, b) => a.start - b.start);
  return cues;
}

/* Arabic dua shown on the calligraphy card & substituted into subtitles */
const ARABIC_DUA = 'رَبِّ اغْفِرْ لِي وَلِأَخِي';
const displayText = (text) => String(text).replace(/\[আরবি দোয়া\]/g, ARABIC_DUA);

const AR_RUN = /[\u0600-\u06FF\u0750-\u077F]+/g;
const isArabicWord = (w) => /[\u0600-\u06FF]/.test(w);

/* syllable cadence for lip-sync: count Bangla vowel signs per cue */
function syllablesOf(text) {
  const vowels = (String(text).match(/[অআইঈউঊঋএঐওঔািীুূৃেৈোৌ]/g) || []).length;
  const words = String(text).trim().split(/\s+/).filter(Boolean);
  return Math.max(2, Math.min(46, vowels || words.length * 2));
}

/* -------------------------------------------------- gesture cue matching -- */
const FLAG_RULES = [
  { key: 'emotion', re: /পরিবারের একজন মানুষ|হে আমার রব|হেফাজতে|থাকুক না তোমার পাশে/ },
  { key: 'explain', re: /তাহাজ্জুদ|গোপন দোয়া|গোপন সদকা|গোপন সাদকা|প্রথমটি|দ্বিতীয়টি|তৃতীয়টি|তৃতীয় কাজ/ },
  { key: 'dua', re: /^\s*আমিন\s*$/ },
  { key: 'subscribe', re: /সাবস্ক্রাইব/ },
];
const FALLBACK_WINDOWS = {
  emotion: [{ start: 0, end: 4.2 }, { start: 45, end: 51 }],
  explain: [{ start: 11, end: 27 }, { start: 39, end: 45 }],
  dua: [{ start: 51, end: 54 }],
  subscribe: [{ start: 54, end: 58.05 }],
};

function buildFlagWindows(cues) {
  const out = { emotion: [], explain: [], dua: [], subscribe: [] };
  for (const c of cues) {
    for (const r of FLAG_RULES) {
      if (r.re.test(c.text)) out[r.key].push({ start: c.start, end: c.end });
    }
  }
  for (const k of Object.keys(out)) {
    if (!out[k].length) out[k] = FALLBACK_WINDOWS[k].slice();
  }
  return out;
}

function windowWeight(windows, t, edge = 0.35) {
  let acc = 0;
  for (const w of windows) {
    const inW = w.start <= 0 ? 1 : smoothstep(w.start, w.start + edge, t);
    const outW = 1 - smoothstep(w.end, w.end + edge, t);
    acc += inW * outW;
  }
  return clamp(acc, 0, 1);
}

/* ------------------------------------------------------- canvas textures -- */
function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}
function canvasTexture(w, h, draw) {
  const c = makeCanvas(w, h);
  draw(c.getContext('2d'), w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.userData.canvas = c;
  tex.userData.draw = draw;
  return tex;
}
/* re-run a texture's draw fn after webfonts are ready */
function redrawTexture(tex) {
  if (!tex || !tex.userData.canvas) return;
  tex.userData.draw(tex.userData.canvas.getContext('2d'),
    tex.userData.canvas.width, tex.userData.canvas.height);
  tex.needsUpdate = true;
}
function radialGlowTexture(inner = 'rgba(255,244,214,1)', outer = 'rgba(255,214,140,0)') {
  return canvasTexture(256, 256, (ctx, w, h) => {
    const g = ctx.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w / 2);
    g.addColorStop(0, inner);
    g.addColorStop(0.35, 'rgba(255,226,168,0.55)');
    g.addColorStop(1, outer);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  });
}
function softDotTexture() {
  return canvasTexture(64, 64, (ctx, w, h) => {
    const g = ctx.createRadialGradient(w / 2, h / 2, 1, w / 2, h / 2, w / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.4, 'rgba(255,235,190,0.7)');
    g.addColorStop(1, 'rgba(255,220,160,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  });
}

/* =========================================================== scene basics == */
const glCanvas = document.getElementById('gl');
const overlayCanvas = document.getElementById('overlay');
const octx = overlayCanvas.getContext('2d');

const renderer = new THREE.WebGLRenderer({
  canvas: glCanvas,
  antialias: true,
  alpha: false,
  preserveDrawingBuffer: true,
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(1);
renderer.setSize(VIDEO_W, VIDEO_H, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.25;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0e1a16);

const camera = new THREE.PerspectiveCamera(40, VIDEO_W / VIDEO_H, 0.1, 80);
camera.position.set(0, 1.44, 1.62);

/* soft studio environment (gradient equirect -> PMREM) for gentle reflections */
{
  const envTex = canvasTexture(256, 128, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0.0, '#fff6e4');
    g.addColorStop(0.42, '#f3e4c6');
    g.addColorStop(0.58, '#2e7f66');
    g.addColorStop(0.8, '#caa25a');
    g.addColorStop(1.0, '#8f7440');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    const key = ctx.createRadialGradient(w * 0.72, h * 0.26, 2, w * 0.72, h * 0.26, 44);
    key.addColorStop(0, 'rgba(255,252,240,1)');
    key.addColorStop(1, 'rgba(255,250,235,0)');
    ctx.fillStyle = key;
    ctx.fillRect(0, 0, w, h);
  });
  envTex.mapping = THREE.EquirectangularReflectionMapping;
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromEquirectangular(envTex).texture;
  scene.environmentIntensity = 0.5;
  pmrem.dispose();
}

/* --------------------------------------------------------------- backdrop -- */
let backdropMat = null;
{
  const tex = canvasTexture(64, 1024, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0.00, '#fdf4e2');   // warm cream sky
    g.addColorStop(0.34, '#efe0c2');
    g.addColorStop(0.52, '#17654f');   // emerald band
    g.addColorStop(0.66, '#1f7a5e');
    g.addColorStop(0.82, '#b98f45');   // golden horizon
    g.addColorStop(1.00, '#8a6a33');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    // soft warm bloom behind the host
    const bloom = ctx.createRadialGradient(w / 2, h * 0.44, 4, w / 2, h * 0.44, w * 0.95);
    bloom.addColorStop(0, 'rgba(255,240,205,0.55)');
    bloom.addColorStop(1, 'rgba(255,240,205,0)');
    ctx.fillStyle = bloom;
    ctx.fillRect(0, 0, w, h);
  });
  backdropMat = new THREE.MeshBasicMaterial({ map: tex, side: THREE.BackSide, toneMapped: true, fog: false });
  const backdrop = new THREE.Mesh(new THREE.SphereGeometry(26, 48, 32), backdropMat);
  backdrop.position.y = 6;
  scene.add(backdrop);
}

/* soft warm glow disc behind the host */
const backGlow = new THREE.Sprite(new THREE.SpriteMaterial({
  map: radialGlowTexture('rgba(255,246,224,0.95)', 'rgba(255,226,170,0)'),
  color: 0xfff2d8, transparent: true, opacity: 0.5,
  depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
}));
backGlow.position.set(0, 1.5, -1.6);
backGlow.scale.set(5.2, 5.2, 1);
scene.add(backGlow);

/* ------------------------------------------------------------------ floor -- */
{
  const floorTex = canvasTexture(512, 512, (ctx, w, h) => {
    const g = ctx.createRadialGradient(w / 2, h / 2, 10, w / 2, h / 2, w / 2);
    g.addColorStop(0, '#efe4c9');
    g.addColorStop(0.45, '#ddcda9');
    g.addColorStop(1, '#c3b086');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  });
  const floor = new THREE.Mesh(
    new THREE.CircleGeometry(20, 72),
    new THREE.MeshStandardMaterial({
      map: floorTex, color: 0xffffff, roughness: 0.3, metalness: 0.12, envMapIntensity: 0.9,
    })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = 0;
  floor.receiveShadow = true;
  scene.add(floor);

  /* fake soft reflection / contact shadow under the host */
  const contact = new THREE.Sprite(new THREE.SpriteMaterial({
    map: radialGlowTexture('rgba(30,24,14,0.55)', 'rgba(30,24,14,0)'),
    color: 0x241c10, transparent: true, opacity: 0.5,
    depthWrite: false, toneMapped: false,
  }));
  contact.position.set(0, 0.02, 0.05);
  contact.scale.set(1.7, 0.9, 1);
  contact.material.rotation = 0;
  scene.add(contact);

  /* warm floor sheen (soft reflective highlight) */
  const sheen = new THREE.Sprite(new THREE.SpriteMaterial({
    map: radialGlowTexture('rgba(255,236,200,0.5)', 'rgba(255,236,200,0)'),
    color: 0xfff0d4, transparent: true, opacity: 0.42,
    depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
  }));
  sheen.position.set(0, 0.03, 0.9);
  sheen.scale.set(4.5, 2.2, 1);
  scene.add(sheen);
}

/* ----------------------------------------------------------------- lights -- */
const keyLight = new THREE.DirectionalLight(0xffe3bd, 2.2);      // warm key
keyLight.position.set(2.4, 3.2, 2.6);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(1024, 1024);
keyLight.shadow.camera.left = -1.6;
keyLight.shadow.camera.right = 1.6;
keyLight.shadow.camera.top = 2.4;
keyLight.shadow.camera.bottom = -0.4;
keyLight.shadow.camera.near = 0.5;
keyLight.shadow.camera.far = 9;
keyLight.shadow.bias = -0.0004;
keyLight.shadow.normalBias = 0.025;
scene.add(keyLight);

const rimLight = new THREE.DirectionalLight(0xdcebff, 1.4);      // cool rim
rimLight.position.set(-2.6, 2.9, -2.2);
scene.add(rimLight);

const hemiLight = new THREE.HemisphereLight(0xfff3e0, 0xd8c6a2, 1.1); // warm fill
scene.add(hemiLight);

const fillLight = new THREE.DirectionalLight(0xfff0dd, 0.45);    // gentle front fill
fillLight.position.set(-0.6, 1.4, 3.2);
scene.add(fillLight);

/* ----------------------------------------------------- golden particles --- */
const PARTICLE_COUNT = 240;
let particles, particleBase;
{
  const rng = makeRng(1337);
  const pos = new Float32Array(PARTICLE_COUNT * 3);
  particleBase = [];
  for (let i = 0; i < PARTICLE_COUNT; i++) {
    const b = {
      x: (rng() - 0.5) * 4.6,
      y: 0.15 + rng() * 2.3,
      z: -1.4 + rng() * 2.6,
      speed: 0.028 + rng() * 0.05,
      sway: 0.03 + rng() * 0.07,
      phase: rng() * TAU,
      span: 2.4,
    };
    particleBase.push(b);
    pos[i * 3] = b.x; pos[i * 3 + 1] = b.y; pos[i * 3 + 2] = b.z;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  particles = new THREE.Points(geo, new THREE.PointsMaterial({
    map: softDotTexture(), color: 0xffd98a, size: 0.035, sizeAttenuation: true,
    transparent: true, opacity: 0.7, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  scene.add(particles);
}

/* =========================================================== the character = */
const SKIN = new THREE.MeshStandardMaterial({ color: 0xe3a878, roughness: 0.42, metalness: 0.0 });
const SHIRT = new THREE.MeshStandardMaterial({ color: 0xf2e7d3, roughness: 0.62, metalness: 0.0 });
const SHIRT_TRIM = new THREE.MeshStandardMaterial({ color: 0xfaf3e3, roughness: 0.55, metalness: 0.0 });
const HAIR = new THREE.MeshStandardMaterial({ color: 0x1a181c, roughness: 0.5, metalness: 0.05 });
const LIP = new THREE.MeshStandardMaterial({ color: 0xb97066, roughness: 0.5, metalness: 0.0 });
const MOUTH = new THREE.MeshStandardMaterial({ color: 0x57141f, roughness: 1.0, metalness: 0.0 });
const TEETH = new THREE.MeshStandardMaterial({ color: 0xf4efe6, roughness: 0.35, metalness: 0.0 });
const TONGUE = new THREE.MeshStandardMaterial({ color: 0xa8485c, roughness: 0.6, metalness: 0.0 });
const EYE_WHITE = new THREE.MeshStandardMaterial({ color: 0xf7f4ef, roughness: 0.28, metalness: 0.0 });
const IRIS = new THREE.MeshStandardMaterial({ color: 0x4b2f1a, roughness: 0.3, metalness: 0.05 });
const PUPIL = new THREE.MeshStandardMaterial({ color: 0x0c0a09, roughness: 0.35, metalness: 0.0 });
const CATCH = new THREE.MeshStandardMaterial({
  color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 2.2, roughness: 0.2, metalness: 0,
});
const BROW = new THREE.MeshStandardMaterial({ color: 0x201d1a, roughness: 0.6, metalness: 0 });
const GOLD = new THREE.MeshStandardMaterial({
  color: 0xe8c56a, roughness: 0.28, metalness: 0.85, envMapIntensity: 1.2,
});

const host = new THREE.Group();
scene.add(host);

/* ---- torso group (origin at chest centre, world y = 1.10) ---- */
const torso = new THREE.Group();
torso.position.set(0, 1.1, 0);
host.add(torso);

{
  const shirt = new THREE.Mesh(new THREE.CapsuleGeometry(0.155, 0.22, 20, 40), SHIRT);
  shirt.scale.set(1.12, 1, 0.74);
  shirt.position.set(0, -0.05, 0);
  shirt.castShadow = true;
  shirt.receiveShadow = true;
  torso.add(shirt);

  /* panjabi placket + gold buttons */
  const placket = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.34, 0.012), SHIRT_TRIM);
  placket.position.set(0, 0.03, 0.112);
  torso.add(placket);
  for (const by of [0.14, 0.06, -0.02]) {
    const btn = new THREE.Mesh(new THREE.SphereGeometry(0.009, 20, 14), GOLD);
    btn.position.set(0, by, 0.119);
    btn.scale.z = 0.55;
    torso.add(btn);
  }

  /* collar */
  const collarBand = new THREE.Mesh(new THREE.TorusGeometry(0.063, 0.015, 14, 40), SHIRT_TRIM);
  collarBand.rotation.x = Math.PI / 2;
  collarBand.position.set(0, 0.205, 0.004);
  torso.add(collarBand);
  for (const side of [-1, 1]) {
    const flap = new THREE.Mesh(new THREE.BoxGeometry(0.044, 0.05, 0.011), SHIRT_TRIM);
    flap.position.set(side * 0.032, 0.18, 0.092);
    flap.rotation.set(-0.5, side * -0.3, side * 0.7);
    torso.add(flap);
  }

  /* neck */
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.047, 0.053, 0.11, 28), SKIN);
  neck.position.set(0, 0.215, 0);
  neck.castShadow = true;
  torso.add(neck);

  /* shoulder caps (static) */
  for (const side of [-1, 1]) {
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.068, 28, 20), SHIRT);
    cap.position.set(side * 0.176, 0.15, 0);
    cap.scale.set(1.0, 0.86, 0.94);
    cap.castShadow = true;
    torso.add(cap);
  }
}

/* ---- neck pivot + head ---- */
const neckPivot = new THREE.Group();
neckPivot.position.set(0, 0.235, 0); // world 1.335
torso.add(neckPivot);

const head = new THREE.Group();
head.position.set(0, 0.105, 0);      // head centre ≈ world 1.44
neckPivot.add(head);

const jaw = new THREE.Group();
jaw.position.set(0, -0.005, 0.01);

const eyeLids = [];
const eyeAims = [];
const browL = { mesh: null, baseY: 0 };
const browR = { mesh: null, baseY: 0 };
let upperLip, lowerLip, mouthDark, upperTeeth, tongueMesh;
let cheekL, cheekR;

{
  /* skull */
  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.115, 64, 64), SKIN);
  skull.scale.set(1, 1.06, 0.96);
  skull.castShadow = true;
  head.add(skull);

  /* jaw (drops when talking) */
  const jawSkin = new THREE.Mesh(new THREE.SphereGeometry(0.083, 48, 40), SKIN);
  jawSkin.position.set(0, -0.058, 0.014);
  jawSkin.scale.set(1.04, 0.8, 0.94);
  jawSkin.castShadow = true;
  jaw.add(jawSkin);

  /* lower lip rides with the jaw */
  const lowerCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.033, 0.0045, 0),
    new THREE.Vector3(-0.016, -0.0035, 0.003),
    new THREE.Vector3(0, -0.0058, 0.0045),
    new THREE.Vector3(0.016, -0.0035, 0.003),
    new THREE.Vector3(0.033, 0.0045, 0),
  ]);
  lowerLip = new THREE.Mesh(new THREE.TubeGeometry(lowerCurve, 48, 0.0098, 12, false), LIP);
  lowerLip.position.set(0, -0.057, 0.0895);
  jaw.add(lowerLip);
  head.add(jaw);

  /* upper lip (fixed) */
  const upperCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.034, 0.0035, 0),
    new THREE.Vector3(-0.017, -0.0028, 0.003),
    new THREE.Vector3(0, -0.0048, 0.0045),
    new THREE.Vector3(0.017, -0.0028, 0.003),
    new THREE.Vector3(0.034, 0.0035, 0),
  ]);
  upperLip = new THREE.Mesh(new THREE.TubeGeometry(upperCurve, 48, 0.0088, 12, false), LIP);
  upperLip.position.set(0, -0.0405, 0.1015);
  head.add(upperLip);

  /* inner mouth: dark cavity + teeth + tongue (sticker-style, robust) */
  mouthDark = new THREE.Mesh(new THREE.SphereGeometry(0.048, 32, 24), MOUTH);
  mouthDark.position.set(0, -0.05, 0.1);
  mouthDark.scale.set(1, 0.08, 0.16);
  head.add(mouthDark);

  upperTeeth = new THREE.Mesh(new THREE.CapsuleGeometry(0.0068, 0.052, 8, 20), TEETH);
  upperTeeth.rotation.z = Math.PI / 2;
  upperTeeth.scale.set(1, 1, 0.62);
  upperTeeth.position.set(0, -0.0545, 0.106);
  head.add(upperTeeth);

  tongueMesh = new THREE.Mesh(new THREE.SphereGeometry(0.027, 28, 20), TONGUE);
  tongueMesh.position.set(0, -0.066, 0.0995);
  tongueMesh.scale.set(0.95, 0.3, 0.3);
  head.add(tongueMesh);

  /* cheeks (lift on smile) */
  cheekL = new THREE.Mesh(new THREE.SphereGeometry(0.026, 28, 20), SKIN);
  cheekL.position.set(0.056, -0.036, 0.064);
  cheekL.scale.set(1, 0.72, 0.5);
  head.add(cheekL);
  cheekR = cheekL.clone();
  cheekR.position.x = -0.056;
  head.add(cheekR);

  /* nose */
  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.019, 28, 20), SKIN);
  nose.position.set(0, -0.017, 0.106);
  nose.scale.set(0.75, 1.0, 0.92);
  nose.castShadow = true;
  head.add(nose);

  /* eyes */
  for (const side of [-1, 1]) {
    const eye = new THREE.Group();
    eye.position.set(side * 0.047, 0.02, 0.088);
    head.add(eye);

    const white = new THREE.Mesh(new THREE.SphereGeometry(0.028, 40, 28), EYE_WHITE);
    white.scale.set(1, 0.95, 0.62);
    eye.add(white);

    const aim = new THREE.Group();
    eye.add(aim);
    const iris = new THREE.Mesh(new THREE.SphereGeometry(0.0135, 32, 22), IRIS);
    iris.scale.z = 0.5;
    iris.position.z = 0.0135;
    aim.add(iris);
    const pupil = new THREE.Mesh(new THREE.SphereGeometry(0.0062, 24, 16), PUPIL);
    pupil.scale.z = 0.5;
    pupil.position.z = 0.0185;
    aim.add(pupil);
    const glint = new THREE.Mesh(new THREE.SphereGeometry(0.0035, 16, 12), CATCH);
    glint.position.set(-0.0048, 0.0055, 0.0205);
    aim.add(glint);
    eyeAims.push(aim);

    /* lids */
    const lid = new THREE.Mesh(
      new THREE.SphereGeometry(0.031, 36, 20, 0, TAU, 0, Math.PI * 0.5), SKIN);
    lid.rotation.x = -0.3;
    eye.add(lid);
    eyeLids.push(lid);

    const lowerLid = new THREE.Mesh(
      new THREE.SphereGeometry(0.031, 36, 14, 0, TAU, Math.PI * 0.74, Math.PI * 0.18), SKIN);
    eye.add(lowerLid);
  }

  /* brows */
  const browCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.03, 0, 0),
    new THREE.Vector3(-0.012, 0.006, 0.003),
    new THREE.Vector3(0.01, 0.005, 0.003),
    new THREE.Vector3(0.028, -0.001, 0),
  ]);
  const browGeo = new THREE.TubeGeometry(browCurve, 40, 0.0055, 10, false);
  for (const side of [-1, 1]) {
    const brow = new THREE.Mesh(browGeo, BROW);
    brow.position.set(side * 0.048, 0.058, 0.092);
    brow.scale.x = side;
    head.add(brow);
    if (side === -1) { browR.mesh = brow; browR.baseY = 0.058; }
    else { browL.mesh = brow; browL.baseY = 0.058; }
  }

  /* ears */
  for (const side of [-1, 1]) {
    const ear = new THREE.Mesh(new THREE.SphereGeometry(0.024, 24, 18), SKIN);
    ear.position.set(side * 0.111, 0.0, 0.004);
    ear.scale.set(0.45, 1, 0.75);
    head.add(ear);
  }

  /* hair: sphere shell with per-azimuth hairline (short, neat) */
  const hairGeo = new THREE.SphereGeometry(0.1235, 56, 40, 0, TAU, 0, Math.PI * 0.66);
  {
    const p = hairGeo.attributes.position;
    const v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      const azim = Math.atan2(v.x, v.z);              // 0 = front (+Z)
      const front = (Math.cos(azim) + 1) / 2;         // 1 front, 0 back
      const peak = 0.006 * Math.cos(azim * 2) * front; // subtle widow's peak
      const edge = -0.032 + front * 0.108 + peak;
      if (v.y < edge) v.y = edge;
      p.setXYZ(i, v.x, v.y, v.z);
    }
    hairGeo.computeVertexNormals();
  }
  const hair = new THREE.Mesh(hairGeo, HAIR);
  hair.position.set(0, 0.004, -0.008);
  hair.scale.set(1.0, 1.04, 1.0);
  hair.castShadow = true;
  head.add(hair);

  /* neat fringe / quiff */
  const quiff = new THREE.Mesh(new THREE.SphereGeometry(0.05, 32, 22), HAIR);
  quiff.position.set(0.005, 0.105, 0.062);
  quiff.scale.set(1.55, 0.5, 0.8);
  quiff.rotation.x = -0.5;
  head.add(quiff);
}

/* ---- arms with 2-bone IK ---- */
const ARM_L1 = 0.245;  // shoulder -> elbow
const ARM_L2 = 0.23;   // elbow -> wrist

function makeArm(side) {
  const shoulder = new THREE.Group();              // side: -1 = character's right
  shoulder.position.set(side * 0.185, 0.15, 0);
  torso.add(shoulder);

  const shoulderBall = new THREE.Mesh(new THREE.SphereGeometry(0.058, 26, 18), SHIRT);
  shoulderBall.scale.set(1, 0.98, 0.98);
  shoulderBall.castShadow = true;
  shoulder.add(shoulderBall);

  const upper = new THREE.Mesh(new THREE.CapsuleGeometry(0.043, 0.14, 12, 24), SKIN);
  upper.position.set(0, -0.1, 0);
  upper.castShadow = true;
  shoulder.add(upper);

  const sleeve = new THREE.Mesh(new THREE.CapsuleGeometry(0.052, 0.085, 12, 24), SHIRT);
  sleeve.position.set(0, -0.058, 0);
  sleeve.castShadow = true;
  shoulder.add(sleeve);

  const elbow = new THREE.Group();
  elbow.position.set(0, -ARM_L1, 0);
  shoulder.add(elbow);

  const fore = new THREE.Mesh(new THREE.CapsuleGeometry(0.038, 0.13, 12, 24), SKIN);
  fore.position.set(0, -0.09, 0);
  fore.castShadow = true;
  elbow.add(fore);

  const wrist = new THREE.Group();
  wrist.position.set(0, -ARM_L2, 0);
  elbow.add(wrist);

  /* hand: palm + fingers + thumb */
  const palm = new THREE.Mesh(new THREE.SphereGeometry(0.042, 28, 20), SKIN);
  palm.position.set(0, -0.038, 0);
  palm.scale.set(0.8, 1.1, 0.5);
  palm.castShadow = true;
  wrist.add(palm);

  for (let i = 0; i < 4; i++) {
    const finger = new THREE.Mesh(new THREE.CapsuleGeometry(0.0102, 0.036, 8, 14), SKIN);
    finger.position.set((i - 1.5) * 0.0158, -0.086, 0.005);
    finger.rotation.x = 0.72;
    finger.castShadow = true;
    wrist.add(finger);
  }
  const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.0118, 0.03, 8, 14), SKIN);
  thumb.position.set(side * -0.033, -0.046, 0.014);
  thumb.rotation.set(0.55, 0, side * -1.0);
  wrist.add(thumb);

  return { shoulder, elbow, wrist };
}
const armR = makeArm(-1);   // character's right arm (viewer left)
const armL = makeArm(1);

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();
const _v5 = new THREE.Vector3();
const _q1 = new THREE.Quaternion();
const DOWN = new THREE.Vector3(0, -1, 0);

/* solve 2-bone IK: place wrist at target T (torso-local), elbow toward bendDir */
function solveArmIK(arm, target, bendDir) {
  const S = arm.shoulder.position;
  const dir = _v1.copy(target).sub(S);
  const actual = dir.length();
  if (actual < 1e-6) return;
  dir.normalize();
  const d = clamp(actual, Math.abs(ARM_L1 - ARM_L2) + 0.01, ARM_L1 + ARM_L2 - 0.006);
  const a = (ARM_L1 * ARM_L1 - ARM_L2 * ARM_L2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, ARM_L1 * ARM_L1 - a * a));
  const b = _v2.copy(bendDir).addScaledVector(dir, -bendDir.dot(dir));
  if (b.lengthSq() < 1e-8) b.set(0, 0, -1);
  b.normalize();
  const E = _v3.copy(S).addScaledVector(dir, a).addScaledVector(b, h); // elbow pos

  const upperDir = _v4.copy(E).sub(S).normalize();
  arm.shoulder.quaternion.setFromUnitVectors(DOWN, upperDir);
  const foreDir = _v5.copy(target).sub(E).normalize();
  const inv = _q1.copy(arm.shoulder.quaternion).invert();
  foreDir.applyQuaternion(inv);
  arm.elbow.quaternion.setFromUnitVectors(DOWN, foreDir);
}

/* ================================================================ props ==== */
function registerProp(group, baseScale = 1) {
  group.userData.baseScale = baseScale;
  group.traverse((o) => {
    if (o.material) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        m.userData.baseOpacity = m.opacity !== undefined ? m.opacity : 1;
        if (m.emissiveIntensity !== undefined) m.userData.baseEmissive = m.emissiveIntensity;
        m.transparent = true;
      }
    }
  });
  scene.add(group);
  return group;
}
function setPropFade(group, alpha, scaleMul = 1) {
  const a = clamp(alpha, 0, 1);
  group.visible = a > 0.004;
  if (!group.visible) return;
  const base = group.userData.baseScale || 1;
  group.scale.setScalar(base * scaleMul * (a < 1 ? 0.3 + 0.7 * easeInOut(a) : 1));
  group.traverse((o) => {
    if (o.material) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        m.opacity = (m.userData.baseOpacity ?? 1) * a;
        if (m.emissiveIntensity !== undefined && m.userData.baseEmissive !== undefined) {
          m.emissiveIntensity = m.userData.baseEmissive * a;
        }
      }
    }
  });
}
function windowAlpha(t, inStart, inEnd, outStart, outEnd) {
  return smoothstep(inStart, inEnd, t) * (1 - smoothstep(outStart, outEnd, t));
}

/* --- heart + crescent/star (0 – 11s) --- */
const heartGroup = new THREE.Group();
{
  const shape = new THREE.Shape();
  shape.moveTo(0, 0.5);
  shape.bezierCurveTo(0, 0.5, -0.5, 1.0, -1.0, 0.5);
  shape.bezierCurveTo(-1.5, 0.0, -1.0, -1.0, 0, -1.5);
  shape.bezierCurveTo(1.0, -1.0, 1.5, 0.0, 1.0, 0.5);
  shape.bezierCurveTo(0.5, 1.0, 0, 0.5, 0, 0.5);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.34, bevelEnabled: true, bevelThickness: 0.08, bevelSize: 0.08, bevelSegments: 4, curveSegments: 28,
  });
  geo.center();
  geo.scale(0.052, 0.052, 0.052);
  const heart = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
    color: 0xe8556d, roughness: 0.32, metalness: 0.15,
    emissive: 0xb0263f, emissiveIntensity: 0.55,
  }));
  heart.castShadow = true;
  heartGroup.add(heart);

  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: radialGlowTexture('rgba(255,190,200,0.9)', 'rgba(255,120,150,0)'),
    color: 0xff8fa5, transparent: true, opacity: 0.65,
    depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
  }));
  glow.scale.set(0.44, 0.44, 1);
  glow.position.z = -0.02;
  heartGroup.add(glow);
  heartGroup.position.set(-0.25, 1.66, -0.05);
  heartGroup.rotation.z = 0.18;
}
const crescentGroup = new THREE.Group();
{
  /* proper crescent: outer arc + offset inner arc (no ring) */
  const moonShape = new THREE.Shape();
  const aOut = 1.149;              // outer circle intersection angle
  const aIn = 1.424;               // inner circle intersection angle
  moonShape.absarc(0, 0, 0.5, aOut, TAU - aOut, false);
  moonShape.absarc(0.14, 0, 0.46, -aIn, aIn, true);
  const moonGeo = new THREE.ExtrudeGeometry(moonShape, {
    depth: 0.14, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.03, bevelSegments: 3, curveSegments: 40,
  });
  moonGeo.center();
  moonGeo.scale(0.155, 0.155, 0.155);

  const starShape = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? 0.5 : 0.21;
    const a = (i / 10) * TAU - Math.PI / 2;
    const x = Math.cos(a) * r, y = Math.sin(a) * r;
    i === 0 ? starShape.moveTo(x, y) : starShape.lineTo(x, y);
  }
  starShape.closePath();
  const starGeo = new THREE.ExtrudeGeometry(starShape, {
    depth: 0.16, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.03, bevelSegments: 3,
  });
  starGeo.center();
  starGeo.scale(0.075, 0.075, 0.075);

  const mat = new THREE.MeshStandardMaterial({
    color: 0xf0c765, roughness: 0.25, metalness: 0.85,
    emissive: 0xb98a24, emissiveIntensity: 0.5, envMapIntensity: 1.3,
  });
  const moon = new THREE.Mesh(moonGeo, mat);
  moon.castShadow = true;
  crescentGroup.add(moon);
  const star = new THREE.Mesh(starGeo, mat);
  star.position.set(0.085, 0.045, 0.01);
  crescentGroup.add(star);

  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: radialGlowTexture('rgba(255,236,190,0.95)', 'rgba(255,205,120,0)'),
    color: 0xffdf9e, transparent: true, opacity: 0.6,
    depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
  }));
  glow.scale.set(0.5, 0.5, 1);
  glow.position.z = -0.03;
  crescentGroup.add(glow);
  crescentGroup.position.set(0.2, 1.63, -0.08);
}
registerProp(heartGroup);
registerProp(crescentGroup);

/* --- lantern / fanoos (11 – 15.6s) --- */
const lanternGroup = new THREE.Group();
let lanternLight;
{
  const goldMat = new THREE.MeshStandardMaterial({
    color: 0xdca84e, roughness: 0.3, metalness: 0.85, envMapIntensity: 1.2,
  });
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.078, 0.088, 0.03, 32), goldMat);
  base.position.y = -0.115;
  lanternGroup.add(base);

  const glass = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.072, 0.17, 32, 1, true), new THREE.MeshStandardMaterial({
    color: 0xffe6b0, roughness: 0.12, metalness: 0.05, transparent: true, opacity: 0.34,
    emissive: 0xffb84d, emissiveIntensity: 0.55, side: THREE.DoubleSide,
  }));
  glass.position.y = -0.015;
  lanternGroup.add(glass);

  const core = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.03, 0.12, 20), new THREE.MeshStandardMaterial({
    color: 0xffe9b8, emissive: 0xffcf70, emissiveIntensity: 2.4, roughness: 0.6,
  }));
  core.position.y = -0.02;
  lanternGroup.add(core);

  for (let i = 0; i < 4; i++) {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.185, 0.008), goldMat);
    const a = (i / 4) * TAU + Math.PI / 4;
    bar.position.set(Math.cos(a) * 0.07, -0.015, Math.sin(a) * 0.07);
    lanternGroup.add(bar);
  }

  const cap = new THREE.Mesh(new THREE.ConeGeometry(0.085, 0.055, 32), goldMat);
  cap.position.y = 0.095;
  lanternGroup.add(cap);

  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.03, 0.007, 12, 32), goldMat);
  ring.position.y = 0.145;
  lanternGroup.add(ring);

  lanternLight = new THREE.PointLight(0xffb570, 5.5, 2.6, 2);
  lanternLight.position.set(0, -0.01, 0.05);
  lanternGroup.add(lanternLight);

  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: radialGlowTexture('rgba(255,230,180,0.95)', 'rgba(255,190,110,0)'),
    color: 0xffd9a0, transparent: true, opacity: 0.75,
    depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
  }));
  glow.scale.set(0.62, 0.62, 1);
  lanternGroup.add(glow);

  lanternGroup.position.set(0.165, 1.32, 0.02);
}
registerProp(lanternGroup);

/* --- golden calligraphy card (15 – 21.6s) --- */
const cardGroup = new THREE.Group();
let cardFrontMat;
let cardTex = null, plateTex = null, pillTex = null;
{
  const tex = canvasTexture(1024, 640, (ctx, w, h) => {
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#0e5443');
    bg.addColorStop(1, '#0a352c');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    /* subtle diagonal pattern */
    ctx.strokeStyle = 'rgba(240,215,140,0.06)';
    ctx.lineWidth = 6;
    for (let x = -h; x < w; x += 46) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x + h, h); ctx.stroke();
    }
    /* double gold border */
    ctx.strokeStyle = '#e8c56a';
    ctx.lineWidth = 12;
    ctx.strokeRect(26, 26, w - 52, h - 52);
    ctx.lineWidth = 3;
    ctx.strokeRect(56, 56, w - 112, h - 112);
    /* corner ornaments */
    ctx.fillStyle = '#e8c56a';
    for (const [cx, cy] of [[26, 26], [w - 26, 26], [26, h - 26], [w - 26, h - 26]]) {
      ctx.beginPath(); ctx.arc(cx, cy, 14, 0, TAU); ctx.fill();
    }
    /* Arabic dua (auto-fit width) */
    ctx.direction = 'rtl';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    let fs2 = 148;
    ctx.font = `700 ${fs2}px Amiri, serif`;
    while (ctx.measureText(ARABIC_DUA).width > w - 240 && fs2 > 70) {
      fs2 -= 4;
      ctx.font = `700 ${fs2}px Amiri, serif`;
    }
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 5;
    ctx.fillStyle = '#f6de9b';
    ctx.fillText(ARABIC_DUA, w / 2, h / 2 - 6);
    ctx.shadowColor = 'transparent';
    /* small divider */
    ctx.strokeStyle = 'rgba(240,215,140,0.8)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(w / 2 - 170, h - 128);
    ctx.lineTo(w / 2 + 170, h - 128);
    ctx.stroke();
    ctx.fillStyle = '#e8c56a';
    ctx.font = '700 44px "Noto Sans Bengali", sans-serif';
    ctx.direction = 'ltr';
    ctx.fillText('• দোয়া •', w / 2, h - 84);
  });

  const front = new THREE.MeshStandardMaterial({
    map: tex, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.42,
    roughness: 0.42, metalness: 0.15,
  });
  cardFrontMat = front;
  const side = new THREE.MeshStandardMaterial({
    color: 0xd9a93f, roughness: 0.3, metalness: 0.85, envMapIntensity: 1.2,
  });
  const card = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.2, 0.018),
    [side, side, side, side, front, side]);
  card.castShadow = true;
  cardGroup.add(card);

  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: radialGlowTexture('rgba(255,235,180,0.9)', 'rgba(255,205,120,0)'),
    color: 0xffe0a0, transparent: true, opacity: 0.6,
    depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
  }));
  glow.scale.set(0.66, 0.5, 1);
  glow.position.z = -0.05;
  cardGroup.add(glow);

  cardTex = tex;
  cardGroup.position.set(0.05, 1.72, 0.1);
  cardGroup.rotation.set(0.16, -0.08, 0.02);
}
registerProp(cardGroup);

/* --- golden "angels saying ameen" light rays (27 – 39.6s) --- */
const raysGroup = new THREE.Group();
let raysTextures = [];
{
  const rayTex = canvasTexture(128, 512, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, 'rgba(255,230,165,0.95)');
    g.addColorStop(0.45, 'rgba(255,212,128,0.55)');
    g.addColorStop(1, 'rgba(255,190,95,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    const side = ctx.createLinearGradient(0, 0, w, 0);
    side.addColorStop(0, 'rgba(0,0,0,0)');
    side.addColorStop(0.5, 'rgba(255,255,255,1)');
    side.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.globalCompositeOperation = 'destination-in';
    ctx.fillStyle = side;
    ctx.fillRect(0, 0, w, h);
  });
  raysTextures.push(rayTex);
  for (let i = 0; i < 6; i++) {
    const mat = new THREE.MeshBasicMaterial({
      map: rayTex, transparent: true, opacity: 0.3, depthWrite: false,
      blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false,
    });
    const ray = new THREE.Mesh(new THREE.PlaneGeometry(0.14, 2.8), mat);
    ray.position.set((i - 2.5) * 0.14, -1.35, (i % 2) * 0.05);
    ray.rotation.z = (i - 2.5) * 0.16;
    ray.userData.phase = i * 0.9;
    raysGroup.add(ray);
  }
  /* angel motes */
  const dotTex = softDotTexture();
  for (let i = 0; i < 14; i++) {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({
      map: dotTex, color: 0xffe6b0, transparent: true, opacity: 0.75,
      depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    }));
    const s = 0.035 + (i % 4) * 0.014;
    sp.scale.set(s, s, 1);
    sp.position.set(((i * 37) % 100) / 100 * 0.7 - 0.35, -((i * 53) % 100) / 100 * 2.4, ((i * 29) % 100) / 100 * 0.3);
    sp.userData.phase = i * 1.7;
    raysGroup.add(sp);
  }
  raysGroup.position.set(0.5, 2.0, -0.35);
  raysGroup.rotation.set(-0.1, 0, -0.6);
}
registerProp(raysGroup);

/* --- charity box + coin + tasbih (39 – 45.6s) --- */
const charityGroup = new THREE.Group();
let coinMesh;
{
  const wood = new THREE.MeshStandardMaterial({ color: 0x8a5a33, roughness: 0.68, metalness: 0.05 });
  const box = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.12, 0.12), wood);
  box.castShadow = true;
  charityGroup.add(box);

  const slot = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.014, 0.024),
    new THREE.MeshStandardMaterial({ color: 0x241a10, roughness: 0.9 }));
  slot.position.y = 0.061;
  charityGroup.add(slot);

  plateTex = canvasTexture(512, 220, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#f3d78a');
    g.addColorStop(1, '#d9a93f');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#7a5a1c';
    ctx.lineWidth = 10;
    ctx.strokeRect(8, 8, w - 16, h - 16);
    ctx.fillStyle = '#4a2f14';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 110px "Noto Sans Bengali", sans-serif';
    ctx.fillText('সদকা', w / 2, h / 2 + 6);
  });
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(0.12, 0.052),
    new THREE.MeshStandardMaterial({ map: plateTex, roughness: 0.4, metalness: 0.3 }));
  plate.position.set(0, 0.005, 0.0611);
  charityGroup.add(plate);

  coinMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.007, 36), new THREE.MeshStandardMaterial({
    color: 0xf0c765, roughness: 0.22, metalness: 0.9,
    emissive: 0xaa7d22, emissiveIntensity: 0.3, envMapIntensity: 1.4,
  }));
  coinMesh.position.set(0, 0.15, 0);
  coinMesh.castShadow = true;
  charityGroup.add(coinMesh);

  /* tasbih beads hanging in an arc */
  const tasbih = new THREE.Group();
  const beadMat = new THREE.MeshStandardMaterial({
    color: 0x2f6f4f, roughness: 0.35, metalness: 0.15,
    emissive: 0x123524, emissiveIntensity: 0.25,
  });
  const arcPts = [];
  for (let i = 0; i <= 30; i++) {
    const u = i / 30;
    arcPts.push(new THREE.Vector3(
      (u - 0.5) * 0.14,
      -Math.sin(u * Math.PI) * 0.1,
      Math.sin(u * Math.PI) * 0.03
    ));
  }
  const string = new THREE.Mesh(
    new THREE.TubeGeometry(new THREE.CatmullRomCurve3(arcPts), 40, 0.0035, 8, false),
    new THREE.MeshStandardMaterial({ color: 0x6b4a2a, roughness: 0.8 })
  );
  tasbih.add(string);
  for (let i = 0; i <= 10; i++) {
    const u = i / 10;
    const bead = new THREE.Mesh(new THREE.SphereGeometry(0.0115, 20, 14), beadMat);
    bead.position.set((u - 0.5) * 0.14, -Math.sin(u * Math.PI) * 0.1, Math.sin(u * Math.PI) * 0.03);
    tasbih.add(bead);
  }
  const imam = new THREE.Mesh(new THREE.SphereGeometry(0.016, 22, 16), GOLD.clone());
  imam.position.set(0, -0.115, 0.033);
  tasbih.add(imam);
  tasbih.position.set(0.15, -0.05, 0.1);
  tasbih.scale.setScalar(0.92);
  charityGroup.add(tasbih);

  charityGroup.position.set(-0.15, 1.22, 0.3);
  charityGroup.rotation.y = 0.22;
}
registerProp(charityGroup);

/* --- subscribe bell (54 – 58s) --- */
const bellGroup = new THREE.Group();
const bellBody = new THREE.Group();
const bellClapper = new THREE.Group();
let bellPill;
{
  const profile = [
    new THREE.Vector2(0.001, 0),
    new THREE.Vector2(0.056, 0.004),
    new THREE.Vector2(0.06, 0.018),
    new THREE.Vector2(0.052, 0.048),
    new THREE.Vector2(0.043, 0.078),
    new THREE.Vector2(0.03, 0.1),
    new THREE.Vector2(0.013, 0.112),
    new THREE.Vector2(0.008, 0.116),
  ];
  const bellMat = new THREE.MeshStandardMaterial({
    color: 0xf0c765, roughness: 0.24, metalness: 0.9,
    emissive: 0x8a6414, emissiveIntensity: 0.3, envMapIntensity: 1.4,
  });
  const bell = new THREE.Mesh(new THREE.LatheGeometry(profile, 48), bellMat);
  bell.castShadow = true;
  bellBody.add(bell);

  const handle = new THREE.Mesh(new THREE.TorusGeometry(0.015, 0.005, 12, 28), bellMat);
  handle.position.y = 0.126;
  handle.rotation.y = Math.PI / 2;
  bellBody.add(handle);

  const clap = new THREE.Mesh(new THREE.SphereGeometry(0.013, 20, 14), bellMat);
  clap.position.y = -0.008;
  bellClapper.add(clap);
  bellClapper.position.y = 0.02;
  bellBody.add(bellClapper);

  bellBody.position.y = -0.06;
  bellGroup.add(bellBody);

  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: radialGlowTexture('rgba(255,235,180,0.95)', 'rgba(255,205,120,0)'),
    color: 0xffe0a0, transparent: true, opacity: 0.7,
    depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
  }));
  glow.scale.set(0.4, 0.4, 1);
  glow.position.y = 0.01;
  bellGroup.add(glow);

  /* SUBSCRIBE pill */
  pillTex = canvasTexture(640, 176, (ctx, w, h) => {
    const r = 44;
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#e84335');
    g.addColorStop(1, '#c0261b');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(r, 0); ctx.lineTo(w - r, 0);
    ctx.quadraticCurveTo(w, 0, w, r); ctx.lineTo(w, h - r);
    ctx.quadraticCurveTo(w, h, w - r, h); ctx.lineTo(r, h);
    ctx.quadraticCurveTo(0, h, 0, h - r); ctx.lineTo(0, r);
    ctx.quadraticCurveTo(0, 0, r, 0);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 84px "Noto Sans Bengali", sans-serif';
    ctx.fillText('SUBSCRIBE', w / 2, h / 2 + 4);
  });
  bellPill = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.055),
    new THREE.MeshBasicMaterial({
      map: pillTex, transparent: true, opacity: 0, depthWrite: false, toneMapped: false,
    }));
  bellPill.position.set(0, -0.115, 0.01);
  bellGroup.add(bellPill);

  bellGroup.position.set(0.075, 1.72, 0.3);
}
registerProp(bellGroup);

/* ====================================================== timeline logic ===== */
let CUES = [];
let FLAG_WINDOWS = null;

function cueAt(t) {
  for (const c of CUES) if (t >= c.start && t < c.end) return c;
  return null;
}
function envAt(t) {
  const env = window.__AUDIO_ENV;
  if (env && env.length) {
    const i = clamp(Math.round(t * FPS), 0, env.length - 1);
    return env[i];
  }
  return 0.5;
}
/* precomputed syllable pulses per cue */
let SYLL = [];
function buildSyllables() {
  const rng = makeRng(9001);
  SYLL = CUES.map((c) => {
    const n = syllablesOf(c.text);
    const dur = Math.max(0.3, c.end - c.start);
    const arr = [];
    for (let i = 0; i < n; i++) {
      const u = (i + 0.5) / n;
      arr.push(c.start + u * dur + (rng() - 0.5) * 0.35 * (dur / n));
    }
    return arr;
  });
}
function syllablePulse(t) {
  for (let ci = 0; ci < CUES.length; ci++) {
    const c = CUES[ci];
    if (t < c.start || t >= c.end) continue;
    const arr = SYLL[ci];
    let pulse = 0;
    for (const center of arr) {
      const d = (t - center) / 0.072;
      if (Math.abs(d) < 3.2) pulse = Math.max(pulse, Math.exp(-d * d));
    }
    return pulse;
  }
  return 0;
}

/* mouth: jawOpen + smile, deterministic pure function of t */
function mouthAt(t) {
  const cue = cueAt(t);
  if (!cue) return { jawOpen: 0.02, smile: 1, cue: null };
  const dur = Math.max(0.2, cue.end - cue.start);
  const p = (t - cue.start) / dur;
  const edge = Math.min(smoothstep(0, 0.07, p), smoothstep(0, 0.07, 1 - p));
  const pulse = syllablePulse(t);
  const env = envAt(t);
  let jawOpen = pulse * (0.5 + 0.75 * env) * edge;
  jawOpen = clamp(jawOpen, 0, 0.85);
  const emotion = windowWeight(FLAG_WINDOWS.emotion, t, 0.4);
  let smile = 1 - 0.62 * jawOpen;
  smile *= 1 - 0.45 * emotion;             // warmer seriousness on emotional lines
  return { jawOpen, smile, cue, emotion };
}

/* --- gesture blending --- */
const G_REST_R = new THREE.Vector3(-0.21, -0.16, 0.13);
const G_REST_L = new THREE.Vector3(0.21, -0.16, 0.13);
const G_CHEST_R = new THREE.Vector3(-0.05, 0.075, 0.16);
const G_CHEST_L = new THREE.Vector3(0.22, -0.14, 0.14);
const G_EXP_R = new THREE.Vector3(-0.3, 0.03, 0.26);
const G_EXP_L = new THREE.Vector3(0.25, -0.05, 0.25);
const G_DUA_R = new THREE.Vector3(-0.13, 0.14, 0.3);
const G_DUA_L = new THREE.Vector3(0.13, 0.14, 0.3);
const G_SUB_L = new THREE.Vector3(0.195, 0.28, 0.3);

const WRIST = {
  rest: { r: [-0.18, 0.55, 0.12], l: [-0.18, -0.55, -0.12] },
  chest: { r: [-0.7, 2.3, 0.55], l: [-0.2, -0.5, -0.1] },
  explain: { r: [-1.15, 0.45, -0.35], l: [-1.15, -0.45, 0.35] },
  dua: { r: [-1.38, 0.18, -0.45], l: [-1.38, -0.18, 0.45] },
  sub: { r: [-0.18, 0.55, 0.12], l: [-1.05, -0.5, 0.4] },
};
const BEND = {
  rest: { r: new THREE.Vector3(-0.15, 0, -1), l: new THREE.Vector3(0.15, 0, -1) },
  chest: { r: new THREE.Vector3(-1, -0.25, -0.3), l: new THREE.Vector3(0.3, -0.4, -0.8) },
  explain: { r: new THREE.Vector3(-0.8, -0.55, -0.35), l: new THREE.Vector3(0.8, -0.55, -0.35) },
  dua: { r: new THREE.Vector3(-1, -0.4, -0.5), l: new THREE.Vector3(1, -0.4, -0.5) },
  sub: { r: new THREE.Vector3(-0.2, -0.3, -0.9), l: new THREE.Vector3(1, -0.7, -0.3) },
};

const _tr = new THREE.Vector3();
const _tl = new THREE.Vector3();
const _br = new THREE.Vector3();
const _bl = new THREE.Vector3();

function gestureState(t) {
  const w = {
    emotion: windowWeight(FLAG_WINDOWS.emotion, t, 0.4),
    explain: windowWeight(FLAG_WINDOWS.explain, t, 0.4),
    dua: windowWeight(FLAG_WINDOWS.dua, t, 0.4),
    subscribe: windowWeight(FLAG_WINDOWS.subscribe, t, 0.4),
  };
  const maxW = Math.max(w.emotion, w.explain, w.dua, w.subscribe);
  const idle = clamp(1 - maxW, 0, 1);
  const states = [
    ['rest', idle],
    ['chest', w.emotion],
    ['explain', w.explain],
    ['dua', w.dua],
    ['sub', w.subscribe],
  ];
  let sum = 0;
  for (const [, ww] of states) sum += ww;
  if (sum <= 1e-5) sum = 1;

  _tr.set(0, 0, 0); _tl.set(0, 0, 0);
  _br.set(0, 0, 0); _bl.set(0, 0, 0);
  const wr = [0, 0, 0], wl = [0, 0, 0];
  for (const [name, ww] of states) {
    if (ww <= 1e-5) continue;
    const k = ww / sum;
    _tr.addScaledVector(G_R(name), k);
    _tl.addScaledVector(G_L(name), k);
    _br.addScaledVector(BEND[name].r, k);
    _bl.addScaledVector(BEND[name].l, k);
    for (let i = 0; i < 3; i++) {
      wr[i] += WRIST[name].r[i] * k;
      wl[i] += WRIST[name].l[i] * k;
    }
  }
  /* subtle conversational beat on the right hand while speaking */
  const cue = cueAt(t);
  if (cue) {
    const beat = syllablePulse(t) * 0.02;
    _tr.z += beat;
    _tr.y += beat * 0.4;
  }
  /* gentle sway while explaining */
  if (w.explain > 0.01) {
    _tr.y += w.explain * 0.02 * Math.sin(t * TAU * 0.85);
    _tr.z += w.explain * 0.015 * Math.sin(t * TAU * 0.62 + 1.1);
    _tl.y += w.explain * 0.016 * Math.sin(t * TAU * 0.72 + 2.0);
  }
  /* dua: tiny breathing rise */
  if (w.dua > 0.01) {
    _tr.y += w.dua * 0.008 * Math.sin(t * TAU * 0.45);
    _tl.y += w.dua * 0.008 * Math.sin(t * TAU * 0.45 + 0.4);
  }
  if (_br.lengthSq() < 1e-6) _br.set(0, 0, -1);
  if (_bl.lengthSq() < 1e-6) _bl.set(0, 0, -1);
  return { wr, wl };
}
const G_R = (name) => ({
  rest: G_REST_R, chest: G_CHEST_R, explain: G_EXP_R, dua: G_DUA_R, sub: G_REST_R,
}[name]);
const G_L = (name) => ({
  rest: G_REST_L, chest: G_CHEST_L, explain: G_EXP_L, dua: G_DUA_L, sub: G_SUB_L,
}[name]);

/* --- camera keyframes --- */
const CAM_KEYS = [
  { t: 0.0, pos: [0, 1.44, 1.62], look: [0, 1.40, 0], fov: 40 },
  { t: 11.0, pos: [0.10, 1.42, 1.58], look: [0.055, 1.38, 0], fov: 40 },
  { t: 15.0, pos: [0, 1.46, 1.30], look: [0, 1.44, 0], fov: 36 },
  { t: 21.0, pos: [0, 1.44, 1.46], look: [0, 1.40, 0], fov: 38.5 },
  { t: 27.0, pos: [-0.5, 1.52, 1.45], look: [0.05, 1.34, 0], fov: 40 },
  { t: 39.0, pos: [0.3, 1.36, 1.56], look: [-0.05, 1.32, 0], fov: 40 },
  { t: 45.0, pos: [0, 1.43, 1.5], look: [0, 1.40, 0], fov: 39 },
  { t: 51.0, pos: [0, 1.47, 1.34], look: [0, 1.45, 0], fov: 37 },
  { t: 54.0, pos: [0, 1.46, 1.40], look: [0, 1.44, 0], fov: 40.5 },
  { t: 58.05, pos: [0, 1.46, 1.37], look: [0, 1.445, 0], fov: 41 },
];
const _camPos = new THREE.Vector3();
const _camLook = new THREE.Vector3();

function updateCamera(t) {
  let i = 0;
  while (i < CAM_KEYS.length - 2 && t >= CAM_KEYS[i + 1].t) i++;
  const a = CAM_KEYS[i], b = CAM_KEYS[i + 1];
  const u = easeInOut(clamp((t - a.t) / (b.t - a.t), 0, 1));
  _camPos.set(
    lerp(a.pos[0], b.pos[0], u),
    lerp(a.pos[1], b.pos[1], u),
    lerp(a.pos[2], b.pos[2], u)
  );
  _camLook.set(
    lerp(a.look[0], b.look[0], u),
    lerp(a.look[1], b.look[1], u),
    lerp(a.look[2], b.look[2], u)
  );
  const fov = lerp(a.fov, b.fov, u);
  /* subtle deterministic handheld drift */
  _camPos.x += 0.004 * Math.sin(t * 0.31);
  _camPos.y += 0.003 * Math.sin(t * 0.23 + 1.3);
  _camLook.y += 0.002 * Math.sin(t * 0.27 + 0.6);
  camera.position.copy(_camPos);
  camera.lookAt(_camLook);
  if (Math.abs(camera.fov - fov) > 1e-4) {
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }
}

/* --- head gaze windows (toward active props) --- */
const GAZE_WINDOWS = [
  { t0: 11.0, t1: 15.8, yaw: 0.1, pitch: 0.0 },
  { t0: 15.6, t1: 21.8, yaw: 0.07, pitch: -0.12 },
  { t0: 26.8, t1: 39.8, yaw: 0.12, pitch: -0.09 },
  { t0: 39.0, t1: 45.8, yaw: -0.1, pitch: 0.06 },
];
function gazeAt(t) {
  let yaw = 0, pitch = 0;
  for (const g of GAZE_WINDOWS) {
    const w = smoothstep(g.t0, g.t0 + 0.8, t) * (1 - smoothstep(g.t1, g.t1 + 0.8, t));
    yaw += w * g.yaw;
    pitch += w * g.pitch;
  }
  return { yaw, pitch };
}

/* --- blinking (~3.2 s cadence, deterministic, first blink ≈ 0.5 s) --- */
function blinkAt(t) {
  const p1 = (t + 2.7) % 3.2;
  const b1 = p1 < 0.13 ? Math.sin((p1 / 0.13) * Math.PI) : 0;
  const p2 = (t + 1.75) % 4.9;
  const b2 = p2 < 0.12 ? Math.sin((p2 / 0.12) * Math.PI) : 0;
  const p3 = (t + 4.25) % 7.3;               // occasional double-blink feel
  const b3 = p3 < 0.1 ? Math.sin((p3 / 0.1) * Math.PI) : 0;
  return clamp(Math.max(b1, b2 * 0.9, b3 * 0.8), 0, 1);
}

/* ======================================================= subtitle overlay == */
const SUB_TOP = 1420;
const SUB_BOTTOM = 1680;
const SUB_MAXW = Math.round(VIDEO_W * 0.86);
const ARABIC_DUA_DISPLAY = ARABIC_DUA;

const wordFont = (w, size) => isArabicWord(w)
  ? `700 ${Math.round(size * 1.06)}px Amiri, serif`
  : `700 ${size}px "Noto Sans Bengali", sans-serif`;

function wrapWords(ctx, words, maxW, size) {
  const lines = [];
  let line = [];
  let width = 0;
  ctx.font = `700 ${size}px "Noto Sans Bengali", sans-serif`;
  const spaceW = ctx.measureText(' ').width;
  for (const w of words) {
    ctx.font = wordFont(w, size);
    const ww = ctx.measureText(w).width;
    const add = line.length ? spaceW + ww : ww;
    if (line.length && width + add > maxW) {
      lines.push(line);
      line = [w];
      width = ww;
    } else {
      line.push(w);
      width += add;
    }
  }
  if (line.length) lines.push(line);
  return lines;
}

function drawSubtitles(t) {
  octx.clearRect(0, 0, VIDEO_W, VIDEO_H);
  const cue = cueAt(t);
  window.__dbgCue = cue ? `${t.toFixed(2)}|${cue.start}-${cue.end}|${cue.text.slice(0, 20)}` : `${t.toFixed(2)}|none`;
  if (!cue) return;

  const text = displayText(cue.text);
  const words = text.split(/\s+/).filter(Boolean);
  const progress = clamp((t - cue.start) / Math.max(0.2, cue.end - cue.start), 0, 1);
  const activeWord = Math.min(words.length - 1, Math.floor(progress * words.length));

  /* choose font size that fits the safe zone */
  let size = 64;
  let lines = [];
  let lineH = 0;
  const padX = 40, padY = 26;
  for (; size >= 38; size -= 2) {
    lineH = Math.round(size * 1.42);
    lines = wrapWords(octx, words, SUB_MAXW - padX * 2, size);
    const h = lines.length * lineH + padY * 2;
    if (h <= (SUB_BOTTOM - SUB_TOP)) break;
  }
  lineH = Math.round(size * 1.42);
  const blockH = lines.length * lineH + padY * 2;
  const top = Math.round((SUB_TOP + SUB_BOTTOM) / 2 - blockH / 2);

  /* pill backdrop */
  octx.save();
  octx.font = `700 ${size}px "Noto Sans Bengali", sans-serif`;
  octx.shadowColor = 'rgba(0,0,0,0.55)';
  octx.shadowBlur = 16;
  octx.shadowOffsetY = 5;
  const pillW = Math.min(SUB_MAXW, Math.max(...lines.map((ln) => {
    let w = 0;
    const spaceW = octx.measureText(' ').width;
    for (const word of ln) w += octx.measureText(word).width + spaceW;
    return w;
  })) + padX * 2);
  const pillX = Math.round((VIDEO_W - pillW) / 2);
  const r = 30;
  octx.beginPath();
  octx.moveTo(pillX + r, top);
  octx.lineTo(pillX + pillW - r, top);
  octx.quadraticCurveTo(pillX + pillW, top, pillX + pillW, top + r);
  octx.lineTo(pillX + pillW, top + blockH - r);
  octx.quadraticCurveTo(pillX + pillW, top + blockH, pillX + pillW - r, top + blockH);
  octx.lineTo(pillX + r, top + blockH);
  octx.quadraticCurveTo(pillX, top + blockH, pillX, top + blockH - r);
  octx.lineTo(pillX, top + r);
  octx.quadraticCurveTo(pillX, top, pillX + r, top);
  octx.closePath();
  octx.fillStyle = 'rgba(8,12,10,0.82)';
  octx.fill();
  octx.shadowColor = 'transparent';
  octx.lineWidth = 3;
  octx.strokeStyle = 'rgba(240,200,110,0.55)';
  octx.stroke();
  octx.restore();

  /* text (mixed Bangla / Arabic runs, word-level gold highlight) */
  const spaceW = octx.measureText(' ').width;
  let wordIndex = 0;
  octx.textBaseline = 'middle';
  octx.textAlign = 'left';
  for (let li = 0; li < lines.length; li++) {
    const ln = lines[li];
    let lnW = 0;
    for (const w of ln) lnW += octx.measureText(w).width + spaceW;
    lnW -= spaceW;
    let x = Math.round((VIDEO_W - lnW) / 2);
    const y = Math.round(top + padY + li * lineH + lineH / 2);
    /* group consecutive Arabic words into one RTL run for correct bidi order */
    let wi = 0;
    while (wi < ln.length) {
      if (isArabicWord(ln[wi])) {
        let end = wi;
        while (end + 1 < ln.length && isArabicWord(ln[end + 1])) end++;
        const run = ln.slice(wi, end + 1).join(' ');
        octx.font = wordFont(run, size);
        const rw = octx.measureText(run).width;
        const runActive = activeWord >= wi && activeWord <= end;
        octx.save();
        octx.shadowColor = 'rgba(0,0,0,0.85)';
        octx.shadowBlur = 8;
        octx.shadowOffsetY = 2;
        octx.fillStyle = '#ffffff';
        octx.direction = 'rtl';
        octx.textAlign = 'left';
        if (runActive) octx.fillStyle = '#ffd977';
        octx.fillText(run, x, y);
        octx.restore();
        octx.direction = 'ltr';
        x += rw + spaceW;
        wordIndex += end - wi + 1;
        wi = end + 1;
      } else {
        const w = ln[wi];
        octx.font = wordFont(w, size);
        const ww = octx.measureText(w).width;
        const isActive = wordIndex === activeWord;
        octx.save();
        octx.shadowColor = 'rgba(0,0,0,0.85)';
        octx.shadowBlur = 8;
        octx.shadowOffsetY = 2;
        octx.fillStyle = isActive ? '#ffd977' : '#ffffff';
        octx.fillText(w, x, y);
        octx.restore();
        x += ww + spaceW;
        wordIndex++;
        wi++;
      }
    }
  }
}

/* ==================================================== master update loop === */
function updateParticles(t) {
  const pos = particles.geometry.attributes.position;
  for (let i = 0; i < PARTICLE_COUNT; i++) {
    const b = particleBase[i];
    const y = 0.12 + ((b.y - 0.12 + t * b.speed) % b.span);
    const x = b.x + b.sway * Math.sin(t * 0.55 + b.phase);
    pos.setXYZ(i, x, y, b.z);
  }
  pos.needsUpdate = true;
}

function updatePropVisibilities(t) {
  /* heart + crescent (0 – 11.6s) */
  const aHeart = windowAlpha(t, 0.15, 1.0, 10.6, 11.6);
  setPropFade(heartGroup, aHeart);
  setPropFade(crescentGroup, aHeart);
  if (aHeart > 0.004) {
    heartGroup.position.y = 1.66 + 0.022 * Math.sin(t * 1.15);
    heartGroup.rotation.y = 0.35 * Math.sin(t * 0.6);
    heartGroup.rotation.z = 0.18 + 0.06 * Math.sin(t * 0.9);
    const pulse = 1 + 0.05 * Math.sin(t * 2.4);
    heartGroup.scale.multiplyScalar(pulse);
    crescentGroup.position.y = 1.63 + 0.02 * Math.sin(t * 1.05 + 1.4);
    crescentGroup.rotation.y = 0.3 * Math.sin(t * 0.5 + 0.8);
    crescentGroup.rotation.z = -0.12 + 0.05 * Math.sin(t * 0.8);
    crescentGroup.scale.multiplyScalar(1 + 0.04 * Math.sin(t * 2.0 + 0.7));
  }

  /* lantern (10.8 – 15.6s) */
  const aLan = windowAlpha(t, 10.8, 11.7, 14.9, 15.6);
  setPropFade(lanternGroup, aLan);
  lanternLight.intensity = aLan * (5.2 + 1.1 * Math.sin(t * 7.3) + 0.5 * Math.sin(t * 13.1));
  if (aLan > 0.004) {
    lanternGroup.rotation.z = 0.06 * Math.sin(t * 1.3);
    lanternGroup.position.y = 1.32 + 0.015 * Math.sin(t * 1.1 + 0.5);
  }

  /* calligraphy card (14.9 – 21.6s) */
  const aCard = windowAlpha(t, 14.9, 15.7, 20.9, 21.6);
  setPropFade(cardGroup, aCard);
  if (aCard > 0.004) {
    cardGroup.position.y = 1.72 + 0.014 * Math.sin(t * 0.9);
    cardGroup.rotation.y = -0.08 + 0.06 * Math.sin(t * 0.7);
    if (cardFrontMat) cardFrontMat.emissiveIntensity = (cardFrontMat.userData.baseEmissive ?? 0.42) * (0.8 + 0.35 * Math.sin(t * 2.2));
  }

  /* golden rays (26.6 – 39.6s) */
  const aRay = windowAlpha(t, 26.6, 28.4, 38.6, 39.6);
  setPropFade(raysGroup, aRay);
  if (aRay > 0.004) {
    raysGroup.rotation.z = -0.6 + 0.03 * Math.sin(t * 0.4);
    raysGroup.children.forEach((child) => {
      if (child.isMesh) {
        const wave = 0.5 + 0.5 * Math.sin(t * 1.6 + child.userData.phase);
        child.material.opacity = aRay * (0.16 + 0.3 * wave);
        child.scale.y = 0.9 + 0.18 * wave;
      } else if (child.isSprite) {
        const u = ((t * 0.16 + child.userData.phase * 0.1) % 1);
        child.position.y = -0.15 - u * 2.3;
        child.material.opacity = aRay * 0.8 * Math.sin(u * Math.PI);
      }
    });
  }

  /* charity box (38.9 – 45.6s) */
  const aChar = windowAlpha(t, 38.9, 39.9, 44.9, 45.6);
  setPropFade(charityGroup, aChar);
  if (aChar > 0.004) {
    charityGroup.position.y = 1.22 + 0.015 * Math.sin(t * 1.0 + 2.1);
    charityGroup.rotation.y = 0.22 + 0.08 * Math.sin(t * 0.55);
    /* coin dips into the slot every ~3 s */
    const ph = (t - 39.6) % 3;
    let cy = 0.15, cOpacity = 1;
    if (ph > 0 && ph < 1.1) {
      const u = ph / 1.1;
      cy = 0.15 - 0.145 * (u * u);
      if (u > 0.85) cOpacity = 1 - (u - 0.85) / 0.15;
    } else if (ph >= 1.1 && ph < 1.7) {
      const u = (ph - 1.1) / 0.6;
      cy = 0.15;
      cOpacity = u;
    }
    coinMesh.position.y = cy;
    coinMesh.rotation.set(1.15 + 0.2 * Math.sin(t * 1.3), t * 1.6, 0);
    coinMesh.material.opacity = cOpacity * aChar;
    coinMesh.material.transparent = true;
  }

  /* subscribe bell (53.9 – end) */
  const aBell = t >= 53.9 ? 1 : 0;
  setPropFade(bellGroup, aBell);
  if (aBell) {
    const pop = elasticOut(clamp((t - 53.9) / 0.55, 0, 1));
    bellGroup.scale.setScalar((bellGroup.userData.baseScale || 1) * pop);
    /* ring swing */
    const ringEnv = t >= 55.1 ? Math.exp(-(t - 55.1) * 2.4) : 0;
    bellBody.rotation.z = 0.3 * ringEnv * Math.sin((t - 55.1) * TAU * 1.45);
    bellClapper.rotation.z = -0.65 * ringEnv * Math.sin((t - 55.1) * TAU * 1.45 + 0.6);
    const pillA = smoothstep(54.3, 54.8, t);
    bellPill.material.opacity = pillA * (0.9 + 0.1 * Math.sin(t * 5));
    bellPill.scale.setScalar(0.92 + 0.08 * pillA + 0.02 * Math.sin(t * 4.4));
    bellGroup.position.y = 1.72 + 0.012 * Math.sin(t * 1.2);
  } else {
    bellPill.material.opacity = 0;
  }
}

function updateCharacter(t) {
  const { jawOpen, smile, emotion } = mouthAt(t);

  /* breathing */
  const br = Math.sin((t / 4.4) * TAU);
  torso.scale.set(1, 1 + 0.012 * br, 1);
  torso.position.y = 1.1 + 0.008 * br;

  /* gestures -> IK */
  const { wr, wl } = gestureState(t);
  solveArmIK(armR, _tr, _br);
  solveArmIK(armL, _tl, _bl);
  armR.wrist.rotation.set(wr[0], wr[1], wr[2]);
  armL.wrist.rotation.set(wl[0], wl[1], wl[2]);

  /* head: nod on stressed syllables + gaze + micro drift */
  const env = envAt(t);
  const gaze = gazeAt(t);
  const nod = jawOpen * 0.5 * 0.055 + env * 0.028 * Math.sin(t * TAU * 2.6)
    + 0.014 * Math.sin(t * TAU * 0.37 + 1.3);
  const yaw = gaze.yaw + 0.02 * Math.sin(t * TAU * 0.21 + 0.9);
  const pitch = gaze.pitch + nod + 0.01 * Math.sin(t * TAU * 0.33 + 2.2);
  const roll = 0.015 * Math.sin(t * TAU * 0.26 + 4.0);
  neckPivot.rotation.set(pitch, yaw, roll);
  neckPivot.position.y = 0.235 + 0.004 * br;

  /* eyes: gaze direction + blink */
  const blink = blinkAt(t);
  const saccX = 0.005 * Math.sin(t * 1.7) + 0.003 * Math.sin(t * 0.53 + 2);
  const saccY = 0.003 * Math.sin(t * 1.31 + 1) + 0.002 * Math.sin(t * 0.71);
  const aimX = clamp(yaw * 0.3 + saccX, -0.006, 0.006);
  const aimY = clamp(-pitch * 0.25 + saccY, -0.0045, 0.0045);
  for (let i = 0; i < eyeAims.length; i++) {
    eyeAims[i].position.set(aimX, aimY, 0);
    const localBlink = blinkAt(t + i * 0.045);
    eyeLids[i].rotation.x = -0.3 + localBlink * 1.95;
  }

  /* brows: raise on stress, lower with concern */
  const browRaise = 0.007 * Math.max(0, jawOpen - 0.45) + 0.004 * env;
  const concern = emotion;
  if (browL.mesh) {
    browL.mesh.position.y = browL.baseY + browRaise + concern * 0.002;
    browL.mesh.rotation.z = -0.06 * concern + 0.04 * Math.max(0, yaw) * 4;
  }
  if (browR.mesh) {
    browR.mesh.position.y = browR.baseY + browRaise + concern * 0.002;
    browR.mesh.rotation.z = 0.06 * concern - 0.04 * Math.max(0, -yaw) * 4;
  }

  /* mouth */
  jaw.rotation.x = 0.02 * smile + jawOpen * 0.3;
  upperLip.scale.set(1 + 0.2 * smile, 1 - 0.1 * smile, 1);
  upperLip.position.y = -0.0405 + 0.0035 * smile - jawOpen * 0.002;
  lowerLip.scale.set(1 + 0.18 * smile, 1 - 0.08 * smile, 1);
  mouthDark.scale.set(1, 0.08 + jawOpen * 0.24, 0.16);
  mouthDark.position.y = -0.05 - jawOpen * 0.012;
  upperTeeth.position.y = -0.0545 - jawOpen * 0.001;
  upperTeeth.visible = jawOpen > 0.03;
  tongueMesh.position.y = -0.064 - jawOpen * 0.008;
  tongueMesh.scale.set(0.95, 0.34 + jawOpen * 0.5, 0.3);
  tongueMesh.visible = jawOpen > 0.12;
  const cheekS = 1 + 0.1 * smile;
  cheekL.scale.set(1, 0.72 * cheekS, 0.5);
  cheekL.position.y = -0.036 + 0.004 * smile;
  cheekR.scale.set(1, 0.72 * cheekS, 0.5);
  cheekR.position.y = -0.036 + 0.004 * smile;
}

/* ==================================================== public timeline API == */
function setSceneTime(seconds) {
  const t = clamp(Number(seconds) || 0, 0, DURATION);
  window.__lastT = t;
  updateCamera(t);
  updateCharacter(t);
  updatePropVisibilities(t);
  updateParticles(t);
  drawSubtitles(t);
  renderer.render(scene, camera);
  /* make sure the GPU actually finished before a screenshot can race us */
  renderer.getContext().finish();
  return t;
}
window.setSceneTime = setSceneTime;

/* =================================================================== init == */
async function init() {
  /* load SRT: injected by render.js > fetched file > embedded default */
  let srtText = window.__SRT_TEXT;
  if (!srtText) {
    try {
      const res = await fetch('./subtitles.srt', { cache: 'no-store' });
      if (res.ok) srtText = await res.text();
    } catch (e) { /* offline: fall through */ }
  }
  if (!srtText) srtText = DEFAULT_SRT;
  CUES = parseSrt(srtText);
  if (!CUES.length) CUES = parseSrt(DEFAULT_SRT);
  FLAG_WINDOWS = buildFlagWindows(CUES);
  buildSyllables();

  /* redraw font-dependent textures once webfonts are available */

  /* make sure the fonts used by canvas textures & subtitles are ready */
  try {
    await Promise.all([
      document.fonts.load('700 70px "Noto Sans Bengali"'),
      document.fonts.load('400 48px "Noto Sans Bengali"'),
      document.fonts.load('700 132px Amiri', ARABIC_DUA),
      document.fonts.load('400 60px Amiri', ARABIC_DUA),
    ]);
    await Promise.race([
      document.fonts.ready,
      new Promise((r) => setTimeout(r, 12000)),
    ]);
  } catch (e) { /* system fallback fonts */ }

  redrawTexture(cardTex);
  redrawTexture(plateTex);
  redrawTexture(pillTex);

  setSceneTime(0);
  window.sceneReady = true;
}

init().catch((err) => {
  window.sceneError = String((err && err.stack) || err);
  console.error('[scene] init failed:', err);
});
