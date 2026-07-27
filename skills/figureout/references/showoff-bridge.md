# figureout -- ShowOff Bridge Reference

With `--feed-showoff`, a figureout run writes `figureout-analysis.json` into its working
directory. This is the handoff contract that lets a `showoff` run reuse a figureout
analysis as grounded evidence.

## The artifact

`figureout-analysis.json` schema:

```json
{
  "schema_version": "1",
  "figureout_version": "0.1.0",
  "produced_at": "<ISO-8601>",
  "source": "<url-or-path>",
  "media": { "durationSec": 0, "width": 0, "height": 0, "hasAudio": false },
  "frames": [ { "path": "...", "t": 0, "reason": "scene|keyframe|uniform|cue" } ],
  "transcript": {
    "backend": "captions|groq|openai|null",
    "segments": [ { "start": 0, "end": 0, "text": "..." } ]
  },
  "external_services_used": [ "youtube.com", "api.groq.com" ],
  "work_dir": "<abs path>"
}
```

Field notes:

- `source`: the URL or local path that was analyzed.
- `media`: probed metadata (duration in seconds, pixel dimensions, whether an audio track
  was present).
- `frames`: every surviving frame as a real on-disk JPEG path, its timestamp `t` in
  seconds, and why it was kept (`scene`, `keyframe`, `uniform`, or `cue`).
- `transcript.backend`: how the transcript was produced -- `captions` from the host,
  `groq` or `openai` from Whisper, or `null` when there was no transcript.
- `transcript.segments`: timestamped `{ start, end, text }` segments.
- `external_services_used`: every external endpoint actually contacted this run (the video
  host, and an approved Whisper provider if audio was uploaded). Empty when nothing
  external was contacted.
- `work_dir`: the absolute working directory holding the frame JPEGs.

## How a showoff run consumes it

A `showoff` invocation can point its evidence path at a `figureout-analysis.json`. From
there:

- The `frames` entries are real on-disk JPEGs, so showoff's visual lane treats them as
  scored visual assets: concrete files with a timestamp and a reason, not fabricated
  imagery. The frame paths are absolute under `work_dir`.
- The `transcript.segments` become sourced facts. Each carries its own start and end time,
  so any claim showoff surfaces can cite an MM:SS timestamp and the transcript backend as
  its source.
- `external_services_used` carries over so showoff's provenance records which endpoints the
  underlying analysis actually contacted; the two service lists stay honest end to end.

figureout only writes this file; it never invokes showoff and never publishes. Handing the
JSON to a showoff run is a separate, explicit action by the caller.
