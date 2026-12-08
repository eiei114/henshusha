# Henshusha

<p align="center">
  <img src="./assets/henshusha-icon.png" alt="Henshusha icon" width="180" />
</p>

[![npm version](https://img.shields.io/npm/v/henshusha?logo=npm)](https://www.npmjs.com/package/henshusha)
[![npm downloads](https://img.shields.io/npm/dm/henshusha?logo=npm&label=downloads%2Fmonth)](https://www.npmjs.com/package/henshusha)
[![publish](https://img.shields.io/github/actions/workflow/status/eiei114/henshusha/publish-henshusha.yml?branch=main&label=publish)](https://github.com/eiei114/henshusha/actions/workflows/publish-henshusha.yml)
[![license](https://img.shields.io/npm/l/henshusha)](./LICENSE)

Henshusha is an agent-native video editing workspace for Claude Code, Codex, and Pi.

It is not a traditional video editor. The goal is to scaffold a local workspace where AI coding agents can analyze source media, generate transcripts, edit a canonical Timeline JSON file, and render videos through Remotion and FFmpeg.

<a href="https://buymeacoffee.com/ekawano114m"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" width="217" height="60"></a>

## Target experience

```bash
bunx henshusha@latest my-studio
# or: npx henshusha@latest my-studio / pnpm dlx henshusha@latest my-studio
cd my-studio
claude # or codex / pi
```

Recommended for Bun users: keep `@latest` on the first scaffold command so Bun does not reuse an older cached starter.

```bash
bunx henshusha@latest demo
```

If Bun still reuses an old cache:

```bash
bun pm cache rm
bunx henshusha@latest my-studio
```

The starter installs Remotion dependencies, initializes a local Git repository, and pins a workspace-local `henshusha` CLI by default. Use `--no-install` or `--no-git` when you need a lighter scaffold.
Run `npm run doctor:updates` inside a generated workspace to check whether a newer package is available.

Then ask an agent:

> Work on `projects/sample-video`: turn the edit plan into manual cuts, add a midway title and caption overlays, then render a 9:16 short.

## Workspace model

`henshusha` creates a workspace root, not a single-video folder. The workspace can contain multiple video projects under `projects/`. Each video project owns its sources, scripts, transcripts, timelines, renders, and jobs.

```txt
my-studio/
  .git/
  .gitattributes
  .gitignore
  henshusha.config.json
  projects/
    sample-video/
      sources/raw/
      scripts/
      transcripts/
      timelines/
      renders/
      jobs/
  .claude/skills/
  .codex/skills/
  .pi/skills/
```

The first starter is biased toward manual timeline editing: human edit plan, explicit cuts, midway titles, large Japanese captions, 9:16 output, and Remotion text template components for richer captions/titles.

For `validate`, `render`, and `remotion-props`, the CLI uses `--timeline` if provided, then tries `timelines/main.timeline.json` and `timelines/sample.timeline.json` in that order. If neither exists, it takes the first `*.timeline.json` filename in `timelines/` in ascending UTF-16 code unit order (case-sensitive and locale-independent). When the project has no `timelines/` directory, or that directory holds no `*.timeline.json`, the command fails with `No timeline found under <project>/timelines` and exits 1.

## MVP Pipeline

```txt
source video
  -> manual edit plan
  -> Timeline JSON
  -> agent edits captions/cuts/render variant
  -> FFmpeg cut + overlay render
  -> optional Remotion preview/render with text templates
  -> mp4 output
```

## Packages

- `henshusha` — short workspace starter used as `bunx henshusha@latest` / `npx henshusha@latest`.
- `@henshusha/core` — config, job model, and pipeline primitives.
- `@henshusha/timeline` — Timeline JSON schema and helpers.
- `@henshusha/asr` — pluggable speech-to-text provider interface.
- `@henshusha/ffmpeg` — FFmpeg/ffprobe wrapper.
- `@henshusha/remotion` — Remotion render integration.
- `@henshusha/components` — reusable caption/layout/motion components.
- `@henshusha/templates` — starter video templates.
- `@henshusha/agent-kit` — Claude Code / Codex / Pi skills.
- `@henshusha/cli` — internal, unpublished stub (not on npm); the installable commands (`henshusha validate|render|doctor|new-project`) ship from the published `henshusha` package.

## Development

Henshusha can be developed directly from this repository. Obsidian/Monofold context is helpful for planning, but not required for contributors.

```bash
git clone https://github.com/eiei114/henshusha.git
cd henshusha
pnpm install
pnpm dev
```

Useful scripts:

- `pnpm dev` — run the default local development check.
- `pnpm dev:doctor` — run typechecks across all packages (same as `pnpm dev`).
- `pnpm dev:fixture` — create a local dogfood workspace under `.fixtures/basic-workspace`.

See [`docs/development.md`](docs/development.md) and [`docs/contributing.md`](docs/contributing.md).

## CI and automation

- **CI** runs on every PR and on pushes to `main` with a fast Ubuntu path for `pnpm typecheck`, `pnpm test:package-build`, `pnpm test:dependabot-config`, `pnpm test:dev-script-docs`, `pnpm test:ci-docs`, `pnpm test:version-policy-docs`, `pnpm test:publish-workflow`, `pnpm test:examples`, `pnpm test:timeline-schema`, `pnpm test:henshusha`, and `pnpm test:drawtext-escaping`.
- **Cross-platform smoke** runs the CLI entry regression on Ubuntu, macOS, and Windows so starter behavior stays portable.
- **Publish** is a manually approved release workflow on `main`; ordinary pushes and PR merges do not publish or create tags/releases.
- **Dependabot** keeps npm dependencies and GitHub Actions up to date in weekly grouped PRs.
- **Dependency Review** runs on PRs to flag risky dependency changes before merge.

## Status

**0.5.x shipped.** The manual Timeline JSON → FFmpeg cut + overlay render pipeline is live via the project-local `henshusha` CLI (`validate`, `render`, `remotion-props`, `doctor:updates`). Embedded `init` scaffolds workspaces with agent skills for `analyze-source`, `edit-timeline`, and `render`.

Current focus: stabilizing embedded init across Bun/pnpm/npx and bringing docs in line with what shipped. ASR remains deferred (provider interface only); Remotion render is partial (CLI emits props; in-workspace Remotion is the manual path).

See [`ROADMAP.md`](./ROADMAP.md) for package maturity, technical debt, and maintenance seeds.

## Bun support

Bun is a first-class contributor path.

```bash
bun install
bun run dev
bun run dev:fixture
```

`pnpm` remains supported because many npm publishing and monorepo workflows still expect it, but Henshusha scripts should stay compatible with Bun.
