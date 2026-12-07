#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const cliPath = path.join(repoRoot, "packages", "henshusha", "dist", "index.js");
const workspaceDir = realpathSync(mkdtempSync(path.join(tmpdir(), "henshusha-new-project-")));
const projectDir = path.join(workspaceDir, "projects", "promo");
const propsPath = path.join(projectDir, "remotion", "timeline-props.json");

function runCli(args) {
  const result = spawnSync(process.execPath, [cliPath, ...args], {
    cwd: workspaceDir,
    encoding: "utf8",
    timeout: 60_000
  });
  assert.ifError(result.error);
  assert.notEqual(result.status, null, `CLI terminated by ${result.signal}`);
  return result;
}

try {
  const created = runCli(["new-project", "promo"]);
  assert.equal(created.status, 0, created.stderr);

  assert.equal(existsSync(propsPath), false, "new-project must not copy the sample-video remotion props fixture");
  assert.ok(existsSync(path.join(projectDir, "timelines", "main.timeline.json")), "expected copied timelines/main.timeline.json");
  assert.ok(existsSync(path.join(projectDir, "scripts")), "expected copied scripts/ directory");
  for (const name of ["index.tsx", "Root.tsx", "text-templates.tsx"]) {
    assert.ok(existsSync(path.join(projectDir, "remotion", name)), `expected copied remotion/${name}`);
  }

  const validated = runCli(["validate", "projects/promo"]);
  assert.equal(validated.status, 0, validated.stderr);

  const propsRun = runCli(["remotion-props", "projects/promo"]);
  assert.equal(propsRun.status, 0, propsRun.stderr);
  const props = JSON.parse(readFileSync(propsPath, "utf8"));
  assert.equal(props.projectRoot, projectDir);
  assert.equal(props.timelinePath, path.join(projectDir, "timelines", "main.timeline.json"));
  assert.notEqual(props.createdAt, "1970-01-01T00:00:00.000Z", "remotion-props must write a real createdAt");
  assert.ok(!readFileSync(propsPath, "utf8").includes("projects/sample-video"), "props must not name projects/sample-video");

  const rerun = runCli(["new-project", "promo"]);
  assert.notEqual(rerun.status, 0, "new-project must refuse a non-empty target directory");
  assert.match(rerun.stderr, /not empty/i);

  console.log("Verified new-project drops the stale remotion props fixture, keeps scaffold files, and still rejects non-empty targets.");
} finally {
  rmSync(workspaceDir, { recursive: true, force: true });
}
