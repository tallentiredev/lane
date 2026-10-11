import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";

// The built bin, not the source: `npm test` builds first, and the bin is the real cut point.
const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const fixtureDir = fileURLToPath(new URL("./fixtures/hooks/", import.meta.url));

type Payload = Record<string, unknown>;

// Recorded payloads from a real session (docs/hooks.md), all from one session id.
function fixtures(suffix: string): Payload[] {
  return readdirSync(fixtureDir)
    .filter((name) => name.startsWith("basic-") && name.endsWith(`-${suffix}.json`))
    .sort()
    .map((name) => JSON.parse(readFileSync(join(fixtureDir, name), "utf8")));
}

const mainAgent = (payloads: Payload[]) => payloads.find((p) => !p.agent_id) as Payload;
const subagent = (payloads: Payload[]) => payloads.find((p) => p.agent_id) as Payload;

const EDIT = mainAgent(fixtures("PostToolUse-Edit"));
const WRITE = mainAgent(fixtures("PostToolUse-Write"));
const READ = mainAgent(fixtures("PostToolUse-Read"));
const SUBAGENT_EDIT = subagent(fixtures("PostToolUse-Edit"));
const HELPER_STOP = fixtures("SubagentStop").find((p) => !p.agent_type) as Payload;
const THREAD = EDIT.session_id as string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function lane(cwd: string, args: string[], input?: string) {
  return spawnSync("node", [cli, ...args], { cwd, encoding: "utf8", input });
}

// A repo with one commit and lane initialised and committed, as a team repo would have it.
function makeRepo(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lane-capture-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "one\n");
  assert.equal(lane(dir, ["init"]).status, 0);
  git(dir, "add", "-A");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
  return dir;
}

// The payload as Claude Code would send it from this repo, editing `file`.
function payloadIn(dir: string, base: Payload, file = "a.txt"): Payload {
  const toolInput = { ...(base.tool_input as object), file_path: join(dir, file) };
  return { ...base, cwd: dir, tool_input: toolInput };
}

function runHook(dir: string, payload: Payload): void {
  const result = lane(dir, ["hook"], JSON.stringify(payload));
  assert.equal(result.status, 0, result.stderr);
}

// What the user would notice: where HEAD is, the index file itself, and what status shows.
function userState(dir: string) {
  const indexPath = git(dir, "rev-parse", "--path-format=absolute", "--git-path", "index");
  return {
    head: git(dir, "rev-parse", "HEAD"),
    index: readFileSync(indexPath),
    status: git(dir, "--no-optional-locks", "status", "--porcelain"),
  };
}

function readEvent(dir: string, rev: string) {
  const [summary, , ...rest] = git(dir, "log", "-1", "--format=%B", rev).split("\n");
  return { summary, event: JSON.parse(rest.join("\n")) };
}

const ref = `refs/lane/threads/${THREAD}`;

test("three edits produce three commits with parseable events in one chain", (t) => {
  const dir = makeRepo(t);
  const config = JSON.parse(readFileSync(join(dir, ".lane", "config.json"), "utf8"));

  writeFileSync(join(dir, "a.txt"), "two\n");
  runHook(dir, payloadIn(dir, EDIT));
  writeFileSync(join(dir, "a.txt"), "three\n");
  runHook(dir, payloadIn(dir, WRITE));
  writeFileSync(join(dir, "a.txt"), "four\n");
  runHook(dir, payloadIn(dir, SUBAGENT_EDIT));

  const shas = git(dir, "log", "--format=%H", ref).split("\n");
  assert.equal(shas.length, 3);
  const [newest, middle, oldest] = shas;
  assert.equal(git(dir, "rev-list", "--parents", "-n", "1", newest), `${newest} ${middle}`);
  assert.equal(git(dir, "rev-list", "--parents", "-n", "1", oldest), oldest);

  const first = readEvent(dir, oldest);
  assert.equal(first.event.schema, "lane.v1");
  assert.equal(first.event.type, "tool");
  assert.equal(first.event.thread, THREAD);
  assert.equal(first.event.tool, "Edit");
  assert.deepEqual(first.event.paths, ["a.txt"]);
  assert.equal(first.event.branch, "main");
  assert.deepEqual(first.event.repo, config.repo);
  assert.equal(first.summary, "Edit a.txt");
  assert.equal(first.event.agent, undefined);

  const last = readEvent(dir, newest);
  assert.deepEqual(last.event.agent, {
    id: SUBAGENT_EDIT.agent_id,
    type: SUBAGENT_EDIT.agent_type,
  });

  assert.equal(git(dir, "show", `${oldest}:a.txt`), "two");
  assert.equal(git(dir, "show", `${newest}:a.txt`), "four");
});

