import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { getThreads, getTimeline } from "../src/read/model.ts";
import {
  A,
  B,
  EDIT,
  fireHook,
  git,
  makeRepo,
  PROMPT,
  recordTwoThreads,
  SUBAGENT_EDIT,
} from "./helpers.ts";

// Puts a commit on the thread's ref that lane did not write.
function commitUnreadable(dir: string, thread: string, message: string): string {
  const ref = `refs/lane/threads/${thread}`;
  const tip = git(dir, "rev-parse", ref);
  const tree = git(dir, "rev-parse", `${tip}^{tree}`);
  const sha = execFileSync("git", ["commit-tree", tree, "-p", tip], {
    cwd: dir,
    encoding: "utf8",
    input: message,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    },
  }).trim();
  git(dir, "update-ref", ref, sha, tip);
  return sha;
}

test("rows keep chain order in a thread and time order across threads", (t) => {
  const dir = makeRepo(t);
  assert.deepEqual(getTimeline({}, dir), []);
  assert.deepEqual(getThreads(dir), []);

  recordTwoThreads(dir);

  const rows = getTimeline({}, dir);
  assert.deepEqual(
    rows.map((row) => `${row.thread}:${row.type}`),
    [`${A}:prompt`, `${A}:tool`, `${B}:tool`, `${A}:tool`, `${B}:prompt`, `${A}:stop`],
  );

  // Within a thread each row's parent is the row before it, and the last row is the ref's tip.
  for (const thread of [A, B]) {
    const chain = rows.filter((row) => row.thread === thread);
    assert.equal(chain[0].parent, null);
    for (let i = 1; i < chain.length; i++) assert.equal(chain[i].parent, chain[i - 1].id);
    assert.equal(chain.at(-1)?.id, git(dir, "rev-parse", `refs/lane/threads/${thread}`));
  }

  // Subagent rows carry `agent`; the main agent's do not.
  assert.equal(rows[1].agent, undefined);
  assert.deepEqual(rows[3].agent, {
    id: SUBAGENT_EDIT.agent_id,
    type: SUBAGENT_EDIT.agent_type,
  });
  assert.deepEqual(rows[1].paths, ["a.txt"]);
  assert.match(rows[1].id, /^[0-9a-f]{40}$/);

  const threads = getThreads(dir);
  assert.deepEqual(
    threads.map((thread) => [thread.id, thread.rows]),
    [
      [A, 4],
      [B, 2],
    ],
  );
  assert.equal(threads[0].title, String(PROMPT.prompt).split("\n")[0].slice(0, 120));
  assert.equal(threads[0].branch, "main");
  assert.equal(threads[0].startedAt, rows[0].ts);
  assert.equal(threads[0].endedAt, rows[5].ts);
});

test("since, until and paths narrow the result", (t) => {
  const dir = makeRepo(t);
  recordTwoThreads(dir);
  const rows = getTimeline({}, dir);
  const ids = (found: { id: string }[]) => found.map((row) => row.id);

  assert.deepEqual(
    ids(getTimeline({ since: rows[2].ts, until: rows[3].ts }, dir)),
    ids(rows.slice(2, 4)),
  );
  assert.deepEqual(ids(getTimeline({ since: rows[4].ts }, dir)), ids(rows.slice(4)));
  assert.deepEqual(ids(getTimeline({ until: rows[0].ts }, dir)), ids(rows.slice(0, 1)));

  assert.deepEqual(ids(getTimeline({ paths: ["a.txt"] }, dir)), [rows[1].id]);
  assert.deepEqual(ids(getTimeline({ paths: ["docs"] }, dir)), [rows[3].id]);
  assert.deepEqual(ids(getTimeline({ paths: ["doc"] }, dir)), []);
  assert.deepEqual(ids(getTimeline({ paths: ["b.txt"], since: rows[3].ts }, dir)), []);

  assert.throws(() => getTimeline({ since: "last tuesday-ish" }, dir), /bad since/);
});

test("an unreadable commit is a visible bad row and the walk carries on", (t) => {
  const dir = makeRepo(t);
  fireHook(dir, A, EDIT, "a.txt");
  const first = git(dir, "rev-parse", `refs/lane/threads/${A}`);
  const noJson = commitUnreadable(dir, A, "not a lane event\n");
  const brokenJson = commitUnreadable(dir, A, 'Edit a.txt\n\n{"schema": "lane.v1", \n');
  fireHook(dir, A, EDIT, "a.txt");

  const rows = getTimeline({}, dir);

  assert.deepEqual(
    rows.map((row) => row.type),
    ["tool", "bad", "bad", "tool"],
  );
  assert.deepEqual(rows.map((row) => row.id).slice(0, 3), [first, noJson, brokenJson]);
  assert.equal(rows[1].thread, A);
  assert.equal(rows[1].parent, first);
  assert.match(rows[1].summary, /^Unreadable lane commit: no event JSON/);
  assert.match(String(rows[2].error), /does not parse/);
  assert.ok(!Number.isNaN(Date.parse(rows[1].ts)));
  assert.equal(rows[3].parent, brokenJson);
  assert.equal(getThreads(dir)[0].rows, 4);
});

test("fetched threads are read, and a thread present in both places is read once", (t) => {
  const dir = makeRepo(t);
  recordTwoThreads(dir);
  const before = getTimeline({}, dir);

  // What `lane fetch` leaves behind: a copy of each thread under the remote's namespace.
  for (const thread of [A, B]) {
    const tip = git(dir, "rev-parse", `refs/lane/threads/${thread}`);
    git(dir, "update-ref", `refs/lane/remote/origin/threads/${thread}`, tip);
  }
  assert.deepEqual(getTimeline({}, dir), before);

  // Thread B exists only as a fetched copy, as it would on a colleague's thread.
  git(dir, "update-ref", "-d", `refs/lane/threads/${B}`);
  const after = getTimeline({}, dir);
  assert.deepEqual(after, before);
  assert.deepEqual(
    getThreads(dir).map((thread) => thread.id),
    [A, B],
  );
});
