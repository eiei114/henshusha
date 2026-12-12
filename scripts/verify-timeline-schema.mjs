#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatValidationReport, validateTimeline } from "../packages/timeline/dist/index.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const starterTimelinePath = path.join(
  repoRoot,
  "packages",
  "henshusha",
  "templates",
  "basic",
  "projects",
  "sample-video",
  "timelines",
  "main.timeline.json"
);

const starter = JSON.parse(readFileSync(starterTimelinePath, "utf8"));
const starterResult = validateTimeline(starter);
assert(starterResult.ok, `starter timeline should validate:\n${formatValidationReport(starterResult)}`);
assert(starterResult.warnings.length === 0, `starter timeline should have no gap warnings:\n${starterResult.warnings.join("\n")}`);

function validateWithResolution(resolution) {
  return validateTimeline({
    ...starter,
    render: { ...starter.render, variant: { ...starter.render.variant, resolution } }
  });
}

const maxSafe = Number.MAX_SAFE_INTEGER;
const unsafe = "9007199254740993";
for (const resolution of ["0x1920", "1080x0", `${unsafe}x1080`, `1080x${unsafe}`]) {
  const result = validateWithResolution(resolution);
  assert(!result.ok, `invalid resolution ${resolution} should fail validation`);
  assert(
    result.errors.some((error) => error.startsWith("render.variant.resolution")),
    `expected resolution error for ${resolution}, got:\n${formatValidationReport(result)}`
  );
}

for (const resolution of ["1080x1920", "1920x1080", "1080x1080", `${maxSafe}x${maxSafe}`]) {
  const result = validateWithResolution(resolution);
  assert(result.ok, `resolution ${resolution} should validate:\n${formatValidationReport(result)}`);
}

const gapTimeline = {
  version: "0.1",
  timeline: {
    tracks: [
      {
        id: "video",
        type: "video",
        items: [
          { start: 0, end: 4, sourceStart: 0 },
          { start: 6, end: 10, sourceStart: 6 }
        ]
      }
    ]
  },
  render: {
    variant: { aspect: "9:16", resolution: "1080x1920" }
  }
};
const gapResult = validateTimeline(gapTimeline);
assert(gapResult.ok, "gap timeline should still validate structurally");
assert(
  gapResult.warnings.some((warning) => warning.includes("gap")),
  `expected gap warning, got:\n${gapResult.warnings.join("\n")}`
);

const overlapTimeline = {
  version: "0.1",
  timeline: {
    tracks: [
      {
        id: "video",
        type: "video",
        items: [
          { start: 0, end: 5, sourceStart: 0 },
          { start: 4, end: 8, sourceStart: 4 }
        ]
      }
    ]
  },
  render: {
    variant: { aspect: "9:16", resolution: "1080x1920" }
  }
};
const overlapResult = validateTimeline(overlapTimeline);
assert(overlapResult.ok, "overlap timeline should still validate structurally");
assert(
  overlapResult.warnings.some((warning) => warning.includes("overlap")),
  `expected overlap warning, got:\n${overlapResult.warnings.join("\n")}`
);

const missingText = {
  version: "0.1",
  timeline: {
    tracks: [
      { id: "video", type: "video", items: [{ start: 0, end: 2, sourceStart: 0 }] },
      { id: "captions", type: "caption", items: [{ start: 0, end: 2 }] }
    ]
  },
  render: {
    variant: { aspect: "16:9", resolution: "1920x1080" }
  }
};
const missingTextResult = validateTimeline(missingText);
assert(!missingTextResult.ok, "caption item without text should fail");
assert(
  missingTextResult.errors.some((error) => error.includes("text is required")),
  `expected actionable text error, got:\n${missingTextResult.errors.join("\n")}`
);

const transcriptTimeline = {
  version: "0.1",
  transcript: {
    language: "ja",
    segments: [{ start: 0, end: 2, text: "こんにちは", speaker: "host" }]
  },
  timeline: {
    tracks: [
      { id: "video", type: "video", items: [{ start: 0, end: 2, sourceStart: 0 }] },
      {
        id: "captions",
        type: "caption",
        items: [{ start: 0, end: 2, text: "こんにちは", preset: "bottom-caption" }]
      }
    ]
  },
  render: {
    variant: { aspect: "9:16", resolution: "1080x1920" }
  }
};
const transcriptResult = validateTimeline(transcriptTimeline);
assert(transcriptResult.ok, `transcript + manual caption should validate:\n${formatValidationReport(transcriptResult)}`);