test("an event that changes nothing reuses its parent's tree", (t) => {
  const dir = makeRepo(t);
  writeFileSync(join(dir, "a.txt"), "two\n");
  runHook(dir, payloadIn(dir, EDIT));

  runHook(dir, payloadIn(dir, READ));

  const [newest, oldest] = git(dir, "log", "--format=%H", ref).split("\n");
  assert.notEqual(newest, oldest);
  assert.equal(
    git(dir, "rev-parse", `${newest}^{tree}`),
    git(dir, "rev-parse", `${oldest}^{tree}`),
  );
  assert.equal(readEvent(dir, newest).event.tool, "Read");
});

test("the user's HEAD, index and status are identical before and after", (t) => {
  const dir = makeRepo(t);
  writeFileSync(join(dir, "a.txt"), "two\n");
  writeFileSync(join(dir, "untracked.txt"), "new\n");
  const before = userState(dir);

  runHook(dir, payloadIn(dir, EDIT));
  runHook(dir, payloadIn(dir, READ));

  const after = userState(dir);
  assert.equal(after.head, before.head);
  assert.deepEqual(after.index, before.index);
  assert.equal(after.status, before.status);
  assert.match(before.status, /\?\? untracked\.txt/);
  assert.equal(git(dir, "show", `${ref}:untracked.txt`), "new");
});

test("the same works from a linked worktree and lands in the shared repo", (t) => {
  const main = makeRepo(t);
  const worktree = `${main}-wt`;
  t.after(() => rmSync(worktree, { recursive: true, force: true }));
  git(main, "worktree", "add", "-q", worktree, "-b", "agent/retry-fix");
  writeFileSync(join(worktree, "a.txt"), "worktree edit\n");
  const mainBefore = userState(main);
  const worktreeBefore = userState(worktree);

  runHook(worktree, payloadIn(worktree, EDIT));

  const { event } = readEvent(main, ref);
  assert.equal(event.branch, "agent/retry-fix");
  assert.equal(git(main, "show", `${ref}:a.txt`), "worktree edit");
  assert.equal(git(worktree, "rev-parse", ref), git(main, "rev-parse", ref));

  const mainAfter = userState(main);
  const worktreeAfter = userState(worktree);
  assert.deepEqual(mainAfter, mainBefore);
  assert.deepEqual(worktreeAfter, worktreeBefore);
});

test("every invocation is logged with its duration, and a helper SubagentStop is ignored", (t) => {
  const dir = makeRepo(t);
  writeFileSync(join(dir, "a.txt"), "two\n");

  runHook(dir, payloadIn(dir, EDIT));
  const tipAfterEdit = git(dir, "rev-parse", ref);
  runHook(dir, { ...HELPER_STOP, cwd: dir });

  assert.equal(git(dir, "rev-parse", ref), tipAfterEdit);
  const logPath = join(git(dir, "rev-parse", "--absolute-git-dir"), "lane", "lane.log");
  const [committed, ignored] = readFileSync(logPath, "utf8").trim().split("\n");
  assert.match(committed, new RegExp(`hook thread=${THREAD} event=PostToolUse tool=Edit ms=\\d+ `));
  assert.match(committed, /outcome=committed [0-9a-f]{7}$/);
  assert.match(
    ignored,
    /event=SubagentStop ms=\d+ outcome=ignored \(SubagentStop with no agent_type/,
  );
});

test("a read-only tool does not scan the worktree; the next writing tool picks the change up", (t) => {
  const dir = makeRepo(t);
  writeFileSync(join(dir, "a.txt"), "two\n");
  runHook(dir, payloadIn(dir, EDIT));

  writeFileSync(join(dir, "behind-the-back.txt"), "made by a background process\n");
  runHook(dir, payloadIn(dir, READ));
  const afterRead = git(dir, "rev-parse", ref);
  assert.equal(git(dir, "ls-tree", "--name-only", afterRead, "behind-the-back.txt"), "");

  runHook(dir, payloadIn(dir, EDIT));
  assert.equal(git(dir, "show", `${ref}:behind-the-back.txt`), "made by a background process");
});

test("the first snapshot is the working tree even when the user's index says otherwise", (t) => {
  const dir = makeRepo(t);
  writeFileSync(join(dir, "c.txt"), "tracked\n");
  git(dir, "add", "c.txt");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "add c");
  // The user's index now disagrees with the disk: c.txt is unstaged, s.txt is staged, a.txt is edited.
  git(dir, "rm", "-q", "--cached", "c.txt");
  writeFileSync(join(dir, "s.txt"), "staged\n");
  git(dir, "add", "s.txt");
  writeFileSync(join(dir, "a.txt"), "edited\n");

  runHook(dir, payloadIn(dir, EDIT));

  const files = git(dir, "ls-tree", "-r", "--name-only", ref).split("\n");
  assert.deepEqual(
    files.filter((f) => /^[acs]\.txt$/.test(f)),
    ["a.txt", "c.txt", "s.txt"],
  );
  assert.equal(git(dir, "show", `${ref}:a.txt`), "edited");
});

