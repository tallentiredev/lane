import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const HOOK_COMMAND = "lane hook";
const HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PostToolUse",
  "PreCompact",
  "SubagentStart",
  "SubagentStop",
  "Stop",
];
const DEFAULT_REDACT = [".env*", "*.pem", "*.key"];
const SERVE_TASK_LABEL = "lane serve";

type HookEntry = { matcher?: string; hooks?: { type?: string; command?: string }[] };
type Settings = { hooks?: Record<string, HookEntry[]>; [key: string]: unknown };

function findRepoRoot(cwd: string): string {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    throw new Error(`not inside a git repository: ${cwd}`);
  }
}

// Reads the existing file, or {} when there is none. Throws on anything we would have to guess at,
// because settings.json is the user's file and overwriting it is not recoverable.
function readSettings(path: string): Settings {
  if (!existsSync(path)) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(`${path} is not valid JSON, fix it and re-run (${(err as Error).message})`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${path} is not a JSON object, fix it and re-run`);
  }
  const settings = parsed as Settings;
  // An array here would take our entries as properties and then lose them on write.
  if (Array.isArray(settings.hooks)) {
    throw new Error(`${path}: "hooks" is an array, not an object, fix it and re-run`);
  }
  return settings;
}

// Adds our entry to each event that lacks one. Returns the events it added to.
function addHookEntries(settings: Settings): string[] {
  settings.hooks ??= {};
  const added: string[] = [];
  for (const event of HOOK_EVENTS) {
    const entries = settings.hooks[event] ?? [];
    settings.hooks[event] = entries;
    const ours = entries.some((entry) =>
      entry.hooks?.some((hook) => hook.command === HOOK_COMMAND),
    );
    if (ours) continue;
    const hook = { type: "command", command: HOOK_COMMAND };
    entries.push(event === "PostToolUse" ? { matcher: "*", hooks: [hook] } : { hooks: [hook] });
    added.push(event);
  }
  return added;
}

function writeConfig(repoRoot: string): void {
  const path = join(repoRoot, ".lane", "config.json");
  if (existsSync(path)) {
    console.log(`.lane/config.json: kept (already exists)`);
    return;
  }
  const config = {
    repo: { id: randomUUID(), name: basename(repoRoot) },
    capture: { redact: DEFAULT_REDACT },
  };
  mkdirSync(join(repoRoot, ".lane"), { recursive: true });
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`);
  console.log(`.lane/config.json: written (repo ${config.repo.name}, id ${config.repo.id})`);
}

// The one IDE integration there is: a task that runs `lane serve` (docs/je-spec-lane.md).
// tasks.json is JSONC, comments allowed, and we do not parse that. It is also a convenience, not
// the capture hooks, so a file we cannot read is skipped with the entry to paste, never fatal.
function addServeTask(repoRoot: string): void {
  const path = join(repoRoot, ".vscode", "tasks.json");
  const task = {
    label: SERVE_TASK_LABEL,
    type: "shell",
    command: "lane serve",
    isBackground: true,
    problemMatcher: [],
  };
  const skipped = (why: string) =>
    console.log(
      `.vscode/tasks.json: skipped (${why}). Add this task by hand: ${JSON.stringify(task)}`,
    );

  let tasksFile: { version?: string; tasks?: { label?: string }[]; [key: string]: unknown } = {
    version: "2.0.0",
    tasks: [],
  };
  if (existsSync(path)) {
    try {
      tasksFile = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      skipped("not plain JSON, perhaps it has comments");
      return;
    }
    const usable = typeof tasksFile === "object" && tasksFile !== null && !Array.isArray(tasksFile);
    if (!usable) {
      skipped("not a JSON object");
      return;
    }
    tasksFile.tasks ??= [];
    if (!Array.isArray(tasksFile.tasks)) {
      skipped('"tasks" is not an array');
      return;
    }
  }

  const tasks = tasksFile.tasks as { label?: string }[];
  if (tasks.some((existing) => existing.label === SERVE_TASK_LABEL)) {
    console.log(".vscode/tasks.json: unchanged (task already present)");
    return;
  }
  tasks.push(task);
  mkdirSync(join(repoRoot, ".vscode"), { recursive: true });
  writeFileSync(path, `${JSON.stringify(tasksFile, null, 2)}\n`);
  console.log(`.vscode/tasks.json: written (added task "${SERVE_TASK_LABEL}")`);
}

export function init(cwd: string): void {
  const repoRoot = findRepoRoot(cwd);
  const settingsPath = join(repoRoot, ".claude", "settings.json");

  // Work out the new settings in memory first. A settings.json we cannot handle throws here,
  // before anything is written, so the repo is left untouched.
  const settings = readSettings(settingsPath);
  const addedEvents = addHookEntries(settings);

  writeConfig(repoRoot);

  if (addedEvents.length === 0) {
    console.log(".claude/settings.json: unchanged (all hooks already present)");
  } else {
    mkdirSync(join(repoRoot, ".claude"), { recursive: true });
    writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
    console.log(`.claude/settings.json: written (added ${addedEvents.join(", ")})`);
  }

  addServeTask(repoRoot);
}
