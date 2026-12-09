import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const cliPath = fileURLToPath(new URL("../packages/henshusha/dist/index.js", import.meta.url));
const fixturePath = new URL("../packages/henshusha/templates/basic/projects/sample-video/timelines/main.timeline.json", import.meta.url);
// A child process may report its cwd with symlinks or junctions resolved.
const projectDir = mkdtempSync(path.join(realpathSync(tmpdir()), "henshusha-timeline-selection-"));
const timelinesDir = path.join(projectDir, "timelines");
// Projects without a usable timelines directory must fail with the same actionable message.
const emptyProjectDir = mkdtempSync(path.join(realpathSync(tmpdir()), "henshusha-timeline-empty-"));
const missingProjectDir = mkdtempSync(path.join(realpathSync(tmpdir()), "henshusha-timeline-missing-"));
// A project with exactly one timeline must stay silent: the warning is only for ambiguity.
const singleProjectDir = mkdtempSync(path.join(realpathSync(tmpdir()), "henshusha-timeline-single-"));

// Filesystems may already enumerate in lexical order regardless of creation order.
// Force reverse order only for this project's timeline directory in the CLI process.
const reverseReaddir = `data:text/javascript,${encodeURIComponent(`
  import fs from "node:fs/promises";
  import { syncBuiltinESMExports } from "node:module";
  const readdir = fs.readdir;
  let reversed = false;
  fs.readdir = async (dir, ...options) => {
    const entries = await readdir(dir, ...options);
    if (dir !== ${JSON.stringify(timelinesDir)}) return entries;
    reversed = true;
    return entries.sort().reverse();
  };
  syncBuiltinESMExports();
  process.on("exit", (code) => {
    if (code === 0 && !reversed) {
      console.error("The fallback test did not force reverse timeline enumeration.");
      process.exitCode = 1;
    }
  });
`)}`;

function multipleTimelinesWarning(chosen, others) {
  const display = (name) => path.join("timelines", name);
  return `Warning: multiple timelines found; using ${display(chosen)} (others: ${others.map(display).join(", ")})`;
}

// Discovery must pick the same file as before and report it on stderr only.
function expectTimeline(relativePath, { rootDir = projectDir, nodeArgs = [], cliArgs = [], stderr = "" } = {}) {
  const result = spawnSync(process.execPath, [...nodeArgs, cliPath, "validate", ".", ...cliArgs], {
    cwd: rootDir,
    encoding: "utf8",
    timeout: 60_000
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), `Valid timeline: ${relativePath}`);
  assert.equal(result.stderr.trim(), stderr);
}

function expectNoTimeline(rootDir) {
  const result = spawnSync(process.execPath, [cliPath, "validate", "."], {
    cwd: rootDir,
    encoding: "utf8",
    timeout: 60_000
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stdout);
  const message = result.stderr.trim();
  assert.equal(message, `No timeline found under ${path.join(rootDir, "timelines")}`);
  assert.ok(!message.includes("ENOENT"), message);
}

try {
  mkdirSync(timelinesDir);
  for (const name of ["z.timeline.json", "a.timeline.json"]) {
    copyFileSync(fixturePath, path.join(timelinesDir, name));
  }
  expectTimeline(path.join("timelines", "a.timeline.json"), {
    nodeArgs: ["--import", reverseReaddir],
    // Two timelines and no --timeline: the lexical pick is announced on stderr only.
    stderr: multipleTimelinesWarning("a.timeline.json", ["z.timeline.json"])
  });

  copyFileSync(fixturePath, path.join(timelinesDir, "sample.timeline.json"));
  expectTimeline(path.join("timelines", "sample.timeline.json"), {
    stderr: multipleTimelinesWarning("sample.timeline.json", ["a.timeline.json", "z.timeline.json"])
  });

  copyFileSync(fixturePath, path.join(timelinesDir, "main.timeline.json"));
  const fourTimelinesWarning = multipleTimelinesWarning("main.timeline.json", [
    "a.timeline.json",
    "sample.timeline.json",
    "z.timeline.json"
  ]);
  expectTimeline(path.join("timelines", "main.timeline.json"), { stderr: fourTimelinesWarning });

  // An explicit --timeline removes the ambiguity, so the warning must disappear entirely.
  const explicit = path.join("timelines", "z.timeline.json");
  expectTimeline(explicit, { cliArgs: ["--timeline", explicit] });

  // The advisory never reaches stdout or a JSON artifact written by the same run.
  const props = spawnSync(process.execPath, [cliPath, "remotion-props", "."], {
    cwd: projectDir,
    encoding: "utf8",
    timeout: 60_000
  });
  assert.ifError(props.error);
  assert.equal(props.status, 0, props.stderr);
  assert.equal(props.stderr.trim(), fourTimelinesWarning);
  assert.ok(!props.stdout.includes("Warning:"), props.stdout);
  const propsArtifact = readFileSync(path.join(projectDir, "remotion", "timeline-props.json"), "utf8");
  assert.ok(!propsArtifact.includes("multiple timelines"), propsArtifact);
  assert.equal(JSON.parse(propsArtifact).timelinePath, path.join(projectDir, "timelines", "main.timeline.json"));

  // Exactly one timeline is unambiguous and stays silent.
  mkdirSync(path.join(singleProjectDir, "timelines"));
  copyFileSync(fixturePath, path.join(singleProjectDir, "timelines", "main.timeline.json"));
  expectTimeline(path.join("timelines", "main.timeline.json"), { rootDir: singleProjectDir });

  mkdirSync(path.join(emptyProjectDir, "timelines"));
  expectNoTimeline(emptyProjectDir);
  expectNoTimeline(missingProjectDir);

  console.log("Verified lexical fallback timeline selection, explicit, main, and sample precedence, the multiple-timeline warning and its suppression, and the missing or empty timelines directory error.");
} finally {
  rmSync(projectDir, { recursive: true, force: true });
  rmSync(singleProjectDir, { recursive: true, force: true });
  rmSync(emptyProjectDir, { recursive: true, force: true });
  rmSync(missingProjectDir, { recursive: true, force: true });
}
