/**
 * frames.mjs
 *
 * ffmpeg/ffprobe frame extraction for the /figureout skill. Dependency-free
 * Node ESM. Shells out to `ffmpeg` and `ffprobe` (resolved from PATH by name)
 * via spawnSync with { windowsHide: true }. Every external call handles a
 * missing binary or a nonzero exit gracefully - it returns a structured value
 * (empty array, null, or an object carrying an `error` field) instead of
 * throwing uncaught.
 *
 * Frame descriptor schema (the shape every extractor returns):
 *   {
 *     path:   string   - absolute path to an on-disk .jpg
 *     t:      number   - timestamp in seconds from the start of the video
 *     reason: string   - one of 'uniform' | 'keyframe' | 'scene' | 'cue'
 *   }
 *
 * Exports:
 *   Constants:
 *     MAX_FPS, SCENE_THRESHOLD, SCENE_MIN_FRAMES, KEYFRAME_MIN,
 *     MAX_READ_DIMENSION, DEDUP_THUMB, DEDUP_THRESHOLD, JPEG_Q, DEFAULT_RES
 *   Functions:
 *     autoFps(durationSec) -> { fps, budget, warn }
 *         Full-video frame budget and sampling rate.
 *     autoFpsFocus(windowSec) -> { fps, budget }
 *         Denser budget for a focused start/end window.
 *     getMetadata(videoPath) -> { durationSec, width, height, codec, hasAudio, error? }
 *         ffprobe -show_streams -show_format. Returns an object with an
 *         `error` string (and zeroed fields) when ffprobe is unavailable.
 *     scaleFilter(resWidth) -> string
 *         ffmpeg -vf scale expression: width=resWidth, aspect preserved,
 *         height clamped to MAX_READ_DIMENSION, both dimensions forced even.
 *     extractUniform(videoPath, outDir, fps, resWidth) -> descriptor[]
 *     extractKeyframes(videoPath, outDir, resWidth) -> descriptor[]
 *         -skip_frame nokey; falls back to uniform when < KEYFRAME_MIN frames.
 *     extractSceneOrUniform(videoPath, outDir, fps, resWidth) -> descriptor[]
 *         scene-change select; falls back to uniform when < SCENE_MIN_FRAMES.
 *     extractAtTimestamps(videoPath, outDir, timestamps, resWidth) -> descriptor[]
 *         cue frames at explicit timestamps, reason='cue'.
 *     dedupePerceptual(frames) -> descriptor[]
 *         drops near-duplicate frames using a 16x16 grayscale thumbnail delta.
 *     evenSample(frames, cap) -> descriptor[]
 *         down-samples to cap; always keeps the first and last frame.
 *     mergeFrames(cueFrames, detailFrames) -> descriptor[]
 *         merges chronologically by t and drops duplicate paths.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, unlinkSync } from 'node:fs';
import { join, isAbsolute, resolve } from 'node:path';

// ---------------------------------------------------------------------------
// Constants (exact values mandated by the build contract)
// ---------------------------------------------------------------------------

export const MAX_FPS = 2.0;
export const SCENE_THRESHOLD = 0.20;
export const SCENE_MIN_FRAMES = 8;
export const KEYFRAME_MIN = 4;
export const MAX_READ_DIMENSION = 1998;
export const DEDUP_THUMB = 16;
export const DEDUP_THRESHOLD = 2.0;
export const JPEG_Q = 4;
export const DEFAULT_RES = 512;

const FFMPEG_TIMEOUT_MS = 300000;
const FFPROBE_TIMEOUT_MS = 30000;

// ---------------------------------------------------------------------------
// Low-level process helpers
// ---------------------------------------------------------------------------

/**
 * Run a binary with spawnSync. Never throws; returns a structured result.
 * When `binary` is not stdout text (rawvideo), pass encoding:null to get a Buffer.
 */
