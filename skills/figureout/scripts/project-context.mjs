/**
 * project-context.mjs
 *
 * Emits compact JSON describing the current working directory for use as
 * dynamic context in the /figureout skill. Deterministic, dependency-free
 * Node ESM (builtins only).
 *
 * Output schema:
 *   cwd              string   - absolute path of process.cwd()
 *   platform         string   - process.platform ("win32", "darwin", "linux", ...)
 *   pathSep          string   - platform path separator
 *   binaries         object   - { ffmpeg:bool, ffprobe:bool, ytdlp:bool }
 *   whisper          object   - { backend:'groq'|'openai'|null, hasKey:bool }
 *   setupComplete    boolean  - whether setup has been marked complete
 *   existingOutputs  object   - info about prior figureout-output runs
 *                               { root, runCount, runs[] }
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join, isAbsolute, delimiter, extname } from 'node:path';
import { getConfig } from './config.mjs';

const cwd = process.cwd();
const platform = process.platform;
const pathSep = platform === 'win32' ? '\\' : '/';

// ---------------------------------------------------------------------------
// Required external binaries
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

function hasBinary(bin) {
  const resolved = resolveBinary(bin);
  for (const flag of ['-version', '--version']) {
    try {
      const result = spawnSync(resolved, [flag], {
        encoding: 'utf8',
        windowsHide: true,
      });
      if (!result.error && result.status === 0) return true;
    } catch {
      // try next flag
    }
  }
  return false;
}

const binaries = {
  ffmpeg: hasBinary('ffmpeg'),
  ffprobe: hasBinary('ffprobe'),
  ytdlp: hasBinary('yt-dlp'),
};

// ---------------------------------------------------------------------------
// Whisper / setup state from config
// ---------------------------------------------------------------------------

const cfg = getConfig();

const whisper = {
  backend: cfg.whisperBackend,
  hasKey: cfg.hasKey,
};

const setupComplete = cfg.setupComplete;

// ---------------------------------------------------------------------------
// Existing figureout-output runs
// ---------------------------------------------------------------------------

const outputsRoot = join(cwd, 'figureout-output');
let existingRuns = [];

if (existsSync(outputsRoot)) {
  try {
    existingRuns = readdirSync(outputsRoot)
      .filter((entry) => /^\d{8}-\d{6}$/.test(entry))
      .sort()
      .reverse();
  } catch {
    // Non-fatal: leave existingRuns empty
  }
}

// ---------------------------------------------------------------------------
// Emit
// ---------------------------------------------------------------------------

const output = {
  cwd,
  platform,
  pathSep,
  binaries,
  whisper,
  setupComplete,
  existingOutputs: {
    root: existsSync(outputsRoot) ? outputsRoot : null,
    runCount: existingRuns.length,
    runs: existingRuns.slice(0, 5),
  },
};

process.stdout.write(JSON.stringify(output, null, 2) + '\n');
