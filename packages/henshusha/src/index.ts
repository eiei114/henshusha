#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { access, cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatValidationReport, parseResolution, validateTimeline } from "../../timeline/dist/index.js";
import { isInteractiveTerminal, promptAgentCheckboxSelection } from "./agent-prompt.js";
import {
  formatSkillCollisions,
  hashSkillDirectory,
  MANIFEST_RELATIVE_PATH,
  readInstallManifest,
  type AgentRuntime,
  type InstallManifest,
  type ManifestSkillRecord,
  type SkillCollision,
  writeInstallManifest
} from "./manifest.js";

const currentFile = fileURLToPath(import.meta.url);
const currentDir = path.dirname(currentFile);
const packageRoot = path.resolve(currentDir, "..");

type TrackType = "video" | "title" | "caption";
type Aspect = "16:9" | "9:16" | "1:1";

interface VideoItem { source?: string; start: number; end: number; sourceStart?: number }
interface TextItem { start: number; end: number; text: string; preset?: string; accent?: string; label?: string; speaker?: string }
interface Track { id: string; type: TrackType; items: Array<VideoItem | TextItem> }
interface Timeline {
  version: "0.1";
  source?: { path: string; audio?: string };
  timeline?: { duration?: number; tracks: Track[] };
  render: { output?: string; variant: { aspect: Aspect; resolution: string; safeArea?: string }; artDirection?: { preset?: string; captionStyle?: string } };
}

async function exists(target: string): Promise<boolean> {
  try { await access(target); return true; } catch { return false; }
}

async function findFirstExisting(candidates: string[]): Promise<string> {
  for (const candidate of candidates) if (await exists(candidate)) return candidate;
  throw new Error(`Missing required scaffold source. Tried:\n${candidates.join("\n")}`);
}

async function copyDirectoryContents(
  source: string,
  destination: string,
  options?: { skipNames?: ReadonlySet<string>; force?: boolean }
): Promise<void> {
  const skipNames = options?.skipNames ?? new Set<string>();
  const force = options?.force ?? false;
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (skipNames.has(entry.name)) continue;
    const sourcePath = path.join(source, entry.name);
    const destinationPath = path.join(destination, entry.name);
    const isDirectory = entry.isDirectory() ||
      (entry.isSymbolicLink() && (await stat(sourcePath)).isDirectory());
    if (isDirectory) await copyDirectoryContents(sourcePath, destinationPath, options);
    else await cp(sourcePath, destinationPath, { force, errorOnExist: false });
  }
}

const AGENT_SKILL_DIRS: Record<AgentRuntime, string> = {
  claude: ".claude/skills",
  codex: ".codex/skills",
  pi: ".pi/skills"
};

const ALL_AGENT_RUNTIMES: AgentRuntime[] = ["claude", "codex", "pi"];

type HenshushaSkillSource = { entry: string; sourcePath: string; hash: string };

async function listHenshushaSkillSources(skillsSource: string): Promise<HenshushaSkillSource[]> {
  const skills: HenshushaSkillSource[] = [];
  for (const entry of await readdir(skillsSource)) {
    if (!entry.startsWith("henshusha-")) continue;
    const sourcePath = path.join(skillsSource, entry);
    const info = await stat(sourcePath);
    if (!info.isDirectory()) continue;
    const hash = await hashSkillDirectory(sourcePath);
    if (hash) skills.push({ entry, sourcePath, hash });
  }
  return skills;
}

type AgentSelection =
  | { mode: "all" }
  | { mode: "none" }
  | { mode: "selected"; agents: AgentRuntime[] };

function parseAgentsOption(value: string): AgentRuntime[] {
  const tokens = value.split(",").map((part) => part.trim().toLowerCase()).filter(Boolean);
  if (tokens.length === 0) {
    throw new Error("--agents requires at least one runtime name. Supported runtimes: claude, codex, pi. Example: --agents claude,codex,pi");
  }
  const unknown = tokens.filter((name) => !Object.hasOwn(AGENT_SKILL_DIRS, name));
  if (unknown.length > 0) {
    throw new Error(`Unknown agent runtime(s): ${unknown.join(", ")}. Supported runtimes: claude, codex, pi. Example: --agents claude,codex,pi`);
  }
  return [...new Set(tokens)] as AgentRuntime[];
}

function resolveAgentSelection(argv: string[]): AgentSelection {
  const noSkills = argv.includes("--no-skills");
  const allAgents = argv.includes("--all-agents");
  const agentsValue = parseOption(argv, "--agents");
  const specified = [noSkills, allAgents, agentsValue !== undefined].filter(Boolean).length;
  if (specified > 1) throw new Error("Use only one of --agents, --all-agents, or --no-skills");
  if (noSkills) return { mode: "none" };
  if (allAgents) return { mode: "all" };
  if (agentsValue !== undefined) return { mode: "selected", agents: parseAgentsOption(agentsValue) };
  return { mode: "all" };
}

function selectedAgentRuntimes(selection: AgentSelection): AgentRuntime[] {
  if (selection.mode === "none") return [];
  if (selection.mode === "all") return ALL_AGENT_RUNTIMES;
  return selection.agents;
}

function hasExplicitAgentFlags(argv: string[]): boolean {
  return argv.includes("--no-skills") || argv.includes("--all-agents") || parseOption(argv, "--agents") !== undefined;
}

async function resolveInitAgentSelection(
  argv: string[],
  skillsRoot: string,
  options?: { dryRun?: boolean }
): Promise<AgentSelection> {
  const manifest = await readInstallManifest(skillsRoot);
  if (hasExplicitAgentFlags(argv)) return resolveAgentSelection(argv);
  const defaults = manifest?.selectedAgents?.length ? manifest.selectedAgents : ALL_AGENT_RUNTIMES;
  if (!options?.dryRun && isInteractiveTerminal()) {
    const selected = await promptAgentCheckboxSelection(defaults);
    return { mode: "selected", agents: selected };
  }
  if (manifest?.selectedAgents?.length) return { mode: "selected", agents: manifest.selectedAgents };
  return { mode: "all" };
}

async function detectSkillCollisions(
  skillsSource: string,
  skillsRoot: string,
  selection: AgentSelection
): Promise<SkillCollision[]> {
  const collisions: SkillCollision[] = [];
  const skills = await listHenshushaSkillSources(skillsSource);
  for (const agent of selectedAgentRuntimes(selection)) {
    const runtimeSkillsDir = path.join(skillsRoot, AGENT_SKILL_DIRS[agent]);
    for (const { entry, hash: desiredHash } of skills) {
      const targetPath = path.join(runtimeSkillsDir, entry);
      if (!(await exists(path.join(targetPath, "SKILL.md")))) continue;
      const existingHash = await hashSkillDirectory(targetPath);
      if (existingHash && existingHash !== desiredHash) {
        collisions.push({ agent, skill: entry, targetPath, existingHash, desiredHash });
      }
    }
  }
  return collisions;
}

