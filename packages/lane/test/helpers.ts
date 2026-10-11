import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

// What the integration tests share: a temp repo, the built bin, and recorded hook payloads
// (docs/hooks.md). Tests run the bin, not the source: `npm test` builds first.
export const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
export const fixtureDir = fileURLToPath(new URL("./fixtures/hooks/", import.meta.url));

export type Payload = Record<string, unknown>;

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

export function lane(cwd: string, args: string[], input?: string) {
  return spawnSync("node", [cli, ...args], { cwd, encoding: "utf8", input });
}

// A repo with one commit and lane initialised and committed, as a team repo would have it.
export function makeRepo(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lane-test-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "one\n");
  assert.equal(lane(dir, ["init"]).status, 0);
  git(dir, "add", "-A");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
  return dir;
}

// A recorded payload from a real session: from the main agent, or a subagent.
export function fixture(suffix: string, subagent = false): Payload {
  const found = readdirSync(fixtureDir)
    .filter((name) => name.startsWith("basic-") && name.endsWith(`-${suffix}.json`))
    .sort()
    .map((name) => JSON.parse(readFileSync(join(fixtureDir, name), "utf8")) as Payload)
    .find((payload) => Boolean(payload.agent_id) === subagent);
  assert.ok(found, `no ${suffix} fixture, subagent=${subagent}`);
  return found;
}

export const PROMPT = fixture("UserPromptSubmit");
export const EDIT = fixture("PostToolUse-Edit");
export const SUBAGENT_EDIT = fixture("PostToolUse-Edit", true);
export const STOP = fixture("Stop");

// Fires a recorded payload at the hook binary as `thread`. With `file`, the payload names that
// file and the file really changes first, as it would have under the agent's edit.
export function fireHook(dir: string, thread: string, base: Payload, file?: string): void {
  const payload: Payload = { ...base, cwd: dir, session_id: thread };
  if (file) {
    payload.tool_input = { ...(base.tool_input as object), file_path: join(dir, file) };
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), `${thread} ${file} ${Date.now()}\n`);
  }
  const result = lane(dir, ["hook"], JSON.stringify(payload));
  assert.equal(result.status, 0, result.stderr);
}

export const A = "lane-test-a";
export const B = "lane-test-b";

// Two threads interleaved. Hooks run one after another and each takes tens of milliseconds, so
// this order is also the time order.
export function recordTwoThreads(dir: string): void {
  fireHook(dir, A, PROMPT);
  fireHook(dir, A, EDIT, "a.txt");
  fireHook(dir, B, EDIT, "b.txt");
  fireHook(dir, A, SUBAGENT_EDIT, "docs/notes.md");
  fireHook(dir, B, PROMPT);
  fireHook(dir, A, STOP);
}
