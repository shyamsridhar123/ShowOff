/**
 * config.mjs
 *
 * Configuration layer for the /figureout skill. Reads the figureout .env file
 * and resolves effective settings, with environment variables overriding file
 * values. Deterministic, dependency-free Node ESM (builtins only).
 *
 * Named exports:
 *   readEnvFile(path) -> { KEY: val, ... }
 *     Parse a KEY=value .env file. Strips whitespace-preceded `# comment`
 *     tails, blank lines, and full-line comments. Returns {} if unreadable.
 *
 *   getConfig() -> {
 *     detail,          string   - one of DETAIL_MODES (default 'balanced')
 *     groqKey,         string|null
 *     openaiKey,       string|null
 *     whisperBackend,  'groq'|'openai'|null
 *     hasKey,          boolean
 *     configFile,      string|null - path of the .env used, if any
 *     setupComplete,   boolean
 *   }
 *   Env vars FIGUREOUT_DETAIL / GROQ_API_KEY / OPENAI_API_KEY override the file.
 *
 *   frameCap(detail) -> number|null
 *     transcript -> 50, efficient -> 50, balanced -> 100, token-burner -> null.
 *
 * Constants:
 *   CONFIG_DIR   - ~/.config/figureout
 *   CONFIG_FILE  - CONFIG_DIR + /.env
 *   DETAIL_MODES - ['transcript','efficient','balanced','token-burner']
 */

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const CONFIG_DIR = join(homedir(), '.config', 'figureout');
export const CONFIG_FILE = join(CONFIG_DIR, '.env');
export const DETAIL_MODES = ['transcript', 'efficient', 'balanced', 'token-burner'];

const DEFAULT_DETAIL = 'balanced';

const FRAME_CAPS = {
  transcript: 50,
  efficient: 50,
  balanced: 100,
  'token-burner': null,
};

// ---------------------------------------------------------------------------
// .env parsing
// ---------------------------------------------------------------------------

export function readEnvFile(path) {
  const out = {};
  if (!path || !existsSync(path)) return out;

  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return out;
  }

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const eq = line.indexOf('=');
    if (eq === -1) continue;

    const key = line.slice(0, eq).trim();
    if (!key) continue;

    // Strip a whitespace-preceded `# comment` tail from the value.
    let value = line.slice(eq + 1);
    const commentMatch = value.match(/\s+#.*$/);
    if (commentMatch) value = value.slice(0, commentMatch.index);
    value = value.trim();

    // Strip surrounding matching quotes if present.
    if (value.length >= 2) {
      const first = value[0];
      const last = value[value.length - 1];
      if ((first === '"' || first === "'") && first === last) {
        value = value.slice(1, -1);
      }
    }

    out[key] = value;
  }

  return out;
}

// ---------------------------------------------------------------------------
// Effective configuration
// ---------------------------------------------------------------------------

function pick(fileVals, key) {
  const fromEnv = process.env[key];
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv;
  const fromFile = fileVals[key];
  if (fromFile !== undefined && fromFile !== '') return fromFile;
  return null;
}

export function getConfig() {
  let configFile = null;
  if (existsSync(CONFIG_FILE)) {
    configFile = CONFIG_FILE;
  } else {
    const local = join(process.cwd(), '.env');
    if (existsSync(local)) configFile = local;
  }

  const fileVals = configFile ? readEnvFile(configFile) : {};

  let detail = pick(fileVals, 'FIGUREOUT_DETAIL') || DEFAULT_DETAIL;
  if (!DETAIL_MODES.includes(detail)) detail = DEFAULT_DETAIL;

  const groqKey = pick(fileVals, 'GROQ_API_KEY');
  const openaiKey = pick(fileVals, 'OPENAI_API_KEY');

  const whisperBackend = groqKey ? 'groq' : openaiKey ? 'openai' : null;
  const hasKey = Boolean(groqKey || openaiKey);

  const setupRaw = pick(fileVals, 'SETUP_COMPLETE');
  const setupComplete = String(setupRaw).toLowerCase() === 'true';

  return {
    detail,
    groqKey,
    openaiKey,
    whisperBackend,
    hasKey,
    configFile,
    setupComplete,
  };
}

// ---------------------------------------------------------------------------
// Frame budget cap per detail mode
// ---------------------------------------------------------------------------

export function frameCap(detail) {
  if (Object.prototype.hasOwnProperty.call(FRAME_CAPS, detail)) {
    return FRAME_CAPS[detail];
  }
  return FRAME_CAPS[DEFAULT_DETAIL];
}
