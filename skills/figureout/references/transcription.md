# figureout -- Transcription Reference

How figureout produces a timestamped transcript. Two sources, tried in order: published
captions first, Whisper only as a fallback. Owned by `scripts/transcribe.mjs` and
`scripts/whisper.mjs`.

## Captions first

For a URL, figureout asks yt-dlp for the host's published captions before doing any
transcription:

- It requests both native subtitles and auto-generated subtitles, English language tracks,
  converted to VTT (`--write-subs --write-auto-subs --sub-langs en.* --convert-subs vtt`),
  alongside the info JSON, and skips the video download for that probe.
- The VTT is parsed into `{ start, end, text }` segments: timestamps of the form
  `HH:MM:SS.mmm` are matched, inline `<...>` tags are stripped.
- YouTube-style rolling caption duplicates (each cue repeating the previous line) are
  collapsed so the transcript reads once through.
- When a focus window is set, segments are filtered to `--start` / `--end`.
- Segments format as `[MM:SS] text` lines in the fenced Transcript section.

If usable captions exist, that is the transcript; no audio is uploaded anywhere. In
`transcript` detail mode with captions present and no cue timestamps, the video download is
skipped entirely (audio-only or no download), which is the cheapest path.

## Whisper fallback

Whisper runs only when ALL of these hold: captions are absent, the media has an audio
track, a provider key is set, and `--no-whisper` was not passed. Whisper is a real network
upload of the extracted audio.

- **Provider order**: Groq `whisper-large-v3` is preferred when `GROQ_API_KEY` is set;
  otherwise OpenAI `whisper-1` when `OPENAI_API_KEY` is set. With neither key, there is no
  Whisper fallback and the run proceeds frames-only.
- **Audio extraction**: only the audio track is pulled and re-encoded to a small mono MP3
  (`ffmpeg -vn -acodec libmp3lame -ar 16000 -ac 1 -b:a 64k`). The video is never uploaded.
- **Segment timestamps**: requests use `response_format=verbose_json` so each returned
  segment carries its own start and end time.

## Chunking large audio

Provider upload size is capped at `24 MB`. When the extracted MP3 exceeds that limit,
figureout splits it into time-based chunks (`ffmpeg -ss -to -c copy`), uploads each chunk,
and shifts every returned segment's timestamps by that chunk's start offset before
concatenating. The stitched transcript keeps continuous, correct MM:SS times across chunk
boundaries. Uploads retry with exponential backoff and are aware of `429` rate limits.

## What leaves the machine

Only the extracted audio MP3 (or its chunks) is uploaded, and only to the selected approved
Whisper provider, and only under the conditions above. The video file is never uploaded.
Caption fetches contact the video host. Every endpoint actually contacted is recorded so
provenance is honest; do not describe transcription as offline or network-free.