const singleSourceTimeline = {
  version: "0.1",
  source: { path: "sources/raw/input.mp4" },
  timeline: {
    tracks: [
      {
        id: "video",
        type: "video",
        items: [
          { source: "sources/raw/input.mp4", start: 0, end: 2, sourceStart: 0 },
          { source: "sources/raw/input.mp4", start: 2, end: 4, sourceStart: 2 }
        ]
      }
    ]
  },
  render: {
    variant: { aspect: "9:16", resolution: "1080x1920" }
  }
};
const singleSourceResult = validateTimeline(singleSourceTimeline);
assert(singleSourceResult.ok, `single-source timeline should validate:\n${formatValidationReport(singleSourceResult)}`);
assert(
  singleSourceResult.warnings.length === 0,
  `single-source timeline should have no warnings, got:\n${singleSourceResult.warnings.join("\n")}`
);

const audioSourceTimeline = {
  ...singleSourceTimeline,
  source: { path: "sources/raw/input.mp4", audio: "sources/raw/voice.wav" }
};
const audioSourceResult = validateTimeline(audioSourceTimeline);
assert(
  audioSourceResult.ok,
  `source.audio timeline should stay valid (warning only):\n${formatValidationReport(audioSourceResult)}`
);
assert(
  audioSourceResult.warnings.length === 1,
  `source.audio timeline should gain exactly one warning, got:\n${audioSourceResult.warnings.join("\n")}`
);
const audioWarning = audioSourceResult.warnings[0];
assert(
  audioWarning.includes("source.audio"),
  `source.audio warning should name the exact path, got: ${audioWarning}`
);
assert(
  audioWarning.includes("single input") && audioWarning.includes("video input"),
  `source.audio warning should state the single-input renderer limitation, got: ${audioWarning}`
);
assert(
  audioWarning.includes("timeline.tracks[<i>].items[0].source") && audioWarning.includes("source.path"),
  `source.audio warning should name where render takes audio from, got: ${audioWarning}`
);

function validateWithDuration(duration) {
  return validateTimeline({
    ...singleSourceTimeline,
    timeline: { ...singleSourceTimeline.timeline, duration }
  });
}

const matchingDuration = validateWithDuration(4);
assert(
  matchingDuration.ok && matchingDuration.warnings.length === 0,
  `matching duration should validate without warnings:\n${formatValidationReport(matchingDuration)}`
);

for (const duration of [5, 0, -1]) {
  const result = validateWithDuration(duration);
  assert(
    result.ok && result.warnings.some((warning) =>
      warning.startsWith(`timeline.duration (${duration}) differs from last video item end (4)`)
    ),
    `differing finite duration ${duration} should only warn:\n${formatValidationReport(result)}`
  );
}

for (const duration of ["4", null, undefined, NaN, Infinity, -Infinity]) {
  const result = validateWithDuration(duration);
  const label = `${typeof duration} ${String(duration)}`;
  assert(
    !result.ok && result.errors.some((error) => error.startsWith("timeline.duration ")),
    `invalid duration ${label} should produce a timeline.duration error:\n${formatValidationReport(result)}`
  );
  assert(result.warnings.length === 0, `invalid duration ${label} should not trigger a mismatch warning`);
}

const mixedSourceTimeline = {
  version: "0.1",
  source: { path: "sources/raw/first.mp4" },
  timeline: {
    tracks: [
      {
        id: "video",
        type: "video",
        items: [
          { source: "sources/raw/first.mp4", start: 0, end: 2, sourceStart: 0 },
          { source: "sources/raw/second.mp4", start: 2, end: 4, sourceStart: 2 }
        ]
      }
    ]
  },
  render: {
    variant: { aspect: "9:16", resolution: "1080x1920" }
  }
};
const mixedSourceResult = validateTimeline(mixedSourceTimeline);
assert(mixedSourceResult.ok, `mixed-source timeline should stay valid (warning only):\n${formatValidationReport(mixedSourceResult)}`);
const mixedWarning = mixedSourceResult.warnings.find((warning) => warning.includes("sources/raw/second.mp4"));
assert(mixedWarning, `expected mixed-source warning, got:\n${mixedSourceResult.warnings.join("\n")}`);
assert(
  mixedWarning.includes("timeline.tracks.0.items.1"),
  `mixed-source warning should name the item path, got: ${mixedWarning}`
);
assert(
  mixedWarning.includes("sources/raw/first.mp4"),
  `mixed-source warning should name the first source, got: ${mixedWarning}`
);
assert(
  mixedWarning.includes("only the first source"),
  `mixed-source warning should state the single-source limitation, got: ${mixedWarning}`
);
assert(
  !mixedSourceResult.warnings.some((warning) => warning.includes("gap") || warning.includes("overlap")),
  `mixed-source timeline should not gain gap/overlap warnings, got:\n${mixedSourceResult.warnings.join("\n")}`
);