async function copyHenshushaSkills(
  skillsSource: string,
  runtimeSkillsDir: string,
  agent: AgentRuntime,
  skillsRoot: string,
  force: boolean
): Promise<ManifestSkillRecord[]> {
  const installed: ManifestSkillRecord[] = [];
  await mkdir(runtimeSkillsDir, { recursive: true });
  for (const { entry, sourcePath, hash: desiredHash } of await listHenshushaSkillSources(skillsSource)) {
    const targetPath = path.join(runtimeSkillsDir, entry);
    const relativePath = normalizePathForPackageJson(path.relative(skillsRoot, targetPath));
    let overwrite = false;
    if (await exists(path.join(targetPath, "SKILL.md"))) {
      const existingHash = await hashSkillDirectory(targetPath);
      if (existingHash === desiredHash) {
        installed.push({ agent, skill: entry, relativePath, hash: desiredHash });
        continue;
      }
      if (existingHash && existingHash !== desiredHash && !force) continue;
      if (existingHash && existingHash !== desiredHash && force) overwrite = true;
    }
    await copyDirectoryContents(sourcePath, targetPath, { force: overwrite });
    installed.push({ agent, skill: entry, relativePath, hash: desiredHash });
  }
  return installed;
}

async function copySkills(
  skillsSource: string,
  skillsRoot: string,
  selection: AgentSelection,
  force: boolean
): Promise<ManifestSkillRecord[]> {
  const installed: ManifestSkillRecord[] = [];
  for (const agent of selectedAgentRuntimes(selection)) {
    installed.push(
      ...(await copyHenshushaSkills(skillsSource, path.join(skillsRoot, AGENT_SKILL_DIRS[agent]), agent, skillsRoot, force))
    );
  }
  return installed;
}

function normalizePathForPackageJson(target: string): string {
  return target.split(path.sep).join("/");
}

async function workspaceCliDependency(projectRoot: string): Promise<string> {
  const localSourceEntry = path.join(packageRoot, "src", "index.ts");
  if (await exists(localSourceEntry)) {
    const relative = normalizePathForPackageJson(path.relative(projectRoot, packageRoot));
    const safeRelative = relative.startsWith(".") ? relative : `./${relative}`;
    return `file:${safeRelative}`;
  }
  return readPackageVersion();
}

const HENSHUSHA_GITIGNORE_BEGIN = "# BEGIN henshusha";
const HENSHUSHA_GITIGNORE_END = "# END henshusha";

const HENSHUSHA_SCRIPT_KEYS = [
  "validate",
  "render:dry-run",
  "render",
  "remotion:props",
  "remotion:preview",
  "remotion:render",
  "new-project",
  "doctor:updates"
] as const;

function pathPrefixFromTo(fromDir: string, toDir: string): string {
  const relative = normalizePathForPackageJson(path.relative(fromDir, toDir));
  if (!relative || relative === ".") return "";
  return `${relative}/`;
}

function workspaceProjectPath(workspaceRoot: string, scriptRoot = workspaceRoot): string {
  const projectDir = path.join(workspaceRoot, "projects", "sample-video");
  const relative = normalizePathForPackageJson(path.relative(scriptRoot, projectDir));
  return relative || "projects/sample-video";
}

function henshushaWorkspaceScripts(projectPath: string): Record<string, string> {
  return {
    validate: `henshusha validate ${projectPath}`,
    "render:dry-run": `henshusha render ${projectPath} --dry-run`,
    render: `henshusha render ${projectPath}`,
    "remotion:props": `henshusha remotion-props ${projectPath}`,
    "remotion:preview": `henshusha remotion-props ${projectPath} && remotion preview ${projectPath}/remotion/index.tsx`,
    "remotion:render": `henshusha remotion-props ${projectPath} && remotion render ${projectPath}/remotion/index.tsx HenshushaTimeline ${projectPath}/renders/remotion-output.mp4`,
    "new-project": "henshusha new-project",
    "doctor:updates": "henshusha doctor --updates"
  };
}

function henshushaGitignoreBlockLines(pathPrefix: string): string[] {
  const prefix = (line: string) => (line.startsWith("!") ? `!${pathPrefix}${line.slice(1)}` : `${pathPrefix}${line}`);
  return [
    "# Henshusha generated outputs",
    prefix("projects/*/sources/raw/*"),
    prefix("!projects/*/sources/raw/.gitkeep"),
    prefix("projects/*/renders/*.mp4"),
    prefix("projects/*/renders/*.mov"),
    prefix("projects/*/renders/*.webm"),
    prefix("projects/*/jobs/*.json"),
    prefix("projects/*/remotion/timeline-props.json"),
    "",
    "# Keep directory placeholders",
    prefix("!projects/*/renders/.gitkeep"),
    prefix("!projects/*/jobs/.gitkeep")
  ];
}

function mergeHenshushaGitignoreBlock(existing: string, blockBody: string): string {
  const block = `${HENSHUSHA_GITIGNORE_BEGIN}\n${blockBody.trimEnd()}\n${HENSHUSHA_GITIGNORE_END}`;
  const beginIndex = existing.indexOf(HENSHUSHA_GITIGNORE_BEGIN);
  const endIndex = existing.indexOf(HENSHUSHA_GITIGNORE_END);
  if (beginIndex !== -1 && endIndex !== -1 && endIndex > beginIndex) {
    const before = existing.slice(0, beginIndex).replace(/\n?$/, "");
    const after = existing.slice(endIndex + HENSHUSHA_GITIGNORE_END.length).replace(/^\n?/, "");
    const parts = [before, block, after].filter((part) => part.length > 0);
    return `${parts.join("\n")}\n`;
  }
  const trimmed = existing.replace(/\n?$/, "");
  if (!trimmed) return `${block}\n`;
  return `${trimmed}\n\n${block}\n`;
}

function mergeHenshushaScripts(
  existingScripts: Record<string, string> | undefined,
  desiredScripts: Record<string, string>,
  force: boolean
): Record<string, string> {
  const merged = { ...(existingScripts ?? {}) };
  for (const key of HENSHUSHA_SCRIPT_KEYS) {
    const desired = desiredScripts[key];
    if (!desired) continue;
    if (!(key in merged)) {
      merged[key] = desired;
      continue;
    }
    if (merged[key] === desired) continue;
    if (force) merged[key] = desired;
    else console.warn(`Warning: kept existing script "${key}"; use --force to overwrite with Henshusha default`);
  }
  return merged;
}