// Every payload recorded in slice 1, oldest first.
function allFixtures(): Payload[] {
  const timestamp = (name: string) => Number(name.split("-")[1]);
  return readdirSync(fixtureDir)
    .filter((name) => name.endsWith(".json"))
    .sort((a, b) => timestamp(a) - timestamp(b) || a.localeCompare(b))
    .map((name) => JSON.parse(readFileSync(join(fixtureDir, name), "utf8")));
}

// The mapping in docs/hooks.md, restated so the test pins the contract and not the code.
function expectedType(p: Payload): string | null {
  const bySource: Record<string, string> = {
    startup: "session.start",
    clear: "session.start",
    fork: "session.start",
    resume: "session.resume",
    compact: "compact",
  };
  switch (p.hook_event_name) {
    case "PostToolUse":
      return "tool";
    case "UserPromptSubmit":
      return "prompt";
    case "PreCompact":
      return "compact";
    case "SubagentStart":
      return "subagent.spawn";
    case "SubagentStop":
      return p.agent_type ? "subagent.return" : null;
    case "Stop":
      return "stop";
    case "SessionStart":
      return bySource[p.source as string] ?? null;
    default:
      return null;
  }
}

test("every recorded payload becomes the expected event on its own thread", (t) => {
  const dir = makeRepo(t);
  const payloads = allFixtures();

  for (const payload of payloads) runHook(dir, { ...payload, cwd: dir });

  // What each thread should hold, oldest first.
  const expected = new Map<string, string[]>();
  for (const payload of payloads) {
    const type = expectedType(payload);
    if (!type) continue;
    const thread = payload.session_id as string;
    expected.set(thread, [...(expected.get(thread) ?? []), type]);
  }

  const refs = git(dir, "for-each-ref", "--format=%(refname)", "refs/lane/threads").split("\n");
  assert.equal(refs.length, expected.size);

  for (const [thread, types] of expected) {
    const log = git(dir, "log", "--reverse", "--format=%B%x00", `refs/lane/threads/${thread}`);
    const events = log
      .split("\0")
      .filter((block) => block.trim())
      .map((block) => JSON.parse(block.trim().split("\n\n").slice(1).join("\n\n")));
    assert.deepEqual(
      events.map((e) => e.type),
      types,
      `thread ${thread}`,
    );

    for (const event of events) {
      assert.equal(event.thread, thread);
      if (event.type.startsWith("subagent.")) {
        assert.equal(typeof event.subagent.id, "string");
        assert.equal(event.agent, undefined, "a subagent's own start and stop are not made by it");
      }
    }
  }

  // Every thread says how it began: startup, clear or fork.
  const starts = payloads.filter(
    (p) =>
      p.hook_event_name === "SessionStart" &&
      ["startup", "clear", "fork"].includes(p.source as string),
  );
  assert.equal(starts.length, expected.size);
  for (const start of starts) {
    const first = git(
      dir,
      "log",
      "--reverse",
      "--format=%B",
      `refs/lane/threads/${start.session_id}`,
    );
    const event = JSON.parse(first.split("\n\n")[1].split("\n")[0]);
    assert.equal(event.type, "session.start");
    assert.equal(event.source, start.source);
  }

  // The helpers are logged and skipped, not lost.
  const skipped = payloads.filter((p) => expectedType(p) === null).length;
  const logPath = join(git(dir, "rev-parse", "--absolute-git-dir"), "lane", "lane.log");
  const ignoredLines = readFileSync(logPath, "utf8")
    .split("\n")
    .filter((l) => l.includes("outcome=ignored"));
  assert.equal(ignoredLines.length, skipped);
  assert.ok(skipped > 0);
});
