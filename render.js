#!/usr/bin/env node
/* =============================================================================
 * render.js — Playwright headless render + FFmpeg mux
 *
 *   1. serves the project folder over local HTTP
 *   2. loads index.html (Three.js scene) in headless Chromium
 *   3. steps window.setSceneTime(t) from 0 .. 58.02 s at 30 fps
 *   4. captures 1080x1920 PNG frames
 *   5. muxes frames + your .mp3 into output_3d_video.mp4 (H.264 + AAC)
 *
 * Usage:
 *   npm run render
 *   TEST_FRAMES=6 node render.js     # quick visual test (first 6 frames only)
 *   KEEP_FRAMES=1 npm run render     # keep the PNG frames afterwards
 *   RENDER_AUDIO=my.mp3 RENDER_SRT=my.srt npm run render   # explicit inputs
 * ========================================================================== */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const cp = require('child_process');

const { chromium } = require('playwright');

const ROOT = __dirname;
const FPS = 30;
const DURATION = 58.02;
const NUM_FRAMES = Math.ceil(DURATION * FPS); // 1741
const VIDEO_W = 1080;
const VIDEO_H = 1920;
const OUT_MP4 = path.join(ROOT, 'output_3d_video.mp4');
const FRAMES_DIR = path.join(ROOT, '_frames');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.srt': 'text/plain; charset=utf-8',
  '.map': 'application/json',
};

const log = (...a) => console.log(`[render]`, ...a);

/* seek the scene deterministically (scene.js calls gl.finish() internally) */
async function seek(page, t) {
  await page.evaluate((tt) => window.setSceneTime(tt), t);
}

/* capture the composited WebGL + subtitle canvases straight from the DOM —
 * avoids headless compositor screenshot races entirely */
async function capturePNG(page, file) {
  const dataUrl = await page.evaluate(() => {
    const W = 1080, H = 1920;
    /* read the WebGL drawing buffer directly (no compositor involved) */
    const glc = document.getElementById('gl');
    const gl = glc.getContext('webgl2') || glc.getContext('webgl');
    const px = new Uint8Array(W * H * 4);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);

    /* read the subtitle overlay directly */
    const ov = document.getElementById('overlay');
    const od = ov.getContext('2d').getImageData(0, 0, W, H).data;

    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    const out = ctx.createImageData(W, H);
    const d = out.data;
    for (let y = 0; y < H; y++) {
      const src = (H - 1 - y) * W * 4;       // GL is bottom-up
      const dst = y * W * 4;
      for (let x = 0; x < W * 4; x += 4) {
        const si = src + x, di = dst + x;
        const a = od[di + 3] / 255;
        if (a > 0.004) {
          d[di] = od[di] * a + px[si] * (1 - a);
          d[di + 1] = od[di + 1] * a + px[si + 1] * (1 - a);
          d[di + 2] = od[di + 2] * a + px[si + 2] * (1 - a);
          d[di + 3] = 255;
        } else {
          d[di] = px[si]; d[di + 1] = px[si + 1]; d[di + 2] = px[si + 2];
          d[di + 3] = 255;
        }
      }
    }
    ctx.putImageData(out, 0, 0);
    if (window.__captureLabel) {
      ctx.fillStyle = 'rgba(255,0,0,0.9)';
      ctx.fillRect(0, 0, W, 46);
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 28px monospace';
      ctx.textBaseline = 'middle';
      ctx.fillText(`t=${window.__lastT} ${window.__dbgCue || ''} ${window.__dbgPose || ''} lan=${window.__dbgLan ?? ''}`, 14, 24);
    }
    return c.toDataURL('image/png');
  });
  fs.writeFileSync(file, Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'));
}

