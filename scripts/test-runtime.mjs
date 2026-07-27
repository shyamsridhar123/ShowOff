#!/usr/bin/env node
/**
 * scripts/test-runtime.mjs
 *
 * Runtime tests for the ShowOff skill scripts (requires FFmpeg >= 6.0).
 *
 * Exercises:
 *   skills/showoff/scripts/project-context.mjs
 *   skills/showoff/scripts/validate-output.mjs
 *
 * across the canonical pipeline states:
 *   cold, planned, complete, malformed-manifest, falsely-claimed gate,
 *   narration-missing-captions, plan-missing-sections, canonical-gate-aliases,
 *   poster-frame-zero-mismatch
 *
 * All fixtures are created under a temporary directory inside the repository
 * (never /tmp) and removed on completion. Exits nonzero on any assertion
 * failure.
 *
 * External dependency: FFmpeg >= 6.0 must be on PATH. Media fixtures for
 * cases expected to reach done are generated with FFmpeg (64x64 H.264 MP4
 * from lavfi color and a frame-0 JPEG). The mismatch test creates a video
 * of one color and a poster of another color; validate-output must reject it.
 *
 * Run:  node scripts/test-runtime.mjs
 */

import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

const PROJECT_CONTEXT = resolve(ROOT, 'skills', 'showoff', 'scripts', 'project-context.mjs');
const VALIDATE_OUTPUT = resolve(ROOT, 'skills', 'showoff', 'scripts', 'validate-output.mjs');

const TMP_ROOT = resolve(ROOT, '.test-runtime-tmp-' + process.pid);

let failures = 0;

function ok(msg) {
  console.log('  [pass] ' + msg);
}
function bad(msg) {
  console.error('  [FAIL] ' + msg);
  failures++;
}
function section(label) {
  console.log('\n--- ' + label + ' ---');
}