async function updateWorkspacePackageJson(
  projectRoot: string,
  workspaceName: string,
  options?: {
    preserveExistingMetadata?: boolean;
    force?: boolean;
    workspaceRoot?: string;
    mergeMode?: boolean;
  }
): Promise<void> {
  const packageJsonPath = path.join(projectRoot, "package.json");
  if (!(await exists(packageJsonPath))) return;
  const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8")) as {
    name?: string;
    version?: string;
    type?: string;
    scripts?: Record<string, string>;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const workspaceRoot = options?.workspaceRoot ?? projectRoot;
  const projectPath = workspaceProjectPath(workspaceRoot, projectRoot);
  const desiredScripts = henshushaWorkspaceScripts(projectPath);
  if (options?.mergeMode && options.preserveExistingMetadata) {
    packageJson.scripts = mergeHenshushaScripts(packageJson.scripts, desiredScripts, options.force ?? false);
    if (!packageJson.devDependencies?.henshusha) {
      packageJson.devDependencies = {
        ...packageJson.devDependencies,
        henshusha: await workspaceCliDependency(projectRoot)
      };
    }
  } else if (options?.preserveExistingMetadata) {
    packageJson.scripts = mergeHenshushaScripts(packageJson.scripts, desiredScripts, false);
    if (!packageJson.devDependencies?.henshusha) {
      packageJson.devDependencies = {
        ...packageJson.devDependencies,
        henshusha: await workspaceCliDependency(projectRoot)
      };
    }
  } else {
    packageJson.name = workspaceName;
    packageJson.scripts = { ...packageJson.scripts, ...desiredScripts };
    packageJson.devDependencies = {
      ...packageJson.devDependencies,
      henshusha: await workspaceCliDependency(projectRoot)
    };
  }
  await writeFile(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`, "utf8");
}

async function mergeEmbeddedWorkspaceGitignore(
  workspaceRoot: string,
  options?: { gitRoot?: string }
): Promise<void> {
  const gitignoreDir = options?.gitRoot ?? workspaceRoot;
  const gitignorePath = path.join(gitignoreDir, ".gitignore");
  const pathPrefix = pathPrefixFromTo(gitignoreDir, workspaceRoot);
  const blockBody = henshushaGitignoreBlockLines(pathPrefix).join("\n");
  const existing = (await exists(gitignorePath)) ? await readFile(gitignorePath, "utf8") : "";
  const merged = mergeHenshushaGitignoreBlock(existing, blockBody);
  if (merged === existing) return;
  await writeFile(gitignorePath, merged, "utf8");
}

type PackageManager = "npm" | "pnpm" | "bun" | "yarn";

function detectPackageManager(): PackageManager {
  const userAgent = process.env.npm_config_user_agent ?? "";
  const execPath = process.env.npm_execpath ?? "";
  if (userAgent.startsWith("bun/") || /bun/i.test(execPath)) return "bun";
  if (userAgent.startsWith("pnpm/") || /pnpm/i.test(execPath)) return "pnpm";
  if (userAgent.startsWith("yarn/") || /yarn/i.test(execPath)) return "yarn";
  return "npm";
}

function installCommand(packageManager: PackageManager): { command: string; args: string[] } {
  if (packageManager === "bun") return { command: "bun", args: ["install"] };
  if (packageManager === "pnpm") return { command: "pnpm", args: ["install"] };
  if (packageManager === "yarn") return { command: "yarn", args: ["install"] };
  return { command: "npm", args: ["install"] };
}

function spawnCommand(command: string, args: string[]): { command: string; args: string[] } {
  if (process.platform === "win32" && ["npm", "pnpm", "yarn"].includes(command)) {
    return { command: "cmd.exe", args: ["/d", "/s", "/c", command, ...args] };
  }
  return { command, args };
}

async function installWorkspaceDependencies(projectRoot: string, packageManager = detectPackageManager()): Promise<{ ok: boolean; command: string }> {
  const { command, args } = installCommand(packageManager);
  const display = [command, ...args].join(" ");
  console.log(`Installing workspace dependencies with ${display}...`);
  return await new Promise((resolve) => {
    const executable = spawnCommand(command, args);
    const child = spawn(executable.command, executable.args, {
      cwd: projectRoot,
      stdio: "inherit",
      shell: false
    });
    child.on("error", (error) => {
      console.warn(`Dependency install failed to start: ${error.message}`);
      resolve({ ok: false, command: display });
    });
    child.on("exit", (code) => resolve({ ok: code === 0, command: display }));
  });
}

async function runGit(projectRoot: string, args: string[]): Promise<{ ok: boolean; command: string }> {
  const display = ["git", ...args].join(" ");
  return await new Promise((resolve) => {
    const child = spawn("git", args, {
      cwd: projectRoot,
      stdio: "ignore",
      shell: false
    });
    child.on("error", () => resolve({ ok: false, command: display }));
    child.on("exit", (code) => resolve({ ok: code === 0, command: display }));
  });
}

async function runGitWithOutput(
  projectRoot: string,
  args: string[]
): Promise<{ ok: boolean; command: string; stdout: string }> {
  const display = ["git", ...args].join(" ");
  return await new Promise((resolve) => {
    let stdout = "";
    const child = spawn("git", args, {
      cwd: projectRoot,
      stdio: ["ignore", "pipe", "ignore"],
      shell: false
    });
    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.on("error", () => resolve({ ok: false, command: display, stdout: "" }));
    child.on("close", (code) => resolve({ ok: code === 0, command: display, stdout }));
  });
}

async function findGitRoot(startDir: string): Promise<string | undefined> {
  const result = await runGitWithOutput(startDir, ["rev-parse", "--show-toplevel"]);
  if (!result.ok) return undefined;
  const root = result.stdout.trim();
  return root || undefined;
}

async function initializeGitRepository(projectRoot: string): Promise<{ ok: boolean; command: string }> {
  if (await exists(path.join(projectRoot, ".git"))) return { ok: true, command: "git init" };
  const initMain = await runGit(projectRoot, ["init", "--initial-branch=main"]);
  if (initMain.ok) return initMain;
  return await runGit(projectRoot, ["init"]);
}

function isNumber(value: unknown): value is number { return typeof value === "number" && Number.isFinite(value); }

async function parseTimelineJson(projectRoot: string, timelinePath: string): Promise<unknown> {
  const raw = await readFile(timelinePath, "utf8");
  try {
    return JSON.parse(raw) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const relativePath = path.relative(projectRoot, timelinePath);
    // Keep CI logs portable: name the project-relative path when the timeline is inside the project root.
    const displayPath = relativePath.startsWith("..") || path.isAbsolute(relativePath) ? timelinePath : relativePath;
    // Node reports "at position N" only for some syntax errors; keep its number when present.
    const position = /at position (\d+)/.exec(message)?.[1];
    throw new Error(`Invalid JSON in ${displayPath}${position === undefined ? "" : ` at ${position}`}: ${message}`);
  }
}

async function readTimeline(projectRoot: string, timelinePath: string): Promise<Timeline> {
  const parsed = await parseTimelineJson(projectRoot, timelinePath);
  const result = validateTimeline(parsed);
  if (!result.ok) throw new Error(`Invalid Henshusha timeline:\n${formatValidationReport(result)}`);
  return parsed as Timeline;
}

function parseOption(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} requires a value`);
  return value;
}