const fallbackSourceTimeline = {
  version: "0.1",
  source: { path: "sources/raw/input.mp4" },
  timeline: {
    tracks: [
      {
        id: "video",
        type: "video",
        items: [
          { start: 0, end: 2, sourceStart: 0 },
          { start: 2, end: 4, sourceStart: 2 }
        ]
      }
    ]
  },
  render: {
    variant: { aspect: "9:16", resolution: "1080x1920" }
  }
};
const fallbackSourceResult = validateTimeline(fallbackSourceTimeline);
assert(fallbackSourceResult.ok, `fallback-to-source.path timeline should validate:\n${formatValidationReport(fallbackSourceResult)}`);
assert(
  fallbackSourceResult.warnings.length === 0,
  `fallback-to-source.path timeline should have no warnings, got:\n${fallbackSourceResult.warnings.join("\n")}`
);

const mixedSourceFallbackTimeline = {
  version: "0.1",
  source: { path: "sources/raw/fallback.mp4" },
  timeline: {
    tracks: [
      {
        id: "video",
        type: "video",
        items: [
          { start: 0, end: 2, sourceStart: 0 },
          { source: "sources/raw/override.mp4", start: 2, end: 4, sourceStart: 2 }
        ]
      }
    ]
  },
  render: {
    variant: { aspect: "9:16", resolution: "1080x1920" }
  }
};
const mixedSourceFallbackResult = validateTimeline(mixedSourceFallbackTimeline);
assert(
  mixedSourceFallbackResult.ok,
  `source.path fallback with a per-item override should stay valid:\n${formatValidationReport(mixedSourceFallbackResult)}`
);
assert(
  mixedSourceFallbackResult.warnings.some((warning) => warning.includes("sources/raw/override.mp4")),
  `per-item source override should warn against the source.path fallback, got:\n${mixedSourceFallbackResult.warnings.join("\n")}`
);

const multipleVideoTracksTimeline = {
  version: "0.1",
  timeline: {
    tracks: [
      {
        id: "primary-video",
        type: "video",
        items: [{ source: "sources/raw/a.mp4", start: 0, end: 2, sourceStart: 0 }]
      },
      {
        id: "secondary-video",
        type: "video",
        items: [{ source: "sources/raw/b.mp4", start: 0, end: 2, sourceStart: 0 }]
      }
    ]
  },
  render: {
    variant: { aspect: "9:16", resolution: "1080x1920" }
  }
};
const multipleVideoTracksResult = validateTimeline(multipleVideoTracksTimeline);
assert(
  multipleVideoTracksResult.ok,
  `multiple video tracks should stay valid with a warning:\n${formatValidationReport(multipleVideoTracksResult)}`
);
assert(
  multipleVideoTracksResult.warnings.length === 1 &&
    multipleVideoTracksResult.warnings[0].includes("timeline.tracks.1") &&
    multipleVideoTracksResult.warnings[0].includes("first video track") &&
    multipleVideoTracksResult.warnings[0].includes("ignored"),
  `later video track should be reported as ignored, got:\n${multipleVideoTracksResult.warnings.join("\n")}`
);

// Negative cases: one per error rule in the "Schema rules" section of docs/timeline-json.md.
// Each case must fail validation and report an error at the documented path prefix, so dropping a
// validator check without updating the document fails this gate.
function mutate(mutator) {
  const next = structuredClone(starter);
  mutator(next);
  return next;
}

function withTranscript(transcript) {
  return mutate((doc) => {
    doc.transcript = transcript;
  });
}

function withTracks(tracks) {
  return mutate((doc) => {
    doc.timeline.tracks = tracks;
  });
}

