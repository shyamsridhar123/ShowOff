/**
 * whisper.mjs
 *
 * Groq / OpenAI Whisper transcription for /figureout using GLOBAL fetch +
 * FormData + Blob (Node 22+). No hand-built multipart, no npm SDKs.
 * Shells out to ffmpeg for audio extraction / splitting. Sibling of
 * transcribe.mjs (no cross-import).
 *
 * Backends:
 *   groq   -> https://api.groq.com/openai/v1/audio/transcriptions   model whisper-large-v3
 *   openai -> https://api.openai.com/v1/audio/transcriptions        model whisper-1
 *   response_format=verbose_json (segment timestamps).
 *
 * Segment schema:
 *   { start: number (seconds), end: number (seconds), text: string }
 * Chunk schema:
 *   { start: number (seconds), end: number (seconds) }
 *
 * Exports (ESM named):
 *   - extractAudio(videoPath, outPath) -> outPath
 *       ffmpeg -vn -acodec libmp3lame -ar 16000 -ac 1 -b:a 64k.
 *   - planChunks(fileSizeBytes, durationSec) -> Chunk[]
 *       Single chunk when <= CHUNK_LIMIT, else split proportionally by duration.
 *   - splitAudio(audioPath, chunks, outDir) -> string[]  (chunk file paths)
 *       ffmpeg -ss <start> -i ... -t <duration> -c copy per chunk.
 *   - transcribeChunks(paths, key, backend) -> Segment[]
 *       Upload each chunk via fetch, shift segment timestamps by chunk offset,
 *       concat in order.
 *   - transcribeVideo(videoPath, { key, backend, startSec, endSec }) -> { segments, backend }
 *       Full flow: extract audio, plan+split when needed, transcribe, optional
 *       range filter.
 *
 * Errors: a typed WhisperError is thrown for unrecoverable failures so the
 * orchestrator can catch it. Network calls use AbortController timeouts and a
 * 429-aware exponential-backoff retry loop.
 */

import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const CHUNK_LIMIT = 24 * 1024 * 1024;
export const RETRIES = 4;

const REQUEST_TIMEOUT_MS = 120000;
const BACKOFF_BASE_MS = 1000;
const USER_AGENT = 'figureout/0.1.0 (+node-whisper)';

const BACKENDS = {
  groq: {
    url: 'https://api.groq.com/openai/v1/audio/transcriptions',
    model: 'whisper-large-v3',
  },
  openai: {
    url: 'https://api.openai.com/v1/audio/transcriptions',
    model: 'whisper-1',
  },
};

export class WhisperError extends Error {
  constructor(message, meta = {}) {
    super(message);
    this.name = 'WhisperError';
    Object.assign(this, meta);
  }
}

