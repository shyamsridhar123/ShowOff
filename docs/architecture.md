# ShowOff Architecture

This document describes the design of the `/showoff` skill for contributors. It is the
architectural companion to `skills/showoff/SKILL.md` and the reference files under
`skills/showoff/references/`. Where this document and those files disagree, the skill files
win; this document is kept in sync with them.

All diagrams are ASCII only.

---

## Execution mode

The main orchestrator runs inline so media and preview approval prompts reach the user.
Only the five read-only research lanes run as Agent subagents. Installing with `npx skills`
exposes `/showoff`; installing as a Claude Code plugin exposes `/showoff:showoff`.

---

## Overview

```
+-------------------------------------------------------------------+
|                        /showoff invoked                           |
+-------------------------------------------------------------------+
                              |
                              v
+-------------------------------------------------------------------+
|                        State Sensor                               |
|  scripts/project-context.mjs (source) + validate-output.mjs (run) |
|  Emits:   state label, which lanes are stale, run directory       |
+-------------------------------------------------------------------+
                              |
                              v
+-------------------------------------------------------------------+
|          Worker lanes (read-only researchers, parallel)           |
|  evidence-investigator  product-narrator  visual-curator          |
|  proof-auditor          taste-director                            |
|  Each reads the source directly and RETURNS findings.             |
|  No lane writes any file. No lane reads another lane's output.     |
+-------------------------------------------------------------------+
                              |
                              v
+-------------------------------------------------------------------+
|                 Orchestrator reconciliation                       |
|  Verifies every claim, drops UNVERIFIED, resolves conflicts.      |
|  WRITES evidence-dossier.md, then showoff-plan.md.                |
+-------------------------------------------------------------------+
                   |                       |
                  pass                    fail
                   |                       |
                   |           +-----------------------+
                   |           |     Repair loop       |
                   |           |     max 3 attempts    |
                   |           +-----------------------+
                   |                       |
                   +-----------+-----------+
                               |
                               v
+-------------------------------------------------------------------+
|              Media opportunity checkpoint (once)                  |
|  --media auto: ask once | approved: auto-approve | none: skip     |
+-------------------------------------------------------------------+
                               |
                               v
+-------------------------------------------------------------------+
|                    HyperFrames composition                        |
|  Owns: composition mechanics, timing, check, preview, render.     |
|  ShowOff hands off composition-brief.md; project under composition\|
+-------------------------------------------------------------------+
                               |
                               v
+-------------------------------------------------------------------+
|                 Orchestrator delivery                             |
|  Poster (verified frame 0), share-copy.md, showoff-manifest.json  |
|  Writes:  showoff-output\<YYYYMMDD-HHMMSS>\                        |
|             evidence-dossier.md  showoff-plan.md                  |
|             composition-brief.md composition\                     |
|             showoff.mp4  showoff.jpg                              |
|             share-copy.md  showoff-manifest.json                  |
|             captions.vtt  transcript.md   (narration only)        |
+-------------------------------------------------------------------+
```

---

## Invocation surface

The skill accepts these flags and one optional positional argument. There are no other
flags.

```
--tone <preset-or-freeform>        default: professional
--format landscape|vertical|square default: landscape
--duration <10-90>                 default: 25 (clamped to bounds)
--audience <phrase>                default: general
--goal demo|pitch|update|tutorial  default: demo
--narration                        flag; default off
--media auto|approved|none         default: auto
--title "..."                      default: inferred
<positional>                       project path, GitHub PR URL, or app URL (default: cwd)
```

To resume a prior run, pass its timestamped output directory as the positional argument
plus a plain-language instruction. There is no resume flag.