function hasFlag(argv: string[], name: string): boolean {
  return argv.includes(name);
}

const valueOptions = new Set(["--timeline", "--output", "--plan-output", "--fps"]);

function firstPositional(argv: string[], fallback: string): string {
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (!value) continue;
    if (valueOptions.has(value)) {
      index += 1;
      continue;
    }
    if (value.startsWith("--")) continue;
    return value;
  }
  return fallback;
}

// Discovery precedence for projects that do not pass --timeline.
const timelinePrecedence = ["main.timeline.json", "sample.timeline.json"];

async function listTimelines(projectRoot: string): Promise<string[]> {
  let entries: string[];
  try {
    entries = await readdir(path.join(projectRoot, "timelines"));
  } catch (error) {
    // A missing timelines directory is a user-facing "no timeline" case, not a filesystem fault.
    if ((error as { code?: string }).code !== "ENOENT") throw error;
    entries = [];
  }
  return entries.filter((entry) => entry.endsWith(".timeline.json")).sort();
}

async function findTimelinePath(projectRoot: string, explicit?: string): Promise<string> {
  if (explicit) return path.isAbsolute(explicit) ? explicit : path.resolve(projectRoot, explicit);
  const timelinesDir = path.join(projectRoot, "timelines");
  const names = await listTimelines(projectRoot);
  const chosen = timelinePrecedence.find((name) => names.includes(name)) ?? names[0];
  if (!chosen) throw new Error(`No timeline found under ${timelinesDir}`);
  const others = names.filter((name) => name !== chosen);
  // Silent discovery hides sibling timelines, so name the pick before any work starts;
  // --timeline is the explicit answer and must never warn.
  if (others.length > 0) {
    const relative = (name: string) => path.relative(process.cwd(), path.join(timelinesDir, name));
    console.warn(`Warning: multiple timelines found; using ${relative(chosen)} (others: ${others.map(relative).join(", ")})`);
  }
  return path.join(timelinesDir, chosen);
}

function projectPath(projectRoot: string, relativePath: string): string {
  return path.isAbsolute(relativePath) ? relativePath : path.resolve(projectRoot, relativePath);
}

function defaultFontFile(): string | undefined {
  if (process.platform !== "win32") return undefined;
  return "C\\:/Windows/Fonts/meiryo.ttc";
}

function drawText(item: TextItem, type: TrackType, textFile: string): string {
  const preset = item.preset ?? (type === "title" ? "bold-center" : "bottom-caption");
  const isLowerThird = preset === "lower-third";
  const isQuoteCard = preset === "quote-card";
  const isBottom = !isQuoteCard && (isLowerThird || preset.includes("bottom") || preset.includes("caption") || type === "caption");
  const fontSize = isBottom ? 54 : 76;
  const x = isLowerThird ? "w*0.08" : "(w-text_w)/2";
  const y = isBottom ? "h-(text_h*3)" : "(h-text_h)/2";
  const boxColor = type === "title" ? "black@0.55" : "black@0.45";
  const fontFile = defaultFontFile();
  const options = [
    ...(fontFile ? [`fontfile='${fontFile}'`] : []),
    // Text is loaded from a UTF-8 sidecar so user characters never pass through
    // the filtergraph's nested quote/escape parsers.
    `expansion=none`,
    `textfile='${textFile}'`,
    `fontsize=${fontSize}`,
    "fontcolor=white",
    "box=1",
    `boxcolor=${boxColor}`,
    "boxborderw=28",
    `x=${x}`,
    `y=${y}`,
    `enable='between(t,${item.start},${item.end})'`
  ];
  return `drawtext=${options.join(":")}`;
}

function videoTrack(timeline: Timeline): Track {
  const track = timeline.timeline?.tracks.find((candidate) => candidate.type === "video");
  if (!track) throw new Error("timeline.tracks must include a video track");
  return track;
}

function textTracks(timeline: Timeline): Track[] {
  return timeline.timeline?.tracks.filter((track) => track.type === "title" || track.type === "caption") ?? [];
}

function outputPath(projectRoot: string, timeline: Timeline, override?: string): string {
  return projectPath(projectRoot, override ?? timeline.render.output ?? "renders/output.mp4");
}

function primarySourcePath(projectRoot: string, timeline: Timeline): string {
  const items = videoTrack(timeline).items as VideoItem[];
  const firstItem = items[0];
  const source = firstItem?.source ?? timeline.source?.path;
  if (!source) throw new Error("source.path or first video item source is required");
  return projectPath(projectRoot, source);
}

async function probeHasAudio(mediaPath: string): Promise<boolean> {
  return await new Promise((resolve) => {
    const child = spawn("ffprobe", [
      "-hide_banner",
      "-select_streams", "a",
      "-show_entries", "stream=codec_type",
      "-of", "csv=p=0",
      mediaPath
    ], { stdio: ["ignore", "pipe", "ignore"] });
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    child.on("error", () => resolve(false));
    child.on("exit", (code) => resolve(code === 0 && output.trim().includes("audio")));
  });
}

async function writeOverlayTextFiles(projectRoot: string, timeline: Timeline): Promise<string[]> {
  const items = textTracks(timeline).flatMap((track) => track.items as TextItem[]);
  const directory = path.join(projectRoot, "jobs", "drawtext-text");
  await mkdir(directory, { recursive: true });
  return await Promise.all(items.map(async (item, index) => {
    const fileName = `overlay-${index}.txt`;
    await writeFile(path.join(directory, fileName), item.text, "utf8");
    return path.posix.join("jobs", "drawtext-text", fileName);
  }));
}

