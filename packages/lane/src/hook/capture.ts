import { execFileSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import pkg from "../../package.json" with { type: "json" };

const PRODUCER = `lane/${pkg.version}`;
const THREAD_ID = /^[A-Za-z0-9._-]+$/;
const ZERO_SHA = "0".repeat(40);
// Tools that cannot change files. They reuse the parent's tree and skip scanning the worktree
// (about 15ms on a 7,000-file repo). A change made behind the agent's back is picked up by the
// next tool that can write. Anything not listed here snapshots.
const READ_ONLY_TOOLS = new Set(["Read", "Grep", "Glob", "WebFetch", "WebSearch"]);
// Lane commits are not the user's commits, so they carry their own identity and never need git config.
const IDENTITY = {
  GIT_AUTHOR_NAME: "lane",
  GIT_AUTHOR_EMAIL: "lane@localhost",
  GIT_COMMITTER_NAME: "lane",
  GIT_COMMITTER_EMAIL: "lane@localhost",
};

type Payload = {
  hook_event_name?: string;
  session_id?: string;
  cwd?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  tool_response?: unknown;
  agent_id?: string;
  agent_type?: string;
  prompt?: string;
  source?: string;
  trigger?: string;
};

// What a hook payload becomes: a lane event type, its extra fields, and whether the tool that
// caused it is known not to change files.
type Classified = {
  type: string;
  summary: string;
  fields: Record<string, unknown>;
  readOnly?: boolean;
};

type Repo = { root: string; laneDir: string; userIndex: string; branch: string | null };

function git(
  args: string[],
  opts: { cwd: string; env?: Record<string, string>; input?: string },
): string {
  return execFileSync("git", args, {
    cwd: opts.cwd,
    env: { ...process.env, ...opts.env },
    input: opts.input,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  }).trim();
}

// null when git exits non-zero, e.g. `symbolic-ref` on a detached HEAD or `rev-parse` of a missing ref.
function gitOrNull(args: string[], cwd: string): string | null {
  try {
    return git(args, { cwd });
  } catch {
    return null;
  }
}

function findRepo(cwd: string): Repo {
  const [root, commonDir, userIndex] = git(
    [
      "rev-parse",
      "--path-format=absolute",
      "--show-toplevel",
      "--git-common-dir",
      "--git-path",
      "index",
    ],
    { cwd },
  ).split("\n");
  const branch = gitOrNull(["symbolic-ref", "--short", "-q", "HEAD"], root);
  return { root, laneDir: join(commonDir, "lane"), userIndex, branch };
}

function pathsNamedBy(input: Record<string, unknown> | undefined, root: string): string[] {
  const filePath = input?.file_path;
  if (typeof filePath !== "string") return [];
  const repoRelative = relative(root, filePath);
  const outsideRepo = repoRelative.startsWith("..") || isAbsolute(repoRelative);
  return outsideRepo ? [] : [repoRelative];
}

function summarise(tool: string, input: Record<string, unknown> | undefined, paths: string[]) {
  const description = typeof input?.description === "string" ? input.description : "";
  const command = typeof input?.command === "string" ? input.command.split("\n")[0] : "";
  const target = paths[0] ?? (description || command);
  return `${tool} ${target}`.trim();
}

// Writes the working tree to the thread's own index and returns its tree sha.
function snapshot(repo: Repo, thread: string): string {
  const indexFile = join(repo.laneDir, `index-${thread}`);
  // First snapshot of a thread: start from a copy of the user's index. It already holds every
  // file's stat info, so git hashes only what differs instead of the whole tree (about 180ms down
  // to 16ms on a 7,000-file repo). Reading the user's index file leaves it untouched.
  if (!existsSync(indexFile) && existsSync(repo.userIndex)) copyFileSync(repo.userIndex, indexFile);

  const indexEnv = { GIT_INDEX_FILE: indexFile };
  git(["add", "-A"], { cwd: repo.root, env: indexEnv });
  return git(["write-tree"], { cwd: repo.root, env: indexEnv });
}

// One commit on the thread's ref. The ref update names the old tip, so a racing hook fails here
// instead of forking history.
function record(repo: Repo, thread: string, message: string, readOnly: boolean): string {
  const ref = `refs/lane/threads/${thread}`;

  // One call for the tip and its tree. Fails when the ref does not exist yet: the first event.
  const tip = gitOrNull(["rev-parse", ref, `${ref}^{tree}`], repo.root);
  const [parent, parentTree] = tip ? tip.split("\n") : [undefined, undefined];

  const tree = readOnly && parentTree ? parentTree : snapshot(repo, thread);

  const commitArgs = parent ? ["commit-tree", tree, "-p", parent] : ["commit-tree", tree];
  const sha = git(commitArgs, { cwd: repo.root, env: IDENTITY, input: message });

  git(["update-ref", ref, sha, parent ?? ZERO_SHA], { cwd: repo.root });
  return sha;
}

// Maps a hook payload to a lane event, or says why it is not one. The table is in docs/hooks.md.
function classify(payload: Payload, root: string): Classified | { ignored: string } {
  const subagent = { id: payload.agent_id, type: payload.agent_type };

  switch (payload.hook_event_name) {
    case "PostToolUse": {
      const tool = payload.tool_name ?? "unknown";
      const paths = pathsNamedBy(payload.tool_input, root);
      // `agent` means "made by a subagent". Only tool calls are made by one: a subagent's own
      // start and stop are about it, and carry `subagent` instead.
      const agent = payload.agent_id ? { agent: subagent } : {};
      return {
        type: "tool",
        summary: summarise(tool, payload.tool_input, paths),
        fields: {
          tool,
          paths,
          input: payload.tool_input ?? null,
          response: payload.tool_response ?? null,
          ...agent,
        },
        readOnly: READ_ONLY_TOOLS.has(tool),
      };
    }

    case "UserPromptSubmit": {
      const text = payload.prompt ?? "";
      return { type: "prompt", summary: `Prompt: ${text.split("\n")[0]}`, fields: { text } };
    }

    case "SessionStart": {
      const source = payload.source;
      if (source === "startup" || source === "clear" || source === "fork") {
        return { type: "session.start", summary: `Session ${source}`, fields: { source } };
      }
      if (source === "resume")
        return { type: "session.resume", summary: "Session resume", fields: {} };
      if (source === "compact") return { type: "compact", summary: "Compact finished", fields: {} };
      return { ignored: `SessionStart source=${source}` };
    }

    case "PreCompact": {
      const trigger = payload.trigger;
      return {
        type: "compact",
        summary: trigger ? `Compact begins (${trigger})` : "Compact begins",
        fields: trigger ? { trigger } : {},
      };
    }

    case "SubagentStart":
      return {
        type: "subagent.spawn",
        summary: `Subagent ${payload.agent_type}`,
        fields: { subagent },
      };

    case "SubagentStop":
      // Claude Code fires this for its own helpers too (prompt suggestions, the compaction
      // summary). Real subagents have a type and a matching SubagentStart; helpers have neither.
      if (!payload.agent_type)
        return { ignored: "SubagentStop with no agent_type, an internal helper" };
      return {
        type: "subagent.return",
        summary: `Subagent ${payload.agent_type} returned`,
        fields: { subagent },
      };

    case "Stop":
      return { type: "stop", summary: "Stop", fields: {} };

    default:
      return { ignored: String(payload.hook_event_name) };
  }
}

// Returns the outcome for the log. Throws on anything unexpected.
function handle(payload: Payload, repo: Repo): string {
  const classified = classify(payload, repo.root);
  if ("ignored" in classified) return `ignored (${classified.ignored})`;

  const thread = payload.session_id;
  if (!thread || !THREAD_ID.test(thread)) throw new Error(`bad session_id: ${thread}`);

  const configPath = join(repo.root, ".lane", "config.json");
  if (!existsSync(configPath)) return "skipped (no .lane/config.json, run lane init)";
  const config = JSON.parse(readFileSync(configPath, "utf8"));

  const event = {
    schema: "lane.v1",
    thread,
    repo: config.repo,
    branch: repo.branch,
    ts: new Date().toISOString(),
    type: classified.type,
    summary: classified.summary.slice(0, 120),
    producer: PRODUCER,
    ...classified.fields,
  };

  const message = `${event.summary}\n\n${JSON.stringify(event)}\n`;
  const sha = record(repo, thread, message, classified.readOnly ?? false);
  return `committed ${sha.slice(0, 7)}`;
}

// performance.now() counts from process start, so this includes Node's own start-up,
// which is most of the 50ms budget.
function logLine(payload: Payload, outcome: string): string {
  const ms = Math.round(performance.now());
  const tool = payload.tool_name ? ` tool=${payload.tool_name}` : "";
  return `${new Date().toISOString()} hook thread=${payload.session_id} event=${payload.hook_event_name}${tool} ms=${ms} outcome=${outcome}\n`;
}

export function capture(raw: string): void {
  const payload = JSON.parse(raw) as Payload;
  const repo = findRepo(payload.cwd ?? process.cwd());
  mkdirSync(repo.laneDir, { recursive: true });
  const logPath = join(repo.laneDir, "lane.log");

  let outcome = "error";
  try {
    outcome = handle(payload, repo);
  } catch (err) {
    outcome = `error: ${(err as Error).message.split("\n")[0]}`;
    throw err;
  } finally {
    appendFileSync(logPath, logLine(payload, outcome));
  }
}