const videoTrack = {
  id: "video",
  type: "video",
  items: [{ source: "sources/raw/input.mp4", sourceStart: 0, start: 0, end: 2 }]
};
const captionTrack = { id: "captions", type: "caption", items: [{ start: 0, end: 2, text: "こんにちは" }] };

const invalidCases = [
  { name: "root value is not an object", build: () => [], expectPath: "root value" },
  {
    name: "version is not 0.1",
    build: () => mutate((doc) => { doc.version = "0.2"; }),
    expectPath: "version"
  },
  {
    name: "source is not an object",
    build: () => mutate((doc) => { doc.source = "sources/raw/input.mp4"; }),
    expectPath: "source"
  },
  {
    name: "source.path is empty",
    build: () => mutate((doc) => { doc.source.path = ""; }),
    expectPath: "source.path"
  },
  {
    name: "source.audio is empty",
    build: () => mutate((doc) => { doc.source.audio = ""; }),
    expectPath: "source.audio"
  },
  {
    name: "transcript is not an object",
    build: () => mutate((doc) => { doc.transcript = "ja"; }),
    expectPath: "transcript"
  },
  {
    name: "transcript.language is empty",
    build: () => withTranscript({ language: "", segments: [] }),
    expectPath: "transcript.language"
  },
  {
    name: "transcript.segments is not an array",
    build: () => withTranscript({ language: "ja", segments: {} }),
    expectPath: "transcript.segments"
  },
  {
    name: "transcript segment is not an object",
    build: () => withTranscript({ language: "ja", segments: ["こんにちは"] }),
    expectPath: "transcript.segments.0"
  },
  {
    name: "transcript segment end is not greater than start",
    build: () => withTranscript({ language: "ja", segments: [{ start: 2, end: 2, text: "こんにちは" }] }),
    expectPath: "transcript.segments.0",
    expectIncludes: "must have numeric start/end"
  },
  {
    name: "transcript segment text is empty",
    build: () => withTranscript({ language: "ja", segments: [{ start: 0, end: 2, text: "" }] }),
    expectPath: "transcript.segments.0.text"
  },
  {
    name: "transcript segment speaker is not a string",
    build: () => withTranscript({ language: "ja", segments: [{ start: 0, end: 2, text: "こんにちは", speaker: 1 }] }),
    expectPath: "transcript.segments.0.speaker"
  },
  {
    name: "timeline.duration is not a finite number",
    build: () => mutate((doc) => { doc.timeline.duration = "4"; }),
    expectPath: "timeline.duration"
  },
  {
    name: "timeline.tracks is missing",
    build: () => mutate((doc) => { doc.timeline = { duration: 2 }; }),
    expectPath: "timeline.tracks"
  },
  {
    name: "timeline.tracks is empty",
    build: () => withTracks([]),
    expectPath: "timeline.tracks",
    expectIncludes: "at least one track"
  },
  {
    name: "timeline.tracks has no video track",
    build: () => withTracks([captionTrack]),
    expectPath: "timeline.tracks",
    expectIncludes: "must include one video track"
  },
  {
    name: "track is not an object",
    build: () => withTracks([videoTrack, "captions"]),
    expectPath: "timeline.tracks.1"
  },
  {
    name: "track has no id",
    build: () => withTracks([{ type: "video", items: videoTrack.items }]),
    expectPath: "timeline.tracks.0.id"
  },
  {
    name: "track type is not allowed",
    build: () => withTracks([videoTrack, { id: "audio", type: "audio", items: [] }]),
    expectPath: "timeline.tracks.1.type"
  },
  {
    name: "track items is not an array",
    build: () => withTracks([{ id: "video", type: "video" }]),
    expectPath: "timeline.tracks.0.items"
  },
  {
    name: "item is not an object",
    build: () => withTracks([{ id: "video", type: "video", items: ["nope"] }]),
    expectPath: "timeline.tracks.0.items.0"
  },
  {
    name: "caption item end is not greater than start",
    build: () => withTracks([videoTrack, { id: "captions", type: "caption", items: [{ start: 2, end: 2, text: "こんにちは" }] }]),
    expectPath: "timeline.tracks.1.items.0",
    expectIncludes: "must have numeric start/end"
  },
  {
    name: "video item source is empty",
    build: () => withTracks([{ id: "video", type: "video", items: [{ source: "", sourceStart: 0, start: 0, end: 2 }] }]),
    expectPath: "timeline.tracks.0.items.0.source"
  },
  {
    name: "video item sourceStart is not a number",
    build: () => withTracks([{ id: "video", type: "video", items: [{ sourceStart: "0", start: 0, end: 2 }] }]),
    expectPath: "timeline.tracks.0.items.0.sourceStart"
  },
  {
    name: "caption item has no text",
    build: () => withTracks([videoTrack, { id: "captions", type: "caption", items: [{ start: 0, end: 2 }] }]),
    expectPath: "timeline.tracks.1.items.0.text"
  },
  {
    name: "render.variant is missing",
    build: () => mutate((doc) => { doc.render = { output: "renders/output.mp4" }; }),
    expectPath: "render.variant"
  },
  {
    name: "render.variant.aspect is not allowed",
    build: () => mutate((doc) => { doc.render.variant.aspect = "4:3"; }),
    expectPath: "render.variant.aspect"
  },
  {
    name: "render.variant.resolution is empty",
    build: () => mutate((doc) => { doc.render.variant.resolution = ""; }),
    expectPath: "render.variant.resolution"
  },
  {
    name: "render.variant.safeArea is empty",
    build: () => mutate((doc) => { doc.render.variant.safeArea = ""; }),
    expectPath: "render.variant.safeArea"
  },
  {
    name: "render.output is empty",
    build: () => mutate((doc) => { doc.render.output = ""; }),
    expectPath: "render.output"
  }
];