function buildFfmpegArgs(projectRoot: string, timeline: Timeline, output: string, hasAudio: boolean, textFiles: string[]): string[] {
  const items = videoTrack(timeline).items as VideoItem[];
  if (items.length === 0) throw new Error("video track must include at least one item");
  const firstItem = items[0];
  const source = firstItem?.source ?? timeline.source?.path;
  if (!source) throw new Error("source.path or first video item source is required");
  const { width, height } = parseResolution(timeline.render.variant.resolution);
  const filters: string[] = [];
  const concatInputs: string[] = [];
  for (const [index, item] of items.entries()) {
    const sourceStart = item.sourceStart ?? 0;
    const duration = item.end - item.start;
    filters.push(`[0:v]trim=start=${sourceStart}:duration=${duration},setpts=PTS-STARTPTS[v${index}]`);
    if (hasAudio) {
      filters.push(`[0:a]atrim=start=${sourceStart}:duration=${duration},asetpts=PTS-STARTPTS[a${index}]`);
      concatInputs.push(`[v${index}][a${index}]`);
    } else {
      concatInputs.push(`[v${index}]`);
    }
  }
  filters.push(`${concatInputs.join("")}concat=n=${items.length}:v=1:a=${hasAudio ? 1 : 0}[cv]${hasAudio ? "[ca]" : ""}`);
  filters.push(`[cv]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}[base]`);
  let current = "base";
  let overlay = 0;
  for (const track of textTracks(timeline)) {
    for (const item of track.items as TextItem[]) {
      const next = `txt${overlay}`;
      const textFile = textFiles[overlay];
      if (!textFile) throw new Error(`Missing drawtext sidecar for overlay ${overlay}`);
      filters.push(`[${current}]${drawText(item, track.type, textFile)}[${next}]`);
      current = next;
      overlay += 1;
    }
  }
  const args = ["-y", "-i", projectPath(projectRoot, source), "-filter_complex", filters.join(";"), "-map", `[${current}]`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart"];
  if (hasAudio) args.push("-map", "[ca]", "-c:a", "aac");
  args.push(output);
  return args;
}

async function runFfmpeg(args: string[], cwd: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn("ffmpeg", args, { cwd, stdio: "inherit" });
    child.on("error", (error) => reject(new Error(`Failed to start ffmpeg. Is ffmpeg installed? ${error.message}`)));
    child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`ffmpeg exited with code ${code ?? "unknown"}`)));
  });
}

async function readPackageVersion(): Promise<string> {
  const packageJson = JSON.parse(await readFile(path.join(packageRoot, "package.json"), "utf8")) as { version?: string };
  return packageJson.version ?? "0.0.0";
}

function compareVersions(a: string, b: string): number {
  const left = a.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  const right = b.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const delta = (left[index] ?? 0) - (right[index] ?? 0);
    if (delta !== 0) return delta;
  }
  return 0;
}

async function npmViewVersion(packageName: string): Promise<string | undefined> {
  return await new Promise((resolve) => {
    const executable = spawnCommand("npm", ["view", packageName, "version", "--silent"]);
    const child = spawn(executable.command, executable.args, {
      stdio: ["ignore", "pipe", "pipe"],
      shell: false
    });
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    child.on("error", () => resolve(undefined));
    child.on("exit", (code) => resolve(code === 0 ? output.trim().split(/\s+/)[0] : undefined));
  });
}

async function checkForUpdates(): Promise<void> {
  const current = await readPackageVersion();
  const latest = await npmViewVersion("henshusha");
  if (!latest) {
    console.warn("Could not check npm for henshusha updates.");
    return;
  }
  if (compareVersions(latest, current) > 0) {
    console.log(`Update available: henshusha ${current} -> ${latest}`);
    console.log("Update command: npm install -g henshusha@latest, or rerun with npx henshusha@latest");
    console.log("Workspace update path: npx henshusha@latest doctor --updates now; full workspace upgrade command is planned.");
    return;
  }
  console.log(`henshusha is up to date (${current}).`);
}

async function runCapture(command: string, args: string[]): Promise<{ ok: boolean; stdout: string }> {
  return await new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], shell: false });
    let stdout = "";
    child.stdout?.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
    child.on("error", () => resolve({ ok: false, stdout: "" }));
    child.on("exit", (code) => resolve({ ok: code === 0, stdout }));
  });
}

function ffmpegInstallHints(): string[] {
  if (process.platform === "win32") {
    return [
      "Windows install options:",
      "  winget install Gyan.FFmpeg",
      "  https://www.gyan.dev/ffmpeg/builds/",
      "Ensure ffmpeg and ffprobe are on PATH, then rerun: henshusha doctor"
    ];
  }
  return [
    "Install options:",
    "  macOS: brew install ffmpeg",
    "  Linux: use your distro package manager or https://ffmpeg.org/download.html",
    "Ensure ffmpeg and ffprobe are on PATH, then rerun: henshusha doctor"
  ];
}

async function doctor(argv: string[] = []): Promise<void> {
  console.log("Henshusha doctor");
  const ffmpegVersion = await runCapture("ffmpeg", ["-version"]);
  const ffprobeVersion = await runCapture("ffprobe", ["-version"]);
  if (ffmpegVersion.ok) {
    const firstLine = ffmpegVersion.stdout.split(/\r?\n/)[0] ?? "ffmpeg";
    console.log(`ffmpeg: ok (${firstLine})`);
  } else {
    console.warn("ffmpeg: missing (required for render)");
    for (const line of ffmpegInstallHints()) console.warn(line);
  }
  if (ffprobeVersion.ok) {
    const firstLine = ffprobeVersion.stdout.split(/\r?\n/)[0] ?? "ffprobe";
    console.log(`ffprobe: ok (${firstLine})`);
  } else {
    console.warn("ffprobe: missing (required for render metadata checks)");
  }
  if (hasFlag(argv, "--updates")) await checkForUpdates();
}

async function validateProject(argv: string[]): Promise<void> {
  const projectRoot = path.resolve(process.cwd(), firstPositional(argv, "projects/sample-video"));
  const timelinePath = await findTimelinePath(projectRoot, parseOption(argv, "--timeline"));
  const result = validateTimeline(await parseTimelineJson(projectRoot, timelinePath));
  if (!result.ok) throw new Error(`Invalid Henshusha timeline:\n${formatValidationReport(result)}`);
  console.log(`Valid timeline: ${path.relative(process.cwd(), timelinePath)}`);
  for (const warning of result.warnings) console.warn(`Warning: ${warning}`);
}

interface RenderPlan {
  schemaVersion: 1;
  kind: "henshusha.render-plan";
  createdAt: string;
  projectRoot: string;
  timelinePath: string;
  outputPath: string;
  dryRun: true;
  render: Timeline["render"];
  inputs: Array<{ path: string; role: "video" }>;
  overlays: Array<{ trackId: string; type: "title" | "caption"; start: number; end: number; text: string; preset?: string; accent?: string; label?: string; speaker?: string }>;
  ffmpeg: {
    executable: "ffmpeg";
    args: string[];
    command: string;
    cwd: string;
    hasAudio: boolean;
  };
}

interface RemotionTimelineProps {
  schemaVersion: 1;
  kind: "henshusha.remotion-props";
  createdAt: string;
  projectRoot: string;
  timelinePath: string;
  fps: number;
  width: number;
  height: number;
  durationInFrames: number;
  timeline: Timeline;
}

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:=+@%-]+$/.test(value)) return value;
  return JSON.stringify(value);
}

