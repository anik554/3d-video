# 3D Video — Three.js + Playwright + FFmpeg

Renders a 58 s **1080×1920 (9:16), 30 fps** vertical video from an `.mp3` +
`.srt` using a deterministic Three.js scene driven headlessly by Playwright and
muxed with FFmpeg.

## Run

```bash
npm install
npm run render
# → output_3d_video.mp4  (1741 frames, H.264 High + AAC 48 kHz)
```

## Inputs

Drop your files into the project root (auto-detected, first match wins):

- **`*.mp3`** — narration audio (a placeholder `audio.mp3` ships with the repo)
- **`*.srt`** — Bangla subtitles (placeholder `subtitles.srt` with 17 cues)

or override explicitly:

```bash
RENDER_AUDIO=my.mp3 RENDER_SRT=my.srt npm run render
```

## How it works

| File | Purpose |
| --- | --- |
| `index.html` | 1080×1920 stage: WebGL `<canvas id="gl">` + 2D subtitle overlay, Google Fonts (Noto Sans Bengali, Amiri) with local `@fontsource` fallback |
| `scene.js` | Full scene: stylized male host with articulated jaw/lip-sync (SRT timestamps + audio envelope), blinks, breathing, nods and gestures; props timeline (heart/crescent → fanoos → Arabic dua card → golden rays → charity box/tasbih → subscribe bell); deterministic `window.setSceneTime(seconds)` |
| `render.js` | Static server → headless Chromium (Playwright) → `setSceneTime(i/30)` → in-page `gl.readPixels` + overlay composite → PNG frames → FFmpeg mux |

The scene never uses wall-clock animation: every frame is produced by
`window.setSceneTime(t)`, so re-renders are bit-identical.

### Visual settings

ACES filmic tone mapping (exposure 1.25), PCF soft shadows, warm cream /
emerald / golden cyclorama with reflective floor and floating particles,
3-point lighting (key 2.2 warm · rim 1.4 cool · hemi 1.1 fill).

### Useful env vars

| Var | Effect |
| --- | --- |
| `TEST_TIMES="2,13,42"` | render only those seconds as labeled `test_*.png` (no mux) |
| `TEST_FRAMES=6` | render the first 6 frames only (no mux) |
| `KEEP_FRAMES=1` | keep `_frames/` after muxing |
| `RENDER_START` / `RENDER_END` | capture a frame range (chunked rendering) |
| `MUX_ONLY=1` | encode existing `_frames/` without launching a browser |
| `FFMPEG_PATH` / `CHROMIUM_PATH` | explicit binaries |

## Notes

- Works fully offline: Chromium comes from `@sparticuz/chromium` (with bundled
  `libnss3`/`libnspr4` extraction) and FFmpeg from `@ffmpeg-installer/ffmpeg`.
- Subtitles are drawn on a 2D overlay with a dark rounded pill in the safe
  zone (y 1420–1680 px), bold white/gold text, RTL-aware Arabic rendering;
  `[আরবি দোয়া]` in the SRT is replaced by the Arabic line
  `رَبِّ اغْفِرْ لِي وَلِأَخِي`.
