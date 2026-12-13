# Embedded init

`henshusha init` merges a Henshusha workspace into the repository you already have instead of creating a new studio folder.

```bash
npx henshusha@latest init [--dir <path>] [--no-install] [--force] [--dry-run]
```

## Release boundary

What `init` changes in an existing repository:

- Copies the workspace template into the target directory (`--dir`, default `.`): `projects/sample-video/`, `henshusha.config.json`, `remotion.config.ts`, `tsconfig.json`, `.gitattributes`, `README.md`.
- Copies the `henshusha-*` agent skills for the selected runtimes under the Git root: `.claude/skills/`, `.codex/skills/`, `.pi/skills/`.
- Merges the eight managed scripts (`validate`, `render`, `render:dry-run`, `remotion:props`, `remotion:preview`, `remotion:render`, `new-project`, `doctor:updates`) into the target `package.json` and adds a `henshusha` devDependency when none is present. An existing `package.json` keeps its `name`, `version`, `type` and other dependencies; a repository without one takes the target directory name as `name`.
- Merges one managed `# BEGIN henshusha` / `# END henshusha` block into the `.gitignore` at the Git root (path-prefixed when `--dir` is a subdirectory), keeping every existing line.
- Writes `.henshusha/manifest.json` at the Git root with the mode, the selected runtimes and the installed skill hashes.
- Runs the detected package manager's install unless `--no-install` is passed, which creates `node_modules/` and a lockfile.

What `init` never changes:

- No Git write of any kind: no commit, stage, branch, tag or remote, and no `git init` or nested `.git/`. The only Git command it runs is `git rev-parse --show-toplevel`.
- No overwrite of a file the template also ships, even with `--force`: your existing `README.md`, `tsconfig.json` or `.gitattributes` stays as-is.
- No deletion of skills for runtimes you did not select, and no modification of an existing file beyond the managed script keys, the `henshusha` devDependency and the managed `.gitignore` block.

`--dry-run` and `--force`:

- `--dry-run` prints the plan — target, Git root, skills root, selected runtimes, the `package.json`/manifest merge, the `.gitignore` block, and whether install would run — then exits 0 having written nothing. It does not check for skill collisions.
- Without `--force`, a `henshusha-*` skill whose content differs from the shipped one fails the run with the colliding paths and hashes before anything is written, and a differing managed script is kept with `Warning: kept existing script "<name>"; use --force to overwrite with Henshusha default`.
- `--force` overwrites those colliding skills and managed scripts with the Henshusha defaults. It never extends to template files.

Re-running `init` is idempotent: skills whose hash already matches are left untouched, the managed `.gitignore` block is replaced in place instead of duplicated, and the manifest is rewritten with the current selection.

An interactive TTY run without an agent flag shows a checkbox prompt for Claude Code / Codex / Pi; a non-interactive run reuses the manifest selection or falls back to all runtimes. Manual QA steps live in [embedded-init-qa.md](./embedded-init-qa.md).