function runFfmpeg(args) {
  const result = spawnSync('ffmpeg', args, {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.error) {
    throw new WhisperError(`ffmpeg not available: ${result.error.message}`, {
      code: 'FFMPEG_MISSING',
    });
  }
  if (result.status !== 0) {
    const stderr = (result.stderr || '').split('\n').slice(-5).join('\n').trim();
    throw new WhisperError(`ffmpeg exited with status ${result.status}: ${stderr}`, {
      code: 'FFMPEG_FAILED',
      status: result.status,
    });
  }
  return result;
}

export function extractAudio(videoPath, outPath) {
  if (!existsSync(videoPath)) {
    throw new WhisperError(`video not found: ${videoPath}`, { code: 'NO_INPUT' });
  }
  runFfmpeg([
    '-y',
    '-i',
    videoPath,
    '-vn',
    '-acodec',
    'libmp3lame',
    '-ar',
    '16000',
    '-ac',
    '1',
    '-b:a',
    '64k',
    outPath,
  ]);
  return outPath;
}

export function planChunks(fileSizeBytes, durationSec) {
  const size = Number(fileSizeBytes) || 0;
  const duration = Number(durationSec) || 0;

  if (size <= CHUNK_LIMIT || duration <= 0) {
    return [{ start: 0, end: duration }];
  }

  // Split proportionally by duration so each chunk lands under CHUNK_LIMIT.
  const parts = Math.ceil(size / CHUNK_LIMIT);
  const span = duration / parts;
  const chunks = [];
  for (let i = 0; i < parts; i += 1) {
    const start = i * span;
    const end = i === parts - 1 ? duration : (i + 1) * span;
    chunks.push({ start, end });
  }
  return chunks;
}

export function splitAudio(audioPath, chunks, outDir) {
  if (!existsSync(audioPath)) {
    throw new WhisperError(`audio not found: ${audioPath}`, { code: 'NO_INPUT' });
  }
  const paths = [];
  chunks.forEach((chunk, idx) => {
    const outPath = join(outDir, `chunk-${String(idx).padStart(3, '0')}.mp3`);
    runFfmpeg([
      '-y',
      '-ss',
      String(chunk.start),
      '-i',
      audioPath,
      '-t',
      String(chunk.end - chunk.start),
      '-c',
      'copy',
      outPath,
    ]);
    paths.push(outPath);
  });
  return paths;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function postAudio(filePath, key, backend) {
  const cfg = BACKENDS[backend];
  if (!cfg) {
    throw new WhisperError(`unknown backend: ${backend}`, { code: 'BAD_BACKEND' });
  }
  if (!key) {
    throw new WhisperError('missing API key', { code: 'NO_KEY' });
  }

  const bytes = readFileSync(filePath);
  let lastError = null;

  for (let attempt = 0; attempt <= RETRIES; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const form = new FormData();
      // Fresh Blob per attempt (a consumed body cannot be re-sent).
      form.append('file', new Blob([bytes], { type: 'audio/mpeg' }), 'audio.mp3');
      form.append('model', cfg.model);
      form.append('response_format', 'verbose_json');

      const res = await fetch(cfg.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'User-Agent': USER_AGENT,
        },
        body: form,
        signal: controller.signal,
      });

      if (res.ok) {
        return await res.json();
      }

      // Retry on 429 and 5xx; fail fast on other 4xx.
      const retryable = res.status === 429 || res.status >= 500;
      const bodyText = await res.text().catch(() => '');
      lastError = new WhisperError(
        `whisper request failed (${res.status}): ${bodyText.slice(0, 300)}`,
        { code: 'HTTP_ERROR', status: res.status },
      );

      if (!retryable || attempt === RETRIES) throw lastError;

      const retryAfter = Number(res.headers.get('retry-after'));
      const wait = Number.isFinite(retryAfter) && retryAfter > 0
        ? retryAfter * 1000
        : BACKOFF_BASE_MS * 2 ** attempt;
      await sleep(wait);
    } catch (err) {
      // Non-retryable HTTP errors (any 4xx except 429) must fail fast rather
      // than burn the full retry budget on a request that cannot succeed.
      if (
        err instanceof WhisperError &&
        err.code === 'HTTP_ERROR' &&
        ((err.status !== 429 && err.status < 500) || attempt === RETRIES)
      ) {
        throw err;
      }
      // Network / abort errors are retryable.
      lastError = err instanceof WhisperError
        ? err
        : new WhisperError(`network error: ${err.message}`, {
            code: err.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK',
          });
      if (attempt === RETRIES) throw lastError;
      await sleep(BACKOFF_BASE_MS * 2 ** attempt);
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError || new WhisperError('whisper request failed', { code: 'UNKNOWN' });
}

function normalizeSegments(payload, offsetSec) {
  const offset = Number(offsetSec) || 0;
  const rawSegments = payload && Array.isArray(payload.segments) ? payload.segments : null;

  if (rawSegments) {
    return rawSegments
      .map((s) => ({
        start: (Number(s.start) || 0) + offset,
        end: (Number(s.end) || 0) + offset,
        text: typeof s.text === 'string' ? s.text.trim() : '',
      }))
      .filter((s) => s.text);
  }

  // Fallback: no segment array, but a flat text field is present.
  const text = payload && typeof payload.text === 'string' ? payload.text.trim() : '';
  if (text) return [{ start: offset, end: offset, text }];
  return [];
}

export async function transcribeChunks(paths, key, backend) {
  // Accepts either plain path strings or { path, start } descriptors so callers
  // can carry each chunk's start offset for timestamp shifting.
  const segments = [];
  for (const entry of paths) {
    const filePath = typeof entry === 'string' ? entry : entry.path;
    const offset = typeof entry === 'string' ? 0 : Number(entry.start) || 0;
    const payload = await postAudio(filePath, key, backend);
    segments.push(...normalizeSegments(payload, offset));
  }
  return segments;
}

export async function transcribeVideo(videoPath, options = {}) {
  const { key, backend, startSec = null, endSec = null } = options;

  if (!existsSync(videoPath)) {
    throw new WhisperError(`video not found: ${videoPath}`, { code: 'NO_INPUT' });
  }
  if (!BACKENDS[backend]) {
    throw new WhisperError(`unknown backend: ${backend}`, { code: 'BAD_BACKEND' });
  }
  if (!key) {
    throw new WhisperError('missing API key', { code: 'NO_KEY' });
  }

  const dir = videoPath.replace(/[\\/][^\\/]*$/, '') || '.';
  const audioPath = join(dir, 'figureout-audio.mp3');
  extractAudio(videoPath, audioPath);

  const size = statSync(audioPath).size;
  // Estimate duration from bitrate (64 kbps CBR) when no metadata is supplied.
  const durationSec = (size * 8) / 64000;
  const chunks = planChunks(size, durationSec);

  let segments;
  if (chunks.length <= 1) {
    const payload = await postAudio(audioPath, key, backend);
    segments = normalizeSegments(payload, 0);
  } else {
    const chunkPaths = splitAudio(audioPath, chunks, dir);
    segments = [];
    for (let i = 0; i < chunkPaths.length; i += 1) {
      const payload = await postAudio(chunkPaths[i], key, backend);
      segments.push(...normalizeSegments(payload, chunks[i].start));
    }
  }

  if (startSec != null || endSec != null) {
    const lo = startSec == null ? -Infinity : Number(startSec);
    const hi = endSec == null ? Infinity : Number(endSec);
    segments = segments.filter((s) => s.end >= lo && s.start <= hi);
  }

  return { segments, backend };
}
