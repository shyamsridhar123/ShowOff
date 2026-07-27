#!/usr/bin/env node
/**
 * scripts/validate-skill.mjs
 *
 * Dependency-free validator for the ShowOff skill repository.
 * Exits nonzero on any failure.
 * Warnings are printed but do not cause a nonzero exit.
 *
 * Run:  node scripts/validate-skill.mjs
 *       npm run validate
 *       npm test
 */

import { readFileSync, existsSync, statSync, readdirSync } from 'fs';
import { execSync } from 'child_process';
import { resolve, dirname, extname, relative } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const SELF = resolve(ROOT, 'scripts', 'validate-skill.mjs');

let failures = 0;
let warnings = 0;

function fail(msg) {
  console.error('  [FAIL] ' + msg);
  failures++;
}

function warn(msg) {
  console.warn('  [WARN] ' + msg);
  warnings++;
}

function pass(msg) {
  console.log('  [pass] ' + msg);
}

function section(label) {
  console.log('\n--- ' + label + ' ---');
}

function rel(f) {
  return relative(ROOT, f);
}

/** Walk files recursively, skipping named directory entries. */
function walkFiles(dir, skipDirs) {
  const results = [];
  if (!existsSync(dir)) return results;
  for (const entry of readdirSync(dir)) {
    if (skipDirs.includes(entry)) continue;
    const full = resolve(dir, entry);
    const s = statSync(full);
    if (s.isDirectory()) results.push(...walkFiles(full, skipDirs));
    else results.push(full);
  }
  return results;
}

function readJson(p) {
  return JSON.parse(readFileSync(p, 'utf8'));
}

// ---------------------------------------------------------------------------
// 1. Required files
// ---------------------------------------------------------------------------
section('Required files');

// Per-skill definitions. Each skill validates its own required files,
// frontmatter name, templates-only mustache allowlist, and script syntax.
const SKILLS = [
  {
    name: 'showoff',
    required: [
      'skills/showoff/SKILL.md',
      'skills/showoff/references/orchestration.md',
      'skills/showoff/references/project-inspection.md',
      'skills/showoff/references/narrative.md',
      'skills/showoff/references/taste.md',
      'skills/showoff/references/media.md',
      'skills/showoff/references/composition.md',
      'skills/showoff/references/delivery.md',
      'skills/showoff/templates/showoff-plan.md',
      'skills/showoff/templates/composition-brief.md',
      'skills/showoff/scripts/project-context.mjs',
      'skills/showoff/scripts/validate-output.mjs',
    ],
  },
  {
    name: 'figureout',
    required: [
      'skills/figureout/SKILL.md',
      'skills/figureout/references/pipeline.md',
      'skills/figureout/references/transcription.md',
      'skills/figureout/references/setup.md',
      'skills/figureout/references/showoff-bridge.md',
      'skills/figureout/templates/analysis-report.md',
      'skills/figureout/scripts/project-context.mjs',
      'skills/figureout/scripts/config.mjs',
      'skills/figureout/scripts/setup.mjs',
      'skills/figureout/scripts/frames.mjs',
      'skills/figureout/scripts/transcribe.mjs',
      'skills/figureout/scripts/whisper.mjs',
      'skills/figureout/scripts/figureout.mjs',
      'skills/figureout/scripts/showoff-bridge.mjs',
    ],
  },
];

// Repo-wide required files (not tied to any single skill).
const REQUIRED = [
  'README.md',
  'LICENSE',
  'CONTRIBUTING.md',
  'SECURITY.md',
  '.gitignore',
  'package.json',
  'scripts/validate-skill.mjs',
  'scripts/test-runtime.mjs',
  'evals/evals.json',
  'docs/architecture.md',
  '.claude-plugin/plugin.json',
  '.claude-plugin/marketplace.json',
];

for (const f of REQUIRED) {
  if (existsSync(resolve(ROOT, f))) pass(f);
  else fail('Missing: ' + f);
}

for (const skill of SKILLS) {
  for (const f of skill.required) {
    if (existsSync(resolve(ROOT, f))) pass(f);
    else fail('Missing: ' + f);
  }
}