function runBinary(binary, args, opts = {}) {
  const result = spawnSync(binary, args, {
    windowsHide: true,
    maxBuffer: 256 * 1024 * 1024,
    timeout: opts.timeout || FFMPEG_TIMEOUT_MS,
    encoding: opts.encoding === undefined ? 'utf8' : opts.encoding,
  });
  if (result.error) {
    const code = result.error.code === 'ENOENT'
      ? `${binary} not found on PATH`
      : String(result.error.message || result.error.code);
    return { ok: false, error: code, status: null, stdout: null, stderr: '' };
  }
  const stderr = typeof result.stderr === 'string'
    ? result.stderr
    : (result.stderr ? result.stderr.toString('utf8') : '');
  if (result.status !== 0) {
    return {
      ok: false,
      error: `${binary} exited with status ${result.status}`,
      status: result.status,
      stdout: result.stdout,
      stderr,
    };
  }
  return { ok: true, error: null, status: 0, stdout: result.stdout, stderr };
}

function absPath(p) {
  return isAbsolute(p) ? p : resolve(p);
}

/** Remove any existing files in outDir whose name starts with prefix. */
function clearPrefix(outDir, prefix) {
  if (!existsSync(outDir)) return;
  let entries;
  try {
    entries = readdirSync(outDir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (name.startsWith(prefix) && name.endsWith('.jpg')) {
      try {
        unlinkSync(join(outDir, name));
      } catch {
        // Non-fatal: best-effort cleanup.
      }
    }
  }
}

/** List produced .jpg files (sorted) matching prefix in outDir. */
function listFrames(outDir, prefix) {
  if (!existsSync(outDir)) return [];
  let entries;
  try {
    entries = readdirSync(outDir);
  } catch {
    return [];
  }
  return entries
    .filter((name) => name.startsWith(prefix) && name.endsWith('.jpg'))
    .sort()
    .map((name) => absPath(join(outDir, name)));
}

/** Parse all pts_time values (in order) from an ffmpeg showinfo stderr stream. */
function parseShowinfoTimes(stderr) {
  const times = [];
  const re = /pts_time:([0-9]+\.?[0-9]*)/g;
  let m;
  while ((m = re.exec(stderr || '')) !== null) {
    const v = Number(m[1]);
    if (Number.isFinite(v)) times.push(v);
  }
  return times;
}

/**
 * Zip produced file paths with parsed pts_times into descriptors. When parsed
 * times do not line up 1:1 with the files, fall back to index / fps spacing.
 */
function buildDescriptors(files, times, reason, fps) {
  const useParsed = times.length === files.length && files.length > 0;
  return files.map((path, i) => {
    let t;
    if (useParsed) {
      t = times[i];
    } else if (fps && fps > 0) {
      t = i / fps;
    } else {
      t = i;
    }
    return { path, t: Number(t.toFixed(3)), reason };
  });
}

// ---------------------------------------------------------------------------
// Frame-budget planning
// ---------------------------------------------------------------------------

export function autoFps(durationSec) {
  const d = Number(durationSec) || 0;
  let budget;
  let warn = false;
  if (d <= 30) {
    budget = 20;
  } else if (d <= 60) {
    budget = 40;
  } else if (d <= 180) {
    budget = 60;
  } else if (d <= 600) {
    budget = 80;
  } else {
    // Very long videos: hold the budget flat and flag sparse coverage.
    budget = 100;
    warn = true;
  }
  const fps = d > 0 ? Math.min(MAX_FPS, budget / d) : MAX_FPS;
  return { fps, budget, warn };
}

export function autoFpsFocus(windowSec) {
  const w = Number(windowSec) || 0;
  let budget;
  if (w <= 5) {
    budget = 10;
  } else if (w <= 15) {
    budget = 30;
  } else if (w <= 30) {
    budget = 60;
  } else if (w <= 60) {
    budget = 80;
  } else {
    budget = 100;
  }
  const fps = w > 0 ? Math.min(MAX_FPS, budget / w) : MAX_FPS;
  return { fps, budget };
}

// ---------------------------------------------------------------------------
// Metadata
// ---------------------------------------------------------------------------

export function getMetadata(videoPath) {
  const empty = {
    durationSec: 0,
    width: 0,
    height: 0,
    codec: null,
    hasAudio: false,
  };
  const res = runBinary(
    'ffprobe',
    [
      '-v', 'quiet',
      '-print_format', 'json',
      '-show_streams',
      '-show_format',
      absPath(videoPath),
    ],
    { timeout: FFPROBE_TIMEOUT_MS }
  );
  if (!res.ok) {
    return { ...empty, error: res.error };
  }
  let parsed;
  try {
    parsed = JSON.parse(res.stdout || '{}');
  } catch (e) {
    return { ...empty, error: `ffprobe JSON parse failed: ${e.message}` };
  }
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const video = streams.find((s) => s.codec_type === 'video') || null;
  const hasAudio = streams.some((s) => s.codec_type === 'audio');

  let durationSec = 0;
  if (parsed.format && parsed.format.duration != null) {
    durationSec = Number(parsed.format.duration) || 0;
  }
  if (!durationSec && video && video.duration != null) {
    durationSec = Number(video.duration) || 0;
  }

  return {
    durationSec,
    width: video ? Number(video.width) || 0 : 0,
    height: video ? Number(video.height) || 0 : 0,
    codec: video ? video.codec_name || null : null,
    hasAudio,
  };
}

// ---------------------------------------------------------------------------
// Scale filter
// ---------------------------------------------------------------------------

export function scaleFilter(resWidth) {
  // Force an even target width, then derive height keeping aspect. If the
  // aspect-preserved height would exceed MAX_READ_DIMENSION, drive the scale
  // from the clamped height instead. Both output dimensions are forced even.
  const rw = Math.max(2, Math.floor((Number(resWidth) || DEFAULT_RES) / 2) * 2);
  const m = MAX_READ_DIMENSION;
  // Aspect-preserved height for the requested width: rw*ih/iw.
  const projH = `${rw}*ih/iw`;
  // When the projected height would exceed the clamp, drive from the clamped
  // height (width = m*iw/ih); otherwise keep the requested width. Even dims.
  const w = `if(gt(${projH}\\,${m})\\,trunc(${m}*iw/ih/2)*2\\,${rw})`;
  const h = `if(gt(${projH}\\,${m})\\,${m}\\,trunc(${rw}*ih/iw/2)*2)`;
  return `scale=w='${w}':h='${h}'`;
}

// ---------------------------------------------------------------------------
// Extractors
// ---------------------------------------------------------------------------

export function extractUniform(videoPath, outDir, fps, resWidth) {
  const prefix = 'frame-';
  clearPrefix(outDir, prefix);
  const rate = fps && fps > 0 ? fps : MAX_FPS;
  const vf = `fps=${rate},${scaleFilter(resWidth)},showinfo`;
  const res = runBinary('ffmpeg', [
    '-hide_banner',
    '-i', absPath(videoPath),
    '-vf', vf,
    '-q:v', String(JPEG_Q),
    join(outDir, `${prefix}%04d.jpg`),
  ]);
  const files = listFrames(outDir, prefix);
  if (!res.ok && files.length === 0) return [];
  const times = parseShowinfoTimes(res.stderr);
  return buildDescriptors(files, times, 'uniform', rate);
}

export function extractKeyframes(videoPath, outDir, resWidth) {
  const prefix = 'frame-';
  clearPrefix(outDir, prefix);
  const vf = `${scaleFilter(resWidth)},showinfo`;
  const res = runBinary('ffmpeg', [
    '-hide_banner',
    '-skip_frame', 'nokey',
    '-i', absPath(videoPath),
    '-vsync', 'vfr',
    '-vf', vf,
    '-q:v', String(JPEG_Q),
    join(outDir, `${prefix}%04d.jpg`),
  ]);
  const files = listFrames(outDir, prefix);
  if (files.length >= KEYFRAME_MIN) {
    const times = parseShowinfoTimes(res.stderr);
    return buildDescriptors(files, times, 'keyframe', null);
  }
  // Too few keyframes: fall back to a uniform sampling at an auto fps.
  const meta = getMetadata(videoPath);
  const { fps } = autoFps(meta.durationSec);
  return extractUniform(videoPath, outDir, fps, resWidth);
}

export function extractSceneOrUniform(videoPath, outDir, fps, resWidth) {
  const prefix = 'frame-';
  clearPrefix(outDir, prefix);
  const select = `select='eq(n\\,0)+gt(scene\\,${SCENE_THRESHOLD})'`;
  const vf = `${select},${scaleFilter(resWidth)},showinfo`;
  const res = runBinary('ffmpeg', [
    '-hide_banner',
    '-i', absPath(videoPath),
    '-vsync', 'vfr',
    '-vf', vf,
    '-q:v', String(JPEG_Q),
    join(outDir, `${prefix}%04d.jpg`),
  ]);
  const files = listFrames(outDir, prefix);
  if (files.length >= SCENE_MIN_FRAMES) {
    const times = parseShowinfoTimes(res.stderr);
    return buildDescriptors(files, times, 'scene', null);
  }
  // Not enough scene cuts: fall back to uniform sampling at the given fps.
  return extractUniform(videoPath, outDir, fps, resWidth);
}

export function extractAtTimestamps(videoPath, outDir, timestamps, resWidth) {
  const prefix = 'cue-';
  clearPrefix(outDir, prefix);
  const list = Array.isArray(timestamps) ? timestamps : [];
  const vf = scaleFilter(resWidth);
  const out = [];
  let idx = 1;
  for (const raw of list) {
    const t = Number(raw);
    if (!Number.isFinite(t) || t < 0) continue;
    const name = `${prefix}${String(idx).padStart(4, '0')}.jpg`;
    const target = join(outDir, name);
    const res = runBinary('ffmpeg', [
      '-hide_banner',
      '-ss', String(t),
      '-i', absPath(videoPath),
      '-frames:v', '1',
      '-vf', vf,
      '-q:v', String(JPEG_Q),
      '-y',
      target,
    ]);
    if (res.ok && existsSync(target)) {
      out.push({ path: absPath(target), t: Number(t.toFixed(3)), reason: 'cue' });
      idx += 1;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Perceptual dedup
// ---------------------------------------------------------------------------

/** Render one frame to a DEDUP_THUMB x DEDUP_THUMB grayscale raw buffer. */
function thumbnailBytes(framePath) {
  const res = runBinary(
    'ffmpeg',
    [
      '-hide_banner',
      '-i', absPath(framePath),
      '-vf', `scale=${DEDUP_THUMB}:${DEDUP_THUMB},format=gray`,
      '-f', 'rawvideo',
      '-',
    ],
    { encoding: null, timeout: FFPROBE_TIMEOUT_MS }
  );
  if (!res.ok || !res.stdout) return null;
  const buf = Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.from(res.stdout);
  const expected = DEDUP_THUMB * DEDUP_THUMB;
  if (buf.length < expected) return null;
  return buf.subarray(0, expected);
}

function meanAbsDelta(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) {
    sum += Math.abs(a[i] - b[i]);
  }
  return sum / a.length;
}

export function dedupePerceptual(frames) {
  const list = Array.isArray(frames) ? frames : [];
  if (list.length === 0) return [];
  const kept = [];
  let lastThumb = null;
  for (const frame of list) {
    const thumb = thumbnailBytes(frame.path);
    if (thumb === null) {
      // Cannot fingerprint this frame: keep it rather than silently drop.
      kept.push(frame);
      continue;
    }
    if (lastThumb === null) {
      kept.push(frame);
      lastThumb = thumb;
      continue;
    }
    const delta = meanAbsDelta(thumb, lastThumb);
    if (delta > DEDUP_THRESHOLD) {
      kept.push(frame);
      lastThumb = thumb;
    }
  }
  return kept;
}

// ---------------------------------------------------------------------------
// Even sampling and merge
// ---------------------------------------------------------------------------

export function evenSample(frames, cap) {
  const list = Array.isArray(frames) ? frames : [];
  const limit = Number(cap);
  if (!Number.isFinite(limit) || limit <= 0 || list.length <= limit) {
    return list.slice();
  }
  if (limit === 1) return [list[0]];
  if (limit === 2) return [list[0], list[list.length - 1]];

  const n = list.length;
  const picked = new Set();
  // Distribute `limit` indices evenly across [0, n-1], anchoring the ends.
  for (let i = 0; i < limit; i += 1) {
    const idx = Math.round((i * (n - 1)) / (limit - 1));
    picked.add(idx);
  }
  picked.add(0);
  picked.add(n - 1);
  return Array.from(picked)
    .sort((a, b) => a - b)
    .map((i) => list[i]);
}

export function mergeFrames(cueFrames, detailFrames) {
  const a = Array.isArray(cueFrames) ? cueFrames : [];
  const b = Array.isArray(detailFrames) ? detailFrames : [];
  const combined = [...a, ...b];
  const seen = new Set();
  const unique = [];
  for (const frame of combined) {
    if (seen.has(frame.path)) continue;
    seen.add(frame.path);
    unique.push(frame);
  }
  unique.sort((x, y) => x.t - y.t);
  return unique;
}