**Run vs. resume:** if the positional path is an **incomplete** run directory (state is
not `done`), ShowOff continues in the same directory, adding or repairing only missing
or stale artifacts. If the positional path is a **done** run directory, ShowOff treats
it as source material and creates a new timestamped sibling under `showoff-output\`;
it never writes into a completed run.

---

## Adaptive sensing and state labels

Sensing runs before any lane. `scripts/project-context.mjs` reports the source signals
(git status, manifests, asset directories, prior runs under `showoff-output\`).
`scripts/validate-output.mjs` reports the state of the most recent run directory. The
state label is one of the following shared set (identical in SKILL.md, orchestration.md,
project-context.mjs semantics, and validate-output.mjs):

```
cold          no output directory or no artifacts
has-evidence  evidence-dossier.md present and nonempty
has-plan      showoff-plan.md present with required sections
composing     composition-brief.md and composition\ project exist
rendered      showoff.mp4 present and nonzero
has-poster    showoff.jpg present and nonzero
done          all mechanically verifiable gates pass, including a valid manifest
broken        validator reported errors
```

The route derived from each label is defined in `references/orchestration.md`.

---

## Parallel lane independence

The five worker lanes are read-only researchers launched as one parallel Agent batch:

- evidence-investigator -- raw sourced facts
- product-narrator -- hook and 3-beat arc, citing its own sources
- visual-curator -- scored inventory of real on-disk assets
- proof-auditor -- independent claim-verification and evidence-risk inventory
- taste-director -- design read and dial settings

Properties guaranteed by this design:

- A slow URL fetch in one lane does not block the others.
- A failing lane does not stop the others from completing.
- Lanes can be independently re-run during a repair pass.
- No lane writes shared files or private scratch paths; each returns a findings block.
- No lane consumes another lane's output; proof-auditor inspects the source itself rather
  than reading the dossier.

The orchestrator collects all returns, then reconciles and writes. It is the only writer.

---

## Bounded repair

After each gate the orchestrator re-senses from disk. On `broken`, it applies the minimum
targeted fix for the failing gate (see `references/orchestration.md`), increments the
repair counter, and re-senses. The loop is strictly bounded at 3 attempts, everywhere:

```
gate check
    |
    +-- pass  --> next gate
    |
    +-- broken, repair 1 of 3 --> fix --> re-sense
    +-- broken, repair 2 of 3 --> fix --> re-sense
    +-- broken, repair 3 of 3 --> fix --> re-sense
    |
    +-- still broken, or same label twice in a row --> STOP with a report
```

Route history detects oscillation: if the same state label appears twice in succession, the
skill stops and reports the route history and last validator error list.

---

## Trust boundaries

ShowOff enforces limits on what the skill may do:

```
ALLOWED                                     NOT ALLOWED
-------                                     -----------
read local git history                      automatically publish or upload finished artifacts
read the project, PR URL, or app URL        upload project evidence without approval
inspect a supplied PR/app URL over network  call the Anthropic API directly
write to the run directory                  read credential files (.env, keys, secrets)
run the HyperFrames CLI (check/preview/render)  hard-code a model name
send approved requests to Media OS          add narration or media without approval
run ffmpeg locally for poster extraction    overwrite or delete a completed prior run
```

The skill persists no state between invocations except the contents of `showoff-output\`.
Each run writes its own timestamped subdirectory.

Network boundary (state it precisely; do not overstate): external access is limited to
inspecting the supplied PR/app URL, Claude Code model work, HyperFrames sub-skill updates,
and explicitly approved Media OS provider requests. Media providers receive only approved
request payloads. Every external endpoint actually contacted is recorded in the manifest's
`external_services_used`. Do not overstate privacy or imply the machine stays offline.

---

## HyperFrames and Media OS ownership

HyperFrames owns composition mechanics and execution:

- Composition structure (HTML, data-* timing attributes, track layout)
- Seek-safe timing and deterministic playback
- The animation runtime and render pipeline
- Checks (`npx hyperframes check`), preview, snapshot
- The final frame export and MP4 encode

ShowOff hands HyperFrames a single `composition-brief.md` and selects the route by source
material first: a GitHub PR URL routes to `pr-to-video`, a website or app URL routes to
`product-launch-video`, and anything else routes to `general-video`. A tutorial goal does
not force a faceless-explainer route when the source is a product.

Media OS owns asset resolution and generation, and only after explicit approval:

- TTS voiceover, background music, transition SFX, image and icon resolution, grading
- The asset ledger and license metadata

ShowOff invokes Media OS exactly once, at the media-opportunity checkpoint, and only for
opportunities the caller approves (or that `--media approved` pre-approves). `--media none`
skips Media OS entirely.

ShowOff never automatically publishes the finished artifacts. The finished artifacts stay in
the run directory with `published: false` in the manifest.

---

## Why no direct Anthropic API

ShowOff uses Claude Code's built-in model access exclusively:

1. Trust boundary: a skill must not handle API keys. Requiring a key would violate the
   trust boundary above and create a credential-management burden for every user.
2. Portability: Claude Code's built-in access means the skill works in any Claude Code
   environment without extra configuration.

All model inference is invoked through Claude Code agent primitives (the parallel lane
agents and tool calls within SKILL.md). The specific model is whatever Claude Code has
configured for the session. Do not hard-code a model name anywhere in the skill.
