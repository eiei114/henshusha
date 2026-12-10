# Timeline JSON

Draft canonical editing format for the manual cut + overlay MVP.

Timeline files usually live at `projects/<project-name>/timelines/*.timeline.json`. Relative paths are resolved from the video project folder, not the workspace root.

The starter ships `projects/sample-video/timelines/main.timeline.json` as the reference shape:

```json
{
  "version": "0.1",
  "source": {
    "path": "sources/raw/input.mp4"
  },
  "timeline": {
    "duration": 10,
    "tracks": [
      {
        "id": "video",
        "type": "video",
        "items": [
          {
            "source": "sources/raw/input.mp4",
            "sourceStart": 0,
            "start": 0,
            "end": 2
          },
          {
            "source": "sources/raw/input.mp4",
            "sourceStart": 2,
            "start": 2,
            "end": 4
          },
          {
            "source": "sources/raw/input.mp4",
            "sourceStart": 4,
            "start": 4,
            "end": 7
          },
          {
            "source": "sources/raw/input.mp4",
            "sourceStart": 7,
            "start": 7,
            "end": 9
          },
          {
            "source": "sources/raw/input.mp4",
            "sourceStart": 9,
            "start": 9,
            "end": 10
          }
        ]
      },
      {
        "id": "titles",
        "type": "title",
        "items": [
          {
            "start": 0,
            "end": 2,
            "text": "素材から\nストーリーへ",
            "preset": "headline-pop",
            "label": "HOOK",
            "accent": "#ffcf33"
          },
          {
            "start": 7,
            "end": 9,
            "text": "FFmpegでMVPを書き出し",
            "preset": "lower-third",
            "speaker": "Henshusha",
            "accent": "#ff4f9a"
          }
        ]
      },
      {
        "id": "captions",
        "type": "caption",
        "items": [
          {
            "start": 2,
            "end": 4,
            "text": "ビートを手で決める",
            "preset": "karaoke-caption",
            "accent": "#45d7ff"
          },
          {
            "start": 4,
            "end": 7,
            "text": "Timeline JSON が編集の正本",
            "preset": "bottom-caption"
          },
          {
            "start": 9,
            "end": 10,
            "text": "Remotionで次の表現へ",
            "preset": "quote-card",
            "accent": "#ffcf33"
          }
        ]
      }
    ]
  },
  "render": {
    "output": "renders/output.mp4",
    "variant": {
      "aspect": "9:16",
      "resolution": "1080x1920",
      "safeArea": "short-video"
    },
    "artDirection": {
      "preset": "digest-story",
      "captionStyle": "large-ja-subtitles"
    }
  }
}
```

## Track types

- `video`: explicit manual cuts. `sourceStart` is the source video offset. `start` / `end` are output timeline positions.
- `title`: centered title overlays.
- `caption`: lower-third caption overlays. Manual caption tracks are first-class; ASR is not required.

Optional styling fields on `title` / `caption` items: `preset`, `accent`, `label`, `speaker`.

## Validation

Run `henshusha validate projects/<project-name>` before render. Validation errors include JSON paths and fix hints (for example, which field to set on a caption item).

Warnings do not block render. They flag timeline shapes the FFmpeg MVP does not preserve yet.

### Timeline selection

Without `--timeline`, `validate`, `render` and `remotion-props` pick `timelines/main.timeline.json`, then `timelines/sample.timeline.json`, then the alphabetically first `timelines/*.timeline.json`. When the directory holds more than one `*.timeline.json`, the command prints one advisory to stderr before it does any work:

```
Warning: multiple timelines found; using <chosen timeline path> (others: <comma-separated timeline paths>)
```

- The chosen file, the exit code and stdout stay exactly as they were; the line only names the timeline that ran.
- Passing `--timeline <path>` is the explicit answer and never warns. A project with exactly one timeline stays silent too.
- The advisory goes to stderr only, so it never reaches stdout or a JSON artifact such as `jobs/render-plan.json` or `remotion/timeline-props.json`.

`pnpm test:henshusha` gates the warning and its suppression in `scripts/verify-timeline-selection.mjs`.

### Malformed JSON

A timeline file that is not parseable JSON fails before schema validation with:

```
Invalid JSON in <timeline path> at <position>: <Node JSON.parse message>
```

- The path is project-relative when the timeline lives inside the project root, so CI logs stay portable; a timeline outside the root is named by its absolute path. A non-default file passed via `--timeline` is named by that path.
- `at <position>` repeats Node's character offset when Node's message reports one (Node omits the position for some syntax errors, showing a snippet instead); the original Node message is kept verbatim after the colon.
- `validate`, `render` and `remotion-props` all print this same message and exit 1.
- A file that parses but fails the schema rules below keeps the existing `Invalid Henshusha timeline:` output followed by the formatted validation report.

`pnpm test:timeline-schema` gates this error shape with a malformed-JSON fixture.

