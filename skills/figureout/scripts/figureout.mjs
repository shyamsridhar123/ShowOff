/**
 * figureout.mjs
 *
 * Entry-point orchestrator for the /figureout skill. Hand-rolled argument
 * parser (no npm deps), Node ESM, builtins only. Shells out to `yt-dlp`,
 * `ffmpeg`, and `ffprobe` via spawnSync({ windowsHide: true }); every external
 * call degrades gracefully (a clear message + nonzero exit) when a binary is
 * missing. Cross-platform: paths are joined with node:path and temp dirs come
 * from node:os.
 *
 * Full pipeline:
 *   parse args -> resolve detail + frame cap -> working dir -> (URL) fetch
 *   captions -> download decision -> ffprobe metadata -> frame budget ->
 *   cue frames -> detail frames -> perceptual dedup -> even sample (delete
 *   dropped JPEGs, reindex survivors to frame-0001.jpg ...) -> merge cue +
 *   detail chronologically -> resolve transcript (native captions first, then
 *   Whisper) -> print markdown report -> optional showoff bridge artifact.
 *
 * Output: a markdown report on stdout. With --feed-showoff, also writes
 * figureout-analysis.json (see showoff-bridge.mjs) into the working dir.
 *
 * Flags:
 *   <video-url-or-path>   positional source (required)
 *   --question "..."      question to keep in view (also accepts trailing text)
 *   --detail <mode>       transcript | efficient | balanced | token-burner
 *   --start <sec|MM:SS>   focus window start
 *   --end <sec|MM:SS>     focus window end
 *   --timestamps "a,b"    explicit cue frames (MM:SS or seconds, comma list)
 *   --resolution <px>     frame width in pixels (default 512)
 *   --no-dedup            skip perceptual dedup
 *   --no-whisper          never call a Whisper provider
 *   --out-dir <path>      working dir (default: mkdtemp prefix figureout-)
 *   --feed-showoff        also write figureout-analysis.json
 */

import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, isAbsolute, resolve, delimiter, extname } from 'node:path';

import { getConfig, frameCap, DETAIL_MODES } from './config.mjs';
import {
  autoFps,
  autoFpsFocus,
  getMetadata,
  extractKeyframes,
  extractSceneOrUniform,
  extractAtTimestamps,
  dedupePerceptual,
  evenSample,
  mergeFrames,
  DEFAULT_RES,
} from './frames.mjs';
import { parseVtt, dedupeCues, filterRange, formatTranscript } from './transcribe.mjs';
import { transcribeVideo, WhisperError } from './whisper.mjs';
import { writeAnalysis } from './showoff-bridge.mjs';

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

function out(line) {
  process.stdout.write(line + '\n');
}

function errline(line) {
  process.stderr.write(line + '\n');
}

function fail(message, code = 1) {
  errline('figureout: ' + message);
  process.exit(code);
}

function absPath(p) {
  return isAbsolute(p) ? p : resolve(p);
}