for (const key of ["preset", "accent", "label", "speaker"]) {
  invalidCases.push({
    name: `caption item ${key} is not a string`,
    build: () =>
      withTracks([videoTrack, { id: "captions", type: "caption", items: [{ start: 0, end: 2, text: "こんにちは", [key]: 42 }] }]),
    expectPath: `timeline.tracks.1.items.0.${key}`
  });
}

for (const testCase of invalidCases) {
  const result = validateTimeline(testCase.build());
  assert(!result.ok, `${testCase.name} should fail validation:\n${formatValidationReport(result)}`);
  const reported = result.errors.find((error) => error.startsWith(testCase.expectPath));
  assert(
    reported !== undefined,
    `${testCase.name} should report an error at ${testCase.expectPath}, got:\n${result.errors.join("\n")}`
  );
  assert(
    testCase.expectIncludes === undefined || reported.includes(testCase.expectIncludes),
    `${testCase.name} should report "${testCase.expectIncludes}" at ${testCase.expectPath}, got: ${reported}`
  );
}

// Malformed JSON: every timeline consumer must name the project-relative file and Node's
// position, while a parseable but schema-invalid timeline keeps the validation report.
// Documented in the "Validation" section of docs/timeline-json.md.
const cliPath = path.join(repoRoot, "packages", "henshusha", "dist", "index.js");
const malformedProjectDir = mkdtempSync(path.join(realpathSync(tmpdir()), "henshusha-malformed-timeline-"));
try {
  const timelinesDir = path.join(malformedProjectDir, "timelines");
  mkdirSync(timelinesDir);
  const starterText = readFileSync(starterTimelinePath, "utf8");
  // Trailing comma before the final brace: a syntax error deep inside a long document, so
  // Node reports "at position N" instead of a short snippet.
  const malformedText = starterText.replace(/}\s*$/, ",}\n");
  let nodeMessage;
  try {
    JSON.parse(malformedText);
  } catch (error) {
    nodeMessage = error.message;
  }
  const position = /at position (\d+)/.exec(nodeMessage ?? "")?.[1];
  assert(position !== undefined, `malformed fixture should produce a Node position, got: ${nodeMessage}`);

  const relativeTimeline = path.join("timelines", "broken.timeline.json");
  writeFileSync(path.join(malformedProjectDir, relativeTimeline), malformedText);
  const expectedMessage = `Invalid JSON in ${relativeTimeline} at ${position}: ${nodeMessage}`;

  function runCli(args) {
    const result = spawnSync(process.execPath, [cliPath, ...args], {
      cwd: malformedProjectDir,
      encoding: "utf8",
      timeout: 60_000
    });
    assert(!result.error, String(result.error));
    return result;
  }

  for (const command of ["validate", "render", "remotion-props"]) {
    for (const args of [[command, "."], [command, ".", "--timeline", relativeTimeline]]) {
      const result = runCli(args);
      assert(result.status === 1, `${args.join(" ")} should exit 1, got ${result.status}:\n${result.stderr}`);
      assert(
        result.stderr.trim() === expectedMessage,
        `${args.join(" ")} should name the file and position, got:\n${result.stderr.trim()}`
      );
    }
  }

  const invalidButParseable = structuredClone(starter);
  invalidButParseable.version = "0.2";
  writeFileSync(path.join(malformedProjectDir, relativeTimeline), `${JSON.stringify(invalidButParseable, null, 2)}\n`);
  const invalidResult = validateTimeline(invalidButParseable);
  assert(!invalidResult.ok, "version 0.2 fixture should fail schema validation");
  const reportRun = runCli(["validate", ".", "--timeline", relativeTimeline]);
  assert(reportRun.status === 1, `schema-invalid timeline should exit 1, got ${reportRun.status}`);
  assert(
    reportRun.stderr.trim() === `Invalid Henshusha timeline:\n${formatValidationReport(invalidResult)}`,
    `schema-invalid but parseable timeline should keep the validation report, got:\n${reportRun.stderr.trim()}`
  );
} finally {
  rmSync(malformedProjectDir, { recursive: true, force: true });
}