## Schema rules

Every rule below is an error: `henshusha validate` rejects the timeline and reports the listed path. `[i]` and `[j]` stand for the concrete track and item indexes the message prints (for example `timeline.tracks.2.items.0`).

| Error path | Rule |
| --- | --- |
| `root value` | The document must be a JSON object. |
| `version` | Must be exactly `"0.1"`. |
| `source` | Optional; must be an object when set. |
| `source.path` | Must be a non-empty project-relative path when `source` is set. |
| `source.audio` | Must be a non-empty project-relative path when set. |
| `transcript` | Optional; must be an object when set, so omit the field entirely for manual-only timelines. |
| `transcript.language` | Must be a non-empty BCP-47 code (for example `"ja"`) when `transcript` is set. |
| `transcript.segments` | Must be an array when `transcript` is set. |
| `transcript.segments[i]` | Must be an object with finite numeric `start`/`end` in seconds where `end > start`. |
| `transcript.segments[i].text` | Must be a non-empty string; rendering reads caption items, not `transcript`. |
| `transcript.segments[i].speaker` | Must be a non-empty string when set. |
| `timeline.duration` | Optional; must be a finite number when present. |
| `timeline.tracks` | Required array that must hold at least one track, including one track whose `type` is `video`. |
| `timeline.tracks[i]` | Must be an object. |
| `timeline.tracks[i].id` | Must be a non-empty stable id such as `"video"`, `"titles"`, or `"captions"`. |
| `timeline.tracks[i].type` | Must be one of `video`, `title`, `caption`. |
| `timeline.tracks[i].items` | Must be an array; use `[]` for an empty overlay track. |
| `timeline.tracks[i].items[j]` | Must be an object with finite numeric `start`/`end` in seconds where `end > start`. |
| `timeline.tracks[i].items[j].source` | `video` items: must be a non-empty project-relative path when set; items without it fall back to `source.path`. |
| `timeline.tracks[i].items[j].sourceStart` | `video` items: must be a finite number when set. |
| `timeline.tracks[i].items[j].text` | `title` and `caption` items: required non-empty string. |
| `timeline.tracks[i].items[j].preset`, `.accent`, `.label`, `.speaker` | `title` and `caption` items: must be non-empty strings when set. |
| `render.variant` | Required object holding `aspect` and `resolution`. |
| `render.variant.aspect` | Must be one of `"16:9"`, `"9:16"`, `"1:1"`. |
| `render.variant.resolution` | Must be a non-empty `WIDTHxHEIGHT` string whose width and height are positive safe integers (for example `"1080x1920"`). |
| `render.variant.safeArea` | Must be a non-empty string when set. |
| `render.output` | Must be a non-empty project-relative path when set. |

`render.artDirection` is accepted but not validated.

Everything else the validator reports is a warning, not an error: video gaps, overlaps, zero-length segments, mixed video sources, a `source.audio` the renderer ignores, and a `timeline.duration` that differs from the last video item `end`. A later `video` track with items is also a warning: render uses only the first video track, and the warning names that first video track path and states that the later items are ignored.

`pnpm test:timeline-schema` fails when a rule above stops producing its documented error path.

## Version field and migration policy

### What `version` means today

- The only accepted value is the string `"0.1"`. The validator compares it by exact string equality, so the JSON number `0.1`, `"0.10"`, or `"0.2"` are all rejected.
- It is a string because it is a schema label, not a quantity: exact labels keep `"0.1"` distinct from a future `"0.10"` and avoid JSON number coercion.
- A mismatch is a hard error, not a warning. `henshusha validate` rejects the file with `version must be "0.1" — set "version": "0.1" at the top level`, and render refuses to run. Unlike gaps and overlaps (warnings that never block render), there is no "accept with a warning" path for an unknown version. Opening a workspace authored against a newer schema (for example `"0.2"`) with an older CLI therefore fails loudly instead of silently misreading the file.

### Migration policy

This is the rule the project will follow when the schema changes. It is not a promise of a feature: no migration command exists today, and the validator does not accept two versions.

1. A new `version` value is introduced only together with a validator that still explains the old shape: the accepted versions and their rules are documented in this file in the same change that ships them.
2. Every new version ships with a documented `henshusha` migration step describing how to upgrade an existing `*.timeline.json`, or an explicit statement that existing files remain valid unchanged.
3. A version the CLI does not accept is rejected with an actionable message naming the file and the version it wants — never coerced, downgraded, or silently rewritten. Today that rejection is the `version` error above, which names the expected `"0.1"`; the file-naming requirement applies to every rejection once more than one version exists.

### Where the rule lives

- Implementation: `validateTimeline` in [`packages/timeline/src/index.ts`](../packages/timeline/src/index.ts) holds the exact `"0.1"` comparison and the error text quoted above.
- `pnpm test:timeline-schema` fails when any rule in the "Schema rules" table above, `version` included, stops reporting its documented error path, so a renamed or removed rule breaks the gate instead of drifting silently. It asserts the error path only, not the full message text, so reword the quotation above in the same change that rewords the validator.