/** Run a node script; return { status, stdout }. Never throws on nonzero exit. */
function runNode(scriptPath, args, cwd) {
  try {
    const stdout = execFileSync('node', [scriptPath, ...args], {
      cwd: cwd || ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, stdout };
  } catch (e) {
    return {
      status: typeof e.status === 'number' ? e.status : 1,
      stdout: (e.stdout ? e.stdout.toString() : '') + (e.stderr ? e.stderr.toString() : ''),
    };
  }
}

function mkdirp(p) {
  mkdirSync(p, { recursive: true });
}
function write(p, content) {
  mkdirp(dirname(p));
  writeFileSync(p, content, 'utf8');
}

// ---------------------------------------------------------------------------
// Canonical plan content: all required ## sections, checked Gate 3 Review,
// and Preflight Result with B8 and B9 checked.
// ---------------------------------------------------------------------------
const CANONICAL_PLAN = `\
# ShowOff Plan

## Config
- source: ./fixture
- tone: professional
- format: landscape
- duration_s: 25

## Narrative
Hook: This fixture project demonstrates the validation pipeline.

3-beat arc:
1. Problem: Build scripts need clear, verifiable validation.
2. Solution: validate-output.mjs checks every artifact against the contract.
3. Proof: All tests pass and exit 0.

## Visual Assets
| File | Score | Type |
|------|-------|------|
| fixture/screenshot.png | 2 | screenshot |

## Proof Audit
| Claim | Source | Status |
|-------|--------|--------|
| Tests pass | scripts/test-runtime.mjs | PASS |

## Taste
Design read: Clean, minimal, professional palette.
DESIGN_VARIANCE: 3
MOTION_INTENSITY: 3
VISUAL_DENSITY: 3

## Scene Breakdown
| Scene | Duration | Content | Evidence Source |
|-------|----------|---------|-----------------|
| Intro | 5s | Title card | README.md |
| Demo | 15s | Pipeline flow | scripts/ |
| Close | 5s | Summary | README.md |

## Media Opportunities
No external media requested (fixture run).

## Preflight Result
| Item | Status |
|------|--------|
| [x] B1 All evidence is from the real project | PASS |
| [x] B2 No unsourced factual claims in on-screen text | PASS |
| [x] B3 All text overlays pass WCAG AA contrast | PASS |
| [x] B4 No pure black or pure white | PASS |
| [x] B5 No default purple gradient backgrounds | PASS |
| [x] B6 No neon glow on text elements | PASS |
| [x] B7 No generic SaaS filler copy | PASS |
| [x] B8 npx hyperframes check returns zero errors | PASS |
| [x] B9 Preview approved by caller | PASS |
| [x] B10 Narration off; captions not required | PASS |

## Gate 3 Review
- [x] Hook names a concrete user benefit; no vague adjectives.
- [x] Every on-screen text claim appears in evidence-dossier.md with a source path.
- [x] Total duration fits within --duration (clamped to 10-90 s).
- [x] Visual Assets section lists at least one real on-disk file, OR --media none.
- [x] Proof Audit has zero UNVERIFIED rows in any text that will be visible on screen.
`;

// ---------------------------------------------------------------------------
// Partial plan: all required ## sections present, but Gate 3 Review has no
// checklist items and Preflight Result has no B8/B9 checked entries.
// Simulates a plan written but not yet reviewed/preflight-run.
// ---------------------------------------------------------------------------
const PARTIAL_PLAN = `\
# ShowOff Plan

## Config
- source: ./fixture
- tone: professional

## Narrative
Hook: ...

## Visual Assets
| File | Score |
|------|-------|
| placeholder.png | 2 |

## Proof Audit
| Claim | Source | Status |
|-------|--------|--------|
| ... | README.md | PASS |

## Taste
Design read: professional.

## Scene Breakdown
| Scene | Duration |
|-------|----------|
| Intro | 5s |

## Media Opportunities
None identified at this stage.

## Preflight Result
(preflight not yet run)

## Gate 3 Review
(review not yet run)
`;

// ---------------------------------------------------------------------------
// Canonical manifest: exact delivery.md schema with all required fields,
// string schema_version, 64-char hex brief_hash, nonempty evidence_sources,
// and canonical gate names (handoff, share-copy).
// ---------------------------------------------------------------------------
function fullManifest(overrides) {
  const base = {
    schema_version: '1',
    showoff_version: '0.1.0',
    produced_at: '2026-07-21T10:08:00Z',
    project: {
      subject: 'ShowOff fixture project',
      source: './fixture',
      route: 'general-video',
    },
    config: {
      tone: 'professional',
      format: 'landscape',
      duration_s: 25,
      audience: 'general',
      goal: 'demo',
      title: 'Fixture Project',
    },
    dials: {
      DESIGN_VARIANCE: 3,
      MOTION_INTENSITY: 3,
      VISUAL_DENSITY: 3,
    },
    design_read: 'Clean minimal neutral palette',
    narration: false,
    outputs: {
      video: 'showoff.mp4',
      thumbnail: 'showoff.jpg',
      plan: 'showoff-plan.md',
      brief: 'composition-brief.md',
      share_copy: 'share-copy.md',
      captions: null,
      transcript: null,
    },
    gates: {
      evidence: 'pass',
      plan: 'pass',
      review: 'pass',
      handoff: 'pass',
      check: 'pass',
      preview: 'pass',
      render: 'pass',
      poster: 'pass',
      'share-copy': 'pass',
      manifest: 'pass',
      narration: 'pass',
    },
    reproducibility: {
      hyperframes_version: '1.0.0',
      brief_hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      evidence_sources: [
        { path: './fixture/README.md', type: 'document', captured_at: '2026-07-21T10:00:00Z' },
      ],
    },
    media_assets: [],
    claims: [],
    external_services_used: [],
    published: false,
  };
  return JSON.stringify(Object.assign({}, base, overrides || {}), null, 2);
}

// Create a complete run directory with the canonical plan and all required files.
// Real media fixtures are generated with FFmpeg (64x64 H.264 MP4 + frame-0 JPEG)
// so that the poster frame-zero MAE check in validate-output.mjs passes.
function makeCompleteRun(runDir, manifestJson) {
  write(join(runDir, 'evidence-dossier.md'), '# Evidence\n\nVerified findings.\n');
  write(join(runDir, 'showoff-plan.md'), CANONICAL_PLAN);
  write(join(runDir, 'composition-brief.md'), '# Composition Brief\n\nDetails.\n');
  write(join(runDir, 'composition', 'BRIEF.md'), '# HyperFrames Brief\n');
  generateMediaFixtures(runDir);
  write(join(runDir, 'share-copy.md'), '# Share Copy\n\nPost text.\n');
  write(join(runDir, 'showoff-manifest.json'), manifestJson);
}

/**
 * Generate real media fixtures using FFmpeg:
 *   showoff.mp4  -- 64x64 blue H.264 MP4, 1 second at 1 fps (lavfi color source)
 *   showoff.jpg  -- frame 0 of showoff.mp4, quality 2 JPEG
 * Both are written directly into dir. The poster MAE against the video frame 0
 * is well within POSTER_MAE_THRESHOLD (3.0) because the JPEG was derived from
 * the exact same frame.
 */
function generateMediaFixtures(dir) {
  execFileSync('ffmpeg', [
    '-f', 'lavfi', '-i', 'color=c=blue:size=64x64:rate=1',
    '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-y', join(dir, 'showoff.mp4'),
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  execFileSync('ffmpeg', [
    '-i', join(dir, 'showoff.mp4'),
    '-vframes', '1', '-q:v', '2',
    '-y', join(dir, 'showoff.jpg'),
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function parseState(stdout) {
  try {
    return JSON.parse(stdout);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
try {
  mkdirp(TMP_ROOT);

  // -------------------------------------------------------------------------
  // FFmpeg availability check (required for media fixture generation and for
  // the poster frame-zero MAE check inside validate-output.mjs).
  // -------------------------------------------------------------------------
  {
    try {
      execFileSync('ffmpeg', ['-version'], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      console.error('[FAIL] FFmpeg is required for runtime tests but was not found on PATH.');
      console.error('       Install FFmpeg >= 6.0 and add it to PATH, then re-run.');
      process.exit(1);
    }
  }

  // -------------------------------------------------------------------------
  // 1. cold
  // -------------------------------------------------------------------------
  section('cold');
  {
    const proj = join(TMP_ROOT, 'cold', 'project');
    write(join(proj, 'index.js'), 'console.log("hi");\n');

    // project-context on a project with no prior outputs
    const pc = runNode(PROJECT_CONTEXT, [], proj);
    const ctx = parseState(pc.stdout);
    if (pc.status === 0 && ctx && ctx.existingOutputs && ctx.existingOutputs.runCount === 0) {
      ok('project-context: valid JSON, runCount 0');
    } else {
      bad('project-context cold: status=' + pc.status + ' stdout=' + pc.stdout.slice(0, 200));
    }

    // validate-output on an empty run dir => state cold, exit 0
    const runDir = join(proj, 'showoff-output', '20260721-100000');
    mkdirp(runDir);
    const vo = runNode(VALIDATE_OUTPUT, [runDir], ROOT);
    const st = parseState(vo.stdout);
    if (vo.status === 0 && st && st.state === 'cold' && st.valid === true) {
      ok('validate-output: empty run => state cold, exit 0');
    } else {
      bad('validate-output cold: status=' + vo.status + ' state=' + (st && st.state));
    }
  }

  // -------------------------------------------------------------------------
  // 2. planned -- all required headings present, preflight/review not yet run
  // -------------------------------------------------------------------------
  section('planned');
  {
    const proj = join(TMP_ROOT, 'planned', 'project');
    const runDir = join(proj, 'showoff-output', '20260721-101000');
    write(join(runDir, 'evidence-dossier.md'), '# Evidence\n\nFindings.\n');
    // Use the partial plan: all 9 required headings present but Gate 3 Review
    // and Preflight B8/B9 not yet completed -- these become warnings, not errors.
    write(join(runDir, 'showoff-plan.md'), PARTIAL_PLAN);

    const vo = runNode(VALIDATE_OUTPUT, [runDir], ROOT);
    const st = parseState(vo.stdout);
    if (vo.status === 0 && st && st.state === 'has-plan' && st.warnings.length > 0) {
      ok('validate-output: evidence+plan => state has-plan, warnings present, exit 0');
    } else {
      bad('validate-output planned: status=' + vo.status + ' state=' + (st && st.state) +
        ' errors=' + JSON.stringify(st && st.errors));
    }

    // project-context should now see one existing run
    const pc = runNode(PROJECT_CONTEXT, [], proj);
    const ctx = parseState(pc.stdout);
    if (pc.status === 0 && ctx && ctx.existingOutputs.runCount === 1) {
      ok('project-context: detects one existing run');
    } else {
      bad('project-context planned: runCount=' + (ctx && ctx.existingOutputs && ctx.existingOutputs.runCount));
    }
  }

  // -------------------------------------------------------------------------
  // 3. complete -- canonical manifest + plan; all gates pass; state done
  // Also verifies canonical gate aliases (handoff->composition, share-copy->share)
  // do not cause false rejections.
  // -------------------------------------------------------------------------
  section('complete');
  {
    const runDir = join(TMP_ROOT, 'complete', 'showoff-output', '20260721-102000');
    makeCompleteRun(runDir, fullManifest());

    const vo = runNode(VALIDATE_OUTPUT, [runDir], ROOT);
    const st = parseState(vo.stdout);
    if (vo.status === 0 && st && st.state === 'done' && st.valid === true && st.errors.length === 0) {
      ok('validate-output: full layout => state done, exit 0');
    } else {
      bad('validate-output complete: status=' + vo.status + ' state=' + (st && st.state) +
        ' errors=' + JSON.stringify(st && st.errors));
    }
  }

  // -------------------------------------------------------------------------
  // 4. malformed manifest
  // -------------------------------------------------------------------------
  section('malformed manifest');
  {
    const runDir = join(TMP_ROOT, 'malformed', 'showoff-output', '20260721-103000');
    makeCompleteRun(runDir, '{ this is not valid json ');

    const vo = runNode(VALIDATE_OUTPUT, [runDir], ROOT);
    const st = parseState(vo.stdout);
    if (vo.status === 1 && st && st.state === 'broken' && st.errors.length > 0) {
      ok('validate-output: invalid manifest JSON => state broken, exit 1');
    } else {
      bad('validate-output malformed: status=' + vo.status + ' state=' + (st && st.state));
    }
  }

  // -------------------------------------------------------------------------
  // 4b. falsely-claimed gate: canonical plan + all files except poster,
  // manifest claims poster passed -> cross-check must reject it.
  // -------------------------------------------------------------------------
  section('falsely-claimed gate');
  {
    const runDir = join(TMP_ROOT, 'false-gate', 'showoff-output', '20260721-103500');
    write(join(runDir, 'evidence-dossier.md'), '# Evidence\n\nFacts.\n');
    write(join(runDir, 'showoff-plan.md'), CANONICAL_PLAN);
    write(join(runDir, 'composition-brief.md'), '# Composition Brief\n\nDetails.\n');
    write(join(runDir, 'composition', 'BRIEF.md'), '# HyperFrames Brief\n');
    write(join(runDir, 'showoff.mp4'), 'FAKE');
    write(join(runDir, 'share-copy.md'), '# Share Copy\n\nPost text.\n');
    // No showoff.jpg -- manifest still claims poster passed
    write(join(runDir, 'showoff-manifest.json'), fullManifest());

    const vo = runNode(VALIDATE_OUTPUT, [runDir], ROOT);
    const st = parseState(vo.stdout);
    const claimsError = st && st.errors.some((e) => /poster/.test(e));
    if (vo.status === 1 && claimsError) {
      ok('validate-output: manifest claims poster pass but missing => exit 1');
    } else {
      bad('validate-output false-gate: status=' + vo.status + ' errors=' + JSON.stringify(st && st.errors));
    }
  }

  // -------------------------------------------------------------------------
  // 5. narration missing captions: narration:true in manifest, no captions files
  // -------------------------------------------------------------------------
  section('narration missing captions');
  {
    const runDir = join(TMP_ROOT, 'narration', 'showoff-output', '20260721-104000');
    makeCompleteRun(runDir, fullManifest({ narration: true }));
    // Deliberately omit captions.vtt and transcript.md.
    // narration:true with captions:null in outputs fails manifest validation,
    // and the narration gate catches missing files -- either produces capError.

    const vo = runNode(VALIDATE_OUTPUT, [runDir], ROOT);
    const st = parseState(vo.stdout);
    const capError = st && st.errors.some((e) => /captions/.test(e));
    if (vo.status === 1 && capError) {
      ok('validate-output: narration true but no captions => exit 1');
    } else {
      bad('validate-output narration: status=' + vo.status + ' errors=' + JSON.stringify(st && st.errors));
    }
  }

  // -------------------------------------------------------------------------
  // 6. plan missing required sections: present plan without required headings
  // must exit 1 and report the plan gate broken.
  // -------------------------------------------------------------------------
  section('plan missing required sections');
  {
    const runDir = join(TMP_ROOT, 'plan-missing', 'showoff-output', '20260721-105000');
    write(join(runDir, 'evidence-dossier.md'), '# Evidence\n\nFacts.\n');
    // Plan exists but omits most required ## headings
    write(join(runDir, 'showoff-plan.md'), '# Showoff Plan\n\n## Scene Breakdown\nBeat 1.\n');

    const vo = runNode(VALIDATE_OUTPUT, [runDir], ROOT);
    const st = parseState(vo.stdout);
    const planError = st && st.errors.some((e) => /sections|headings|Narrative|Config/i.test(e));
    if (vo.status === 1 && st && st.state === 'broken' && planError) {
      ok('validate-output: plan missing required sections => state broken, exit 1');
    } else {
      bad('validate-output plan-missing: status=' + vo.status + ' state=' + (st && st.state) +
        ' errors=' + JSON.stringify(st && st.errors));
    }
  }

  // -------------------------------------------------------------------------
  // 7. canonical gate aliases: complete run using documented manifest gate
  // names (handoff, share-copy) must pass without false rejection.
  // This is a targeted verification of the alias map; test 3 (complete) also
  // covers it implicitly.
  // -------------------------------------------------------------------------
  section('canonical gate aliases');
  {
    const runDir = join(TMP_ROOT, 'gate-aliases', 'showoff-output', '20260721-106000');
    // Use the canonical manifest which has handoff (-> composition) and
    // share-copy (-> share) as gate names; both should resolve correctly.
    makeCompleteRun(runDir, fullManifest());

    const vo = runNode(VALIDATE_OUTPUT, [runDir], ROOT);
    const st = parseState(vo.stdout);
    const hasAliasFalseReject =
      st && st.errors.some((e) => /share.copy|handoff/i.test(e));
    if (vo.status === 0 && st && st.state === 'done' && !hasAliasFalseReject) {
      ok('validate-output: canonical gate names (handoff, share-copy) accepted, state done');
    } else {
      bad('validate-output gate-aliases: status=' + vo.status + ' state=' + (st && st.state) +
        ' errors=' + JSON.stringify(st && st.errors));
    }
  }

  // -------------------------------------------------------------------------
  // 8. poster frame-zero mismatch: video is one solid color, poster is a
  // different solid color. validate-output must return broken/exit-1 and
  // include a frame-zero mismatch error. This guards against the false-positive
  // where a later settled frame (e.g. -ss 3.5) passes as the poster.
  // -------------------------------------------------------------------------
  section('poster frame-zero mismatch');
  {
    const runDir = join(TMP_ROOT, 'mismatch', 'showoff-output', '20260721-107000');
    write(join(runDir, 'evidence-dossier.md'), '# Evidence\n\nVerified findings.\n');
    write(join(runDir, 'showoff-plan.md'), CANONICAL_PLAN);
    write(join(runDir, 'composition-brief.md'), '# Composition Brief\n\nDetails.\n');
    write(join(runDir, 'composition', 'BRIEF.md'), '# HyperFrames Brief\n');
    // Video: solid blue; Poster: solid red -- deliberately mismatched so MAE >> 3.0.
    execFileSync('ffmpeg', [
      '-f', 'lavfi', '-i', 'color=c=blue:size=64x64:rate=1',
      '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-y', join(runDir, 'showoff.mp4'),
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    execFileSync('ffmpeg', [
      '-f', 'lavfi', '-i', 'color=c=red:size=64x64:rate=1',
      '-vframes', '1', '-q:v', '2',
      '-y', join(runDir, 'showoff.jpg'),
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    write(join(runDir, 'share-copy.md'), '# Share Copy\n\nPost text.\n');
    write(join(runDir, 'showoff-manifest.json'), fullManifest());

    const vo = runNode(VALIDATE_OUTPUT, [runDir], ROOT);
    const st = parseState(vo.stdout);
    const posterMismatch = st && st.errors.some((e) => /mismatch|frame.zero|MAE/i.test(e));
    if (vo.status === 1 && st && st.state === 'broken' && posterMismatch) {
      ok('validate-output: mismatched poster (red vs blue) => broken, frame-zero mismatch error');
    } else {
      bad('validate-output mismatch: status=' + vo.status + ' state=' + (st && st.state) +
        ' errors=' + JSON.stringify(st && st.errors));
    }
  }

  // -------------------------------------------------------------------------
  // 9. figureout smoke: project-context and setup emit valid JSON with the
  // documented top-level keys. These require neither network access nor a
  // Whisper key, and do not depend on ffmpeg being present.
  // -------------------------------------------------------------------------
  section('figureout smoke');
  {
    const FIG_PROJECT_CONTEXT = resolve(
      ROOT, 'skills', 'figureout', 'scripts', 'project-context.mjs',
    );
    const FIG_SETUP = resolve(ROOT, 'skills', 'figureout', 'scripts', 'setup.mjs');

    const proj = join(TMP_ROOT, 'figureout', 'project');
    mkdirp(proj);

    // project-context.mjs emits { cwd, platform, binaries, existingOutputs, ... }
    const pc = runNode(FIG_PROJECT_CONTEXT, [], proj);
    const ctx = parseState(pc.stdout);
    if (
      pc.status === 0 && ctx &&
      typeof ctx.cwd === 'string' &&
      typeof ctx.platform === 'string' &&
      ctx.binaries && typeof ctx.binaries === 'object' &&
      ctx.existingOutputs && typeof ctx.existingOutputs === 'object'
    ) {
      ok('figureout project-context: valid JSON with cwd, platform, binaries, existingOutputs');
    } else {
      bad('figureout project-context: status=' + pc.status + ' stdout=' + pc.stdout.slice(0, 200));
    }

    // setup.mjs --json emits { status, ... } and exits 0.
    const su = runNode(FIG_SETUP, ['--json'], proj);
    const setupState = parseState(su.stdout);
    if (su.status === 0 && setupState && typeof setupState.status === 'string') {
      ok('figureout setup --json: exit 0, JSON with status field (' + setupState.status + ')');
    } else {
      bad('figureout setup --json: status=' + su.status + ' stdout=' + su.stdout.slice(0, 200));
    }
  }
} finally {
  try {
    rmSync(TMP_ROOT, { recursive: true, force: true });
  } catch {
    // best effort cleanup
  }
}

// ---------------------------------------------------------------------------
console.log('\n' + '='.repeat(60));
console.log('ShowOff runtime tests');
console.log('  failures : ' + failures);
console.log('='.repeat(60));

if (failures > 0) {
  console.error('\nRuntime tests FAILED.');
  process.exit(1);
}
console.log('\nAll runtime tests passed.');