// CLI warning contract: a 1-second gap and a 1-second overlap between adjacent video items
// must print the exact warning wording on stderr and still exit 0 (warning, not error),
// while a contiguous timeline prints no warning at all.
const warningProjectDir = mkdtempSync(path.join(realpathSync(tmpdir()), "henshusha-gap-overlap-"));
try {
  const timelinesDir = path.join(warningProjectDir, "timelines");
  mkdirSync(timelinesDir);
  const relativeTimeline = path.join("timelines", "main.timeline.json");
  const cliPath = path.join(repoRoot, "packages", "henshusha", "dist", "index.js");

  const oneSecondGapTimeline = structuredClone(gapTimeline);
  oneSecondGapTimeline.timeline.tracks[0].items[1] = { start: 5, end: 10, sourceStart: 5 };

  const warningCases = [
    {
      name: "1-second gap",
      timeline: oneSecondGapTimeline,
      expectedWarning:
        "timeline.tracks.0.items.1: gap from 4s to 5s — FFmpeg concat ignores gaps; set start to 4 or insert a video segment"
    },
    {
      name: "1-second overlap",
      timeline: overlapTimeline,
      expectedWarning:
        "timeline.tracks.0.items.1: overlap with previous item ending at 5s — FFmpeg concat plays segments back-to-back; trim start/end so items are contiguous"
    }
  ];

  for (const testCase of warningCases) {
    writeFileSync(path.join(warningProjectDir, relativeTimeline), `${JSON.stringify(testCase.timeline, null, 2)}\n`);
    const result = spawnSync(process.execPath, [cliPath, "validate", "."], {
      cwd: warningProjectDir,
      encoding: "utf8",
      timeout: 60_000
    });
    assert(!result.error, String(result.error));
    assert(
      result.status === 0,
      `${testCase.name} should exit 0 (warning, not error), got ${result.status}:\n${result.stderr}`
    );
    assert(
      result.stdout.trim() === `Valid timeline: ${relativeTimeline}`,
      `${testCase.name} should report a valid timeline, got:\n${result.stdout}`
    );
    assert(
      result.stderr.trim() === `Warning: ${testCase.expectedWarning}`,
      `${testCase.name} should print exactly the pinned warning, got:\n${result.stderr}`
    );
  }

  writeFileSync(path.join(warningProjectDir, relativeTimeline), `${JSON.stringify(singleSourceTimeline, null, 2)}\n`);
  const cleanRun = spawnSync(process.execPath, [cliPath, "validate", "."], {
    cwd: warningProjectDir,
    encoding: "utf8",
    timeout: 60_000
  });
  assert(!cleanRun.error, String(cleanRun.error));
  assert(cleanRun.status === 0, `clean timeline should exit 0, got ${cleanRun.status}:\n${cleanRun.stderr}`);
  assert(
    cleanRun.stdout.trim() === `Valid timeline: ${relativeTimeline}`,
    `clean timeline should report a valid timeline, got:\n${cleanRun.stdout}`
  );
  assert(
    cleanRun.stderr.trim() === "",
    `clean timeline should print no gap/overlap warning, got:\n${cleanRun.stderr}`
  );
} finally {
  rmSync(warningProjectDir, { recursive: true, force: true });
}

console.log("Timeline schema verification passed.");