function uniqueVideoInputs(projectRoot: string, timeline: Timeline): Array<{ path: string; role: "video" }> {
  const inputs = new Set<string>();
  for (const item of videoTrack(timeline).items as VideoItem[]) {
    const source = item.source ?? timeline.source?.path;
    if (source) inputs.add(projectPath(projectRoot, source));
  }
  if (inputs.size === 0 && timeline.source?.path) inputs.add(projectPath(projectRoot, timeline.source.path));
  return [...inputs].map((inputPath) => ({ path: inputPath, role: "video" as const }));
}

function timelineOverlays(timeline: Timeline): RenderPlan["overlays"] {
  return textTracks(timeline).flatMap((track) => (track.items as TextItem[]).map((item) => ({
    trackId: track.id,
    type: track.type as "title" | "caption",
    start: item.start,
    end: item.end,
    text: item.text,
    ...(item.preset ? { preset: item.preset } : {}),
    ...(item.accent ? { accent: item.accent } : {}),
    ...(item.label ? { label: item.label } : {}),
    ...(item.speaker ? { speaker: item.speaker } : {})
  })));
}

function buildRenderPlan(projectRoot: string, timelinePath: string, timeline: Timeline, output: string, ffmpegArgs: string[], hasAudio: boolean): RenderPlan {
  return {
    schemaVersion: 1,
    kind: "henshusha.render-plan",
    createdAt: new Date().toISOString(),
    projectRoot,
    timelinePath,
    outputPath: output,
    dryRun: true,
    render: timeline.render,
    inputs: uniqueVideoInputs(projectRoot, timeline),
    overlays: timelineOverlays(timeline),
    ffmpeg: {
      executable: "ffmpeg",
      args: ffmpegArgs,
      command: ["ffmpeg", ...ffmpegArgs].map(shellQuote).join(" "),
      cwd: projectRoot,
      hasAudio
    }
  };
}

async function writeRenderPlan(projectRoot: string, timelinePath: string, timeline: Timeline, output: string, hasAudio: boolean, planOutput?: string): Promise<string> {
  const textFiles = await writeOverlayTextFiles(projectRoot, timeline);
  const ffmpegArgs = buildFfmpegArgs(projectRoot, timeline, output, hasAudio, textFiles);
  const planPath = projectPath(projectRoot, planOutput ?? "jobs/render-plan.json");
  await mkdir(path.dirname(planPath), { recursive: true });
  await writeFile(planPath, `${JSON.stringify(buildRenderPlan(projectRoot, timelinePath, timeline, output, ffmpegArgs, hasAudio), null, 2)}\n`, "utf8");
  return planPath;
}

function timelineDurationSeconds(timeline: Timeline): number {
  if (isNumber(timeline.timeline?.duration) && timeline.timeline.duration > 0) return timeline.timeline.duration;
  const maxEnd = timeline.timeline?.tracks.flatMap((track) => track.items).reduce((max, item) => Math.max(max, item.end), 0) ?? 0;
  if (maxEnd <= 0) throw new Error("timeline duration could not be inferred");
  return maxEnd;
}

function buildRemotionProps(projectRoot: string, timelinePath: string, timeline: Timeline, fps: number): RemotionTimelineProps {
  const { width, height } = parseResolution(timeline.render.variant.resolution);
  const duration = timelineDurationSeconds(timeline);
  const durationInFrames = Math.ceil(duration * fps);
  if (!Number.isSafeInteger(durationInFrames) || durationInFrames <= 0) {
    throw new Error(`Remotion frame count must be a positive safe integer (duration ${duration} seconds, FPS ${fps})`);
  }
  return {
    schemaVersion: 1,
    kind: "henshusha.remotion-props",
    createdAt: new Date().toISOString(),
    projectRoot,
    timelinePath,
    fps,
    width,
    height,
    durationInFrames,
    timeline
  };
}

async function writeRemotionProps(projectRoot: string, timelinePath: string, timeline: Timeline, output?: string, fps = 30): Promise<string> {
  const propsPath = projectPath(projectRoot, output ?? "remotion/timeline-props.json");
  const props = buildRemotionProps(projectRoot, timelinePath, timeline, fps);
  await mkdir(path.dirname(propsPath), { recursive: true });
  await writeFile(propsPath, `${JSON.stringify(props, null, 2)}\n`, "utf8");
  return propsPath;
}

async function renderProject(argv: string[]): Promise<void> {
  const projectRoot = path.resolve(process.cwd(), firstPositional(argv, "projects/sample-video"));
  const timelinePath = await findTimelinePath(projectRoot, parseOption(argv, "--timeline"));
  const timeline = await readTimeline(projectRoot, timelinePath);
  const validation = validateTimeline(timeline);
  for (const warning of validation.warnings) console.warn(`Warning: ${warning}`);
  const output = outputPath(projectRoot, timeline, parseOption(argv, "--output"));
  const hasAudio = await probeHasAudio(primarySourcePath(projectRoot, timeline));
  if (!hasAudio) console.warn("Warning: source has no audio stream; rendering video-only output");
  if (hasFlag(argv, "--dry-run")) {
    const planPath = await writeRenderPlan(projectRoot, timelinePath, timeline, output, hasAudio, parseOption(argv, "--plan-output"));
    console.log(`Wrote render plan: ${path.relative(process.cwd(), planPath)}`);
    return;
  }
  await mkdir(path.dirname(output), { recursive: true });
  console.log(`Rendering ${path.relative(process.cwd(), timelinePath)} -> ${path.relative(process.cwd(), output)}`);
  const textFiles = await writeOverlayTextFiles(projectRoot, timeline);
  await runFfmpeg(buildFfmpegArgs(projectRoot, timeline, output, hasAudio, textFiles), projectRoot);
  console.log(`Rendered: ${output}`);
}

async function remotionPropsProject(argv: string[]): Promise<void> {
  const projectRoot = path.resolve(process.cwd(), firstPositional(argv, "projects/sample-video"));
  const timelinePath = await findTimelinePath(projectRoot, parseOption(argv, "--timeline"));
  const timeline = await readTimeline(projectRoot, timelinePath);
  const fpsValue = parseOption(argv, "--fps");
  const fps = fpsValue ? Number(fpsValue) : 30;
  if (!Number.isFinite(fps) || fps <= 0) throw new Error("--fps must be a positive number");
  const propsPath = await writeRemotionProps(projectRoot, timelinePath, timeline, parseOption(argv, "--output"), fps);
  console.log(`Wrote Remotion props: ${path.relative(process.cwd(), propsPath)}`);
}

