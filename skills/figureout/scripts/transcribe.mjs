/**
 * transcribe.mjs
 *
 * Pure VTT parsing + transcript formatting helpers for /figureout.
 * No I/O: every function takes strings/arrays and returns strings/arrays.
 * Dependency-free Node ESM. Sibling of whisper.mjs (no cross-import).
 *
 * Segment schema (used throughout):
 *   { start: number (seconds), end: number (seconds), text: string }
 *
 * Exports (ESM named):
 *   - parseVtt(vttText: string) -> Segment[]
 *       Parse WebVTT cues. Reads HH:MM:SS.mmm timestamps, strips inline
 *       <...> tags (e.g. karaoke <c> / <00:00:01.000> spans), trims text.
 *   - dedupeCues(segments: Segment[]) -> Segment[]
 *       Collapse YouTube rolling-caption duplicates where consecutive cues
 *       repeat / accrete the same text.
 *   - filterRange(segments: Segment[], startSec: number|null, endSec: number|null) -> Segment[]
 *       Keep cues overlapping the [startSec, endSec] window.
 *   - formatTranscript(segments: Segment[]) -> string
 *       Render one line per cue as `[MM:SS] text`.
 */

// HH:MM:SS.mmm or MM:SS.mmm timestamp.
const TS_RE = /(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/;
// Cue line: "start --> end   (optional settings)".
const CUE_RE = new RegExp(
  String.raw`(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})\s*-->\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})`,
);
const INLINE_TAG_RE = /<[^>]*>/g;

function toSeconds(hh, mm, ss, ms) {
  const h = hh ? Number(hh) : 0;
  const m = Number(mm) || 0;
  const s = Number(ss) || 0;
  const frac = ms ? Number(('' + ms).padEnd(3, '0').slice(0, 3)) / 1000 : 0;
  return h * 3600 + m * 60 + s + frac;
}

function stripTags(text) {
  return text.replace(INLINE_TAG_RE, '');
}

function normalizeText(raw) {
  return stripTags(raw)
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseVtt(vttText) {
  const segments = [];
  if (!vttText || typeof vttText !== 'string') return segments;

  const lines = vttText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const cue = CUE_RE.exec(line);
    if (!cue) {
      i += 1;
      continue;
    }

    const start = toSeconds(cue[1], cue[2], cue[3], cue[4]);
    const end = toSeconds(cue[5], cue[6], cue[7], cue[8]);

    // Collect text lines until a blank line or the next cue-timing line.
    const textLines = [];
    i += 1;
    while (i < lines.length) {
      const next = lines[i];
      if (next.trim() === '' || CUE_RE.test(next)) break;
      textLines.push(next);
      i += 1;
    }

    const text = normalizeText(textLines.join(' '));
    if (text) segments.push({ start, end, text });
  }

  return segments;
}

export function dedupeCues(segments) {
  if (!Array.isArray(segments) || segments.length === 0) return [];

  const out = [];
  for (const seg of segments) {
    if (!seg || !seg.text) continue;
    const prev = out[out.length - 1];

    if (prev) {
      const a = prev.text;
      const b = seg.text;
      // Exact repeat: extend the previous cue's end time.
      if (a === b) {
        prev.end = Math.max(prev.end, seg.end);
        continue;
      }
      // Rolling accretion: new cue is prev text plus a tail. Replace with the
      // longer, more complete cue and extend the window.
      if (b.startsWith(a)) {
        prev.text = b;
        prev.end = Math.max(prev.end, seg.end);
        continue;
      }
      // Rolling scroll: previous is a prefix of / contained by the new one.
      if (a.startsWith(b)) {
        prev.end = Math.max(prev.end, seg.end);
        continue;
      }
    }

    out.push({ start: seg.start, end: seg.end, text: seg.text });
  }

  return out;
}

export function filterRange(segments, startSec, endSec) {
  if (!Array.isArray(segments)) return [];
  const lo = startSec == null ? -Infinity : Number(startSec);
  const hi = endSec == null ? Infinity : Number(endSec);
  return segments.filter((seg) => {
    if (!seg) return false;
    // Keep any cue whose span overlaps [lo, hi].
    return seg.end >= lo && seg.start <= hi;
  });
}

function mmss(totalSeconds) {
  const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function formatTranscript(segments) {
  if (!Array.isArray(segments) || segments.length === 0) return '';
  return segments
    .filter((seg) => seg && seg.text)
    .map((seg) => `[${mmss(seg.start)}] ${seg.text}`)
    .join('\n');
}
