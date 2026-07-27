# figureout -- Setup Reference

What figureout needs on the machine, how it stores keys, and how the preflight gate
reports readiness. Owned by `scripts/setup.mjs` and `scripts/config.mjs`.

## Required binaries

figureout shells out to three external tools, resolved from PATH:

| Binary | Used for |
|--------|----------|
| `ffmpeg` | Frame extraction, audio extraction, dedup thumbnails, chunk splitting |
| `ffprobe` | Reading video metadata (duration, dimensions, codec, audio presence) |
| `yt-dlp` | Downloading public video and fetching published captions from a URL |

All three must be on PATH before a URL run. A local-file run still needs `ffmpeg` and
`ffprobe`; `yt-dlp` is only required to fetch from a URL.

### OS install hints

- **macOS**: `brew install ffmpeg yt-dlp` (ffprobe ships with the ffmpeg formula).
- **Linux**: `apt install ffmpeg` for ffmpeg and ffprobe; install yt-dlp with `pip install
  -U yt-dlp` (or your distro package).
- **Windows**: `winget install Gyan.FFmpeg` for ffmpeg and ffprobe; `pip install -U yt-dlp`
  for yt-dlp. Confirm each resolves on PATH afterward.

Running `node "${CLAUDE_SKILL_DIR}/scripts/setup.mjs" install` verifies the three binaries
and prints the hints for the current OS.

## Config file and keys

Configuration lives in `~/.config/figureout/.env`, created mode `0600`. A `.env` in the
current working directory is a fallback. An environment variable of the same name always
overrides the file.

| Key | Meaning |
|-----|---------|
| `GROQ_API_KEY` | Groq Whisper key; when set, Groq `whisper-large-v3` is the preferred backend. |
| `OPENAI_API_KEY` | OpenAI Whisper key; used when no Groq key is present. |
| `FIGUREOUT_DETAIL` | Default detail mode (`transcript`, `efficient`, `balanced`, `token-burner`); defaults to `balanced`. |
| `SETUP_COMPLETE` | Set to `true` by `install` once binaries verified and config scaffolded. |

Keys are optional. Without any Whisper key, figureout still runs on any video that has
published captions, and on any video frames-only. A key is only needed to transcribe a
caption-less video's audio.

## Preflight rubric and exit codes

`scripts/setup.mjs` reports readiness two ways.

`--json` prints a status object: `{ status, can_proceed, first_run, setup_complete,
missing_binaries, whisper_backend, has_api_key, config_file, platform }`. The `status`
field is one of:

| `status` | Binaries | Whisper key | Agent action |
|----------|----------|-------------|--------------|
| `ready` | all present | present or not needed | proceed |
| `needs_install` | some missing | -- | install binaries first |
| `needs_key` | all present | absent | proceed for captioned videos; ask before transcribing a caption-less one |
| `needs_install_and_key` | some missing | absent | install binaries, then handle the key |

`--check` prints nothing and encodes the same result in the exit code, for use as a silent
gate:

| Exit code | Meaning |
|-----------|---------|
| `0` | ready |
| `2` | missing binaries |
| `3` | missing key |
| `4` | both missing binaries and no key |

A missing key never hard-blocks a captioned or frames-only run; it only blocks Whisper
transcription of a caption-less video. Missing binaries do block the pipeline.