async function newProject(argv: string[]): Promise<void> {
  const name = argv[0];
  if (!name || name.startsWith("-")) throw new Error("Usage: henshusha new-project <project-name>");
  const targetDir = path.resolve(process.cwd(), "projects", name);
  if (await exists(targetDir) && (await readdir(targetDir)).length > 0) throw new Error(`Target project directory is not empty: ${targetDir}`);
  const sampleSource = await findFirstExisting([
    path.join(packageRoot, "templates", "basic", "projects", "sample-video"),
    path.resolve(process.cwd(), "packages/henshusha/templates/basic/projects/sample-video")
  ]);
  await copyDirectoryContents(sampleSource, targetDir);
  // The template props fixture names projects/sample-video; regenerate it with
  // `henshusha remotion-props` instead of shipping another project's paths.
  await rm(path.join(targetDir, "remotion", "timeline-props.json"), { force: true });
  console.log(`Created Henshusha video project at ${targetDir}`);
}

function parseScaffoldArgs(argv: string[]): { workspaceName: string; targetDir: string; install: boolean; git: boolean; agentSelection: AgentSelection } {
  const install = !argv.includes("--no-install");
  const git = !argv.includes("--no-git");
  const agentSelection = resolveAgentSelection(argv);
  const scaffoldFlags = new Set(["--no-install", "--install", "--no-git", "--git", "--no-skills", "--all-agents", "--agents"]);
  const positional = argv.filter((value, index) => {
    if (scaffoldFlags.has(value)) return false;
    if (index > 0 && argv[index - 1] === "--agents") return false;
    return true;
  });
  const workspaceName = positional[0] ?? "henshusha-workspace";
  if (workspaceName.startsWith("-")) {
    throw new Error("Usage: henshusha [workspace-name] [--no-install] [--no-git] [--agents <runtimes>] [--all-agents] [--no-skills]");
  }
  if (positional.length > 1) {
    throw new Error("Usage: henshusha [workspace-name] [--no-install] [--no-git] [--agents <runtimes>] [--all-agents] [--no-skills]");
  }
  return { workspaceName, targetDir: path.resolve(process.cwd(), workspaceName), install, git, agentSelection };
}

function parseInitArgs(argv: string[]): { targetDir: string; install: boolean; force: boolean; dryRun: boolean } {
  const install = !argv.includes("--no-install");
  const force = argv.includes("--force");
  const dryRun = argv.includes("--dry-run");
  const dir = parseOption(argv, "--dir");
  const initFlags = new Set(["--no-install", "--install", "--dir", "--force", "--dry-run", "--no-skills", "--all-agents", "--agents"]);
  const positional = argv.filter((value, index) => {
    if (initFlags.has(value)) return false;
    if (index > 0 && argv[index - 1] === "--dir") return false;
    if (index > 0 && argv[index - 1] === "--agents") return false;
    return true;
  });
  if (positional.length > 0) {
    throw new Error("Usage: henshusha init [--dir <path>] [--no-install] [--force] [--dry-run] [--agents <runtimes>] [--all-agents] [--no-skills]");
  }
  return { targetDir: path.resolve(process.cwd(), dir ?? "."), install, force, dryRun };
}

function embeddedWorkspaceName(targetDir: string): string {
  const base = path.basename(targetDir);
  if (base && base !== ".") return base;
  return path.basename(process.cwd()) || "henshusha-workspace";
}

async function populateWorkspaceScaffold(
  targetDir: string,
  workspaceName: string,
  install: boolean,
  options: {
    skillsRoot: string;
    agentSelection: AgentSelection;
    mode: InstallManifest["mode"];
    embedded?: boolean;
    force?: boolean;
    gitRoot?: string;
    dryRun?: boolean;
  }
): Promise<{ packageManager: PackageManager; installResult?: { ok: boolean; command: string }; installedSkills: ManifestSkillRecord[] }> {
  const templateSource = await findFirstExisting([
    path.join(packageRoot, "templates", "basic"),
    path.resolve(process.cwd(), "packages/henshusha/templates/basic")
  ]);
  const skillsSource = await findFirstExisting([
    path.join(packageRoot, "skills"),
    path.resolve(process.cwd(), "packages/agent-kit/skills")
  ]);
  const force = options.force ?? false;
  const collisions = await detectSkillCollisions(skillsSource, options.skillsRoot, options.agentSelection);
  if (collisions.length > 0 && !force) throw new Error(formatSkillCollisions(collisions));
  const packageManager = detectPackageManager();
  if (options.dryRun) return { packageManager, installedSkills: [] };
  const skipNames = new Set([".git"]);
  if (options.embedded) skipNames.add(".gitignore");
  const hadPackageJson = await exists(path.join(targetDir, "package.json"));
  await copyDirectoryContents(templateSource, targetDir, { skipNames });
  const installedSkills = await copySkills(skillsSource, options.skillsRoot, options.agentSelection, force);
  await updateWorkspacePackageJson(targetDir, workspaceName, {
    preserveExistingMetadata: hadPackageJson,
    ...(options.force !== undefined ? { force: options.force } : {}),
    workspaceRoot: targetDir,
    ...(options.embedded ? { mergeMode: true } : {})
  });
  if (options.embedded) {
    await mergeEmbeddedWorkspaceGitignore(targetDir, options.gitRoot ? { gitRoot: options.gitRoot } : {});
  }
  if (!install) return { packageManager, installedSkills };
  const installResult = await installWorkspaceDependencies(targetDir, packageManager);
  return { packageManager, installResult, installedSkills };
}

async function writeWorkspaceManifest(
  skillsRoot: string,
  manifest: Omit<InstallManifest, "schemaVersion" | "henshushaVersion" | "skills"> & { skills: ManifestSkillRecord[] }
): Promise<void> {
  await writeInstallManifest(skillsRoot, {
    schemaVersion: 1,
    henshushaVersion: await readPackageVersion(),
    ...manifest
  });
}

function printInitDryRunPlan(options: {
  targetDir: string;
  skillsRoot: string;
  gitRoot?: string;
  agentSelection: AgentSelection;
  install: boolean;
  force: boolean;
  embedded: boolean;
}): void {
  console.log("Dry run: no files will be written.");
  console.log(`Would initialize Henshusha workspace at ${options.targetDir}`);
  if (options.gitRoot) console.log(`Detected Git repository root: ${options.gitRoot}`);
  console.log(`Would install agent skills under ${options.skillsRoot}`);
  const agents = selectedAgentRuntimes(options.agentSelection);
  console.log(`Selected agents: ${agents.length > 0 ? agents.join(", ") : "(none)"}`);
  console.log(`Would merge package.json scripts and ${MANIFEST_RELATIVE_PATH}`);
  if (options.embedded) console.log("Would update managed .gitignore block at Git root.");
  if (options.force) console.log("Would overwrite conflicting Henshusha scripts and skill files.");
  if (options.install) console.log("Would install workspace dependencies.");
  else console.log("Would skip dependency install (--no-install).");
}

