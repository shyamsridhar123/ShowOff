/**
 * setup.mjs
 *
 * Preflight checker and installer scaffold for the /figureout skill.
 * Dependency-free Node ESM (builtins only). Imports resolved settings from
 * config.mjs.
 *
 * CLI:
 *   node setup.mjs --check    Silent preflight. Exit codes:
 *                               0 ready, 2 missing binaries, 3 missing key,
 *                               4 missing both.
 *   node setup.mjs --json     Print JSON status:
 *                               { status, can_proceed, first_run,
 *                                 setup_complete, missing_binaries,
 *                                 whisper_backend, has_api_key, config_file,
 *                                 platform }
 *   node setup.mjs install    Scaffold ~/.config/figureout/.env (mode 0600),
 *                               print OS-specific install hints, mark
 *                               SETUP_COMPLETE=true.
 *
 * status values: ready | needs_install | needs_key | needs_install_and_key
 * Required binaries: ffmpeg, ffprobe, yt-dlp.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, delimiter, extname } from 'node:path';
import { CONFIG_DIR, CONFIG_FILE, getConfig } from './config.mjs';

const REQUIRED_BINARIES = ['ffmpeg', 'ffprobe', 'yt-dlp'];

const ENV_TEMPLATE = [
  '# figureout configuration',
  '# Set a Whisper provider key to enable audio transcription fallback.',
  '# Only extracted audio is ever uploaded, and only when captions are absent.',
  'GROQ_API_KEY=',
  'OPENAI_API_KEY=',
  'FIGUREOUT_DETAIL=balanced',
  'SETUP_COMPLETE=',
  '',
].join('\n');

// ---------------------------------------------------------------------------
// Binary probing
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

function probeBinaries() {
  const present = {};
  const missing = [];
  for (const bin of REQUIRED_BINARIES) {
    const ok = hasBinary(bin);
    present[bin] = ok;
    if (!ok) missing.push(bin);
  }
  return { present, missing };
}

// ---------------------------------------------------------------------------
// Status resolution
// ---------------------------------------------------------------------------

function resolveStatus() {
  const cfg = getConfig();
  const { missing } = probeBinaries();

  const missingBinaries = missing.length > 0;
  const missingKey = !cfg.hasKey;

  let status;
  if (missingBinaries && missingKey) status = 'needs_install_and_key';
  else if (missingBinaries) status = 'needs_install';
  else if (missingKey) status = 'needs_key';
  else status = 'ready';

  return {
    status,
    cfg,
    missing,
    canProceed: status === 'ready',
  };
}

// ---------------------------------------------------------------------------
// Install hints
// ---------------------------------------------------------------------------

function installHints(platform) {
  if (platform === 'win32') {
    return [
      'Install the required binaries on Windows:',
      '  ffmpeg (includes ffprobe):',
      '    winget install Gyan.FFmpeg',
      '    (or) scoop install ffmpeg',
      '  yt-dlp:',
      '    pip install -U yt-dlp',
      '    (or) winget install yt-dlp.yt-dlp',
      '    (or) scoop install yt-dlp',
    ];
  }
  if (platform === 'darwin') {
    return [
      'Install the required binaries on macOS (Homebrew):',
      '  brew install ffmpeg',
      '  brew install yt-dlp',
    ];
  }
  return [
    'Install the required binaries on Linux:',
    '  ffmpeg (includes ffprobe):',
    '    sudo apt-get install -y ffmpeg',
    '  yt-dlp:',
    '    pip install -U yt-dlp',
    '    (or) sudo apt-get install -y yt-dlp',
  ];
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

function cmdCheck() {
  const { status } = resolveStatus();
  const codes = {
    ready: 0,
    needs_install: 2,
    needs_key: 3,
    needs_install_and_key: 4,
  };
  process.exit(codes[status]);
}

function cmdJson() {
  const { status, cfg, missing, canProceed } = resolveStatus();
  const output = {
    status,
    can_proceed: canProceed,
    first_run: !cfg.setupComplete,
    setup_complete: cfg.setupComplete,
    missing_binaries: missing,
    whisper_backend: cfg.whisperBackend,
    has_api_key: cfg.hasKey,
    config_file: cfg.configFile,
    platform: process.platform,
  };
  process.stdout.write(JSON.stringify(output, null, 2) + '\n');
}

function cmdInstall() {
  const platform = process.platform;

  // Ensure the config directory exists before scaffolding the .env file.
  mkdirSync(CONFIG_DIR, { recursive: true });

  if (!existsSync(CONFIG_FILE)) {
    writeFileSync(CONFIG_FILE, ENV_TEMPLATE, { mode: 0o600 });
    process.stdout.write('Created config file: ' + CONFIG_FILE + '\n');
  } else {
    process.stdout.write('Config file already exists: ' + CONFIG_FILE + '\n');
  }

  const { missing } = probeBinaries();
  if (missing.length > 0) {
    process.stdout.write('\nMissing binaries: ' + missing.join(', ') + '\n');
    for (const line of installHints(platform)) {
      process.stdout.write(line + '\n');
    }
  } else {
    process.stdout.write('\nAll required binaries found on PATH.\n');
  }

  // Mark setup complete, preserving any existing user edits.
  let current;
  try {
    current = readFileSync(CONFIG_FILE, 'utf8');
  } catch {
    current = ENV_TEMPLATE;
  }
  let finalEnv;
  if (/^SETUP_COMPLETE=.*$/m.test(current)) {
    finalEnv = current.replace(/^SETUP_COMPLETE=.*$/m, 'SETUP_COMPLETE=true');
  } else {
    finalEnv = current.replace(/\n?$/, '\nSETUP_COMPLETE=true\n');
  }
  writeFileSync(CONFIG_FILE, finalEnv, { mode: 0o600 });
  process.stdout.write('\nSetup complete. Add a Whisper key to ' + CONFIG_FILE + ' to enable transcription.\n');
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

const arg = process.argv[2];

if (arg === '--check') {
  cmdCheck();
} else if (arg === '--json') {
  cmdJson();
} else if (arg === 'install') {
  cmdInstall();
} else {
  process.stdout.write(
    'Usage: node setup.mjs [--check | --json | install]\n'
  );
  process.exit(1);
}
