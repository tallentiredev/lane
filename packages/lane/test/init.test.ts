import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";

// The built bin, not the source: `npm test` builds first, and the bin is the real cut point.
const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

const HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PostToolUse",
  "PreCompact",
  "SubagentStart",
  "SubagentStop",
  "Stop",
];

type HookEntry = { hooks: { command: string }[] };

function tempDir(t: TestContext, gitRepo: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), "lane-init-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  if (gitRepo) execFileSync("git", ["init", "-q"], { cwd: dir });
  return dir;
}

function lane(cwd: string, ...args: string[]) {
  return spawnSync("node", [cli, ...args], { cwd, encoding: "utf8" });
}

function readJson(path: string) {
  return JSON.parse(readFileSync(path, "utf8"));
}

test("init writes config and all hook entries, and a second run changes nothing", (t) => {
  const repo = tempDir(t, true);

  const first = lane(repo, "init");
  assert.equal(first.status, 0, first.stderr);

  const config = readJson(join(repo, ".lane", "config.json"));
  assert.match(config.repo.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(config.repo.name, basename(repo));
  assert.deepEqual(config.capture.redact, [".env*", "*.pem", "*.key"]);

  const settings = readJson(join(repo, ".claude", "settings.json"));
  for (const event of HOOK_EVENTS) {
    const entries: HookEntry[] = settings.hooks[event];
    const commands = entries.flatMap((entry) => entry.hooks.map((hook) => hook.command));
    assert.deepEqual(commands, ["lane hook"], event);
  }
  assert.equal(settings.hooks.PostToolUse[0].matcher, "*");

  const configBytes = readFileSync(join(repo, ".lane", "config.json"), "utf8");
  const settingsBytes = readFileSync(join(repo, ".claude", "settings.json"), "utf8");

  const tasks = readJson(join(repo, ".vscode", "tasks.json"));
  assert.equal(tasks.version, "2.0.0");
  assert.equal(tasks.tasks.length, 1);
  assert.equal(tasks.tasks[0].label, "lane serve");
  assert.equal(tasks.tasks[0].command, "lane serve");
  const tasksBytes = readFileSync(join(repo, ".vscode", "tasks.json"), "utf8");

  const second = lane(repo, "init");
  assert.equal(second.status, 0, second.stderr);
  assert.equal(readFileSync(join(repo, ".lane", "config.json"), "utf8"), configBytes);
  assert.equal(readFileSync(join(repo, ".claude", "settings.json"), "utf8"), settingsBytes);
  assert.equal(readFileSync(join(repo, ".vscode", "tasks.json"), "utf8"), tasksBytes);
});

test("init adds the serve task beside the user's own tasks", (t) => {
  const repo = tempDir(t, true);
  const mine = { label: "build", type: "shell", command: "npm run build" };
  mkdirSync(join(repo, ".vscode"));
  writeFileSync(
    join(repo, ".vscode", "tasks.json"),
    JSON.stringify({ version: "2.0.0", inputs: [], tasks: [mine] }),
  );

  const result = lane(repo, "init");
  assert.equal(result.status, 0, result.stderr);

  const tasks = readJson(join(repo, ".vscode", "tasks.json"));
  assert.deepEqual(tasks.inputs, []);
  assert.deepEqual(
    tasks.tasks.map((task: { label: string }) => task.label),
    ["build", "lane serve"],
  );
  assert.deepEqual(tasks.tasks[0], mine);
});

test("init leaves a tasks.json with comments alone, says so, and still installs the hooks", (t) => {
  const repo = tempDir(t, true);
  mkdirSync(join(repo, ".vscode"));
  const withComments = '{\n  // my tasks\n  "version": "2.0.0",\n  "tasks": []\n}\n';
  writeFileSync(join(repo, ".vscode", "tasks.json"), withComments);

  const result = lane(repo, "init");

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\.vscode\/tasks\.json: skipped .*"command":"lane serve"/);
  assert.equal(readFileSync(join(repo, ".vscode", "tasks.json"), "utf8"), withComments);
  assert.ok(existsSync(join(repo, ".claude", "settings.json")));
});

test("init keeps other keys and other hooks in an existing settings.json", (t) => {
  const repo = tempDir(t, true);
  const userHook = { matcher: "Bash", hooks: [{ type: "command", command: "echo mine" }] };
  const existing = {
    permissions: { allow: ["Bash(npm test)"] },
    hooks: { PostToolUse: [userHook], PreToolUse: [userHook] },
  };
  mkdirSync(join(repo, ".claude"));
  writeFileSync(join(repo, ".claude", "settings.json"), JSON.stringify(existing));

  const result = lane(repo, "init");
  assert.equal(result.status, 0, result.stderr);

  const settings = readJson(join(repo, ".claude", "settings.json"));
  assert.deepEqual(settings.permissions, existing.permissions);
  assert.deepEqual(settings.hooks.PreToolUse, [userHook]);
  assert.deepEqual(settings.hooks.PostToolUse[0], userHook);
  assert.equal(settings.hooks.PostToolUse.length, 2);
  assert.equal(settings.hooks.PostToolUse[1].hooks[0].command, "lane hook");
});

test("init outside a git repo fails and writes nothing", (t) => {
  const dir = tempDir(t, false);

  const result = lane(dir, "init");

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /not inside a git repository/);
  assert.equal(existsSync(join(dir, ".lane")), false);
  assert.equal(existsSync(join(dir, ".claude")), false);
});

test("init refuses an unparseable settings.json and leaves the repo as it was", (t) => {
  const repo = tempDir(t, true);
  mkdirSync(join(repo, ".claude"));
  const broken = '{ "permissions": ';
  writeFileSync(join(repo, ".claude", "settings.json"), broken);

  const result = lane(repo, "init");

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /not valid JSON/);
  assert.equal(readFileSync(join(repo, ".claude", "settings.json"), "utf8"), broken);
  assert.equal(existsSync(join(repo, ".lane")), false);
  assert.equal(existsSync(join(repo, ".vscode")), false);
});

test("init refuses a settings.json with hooks it cannot merge into, before writing anything", (t) => {
  const repo = tempDir(t, true);
  mkdirSync(join(repo, ".claude"));
  const odd = '{"hooks":{"Stop":[null]}}';
  writeFileSync(join(repo, ".claude", "settings.json"), odd);

  const result = lane(repo, "init");

  assert.notEqual(result.status, 0);
  assert.equal(readFileSync(join(repo, ".claude", "settings.json"), "utf8"), odd);
  assert.equal(existsSync(join(repo, ".lane")), false);
});