## FFmpeg renderer: gaps and overlaps

The first FFmpeg renderer concatenates `video` items in array order:

1. Each item is trimmed from `sourceStart` for `(end - start)` seconds.
2. Segments are concatenated back-to-back with no inserted black frames.
3. `title` and `caption` items are burned in as overlays on the concatenated video.

Implications:

- **Gaps** (for example, an item starts at `6` after the previous item ends at `4`): validation warns that the gap is ignored. Output duration equals the sum of segment lengths, not the last `end` timestamp.
- **Overlaps** (an item starts before the previous item ends): validation warns that segments still play sequentially; overlapping source ranges are not blended.
- **`timeline.duration`**: optional and informational. If present, it must be a finite number. FFmpeg uses concatenated segment lengths. A warning appears when `duration` differs from the last video item `end`.
- **Mixed sources**: the renderer opens a single input — the first video item's `source` (falling back to `source.path`) — and trims every segment from that input. Per-item `source` values are accepted by the schema so a future renderer can honor them, but the current FFmpeg renderer ignores them for every item after the first. Validation warns when video items resolve to more than one distinct source, naming the item path, the item source, and the first source.

  Only one source is current-render-safe. Split a multi-source edit into one timeline per source, or point every item at the same file (`sourceStart` can still differ).

Example that validates but warns about the ignored second source:

```json
{
  "id": "video",
  "type": "video",
  "items": [
    { "source": "sources/raw/intro.mp4", "start": 0, "end": 4, "sourceStart": 0 },
    { "source": "sources/raw/body.mp4", "start": 4, "end": 10, "sourceStart": 0 }
  ]
}
```

Fix: render `sources/raw/body.mp4` in a second project/timeline, or convert both sources into a single concatenated source file before editing.

Example gap that validates but warns:

```json
{
  "id": "video",
  "type": "video",
  "items": [
    { "start": 0, "end": 4, "sourceStart": 0 },
    { "start": 6, "end": 10, "sourceStart": 6 }
  ]
}
```

Fix: set the second item `start` to `4`, or insert a video segment that covers `4–6`.

### `source.audio` is ignored

The FFmpeg renderer opens a single input — the first video item's `source` (falling back to `source.path`) — and takes audio only from that video input. `source.audio` is accepted by the schema for future audio-only timelines, but the current renderer never reads it. Validation warns when `source.audio` is set, naming `source.audio` and the single video input, so a separate audio file is not silently discarded. To use different audio today, mux it into the video source file before editing.

## Special characters in caption text

Caption/title text is written as UTF-8 in `jobs/drawtext-text/overlay-<n>.txt` and passed to FFmpeg through drawtext's `textfile` option. This keeps user text out of the nested filtergraph quoting and option-parsing layers.

- Apostrophes (`'`), percent signs (`%` and `%{...}`), colons (`:`), and backslashes (`\\`) are retained literally in the text file. `expansion=none` prevents drawtext from expanding percent sequences.
- A JSON `\n` escape becomes an actual line feed when the timeline is read and is retained as a line break in the UTF-8 text file.
- The FFmpeg command in `jobs/render-plan.json` uses text-file paths relative to the project root; its `ffmpeg.cwd` field shows the directory from which those paths resolve.

### Example

A caption with `It's 50% off: C:\\temp\\{now}` produces a drawtext filter similar to:

```
drawtext=expansion=none:textfile='jobs/drawtext-text/overlay-0.txt':fontsize=54:fontcolor=white:box=1:boxcolor=black@0.45:boxborderw=28:x=(w-text_w)/2:y=h-(text_h*3):enable='between(t,0,5)'
```

The sidecar contains the exact UTF-8 caption `It's 50% off: C:\\temp\\{now}`; `expansion=none` keeps `%{...}` literal. Newlines are stored as actual line feeds, not the two-character sequence `\\n`.

## Future transcript-derived captions

Whisper/ASR is deferred for the MVP. When added later, adapters should:

1. Write raw segments to `transcript` (optional provenance):

```json
"transcript": {
  "language": "ja",
  "segments": [
    { "start": 2.0, "end": 4.0, "text": "ビートを手で決める", "speaker": "host" }
  ]
}
```

2. Map each segment into the same `caption` track item shape used by manual editing:

```json
{
  "start": 2,
  "end": 4,
  "text": "ビートを手で決める",
  "preset": "bottom-caption"
}
```

Rendering continues to read `timeline.tracks` (especially `caption` items), not `transcript` directly. Agents can keep editing caption text/timing after ASR import.

## Deferred features

Narration, VOICEVOX/Zundamon, Whisper runtime, and word-level karaoke timings remain deferred. The MVP uses explicit manual cuts and overlay timings from `scripts/edit-plan.md`.