// ---------------------------------------------------------------------------
// 2. SKILL.md frontmatter and line count (per skill)
// ---------------------------------------------------------------------------
for (const skill of SKILLS) {
  section('SKILL.md (' + skill.name + ')');

  const SKILL_PATH = resolve(ROOT, 'skills', skill.name, 'SKILL.md');

  if (!existsSync(SKILL_PATH)) {
    warn('skills/' + skill.name + '/SKILL.md not present -- skipping SKILL.md checks');
    continue;
  }

  // Normalize line endings so Windows CRLF files parse correctly.
  const skillContent = readFileSync(SKILL_PATH, 'utf8').replace(/\r\n/g, '\n');
  const skillLines = skillContent.split('\n');

  if (skillLines.length <= 500) {
    pass('Line count: ' + skillLines.length);
  } else {
    fail('Exceeds 500 lines: ' + skillLines.length);
  }

  if (!skillContent.startsWith('---\n')) {
    fail('Missing YAML frontmatter opening ---');
  } else {
    const fmEnd = skillContent.indexOf('\n---\n', 4);
    if (fmEnd === -1) {
      fail('Missing YAML frontmatter closing ---');
    } else {
      const fm = skillContent.slice(4, fmEnd);

      const nameRe = new RegExp('^name:\\s*' + skill.name + '\\s*$', 'm');
      if (nameRe.test(fm)) {
        pass('frontmatter name: ' + skill.name);
      } else {
        fail('frontmatter missing "name: ' + skill.name + '"');
      }

      const descM = fm.match(/^description:\s*(.+)$/m);
      if (!descM) {
        fail('frontmatter missing description');
      } else {
        // Handle YAML block scalars (> or |): collect indented continuation lines.
        let descText = descM[1].trim();
        if (descText === '>' || descText === '|') {
          const descIdx = fm.indexOf('\ndescription:');
          const afterDesc = fm.slice(descIdx === -1 ? 0 : descIdx + 1);
          const blockLines = [];
          for (const line of afterDesc.split('\n').slice(1)) {
            if (/^\s+/.test(line)) blockLines.push(line.trim());
            else if (line.trim() === '') blockLines.push('');
            else break;
          }
          descText = blockLines.join(' ').trim();
        }
        if (descText.length < 30) {
          fail('frontmatter description too short to be trigger-rich (< 30 chars)');
        } else {
          pass('frontmatter description present (' + descText.length + ' chars)');
        }
      }

      // Accept either "triggers:" (standard) or "argument-hint:" (Claude Code skill format)
      if (/^triggers:/m.test(fm) || /^argument-hint:/m.test(fm)) {
        pass('frontmatter has trigger hints field');
      } else {
        fail('frontmatter missing triggers or argument-hint field');
      }
    }
  }

  // References inside SKILL.md must resolve to existing local paths
  section('SKILL.md local references (' + skill.name + ')');
  const refRe = /\[.*?\]\((?!https?:\/\/)([^)#\s]+)\)/g;
  let refMatch;
  let anyRef = false;
  while ((refMatch = refRe.exec(skillContent)) !== null) {
    anyRef = true;
    const refTarget = refMatch[1].trim();
    const refAbs = resolve(dirname(SKILL_PATH), refTarget);
    if (!existsSync(refAbs)) {
      fail('Broken reference in SKILL.md: ' + refTarget);
    } else {
      pass('Reference OK: ' + refTarget);
    }
  }
  if (!anyRef) pass('No local references found (nothing to check)');
}

// ---------------------------------------------------------------------------
// 3. JSON validity
// ---------------------------------------------------------------------------
section('JSON validity');

const JSON_FILES = [
  'package.json',
  'evals/evals.json',
  '.claude-plugin/plugin.json',
  '.claude-plugin/marketplace.json',
];

for (const f of JSON_FILES) {
  const p = resolve(ROOT, f);
  if (!existsSync(p)) {
    fail('Not found: ' + f);
    continue;
  }
  try {
    JSON.parse(readFileSync(p, 'utf8'));
    pass('Valid JSON: ' + f);
  } catch (e) {
    fail('Invalid JSON in ' + f + ': ' + e.message);
  }
}

// ---------------------------------------------------------------------------
// 4. Plugin version agreement
// ---------------------------------------------------------------------------
section('Plugin version agreement');

const pkgP = resolve(ROOT, 'package.json');
const plugP = resolve(ROOT, '.claude-plugin', 'plugin.json');
const markP = resolve(ROOT, '.claude-plugin', 'marketplace.json');

if (existsSync(pkgP) && existsSync(plugP) && existsSync(markP)) {
  const pkg = readJson(pkgP);
  const plug = readJson(plugP);
  const mark = readJson(markP);
  // marketplace.json carries the version per-plugin at plugins[0].version.
  const markVersion =
    mark && Array.isArray(mark.plugins) && mark.plugins[0]
      ? mark.plugins[0].version
      : undefined;
  const vs = {
    'package.json': pkg.version,
    'plugin.json': plug.version,
    'marketplace.json(plugins[0])': markVersion,
  };
  const unique = new Set(Object.values(vs));
  if (unique.size === 1 && pkg.version === '0.1.0') {
    pass('All versions agree: ' + pkg.version);
  } else if (unique.size === 1) {
    fail('Versions agree but are not 0.1.0: ' + pkg.version);
  } else {
    fail('Version mismatch: ' + JSON.stringify(vs));
  }
} else {
  fail('One or more manifest files missing -- cannot check version agreement');
}

// ---------------------------------------------------------------------------
// 5. Script syntax via node --check
// ---------------------------------------------------------------------------
section('Script syntax (node --check)');

const scriptFiles = walkFiles(resolve(ROOT, 'scripts'), []).filter(
  (f) => f.endsWith('.mjs') || f.endsWith('.js'),
);

const skillScriptFiles = [];
for (const skill of SKILLS) {
  const dir = resolve(ROOT, 'skills', skill.name);
  if (!existsSync(dir)) continue;
  skillScriptFiles.push(
    ...walkFiles(dir, ['node_modules']).filter(
      (f) => f.endsWith('.mjs') || f.endsWith('.js'),
    ),
  );
}

for (const f of [...scriptFiles, ...skillScriptFiles]) {
  try {
    execSync(`node --check "${f}"`, { stdio: 'pipe' });
    pass('Syntax OK: ' + rel(f));
  } catch (e) {
    const msg = e.stderr ? e.stderr.toString().trim() : e.message;
    fail('Syntax error in ' + rel(f) + ': ' + msg);
  }
}

// ---------------------------------------------------------------------------
// 6. No em dash (U+2014) in tracked text files
// ---------------------------------------------------------------------------
section('No em dash (U+2014) in text files');

const TEXT_EXTS = new Set(['.md', '.txt', '.json', '.mjs', '.js', '.ts', '.yaml', '.yml', '.sh']);
const EM_DASH = '\u2014';
const allFiles = walkFiles(ROOT, ['.git', 'node_modules', 'showoff-output', '.omc']);

let emDashFound = false;
for (const f of allFiles) {
  if (!TEXT_EXTS.has(extname(f))) continue;
  const content = readFileSync(f, 'utf8');
  if (content.includes(EM_DASH)) {
    fail('Em dash found in: ' + rel(f));
    emDashFound = true;
  }
}
if (!emDashFound) pass('No em dashes found');

// ---------------------------------------------------------------------------
// 7. No unfilled placeholder content
//    - TODO / TBD / FIXME / PLACEHOLDER are rejected everywhere (except SELF).
//    - Mustache {{TOKEN}} markers are documented template syntax and are
//      allowed ONLY under skills/showoff/templates/. Anywhere else they mean
//      an unfilled placeholder leaked into a shipped file.
//    This validator file is excluded to avoid false positives on its own
//    pattern definitions.
// ---------------------------------------------------------------------------
section('No placeholder content');

// Patterns are constructed from parts so this file does not trigger itself.
const _T = 'T', _O = 'O', _D = 'D', _B = 'B', _F = 'F', _I = 'I', _X = 'X', _M = 'M', _E = 'E';
const BAD_PATTERNS = [
  { re: new RegExp('\\b' + _T + _O + _D + _O + '\\b'), label: _T + _O + _D + _O },
  { re: new RegExp('\\b' + _T + _B + _D + '\\b'), label: _T + _B + _D },
  { re: new RegExp('\\bPLACEHOLDER\\b'), label: 'PLACEHOLDER' },   // all-caps only; lowercase is legitimate docs text
  { re: new RegExp('\\b' + _F + _I + _X + _M + _E + '\\b'), label: _F + _I + _X + _M + _E },
];

const TEMPLATES_DIRS = SKILLS.map((s) => resolve(ROOT, 'skills', s.name, 'templates'));
const MUSTACHE_RE = /\{\{[^}]+\}\}/;

let badFound = false;
for (const f of allFiles) {
  if (f === SELF) continue; // Skip this validator -- patterns appear in its own source
  if (!TEXT_EXTS.has(extname(f))) continue;
  const content = readFileSync(f, 'utf8');
  for (const { re, label } of BAD_PATTERNS) {
    if (re.test(content)) {
      fail(label + ' found in: ' + rel(f));
      badFound = true;
    }
  }
  // Mustache markers are only allowed inside a skill's own templates directory.
  const inTemplates = TEMPLATES_DIRS.some((dir) => f.startsWith(dir));
  if (!inTemplates && MUSTACHE_RE.test(content)) {
    fail('Unfilled {{token}} placeholder outside templates in: ' + rel(f));
    badFound = true;
  }
}
if (!badFound) pass('No placeholder content found');

// ---------------------------------------------------------------------------
// 7b. No obsolete flags or output names
//    The canonical contract renamed/removed several flags and output names.
//    None may survive anywhere in the repository. Tokens are built from
//    fragments so this validator's own source does not match them, and SELF
//    is excluded from the scan for the same reason.
// ---------------------------------------------------------------------------
section('No obsolete flags or output names');

const DD = '-' + '-';
const OBSOLETE = [
  // flags
  { re: new RegExp(DD + 'url\\b'), label: DD + 'url' },
  { re: new RegExp(DD + 'pr\\b'), label: DD + 'pr' },
  { re: new RegExp(DD + 'files\\b'), label: DD + 'files' },
  { re: new RegExp(DD + 'vertical\\b'), label: DD + 'vertical' },
  { re: new RegExp(DD + 'narrate\\b'), label: DD + 'narrate' },
  { re: new RegExp(DD + 'output\\b'), label: DD + 'output' },
  { re: new RegExp(DD + 'rerun\\b'), label: DD + 'rerun' },
  { re: new RegExp(DD + 'approve' + '-media\\b'), label: DD + 'approve-media' },
  { re: new RegExp(DD + 'no' + '-media\\b'), label: DD + 'no-media' },
  // output names (labels are fragment-built so a literal token scan stays clean)
  { re: new RegExp('showoff' + '-outputs\\b'), label: 'showoff' + '-outputs' },
  { re: new RegExp('renders' + '\\/'), label: 'renders' + '/' },
  { re: new RegExp('showcase' + '\\.mp4'), label: 'showcase' + '.mp4' },
  { re: new RegExp('poster' + '\\.png'), label: 'poster' + '.png' },
  { re: new RegExp('(?<![\\w-])plan' + '\\.md'), label: 'plan' + '.md (bare)' },
  { re: new RegExp('share' + '-copy' + '\\.txt'), label: 'share' + '-copy' + '.txt' },
  // misleading privacy claims
  { re: new RegExp('local' + '_only'), label: 'local' + '_only' },
  { re: new RegExp('all processing ' + 'is local', 'i'), label: 'all processing ' + 'is local' },
  { re: new RegExp('no data ' + 'leaves', 'i'), label: 'no data ' + 'leaves' },
];

let obsoleteFound = false;
for (const f of allFiles) {
  if (f === SELF) continue; // validator holds the fragment-built test data
  if (!TEXT_EXTS.has(extname(f))) continue;
  const content = readFileSync(f, 'utf8');
  for (const { re, label } of OBSOLETE) {
    if (re.test(content)) {
      fail('Obsolete token "' + label + '" found in: ' + rel(f));
      obsoleteFound = true;
    }
  }
}
if (!obsoleteFound) pass('No obsolete flags or output names found');

// ---------------------------------------------------------------------------
// 8. No source-brand leakage in skill files
//    The README acknowledgment is the only allowed reference to the source
//    project. Skill implementation files must not reproduce its phrasing.
// ---------------------------------------------------------------------------
section('Source-brand leakage in skill files');

// Constructed to avoid triggering the check on this file itself.
const LEAK_RE = new RegExp('latent' + '[-_]?' + 'spaces' + '\\/' + 'brag', 'i');
let leakFound = false;
let anySkillDir = false;
for (const skill of SKILLS) {
  const SKILL_DIR = resolve(ROOT, 'skills', skill.name);
  if (!existsSync(SKILL_DIR)) {
    warn('skills/' + skill.name + ' not present -- skipping leakage check');
    continue;
  }
  anySkillDir = true;
  const skillFiles = walkFiles(SKILL_DIR, ['node_modules']);
  for (const f of skillFiles) {
    if (!TEXT_EXTS.has(extname(f))) continue;
    if (LEAK_RE.test(readFileSync(f, 'utf8'))) {
      fail('Source-brand reference in skill file: ' + rel(f));
      leakFound = true;
    }
  }
}
if (anySkillDir && !leakFound) pass('No source-brand leakage in skill files');

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
console.log('\n' + '='.repeat(60));
console.log('ShowOff validator -- ' + new Date().toISOString().slice(0, 10));
console.log('  failures : ' + failures);
console.log('  warnings : ' + warnings);
console.log('='.repeat(60));

if (failures > 0) {
  console.error('\nValidation FAILED. Fix all failures before committing.');
  process.exit(1);
} else if (warnings > 0) {
  console.log('\nValidation passed with ' + warnings + ' warning(s).');
} else {
  console.log('\nAll checks passed.');
}
