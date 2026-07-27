# figureout -- Pipeline Reference

How figureout turns a video into a bounded set of representative frames. Owned by
`scripts/frames.mjs`. Constants here are exact and must not drift.

## Detail modes and frame caps

`--detail` selects how much visual budget the run spends. The cap is the maximum number of
frames that survive to the final report.

| Detail mode | Frame cap | Intent |
|-------------|-----------|--------|
| `transcript` | 50 | Lean on the transcript; frames only cue the reader. |
| `efficient` | 50 | Keyframe-only extraction, low token cost. |
| `balanced` | 100 | Default; scene-aware coverage of the whole video. |
| `token-burner` | uncapped | Every extracted frame survives; maximum fidelity. |

`transcript` mode still extracts frames (cue frames in particular), so a transcript-first
run can pin exact moments.

## Full-video frame budget

For a whole-video run, `autoFps(durationSec)` picks a budget from the duration, then the
sampling rate is `fps = min(MAX_FPS, budget / duration)`.

| Duration | Budget (frames) |
|----------|-----------------|
| <= 30 s | 20 |
| 30 - 60 s | 40 |
| 60 - 180 s | 60 |
| 180 - 600 s | 80 |
| > 600 s | capped, sparse (a warning is emitted) |

`MAX_FPS` is `2.0`: figureout never samples faster than two frames per second, however
short the video.

## Focus-mode frame budget

When a focus window is set with `--start` / `--end`, `autoFpsFocus(windowSec)` spends a
denser budget over the smaller span, so a short window is covered richly.

| Window length | Budget (frames) |
|---------------|-----------------|
| <= 5 s | 10 (at 2 fps) |
| 5 - 15 s | 30 |
| 15 - 30 s | 60 |
| 30 - 60 s | 80 |
| 60 - 180 s | 100 |

This is why a 30-second focus window yields more coverage than 30 seconds sampled out of a
long video: the whole budget is spent inside the window.

## Extraction strategies

The detail mode picks how detail frames are chosen (cue frames are always extracted first
and reserved against the cap):

- **Keyframe extraction** (`efficient`): pull encoded keyframes via `ffmpeg -skip_frame
  nokey`. If fewer than `KEYFRAME_MIN` (4) keyframes exist, fall back to uniform sampling.
- **Scene or uniform** (`balanced`, `token-burner`): detect scene cuts with
  `select='eq(n,0)+gt(scene,SCENE_THRESHOLD)'` where `SCENE_THRESHOLD` is `0.20`, plus
  `showinfo -vsync vfr`. If fewer than `SCENE_MIN_FRAMES` (8) scenes are found, fall back
  to uniform sampling at the computed fps.
- **Uniform**: evenly spaced frames at the computed fps. The universal fallback.
- **Cue** (`--timestamps`): exact frames at the requested marks, reason `cue`.

Each frame descriptor is `{ path, t (seconds), reason }`, where reason is one of
`uniform`, `keyframe`, `scene`, `cue`.

## Perceptual deduplication

Unless `--no-dedup` is passed, near-duplicate frames are dropped. Each frame is reduced to
a `16x16` grayscale thumbnail (one ffmpeg raw-video pass per frame). Walking frames in
time order, a frame is dropped when its mean absolute per-pixel delta versus the last kept
frame is at most `DEDUP_THRESHOLD` (`2.0`). This collapses static stretches (a slide left
on screen, a paused screen recording) without losing real transitions.

## Downsampling to the cap

After dedup, if the surviving frame count still exceeds the detail cap, `evenSample`
downsamples to the cap by keeping an even spread across time and ALWAYS keeping the first
and last frame, so the report still spans the full range. Dropped JPEGs are deleted from
disk and the survivors are reindexed `frame-0001.jpg`, `frame-0002.jpg`, and so on. Cue
frames and detail frames are then merged chronologically by timestamp, dropping duplicate
paths.

## Resolution and Read compatibility

`--resolution` sets the frame width (default `512`). The scale filter keeps aspect ratio,
forces even dimensions, and clamps the height to `MAX_READ_DIMENSION` (`1998`) so every
frame stays within the Read tool's image limits. Frames encode as JPEG at quality `4`.
Keep the resolution modest: the model reads frames as images, and larger frames cost more
tokens without adding detail past what the model can resolve.
