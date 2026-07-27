# figureout analysis -- {{source}}

The markdown report shape `scripts/figureout.mjs` prints to stdout. This is the only
figureout file where `{{mustache}}` fill-in tokens are allowed; the orchestrator substitutes
them at run time.

## Metadata

- Source: {{source}}
- Duration: {{durationMMSS}} ({{durationSec}} s)
- Dimensions: {{width}}x{{height}}
- Audio: {{hasAudio}}
- Detail mode: {{detail}}
- Frame count: {{frameCount}}
- Transcript backend: {{transcriptBackend}}

## Frames

{{#frames}}
- `{{path}}` (t={{tMMSS}}, reason={{reason}})
{{/frames}}

## Transcript

```
{{#segments}}
[{{startMMSS}}] {{text}}
{{/segments}}
```

## Answer

{{answer}}

---

Work dir: {{workDir}} -- delete when done.