/* ------------------------------------------------------------- ffmpeg ---- */
function resolveFfmpeg() {
  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) {
    return process.env.FFMPEG_PATH;
  }
  try {
    const p = require('@ffmpeg-installer/ffmpeg').path;
    if (p && fs.existsSync(p)) return p;
  } catch (e) { /* fall through */ }
  try {
    const p = require('ffmpeg-static');
    if (p && fs.existsSync(p)) return p;
  } catch (e) { /* fall through */ }
  const which = cp.spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  if (which.status === 0) return 'ffmpeg';
  throw new Error('No ffmpeg found. Install ffmpeg or `npm i @ffmpeg-installer/ffmpeg`.');
}

/* --------------------------------------------------------------- inputs -- */
function findInput(ext, explicit) {
  if (explicit) {
    const p = path.isAbsolute(explicit) ? explicit : path.join(ROOT, explicit);
    if (!fs.existsSync(p)) throw new Error(`Input not found: ${p}`);
    return p;
  }
  const hits = fs.readdirSync(ROOT)
    .filter((f) => f.toLowerCase().endsWith(ext) && !f.startsWith('output'))
    .sort();
  if (!hits.length) return null;
  return path.join(ROOT, hits[0]);
}

/* -------------------------------------------------- static HTTP server --- */
function startServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      let urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      if (urlPath === '/') urlPath = '/index.html';
      const file = path.normalize(path.join(ROOT, urlPath));
      if (!file.startsWith(ROOT)) { res.writeHead(403); res.end(); return; }
      fs.readFile(file, (err, data) => {
        if (err) { res.writeHead(404); res.end('not found'); return; }
        res.writeHead(200, {
          'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
          'Cache-Control': 'no-store',
        });
        res.end(data);
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

/* ------------------------- bundled Chromium (works offline / no CDN) ----- */
async function ensureSparticuzLibs() {
  /* the bundled libs AND binary are Linux-only; skip elsewhere (Windows tar
   * would also misparse C:\... paths as remote archives) */
  if (process.platform !== 'linux') return;
  const binDir = path.join(path.dirname(require.resolve('@sparticuz/chromium')), '..', 'bin');
  const dest = path.join(os.tmpdir(), 'al2023');
  const lib = path.join(dest, 'lib', 'libnss3.so');
  if (!fs.existsSync(lib)) {
    log('extracting bundled Chromium shared libraries (libnss3/libnspr4)...');
    fs.mkdirSync(dest, { recursive: true });
    const tarPath = path.join(dest, 'al2023.tar');
    fs.writeFileSync(tarPath, zlib.brotliDecompressSync(
      fs.readFileSync(path.join(binDir, 'al2023.tar.br'))));
    cp.execFileSync('tar', ['-xf', tarPath, '-C', dest]);
    fs.unlinkSync(tarPath);
  }
  process.env.LD_LIBRARY_PATH = [path.join(dest, 'lib'), process.env.LD_LIBRARY_PATH]
    .filter(Boolean).join(':');
}

/* system-installed Chrome / Edge (typical on Windows & macOS) */
function findSystemBrowser() {
  const candidates = process.platform === 'win32'
    ? [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      ]
    : process.platform === 'darwin'
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        ]
      : [];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

async function launchBrowser() {
  const baseArgs = [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--enable-unsafe-swiftshader',
    '--hide-scrollbars',
    '--mute-audio',
    '--force-color-profile=srgb',
  ];

  /* 1. explicit binary */
  if (process.env.CHROMIUM_PATH && fs.existsSync(process.env.CHROMIUM_PATH)) {
    log('using CHROMIUM_PATH:', process.env.CHROMIUM_PATH);
    return chromium.launch({
      executablePath: process.env.CHROMIUM_PATH,
      args: baseArgs,
      headless: true,
    });
  }

  /* 2. Playwright's own browser (normal machines: `npx playwright install chromium`) */
  try {
    const p = chromium.executablePath();
    if (p && fs.existsSync(p)) {
      log('using Playwright-managed Chromium:', p);
      return chromium.launch({ args: baseArgs, headless: true });
    }
  } catch (e) { /* fall through */ }

  /* 3. system Chrome / Edge (Windows & macOS — nothing to download) */
  const sysBrowser = findSystemBrowser();
  if (sysBrowser) {
    log('using system browser:', sysBrowser);
    return chromium.launch({ executablePath: sysBrowser, args: baseArgs, headless: true });
  }

  /* 4. @sparticuz/chromium bundled binary (Linux only — it is an ELF build) */
  if (process.platform === 'linux') {
    await ensureSparticuzLibs();
    const spart = (await import('@sparticuz/chromium')).default;
    const execPath = await spart.executablePath();
    const args = [...new Set([...spart.args, ...baseArgs])];
    log('using bundled @sparticuz/chromium:', execPath);
    return chromium.launch({ executablePath: execPath, args, headless: true });
  }

  throw new Error(
    'No Chromium found.\n' +
    '  • Run:  npx playwright install chromium\n' +
    '  • or set CHROMIUM_PATH to a Chrome/Edge executable'
  );
}

/* ----------------------- audio amplitude envelope (Web Audio decode) ----- */
async function computeEnvelope(page, audioUrl) {
  return page.evaluate(async (url) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error('audio fetch failed: ' + res.status);
    const ab = await res.arrayBuffer();
    const ctx = new OfflineAudioContext(1, 1, 44100);
    const buf = await ctx.decodeAudioData(ab);
    const ch = buf.getChannelData(0);
    const sr = buf.sampleRate;
    const bin = sr / 30;
    const N = Math.ceil(58.02 * 30) + 2;
    const raw = new Array(N).fill(0);
    let max = 0;
    for (let i = 0; i < N; i++) {
      const s0 = Math.floor(i * bin);
      const s1 = Math.min(ch.length, Math.floor((i + 1) * bin));
      let sum = 0, n = 0;
      for (let s = s0; s < s1; s += 2) { sum += ch[s] * ch[s]; n++; }
      const rms = n ? Math.sqrt(sum / n) : 0;
      raw[i] = rms;
      if (rms > max) max = rms;
    }
    const norm = max > 1e-4 ? 0.92 / max : 1;
    const out = raw.map((v, i) => {
      const a = raw[Math.max(0, i - 1)];
      const b = raw[Math.min(raw.length - 1, i + 1)];
      return Math.min(1, ((a + v + b) / 3) * norm);
    });
    return out;
  }, audioUrl);
}

/* ------------------------------------------- mux + verify + cleanup ------ */
function muxAndVerify(ffmpegBin, audioFile, t0) {
  log('muxing with ffmpeg (libx264 + aac)...');
  const args = [
    '-y',
    '-framerate', String(FPS),
    '-start_number', '0',
    '-i', path.join(FRAMES_DIR, 'frame_%05d.png'),
    '-i', audioFile,
    '-map', '0:v:0',
    '-map', '1:a:0',
    '-c:v', 'libx264',
    '-preset', 'medium',
    '-crf', '16',
    '-pix_fmt', 'yuv420p',
    '-profile:v', 'high',
    '-level', '4.2',
    '-c:a', 'aac',
    '-b:a', '192k',
    '-ar', '48000',
    '-af', 'apad',
    '-shortest',
    '-movflags', '+faststart',
    OUT_MP4,
  ];
  const r = cp.spawnSync(ffmpegBin, args, { stdio: ['ignore', 'inherit', 'inherit'] });
  if (r.status !== 0) throw new Error('ffmpeg failed with status ' + r.status);

  /* verify */
  const info = cp.spawnSync(ffmpegBin, ['-i', OUT_MP4], { encoding: 'utf8' });
  const err = info.stderr || '';
  const dur = (err.match(/Duration:\s*(\d+):(\d+):(\d+\.\d+)/) || []).slice(1);
  const vline = (err.match(/Stream #.*Video:.*$/m) || [''])[0].trim();
  const aline = (err.match(/Stream #.*Audio:.*$/m) || [''])[0].trim();
  const sizeMB = (fs.statSync(OUT_MP4).size / 1048576).toFixed(1);
  const seconds = dur ? (+dur[0]) * 3600 + (+dur[1]) * 60 + (+dur[2]) : 0;

  if (Math.abs(seconds - NUM_FRAMES / FPS) > 0.5) {
    log('WARNING: unexpected output duration', seconds);
  }

  if (!process.env.KEEP_FRAMES) {
    fs.rmSync(FRAMES_DIR, { recursive: true, force: true });
    log('cleaned up _frames/ (set KEEP_FRAMES=1 to keep)');
  }

  log('──────────────────────────────────────────────');
  log(`✔ ${path.basename(OUT_MP4)}  (${sizeMB} MB, ${seconds.toFixed(2)}s)`);
  log(' ', vline);
  log(' ', aline);
  log(`  total time ${Math.round((Date.now() - t0) / 1000)}s`);
}

/* ------------------------------------------------------------ main ------- */
(async () => {
  const t0 = Date.now();
  const ffmpegBin = resolveFfmpeg();
  log('ffmpeg:', ffmpegBin);

  const audioFile = findInput('.mp3', process.env.RENDER_AUDIO)
    || findInput('.wav', process.env.RENDER_AUDIO);
  const srtFile = findInput('.srt', process.env.RENDER_SRT);
  if (!audioFile) {
    throw new Error('No .mp3/.wav found in the project folder. ' +
      'Drop your audio file here (or set RENDER_AUDIO=path).');
  }
  if (!srtFile) {
    log('WARNING: no .srt found — scene.js will use its embedded subtitle timeline.');
  }
  log('audio:', path.basename(audioFile));
  log('srt   :', srtFile ? path.basename(srtFile) : '(embedded default)');
  log(`frames: ${NUM_FRAMES} @ ${FPS} fps (${DURATION}s, ${VIDEO_W}x${VIDEO_H})`);

  /* optional chunked capture (RENDER_START/RENDER_END frame indices) + MUX_ONLY */
  const START = Math.max(0, parseInt(process.env.RENDER_START || '0', 10) || 0);
  const END = Math.min(NUM_FRAMES, parseInt(process.env.RENDER_END || String(NUM_FRAMES), 10) || NUM_FRAMES);
  const MUX_ONLY = !!process.env.MUX_ONLY;
  if (START > 0 || END < NUM_FRAMES) log(`chunk: frames ${START}..${END - 1}`);
  if (MUX_ONLY) {
    log('MUX_ONLY — skipping browser capture, encoding existing frames');
    muxAndVerify(ffmpegBin, audioFile, t0);
    return;
  }

  const server = await startServer();
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  log('serving:', origin);

  const browser = await launchBrowser();
  const context = await browser.newContext({
    viewport: { width: VIDEO_W, height: VIDEO_H },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => log('PAGE ERROR:', e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') log('CONSOLE ERROR:', m.text());
  });

  const srtText = srtFile ? fs.readFileSync(srtFile, 'utf8') : '';
  await page.addInitScript((text) => { window.__SRT_TEXT = text; }, srtText);

  await page.goto(`${origin}/index.html`, { waitUntil: 'domcontentloaded', timeout: 60_000 });

  /* wait for scene init (fonts + textures + first render) */
  await page.waitForFunction(() => window.sceneReady === true || window.sceneError, null, { timeout: 120_000 });
  const sceneErr = await page.evaluate(() => window.sceneError || null);
  if (sceneErr) throw new Error('Scene init failed:\n' + sceneErr);
  log('scene ready ✓');

  /* audio envelope (deterministic lip-sync amplitude) */
  try {
    const env = await computeEnvelope(page, `${origin}/${path.basename(audioFile)}`);
    await page.evaluate((e) => { window.__AUDIO_ENV = e; }, env);
    const peaks = env.filter((v) => v > 0.5).length;
    log(`audio envelope ✓ (${env.length} frames, ${peaks} above 0.5)`);
  } catch (e) {
    log('audio envelope unavailable, using SRT syllable cadence only:', e.message);
  }

  /* WebGL sanity + non-black check on frame 0 */
  await seek(page, 0);
  fs.mkdirSync(FRAMES_DIR, { recursive: true });
  const shot0 = path.join(FRAMES_DIR, 'frame_00000.png');
  await capturePNG(page, shot0);
  const colors = await page.evaluate(() => {
    const gl = document.getElementById('gl');
    const c = document.createElement('canvas');
    c.width = 90; c.height = 160;
    const cx = c.getContext('2d');
    cx.drawImage(gl, 0, 0, 90, 160);
    const d = cx.getImageData(0, 0, 90, 160).data;
    const set = new Set();
    for (let i = 0; i < d.length; i += 16) {
      set.add((d[i] >> 4) + ',' + (d[i + 1] >> 4) + ',' + (d[i + 2] >> 4));
    }
    return set.size;
  });
  if (colors < 8) throw new Error(`WebGL frame looks blank (${colors} distinct colors). Aborting.`);
  log(`WebGL frame check ✓ (${colors} distinct colors)`);

  /* ---------------------------------------------------- frame capture --- */
  const testFrames = process.env.TEST_FRAMES ? parseInt(process.env.TEST_FRAMES, 10) : 0;
  const testTimes = (process.env.TEST_TIMES || '')
    .split(',').map((s) => parseFloat(s.trim())).filter((v) => !isNaN(v));

  if (testTimes.length) {
    await page.evaluate(() => { window.__captureLabel = true; });
    for (const t of testTimes) {
      await seek(page, t);
      const dbg = await page.evaluate(() => window.__dbgCue || '');
      const file = path.join(FRAMES_DIR, `test_t${String(Math.round(t * 100)).padStart(4, '0')}.png`);
      await capturePNG(page, file);
      log(`test frame t=${t}s -> ${path.basename(file)}  [${dbg}]`);
    }
    log(`TEST_TIMES: stopping before mux. Frames in ${FRAMES_DIR}`);
    await browser.close();
    server.close();
    return;
  }

  const n = testFrames > 0 ? Math.min(testFrames, END) : END;
  let shotTime = 0;
  let captured = 0;
  for (let i = START; i < n; i++) {
    const t = i / FPS;
    const s = Date.now();
    await seek(page, t);
    const file = path.join(FRAMES_DIR, `frame_${String(i).padStart(5, '0')}.png`);
    await capturePNG(page, file);
    shotTime += Date.now() - s;
    captured++;
    if ((i - START) % 60 === 0 || i === n - 1) {
      const done = (Date.now() - t0) / 1000;
      const per = done / (i - START + 1);
      const eta = per * (n - i - 1);
      log(`frame ${i + 1}/${NUM_FRAMES} — ${Math.round(1 / per * 10) / 10} s/frame, eta ${Math.round(eta)}s`);
    }
  }
  log(`capture done: ${captured} frames (avg ${Math.round(shotTime / Math.max(1, captured))}ms/frame)`);

  if (testFrames > 0) {
    log(`TEST_FRAMES=${testFrames}: stopping before mux. Frames in ${FRAMES_DIR}`);
    await browser.close();
    server.close();
    return;
  }

  if (END < NUM_FRAMES) {
    log(`chunk ${START}..${END - 1} complete — keeping frames for later mux`);
    await browser.close();
    server.close();
    return;
  }

  /* ------------------------------------------------------------ mux ----- */
  await browser.close();
  server.close();
  muxAndVerify(ffmpegBin, audioFile, t0);
})().catch((err) => {
  console.error('[render] FAILED:', err.stack || err);
  process.exit(1);
});
