# Changelog

## [Unreleased]

- fix: deduplicate repeated runtimes in a persisted install manifest's `selectedAgents` so reruns stay idempotent.
- perf: avoid redundant metadata lookups while copying scaffold directories.
- fix: warn when video items reference sources other than the first item's source, and document the single-source FFmpeg render limitation.
- docs: mark `@henshusha/cli` as an internal unpublished stub in the root README, add a CLI surface note to the published package README, and guard both in `pnpm test:examples` (DOT-4704).
- fix: warn when `source.audio` is set because the single-input FFmpeg renderer takes audio only from the video input, and document the limitation (DOT-4845).
- fix: `henshusha new-project` no longer copies the sample template's `remotion/timeline-props.json`, so a new project never ships props naming `projects/sample-video`; `henshusha remotion-props` regenerates them with the real paths (DOT-4846).
- fix: report `No timeline found under <project>/timelines` instead of a raw `ENOENT` when a project has no `timelines/` directory (DOT-5077).
- fix: `validate`, `render` and `remotion-props` report `Invalid JSON in <project-relative timeline path> at <position>: <Node message>` for a malformed timeline instead of a bare `JSON.parse` error, and the shape is gated by `pnpm test:timeline-schema` (DOT-5078).
- fix: warn on stderr with `Warning: multiple timelines found; using <chosen> (others: <comma list>)` when a project holds several timelines and no `--timeline` was passed, so the silently discovered file is visible; the pick, exit code and stdout are unchanged (DOT-5079).

## [0.5.7] - 2026-10-20

- docs: use `henshusha@latest` in the packaged basic starter quickstart (DOT-2626, #77).
- Deduplicate skill source discovery in the scaffolder (DOT-2165, #74).
- Remaining commits in `v0.5.2..v0.5.7` touch docs, CI and dev tooling only; no packaged file change.

## [0.5.2] - 2026-09-27

- chore: periodic patch bump after 7+ days without npm publish; no packaged file change beyond the version bump.
- 0.5.3–0.5.6 were bump-only revisions of the private monorepo root version (later reverted) and were never published to npm; npm went straight from 0.5.2 to 0.5.7.

## [0.5.1] - 2026-07-21

- Publish the missed patch release after reconciling public workspace packages with the managed npm inventory.

## [0.5.0] - 2026-07-08

- Add embedded `henshusha init` release boundary: interactive agent checkbox TUI on TTY, `.henshusha/manifest.json` install records, skill collision reporting with `--force`, and `init --dry-run`.
- Document standalone vs embedded init modes in CLI help and package README.
- Extend `pnpm test:henshusha` coverage for init dry-run, manifest writes, and post-init `render --dry-run`.

## [0.4.10] - 2026-07-06

- Stabilize Timeline JSON validation with actionable JSON-path errors and gap/overlap warnings shared by `@henshusha/timeline` and `henshusha validate`.
- Align `docs/timeline-json.md` with the starter `main.timeline.json` and document FFmpeg gap/overlap behavior plus future transcript-to-caption mapping.
- Add `pnpm test:timeline-schema` regression checks for the canonical schema.

## [0.4.9] - 2026-07-04

- Add Buy Me a Coffee sponsor button to README and native GitHub funding link via `.github/FUNDING.yml` (b3c16fe; repo README and funding link only, no packaged file change).

[Unreleased]: https://github.com/eiei114/henshusha/compare/v0.5.7...HEAD
[0.5.7]: https://github.com/eiei114/henshusha/compare/v0.5.2...v0.5.7
[0.5.2]: https://github.com/eiei114/henshusha/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/eiei114/henshusha/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/eiei114/henshusha/compare/v0.4.10...v0.5.0
[0.4.10]: https://github.com/eiei114/henshusha/compare/v0.4.9...v0.4.10
[0.4.9]: https://github.com/eiei114/henshusha/compare/v0.4.8...v0.4.9