/** Parse "MM:SS", "HH:MM:SS", or a bare seconds number into seconds. */
function parseTimecode(value) {
  if (value == null) return null;
  const s = String(value).trim();
  if (s === '') return null;
  if (s.includes(':')) {
    const parts = s.split(':').map((p) => Number(p));
    if (parts.some((n) => !Number.isFinite(n))) return null;
    let secs = 0;
    for (const part of parts) secs = secs * 60 + part;
    return secs;
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function mmss(totalSeconds) {
  const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function isUrl(source) {
  return /^https?:\/\//i.test(source);
}

function urlHost(source) {
  try {
    return new URL(source).host;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Argument parsing (hand-rolled, no deps)
// ---------------------------------------------------------------------------

const VALUE_FLAGS = new Set([
  '--question',
  '--detail',
  '--start',
  '--end',
  '--timestamps',
  '--resolution',
  '--out-dir',
]);
const BOOL_FLAGS = new Set(['--no-dedup', '--no-whisper', '--feed-showoff', '--help', '-h']);

function parseArgs(argv) {
  const opts = {
    source: null,
    question: null,
    detail: null,
    start: null,
    end: null,
    timestamps: null,
    resolution: DEFAULT_RES,
    noDedup: false,
    noWhisper: false,
    outDir: null,
    feedShowoff: false,
    help: false,
  };
  const trailing = [];

  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (VALUE_FLAGS.has(tok)) {
      const val = argv[i + 1];
      if (val === undefined) fail(`flag ${tok} requires a value`, 2);
      i += 1;
      switch (tok) {
        case '--question': opts.question = val; break;
        case '--detail': opts.detail = val; break;
        case '--start': opts.start = val; break;
        case '--end': opts.end = val; break;
        case '--timestamps': opts.timestamps = val; break;
        case '--resolution': opts.resolution = val; break;
        case '--out-dir': opts.outDir = val; break;
        default: break;
      }
      continue;
    }
    if (BOOL_FLAGS.has(tok)) {
      if (tok === '--no-dedup') opts.noDedup = true;
      else if (tok === '--no-whisper') opts.noWhisper = true;
      else if (tok === '--feed-showoff') opts.feedShowoff = true;
      else if (tok === '--help' || tok === '-h') opts.help = true;
      continue;
    }
    if (tok.startsWith('--')) {
      fail(`unknown flag: ${tok}`, 2);
    }
    // Positional: first non-flag is the source, the rest is trailing question text.
    if (opts.source === null) opts.source = tok;
    else trailing.push(tok);
  }

  if (trailing.length > 0 && !opts.question) {
    opts.question = trailing.join(' ');
  }
  return opts;
}

const USAGE = [
  'Usage: node figureout.mjs <video-url-or-path> [options]',
  '',
  'Options:',
  '  --question "..."       question to keep in view (or trailing free text)',
  '  --detail <mode>        transcript | efficient | balanced | token-burner',
  '  --start <sec|MM:SS>    focus window start',
  '  --end <sec|MM:SS>      focus window end',
  '  --timestamps "a,b"     explicit cue frames (MM:SS or seconds)',
  '  --resolution <px>      frame width in pixels (default 512)',
  '  --no-dedup             skip perceptual dedup',
  '  --no-whisper           never call a Whisper provider',
  '  --out-dir <path>       working dir (default: system temp)',
  '  --feed-showoff         also write figureout-analysis.json',
].join('\n');

// ---------------------------------------------------------------------------
// External-tool wrappers
// ---------------------------------------------------------------------------

/**
 * Resolve a bare binary name to a concrete executable path. On Windows a tool
 * installed via scoop/pip is often a `.cmd`/`.bat` shim, which spawnSync cannot
 * launch without a shell; probing PATHEXT candidates and spawning the real file
 * avoids that (and all shell-quoting pitfalls). Non-Windows: return as-is so
 * PATH resolution is unchanged.
 */
function resolveBinary(binary) {
  if (process.platform !== 'win32' || isAbsolute(binary) || extname(binary)) {
    return binary;
  }
  const exts = (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .filter(Boolean);
  const dirs = (process.env.PATH || '').split(delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, binary + ext);
      if (existsSync(candidate)) return candidate;
    }
  }
  return binary;
}

function runTool(binary, args) {
  const res = spawnSync(resolveBinary(binary), args, {
    windowsHide: true,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.error) {
    const msg = res.error.code === 'ENOENT'
      ? `${binary} not found on PATH`
      : String(res.error.message || res.error.code);
    return { ok: false, error: msg, status: null, stdout: '', stderr: '' };
  }
  return {
    ok: res.status === 0,
    error: res.status === 0 ? null : `${binary} exited with status ${res.status}`,
    status: res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
  };
}

/** Fetch captions + info json for a URL via yt-dlp. Returns { vttPath, host }. */
function fetchCaptions(url, workDir) {
  const template = join(workDir, 'source.%(ext)s');
  const res = runTool('yt-dlp', [
    '--skip-download',
    '--write-subs',
    '--write-auto-subs',
    '--sub-langs', 'en.*',
    '--convert-subs', 'vtt',
    '--write-info-json',
    '-o', template,
    url,
  ]);
  if (!res.ok && res.error && res.error.includes('not found on PATH')) {
    fail('yt-dlp is required to read a video URL but was not found on PATH. Install yt-dlp and retry.');
  }
  // yt-dlp may exit nonzero when no subs exist; that is not fatal here.
  let vttPath = null;
  try {
    const vtts = readdirSync(workDir)
      .filter((n) => n.endsWith('.vtt'))
      .sort();
    if (vtts.length > 0) vttPath = join(workDir, vtts[0]);
  } catch {
    // ignore
  }
  return { vttPath, host: urlHost(url) };
}

/** Download the video (or audio) via yt-dlp. Returns the downloaded file path. */
function downloadMedia(url, workDir, audioOnly) {
  const template = join(workDir, 'media.%(ext)s');
  const args = ['-o', template];
  if (audioOnly) {
    args.push('-f', 'ba/bestaudio');
  } else {
    args.push('-f', 'bv*[height<=720]+ba/b', '--merge-output-format', 'mp4');
  }
  args.push(url);
  const res = runTool('yt-dlp', args);
  if (!res.ok) {
    if (res.error && res.error.includes('not found on PATH')) {
      fail('yt-dlp is required to download the video but was not found on PATH. Install yt-dlp and retry.');
    }
    fail(`yt-dlp download failed: ${res.error}\n${(res.stderr || '').split('\n').slice(-4).join('\n')}`);
  }
  let mediaPath = null;
  try {
    const media = readdirSync(workDir)
      .filter((n) => n.startsWith('media.'))
      .sort();
    if (media.length > 0) mediaPath = join(workDir, media[0]);
  } catch {
    // ignore
  }
  if (!mediaPath) fail('yt-dlp reported success but no media file was produced.');
  return mediaPath;
}

// ---------------------------------------------------------------------------
// Frame cleanup: delete dropped JPEGs, reindex survivors to frame-0001.jpg ...
// ---------------------------------------------------------------------------

/**
 * Given the kept detail frames and the directory they live in, remove every
 * `frame-*.jpg` on disk that is no longer kept, then rename the survivors to a
 * dense frame-0001.jpg sequence (ordered by t). Returns the updated descriptors
 * with rewritten paths. Cue frames (prefix cue-) are untouched.
 */
function reindexDetailFrames(keptFrames, outDir) {
  const keepSet = new Set(keptFrames.map((f) => absPath(f.path)));

  // 1. Delete dropped detail JPEGs from disk.
  let entries = [];
  try {
    entries = readdirSync(outDir);
  } catch {
    entries = [];
  }
  for (const name of entries) {
    if (!name.startsWith('frame-') || !name.endsWith('.jpg')) continue;
    const full = absPath(join(outDir, name));
    if (!keepSet.has(full)) {
      try {
        unlinkSync(full);
      } catch {
        // best effort
      }
    }
  }

  // 2. Reindex survivors (sorted by t) via a two-phase rename to avoid clobber.
  const ordered = keptFrames.slice().sort((a, b) => a.t - b.t);
  const temp = [];
  for (let i = 0; i < ordered.length; i += 1) {
    const src = absPath(ordered[i].path);
    const tmpName = join(outDir, `reindex-tmp-${String(i + 1).padStart(4, '0')}.jpg`);
    try {
      renameSync(src, tmpName);
      temp.push({ frame: ordered[i], tmp: tmpName });
    } catch {
      // If the rename fails, keep the original path.
      temp.push({ frame: ordered[i], tmp: src });
    }
  }
  const result = [];
  for (let i = 0; i < temp.length; i += 1) {
    const finalName = join(outDir, `frame-${String(i + 1).padStart(4, '0')}.jpg`);
    try {
      renameSync(temp[i].tmp, finalName);
      result.push({ ...temp[i].frame, path: absPath(finalName) });
    } catch {
      result.push({ ...temp[i].frame, path: absPath(temp[i].tmp) });
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Report rendering
// ---------------------------------------------------------------------------

function renderReport(ctx) {
  const {
    source, detail, meta, budget, frames, transcriptText, transcriptBackend,
    workDir, question, focus,
  } = ctx;
  const lines = [];
  lines.push('# figureout analysis');
  lines.push('');
  if (question) {
    lines.push(`Question: ${question}`);
    lines.push('');
  }
  lines.push('## Metadata');
  lines.push(`- source: ${source}`);
  lines.push(`- duration: ${mmss(meta.durationSec)} (${Math.round(meta.durationSec)}s)`);
  lines.push(`- resolution: ${meta.width}x${meta.height}`);
  lines.push(`- codec: ${meta.codec || 'unknown'}`);
  lines.push(`- audio: ${meta.hasAudio ? 'yes' : 'no'}`);
  lines.push(`- detail mode: ${detail}`);
  if (focus && (focus.start != null || focus.end != null)) {
    lines.push(`- focus window: ${focus.start != null ? mmss(focus.start) : 'start'} -> ${focus.end != null ? mmss(focus.end) : 'end'}`);
  }
  if (budget) {
    lines.push(`- frame budget: ${budget.budget} (fps ${budget.fps.toFixed(3)})`);
  }
  lines.push(`- frames extracted: ${frames.length}`);
  lines.push('');

  lines.push('## Frames');
  if (frames.length === 0) {
    lines.push('- (none extracted)');
  } else {
    for (const f of frames) {
      lines.push(`- \`${f.path}\` (t=${mmss(f.t)}, reason=${f.reason})`);
    }
  }
  lines.push('');

  lines.push('## Transcript');
  lines.push(`Backend: ${transcriptBackend || 'none'}`);
  lines.push('');
  lines.push('```');
  lines.push(transcriptText && transcriptText.length > 0 ? transcriptText : '(no transcript available)');
  lines.push('```');
  lines.push('');

  lines.push(`Work dir: ${workDir} -- delete when done.`);
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.help || !opts.source) {
    out(USAGE);
    process.exit(opts.help ? 0 : 2);
  }

  const cfg = getConfig();

  // Resolve detail mode + frame cap.
  let detail = opts.detail || cfg.detail;
  if (!DETAIL_MODES.includes(detail)) {
    errline(`figureout: unknown detail mode "${detail}"; falling back to balanced.`);
    detail = 'balanced';
  }
  const cap = frameCap(detail);

  const resolution = Number(opts.resolution) || DEFAULT_RES;
  const startSec = parseTimecode(opts.start);
  const endSec = parseTimecode(opts.end);
  const focus = { start: startSec, end: endSec };
  const hasFocus = startSec != null || endSec != null;

  const cueTimestamps = (opts.timestamps || '')
    .split(',')
    .map((p) => parseTimecode(p))
    .filter((n) => n != null && n >= 0);

  // Working dir.
  let workDir;
  if (opts.outDir) {
    workDir = absPath(opts.outDir);
    mkdirSync(workDir, { recursive: true });
  } else {
    workDir = mkdtempSync(join(tmpdir(), 'figureout-'));
  }

  const externalServices = new Set();
  const sourceIsUrl = isUrl(opts.source);

  // Captions (URL only).
  let captionSegments = null;
  let captionsHost = null;
  if (sourceIsUrl) {
    const { vttPath, host } = fetchCaptions(opts.source, workDir);
    if (host) {
      externalServices.add(host);
      captionsHost = host;
    }
    if (vttPath && existsSync(vttPath)) {
      const raw = readFileText(vttPath);      const parsed = dedupeCues(parseVtt(raw));
      captionSegments = hasFocus ? filterRange(parsed, startSec, endSec) : parsed;
    }
  }

  // Download decision: transcript detail + captions present + no cue frames
  // => skip video download entirely.
  const captionsPresent = Array.isArray(captionSegments) && captionSegments.length > 0;
  const skipDownload = detail === 'transcript' && captionsPresent && cueTimestamps.length === 0;

  let videoPath = null;
  if (!sourceIsUrl) {
    videoPath = absPath(opts.source);
    if (!existsSync(videoPath)) fail(`source not found: ${videoPath}`);
  } else if (!skipDownload) {
    const audioOnly = detail === 'transcript' && cueTimestamps.length === 0;
    videoPath = downloadMedia(opts.source, workDir, audioOnly);
    if (captionsHost) externalServices.add(captionsHost);
  }

  // Metadata (only when we have a local media file).
  let meta = { durationSec: 0, width: 0, height: 0, codec: null, hasAudio: false };
  if (videoPath) {
    meta = getMetadata(videoPath);
    if (meta.error) {
      fail(`ffprobe could not read the media (${meta.error}). Install ffmpeg/ffprobe and retry.`);
    }
  } else if (captionsPresent) {
    // Transcript-only, captions path: infer duration from the last cue.
    const last = captionSegments[captionSegments.length - 1];
    meta.durationSec = last ? last.end : 0;
  }

  // Frame budget.
  let budget = null;
  if (videoPath && detail !== 'transcript') {
    if (hasFocus) {
      const lo = startSec == null ? 0 : startSec;
      const hi = endSec == null ? meta.durationSec : endSec;
      budget = autoFpsFocus(Math.max(0, hi - lo));
    } else {
      budget = autoFps(meta.durationSec);
    }
  }

  // Frame extraction (skip entirely for transcript-only runs with no cues).
  let cueFrames = [];
  let detailFrames = [];
  if (videoPath && (detail !== 'transcript' || cueTimestamps.length > 0)) {
    // Cue frames first: pin and drop any outside the focus window.
    if (cueTimestamps.length > 0) {
      let cues = cueTimestamps;
      if (hasFocus) {
        cues = cues.filter((t) => {
          const okLo = startSec == null || t >= startSec;
          const okHi = endSec == null || t <= endSec;
          return okLo && okHi;
        });
      }
      cueFrames = extractAtTimestamps(videoPath, workDir, cues, resolution);
    }

    // Reserve cue slots against the cap for the detail budget.
    const reserved = cueFrames.length;
    const detailCap = cap == null ? null : Math.max(1, cap - reserved);

    if (detail !== 'transcript') {
      if (detail === 'efficient') {
        detailFrames = extractKeyframes(videoPath, workDir, resolution);
      } else {
        const fps = budget ? budget.fps : autoFps(meta.durationSec).fps;
        detailFrames = extractSceneOrUniform(videoPath, workDir, fps, resolution);
      }

      // Focus window filter on the detail frames.
      if (hasFocus) {
        detailFrames = detailFrames.filter((f) => {
          const okLo = startSec == null || f.t >= startSec;
          const okHi = endSec == null || f.t <= endSec;
          return okLo && okHi;
        });
      }

      if (!opts.noDedup) {
        detailFrames = dedupePerceptual(detailFrames);
      }

      if (detailCap != null) {
        detailFrames = evenSample(detailFrames, detailCap);
      }

      // Delete dropped JPEGs and reindex survivors to frame-0001.jpg ...
      detailFrames = reindexDetailFrames(detailFrames, workDir);
    }
  }

  const frames = mergeFrames(cueFrames, detailFrames);

  // Transcript resolution: native captions first, then Whisper.
  let transcriptSegments = [];
  let transcriptBackend = null;
  if (captionsPresent) {
    transcriptSegments = captionSegments;
    transcriptBackend = 'captions';
  } else if (
    videoPath &&
    meta.hasAudio &&
    !opts.noWhisper &&
    cfg.hasKey &&
    cfg.whisperBackend
  ) {
    try {
      const result = await transcribeVideo(videoPath, {
        key: cfg.whisperBackend === 'groq' ? cfg.groqKey : cfg.openaiKey,
        backend: cfg.whisperBackend,
        startSec,
        endSec,
      });
      transcriptSegments = result.segments;
      transcriptBackend = result.backend;
      if (cfg.whisperBackend === 'groq') externalServices.add('api.groq.com');
      else externalServices.add('api.openai.com');
    } catch (err) {
      if (err instanceof WhisperError) {
        errline(`figureout: transcription skipped (${err.code}): ${err.message}`);
      } else {
        errline(`figureout: transcription skipped: ${err.message}`);
      }
    }
  }

  const transcriptText = formatTranscript(transcriptSegments);

  // Report.
  const report = renderReport({
    source: opts.source,
    detail,
    meta,
    budget,
    frames,
    transcriptText,
    transcriptBackend,
    workDir,
    question: opts.question,
    focus,
  });
  out(report);

  // Showoff bridge.
  if (opts.feedShowoff) {
    const artifactPath = writeAnalysis(workDir, {
      source: opts.source,
      media: {
        durationSec: meta.durationSec,
        width: meta.width,
        height: meta.height,
        hasAudio: meta.hasAudio,
      },
      frames,
      transcript: { backend: transcriptBackend, segments: transcriptSegments },
      externalServices: Array.from(externalServices),
      workDir,
    });
    out('');
    out(`Showoff bridge: ${artifactPath}`);
  }
}

// Read a text file, tolerant of failure.
function readFileText(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

main().catch((err) => {
  fail(err && err.message ? err.message : String(err));
});