function printCliHelp(): void {
  console.log(`Henshusha — agent-native video editing workspace CLI

Standalone mode (new empty directory):
  henshusha [workspace-name] [--no-install] [--no-git]
    [--agents <claude,codex,pi>] [--all-agents] [--no-skills]

  Creates a new studio folder, runs git init by default, and copies skills into the workspace.
  Example: npx henshusha my-studio

Embedded init (existing Git repository):
  henshusha init [--dir <path>] [--no-install] [--force] [--dry-run]
    [--agents <claude,codex,pi>] [--all-agents] [--no-skills]

  Merges Henshusha into the current repo without nested .git/.
  Interactive TTY sessions show a checkbox prompt when no agent flag is passed.
  Example: npx henshusha init --dir videos

Project commands (run inside a workspace):
  henshusha validate [project-dir]
  henshusha render [project-dir] [--dry-run] [--plan-output <path>]
  henshusha remotion-props [project-dir] [--output <path>] [--fps <number>]
  henshusha new-project <name>
  henshusha doctor [--updates]`);
}

function printWorkspaceNextSteps(targetLabel: string, packageManager: PackageManager): void {
  console.log("Next:");
  console.log(`  cd ${targetLabel}`);
  console.log(`  ${packageManager === "yarn" ? "yarn remotion:props" : `${packageManager} run remotion:props`}`);
  console.log(`  ${packageManager === "yarn" ? "yarn remotion:preview" : `${packageManager} run remotion:preview`}`);
  console.log("  claude  # or codex / pi");
}

export async function createHenshushaWorkspace(argv = process.argv.slice(2)): Promise<void> {
  const { workspaceName, targetDir, install, git, agentSelection } = parseScaffoldArgs(argv);
  if (await exists(targetDir) && (await readdir(targetDir)).length > 0) throw new Error(`Target directory is not empty: ${targetDir}`);
  const { packageManager, installResult, installedSkills } = await populateWorkspaceScaffold(targetDir, workspaceName, install, {
    skillsRoot: targetDir,
    agentSelection,
    mode: "standalone"
  });
  await writeWorkspaceManifest(targetDir, {
    mode: "standalone",
    contentRoot: targetDir,
    selectedAgents: selectedAgentRuntimes(agentSelection),
    skills: installedSkills
  });
  let gitResult: { ok: boolean; command: string } | undefined;
  if (git) gitResult = await initializeGitRepository(targetDir);
  console.log(`Created Henshusha workspace at ${targetDir}`);
  if (!install) console.log("Skipped dependency install. Run npm install, pnpm install, or bun install inside the workspace.");
  else if (!installResult?.ok) console.log(`Workspace created, but dependency install failed. Run ${installResult?.command ?? "npm install"} inside the workspace.`);
  if (!git) console.log("Skipped git init. Run git init inside the workspace when you are ready.");
  else if (!gitResult?.ok) console.log("Workspace created, but git init failed. Run git init inside the workspace when you are ready.");
  printWorkspaceNextSteps(workspaceName, packageManager);
}

export async function initEmbeddedWorkspace(argv = process.argv.slice(2)): Promise<void> {
  const { targetDir, install, force, dryRun } = parseInitArgs(argv);
  const gitRoot = await findGitRoot(process.cwd());
  const relativeTarget = gitRoot ? path.relative(gitRoot, targetDir) : "";
  const targetIsInGitRoot =
    Boolean(gitRoot) &&
    relativeTarget !== ".." &&
    !relativeTarget.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relativeTarget);
  const effectiveGitRoot = targetIsInGitRoot ? gitRoot : undefined;
  const skillsRoot = effectiveGitRoot ?? process.cwd();
  const agentSelection = await resolveInitAgentSelection(argv, skillsRoot, { dryRun });
  if (dryRun) {
    if (effectiveGitRoot) console.log(`Detected Git repository root: ${effectiveGitRoot}`);
    printInitDryRunPlan({
      targetDir,
      skillsRoot,
      ...(effectiveGitRoot ? { gitRoot: effectiveGitRoot } : {}),
      agentSelection,
      install,
      force,
      embedded: true
    });
    return;
  }
  if (effectiveGitRoot) console.log(`Detected Git repository root: ${effectiveGitRoot}`);
  const workspaceName = embeddedWorkspaceName(targetDir);
  const { packageManager, installResult, installedSkills } = await populateWorkspaceScaffold(targetDir, workspaceName, install, {
    skillsRoot,
    agentSelection,
    mode: "embedded",
    embedded: true,
    force,
    ...(effectiveGitRoot ? { gitRoot: effectiveGitRoot } : {})
  });
  await writeWorkspaceManifest(skillsRoot, {
    mode: "embedded",
    contentRoot: targetDir,
    ...(effectiveGitRoot ? { gitRoot: effectiveGitRoot } : {}),
    selectedAgents: selectedAgentRuntimes(agentSelection),
    skills: installedSkills
  });
  console.log(`Initialized Henshusha workspace at ${targetDir}`);
  if (!install) console.log("Skipped dependency install. Run npm install, pnpm install, or bun install inside the workspace.");
  else if (!installResult?.ok) console.log(`Workspace initialized, but dependency install failed. Run ${installResult?.command ?? "npm install"} inside the workspace.`);
  if (effectiveGitRoot) console.log("Skipped git init (embedded init never creates a nested repository inside an existing Git worktree).");
  else console.log("Skipped git init (embedded init does not initialize Git repositories).");
  const targetLabel = path.relative(process.cwd(), targetDir) || ".";
  printWorkspaceNextSteps(targetLabel, packageManager);
}

export async function runCli(argv = process.argv.slice(2)): Promise<void> {
  const [command, ...rest] = argv;
  if (command === "validate") return validateProject(rest);
  if (command === "render") return renderProject(rest);
  if (command === "remotion-props") return remotionPropsProject(rest);
  if (command === "new-project") return newProject(rest);
  if (command === "doctor") return doctor(rest);
  if (command === "init") return initEmbeddedWorkspace(rest);
  if (command === "help" || command === "--help" || command === "-h") {
    printCliHelp();
    return;
  }
  return createHenshushaWorkspace(argv);
}

function resolveExistingPath(target: string | undefined): string | undefined {
  if (!target) return undefined;
  try {
    return realpathSync(target);
  } catch {
    return undefined;
  }
}

const invokedFile = resolveExistingPath(process.argv[1]);
const resolvedCurrentFile = resolveExistingPath(currentFile);

if (invokedFile && resolvedCurrentFile && invokedFile === resolvedCurrentFile) {
  runCli().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
