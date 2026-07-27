/**
 * showoff-bridge.mjs
 *
 * Writes the figureout -> showoff handoff artifact `figureout-analysis.json`.
 * Dependency-free Node ESM (builtins only). A showoff run can point its
 * evidence path at this file and treat the on-disk frame JPEGs as scored
 * visual assets and the transcript segments as sourced facts.
 *
 * Artifact schema (schema_version "1"):
 *   {
 *     schema_version:        "1",
 *     figureout_version:     "0.1.0",
 *     produced_at:           "<ISO-8601>",
 *     source:                "<url-or-path>",
 *     media:      { durationSec:number, width:number, height:number, hasAudio:bool },
 *     frames:     [ { path:string, t:number, reason:"scene|keyframe|uniform|cue" } ],
 *     transcript: { backend:"captions|groq|openai|null", segments:[ {start,end,text} ] },
 *     external_services_used: [ "youtube.com", "api.groq.com", ... ],
 *     work_dir:              "<abs path>"
 *   }
 *
 * Exports:
 *   writeAnalysis(outPath, data) -> string (the path written)
 *     `outPath` is a directory or a full file path. When a directory is given,
 *     the file is written as `<outPath>/figureout-analysis.json`.
 *     `data` supplies: source, media, frames, transcript, externalServices,
 *     workDir. Missing fields are normalized to safe defaults.
 */

import { existsSync, mkdirSync, writeFileSync, statSync } from 'node:fs';
import { join, isAbsolute, resolve } from 'node:path';

export const FIGUREOUT_VERSION = '0.1.0';
export const SCHEMA_VERSION = '1';

const ARTIFACT_NAME = 'figureout-analysis.json';

function absPath(p) {
  return isAbsolute(p) ? p : resolve(p);
}

function normalizeMedia(media) {
  const m = media || {};
  return {
    durationSec: Number(m.durationSec) || 0,
    width: Number(m.width) || 0,
    height: Number(m.height) || 0,
    hasAudio: Boolean(m.hasAudio),
  };
}

function normalizeFrames(frames) {
  const list = Array.isArray(frames) ? frames : [];
  return list.map((f) => ({
    path: String(f && f.path != null ? f.path : ''),
    t: Number(f && f.t) || 0,
    reason: String(f && f.reason ? f.reason : 'uniform'),
  }));
}

function normalizeTranscript(transcript) {
  const t = transcript || {};
  const backend = t.backend == null ? null : String(t.backend);
  const segments = Array.isArray(t.segments) ? t.segments : [];
  return {
    backend,
    segments: segments.map((s) => ({
      start: Number(s && s.start) || 0,
      end: Number(s && s.end) || 0,
      text: typeof (s && s.text) === 'string' ? s.text : '',
    })),
  };
}

/**
 * Write the analysis artifact. Returns the absolute path of the file written.
 */
export function writeAnalysis(outPath, data = {}) {
  const target = absPath(outPath);

  // Decide whether outPath names a directory or a file.
  let filePath;
  const looksLikeJson = target.toLowerCase().endsWith('.json');
  if (looksLikeJson) {
    filePath = target;
  } else {
    const isDir = existsSync(target) && statSync(target).isDirectory();
    // Treat as directory when it exists as one, or has no .json suffix.
    if (isDir || !looksLikeJson) {
      filePath = join(target, ARTIFACT_NAME);
    } else {
      filePath = target;
    }
  }

  const parentDir = resolve(filePath, '..');
  if (!existsSync(parentDir)) {
    mkdirSync(parentDir, { recursive: true });
  }

  const artifact = {
    schema_version: SCHEMA_VERSION,
    figureout_version: FIGUREOUT_VERSION,
    produced_at: new Date().toISOString(),
    source: data.source == null ? '' : String(data.source),
    media: normalizeMedia(data.media),
    frames: normalizeFrames(data.frames),
    transcript: normalizeTranscript(data.transcript),
    external_services_used: Array.isArray(data.externalServices)
      ? data.externalServices.map((s) => String(s))
      : [],
    work_dir: data.workDir == null ? '' : String(data.workDir),
  };

  writeFileSync(filePath, JSON.stringify(artifact, null, 2) + '\n', 'utf8');
  return filePath;
}
