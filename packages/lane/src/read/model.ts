import { execFileSync } from "node:child_process";

// A row is a lane.v1 event (docs/schema-lane-v1.md) plus where it sits in git. Everything the
// timeline UI needs is on the row; the UI works nothing out for itself.
export type Row = {
  id: string;
  parent: string | null;
  thread: string;
  ts: string;
  type: string;
  summary: string;
  agent?: { id: string; type: string };
  paths?: string[];
  [field: string]: unknown;
};

export type Thread = {
  id: string;
  branch: string | null;
  title: string;
  startedAt: string;
  endedAt: string;
  rows: number;
};

export type TimelineFilter = {
  // Inclusive on both ends, ISO 8601.
  since?: string;
  until?: string;
  // Repo-relative files or directories. A row matches when an event path is one of them, or
  // sits under one. Rows that name no path (prompts, stops, bad commits) never match.
  paths?: string[];
};

// The caller asked for something that cannot be answered (a bad date, a bad sha). Anything else
// thrown from here is lane failing, not the caller's mistake; `lane serve` tells them apart.
export class BadInput extends Error {}

type Commit = {
  sha: string;
  parent: string | null;
  thread: string;
  committedAt: string;
  message: string;
};

// Local threads first, then copies fetched from a remote (docs/je-spec-lane.md, lane fetch).
const REF_GLOBS = ["--glob=refs/lane/threads/*", "--glob=refs/lane/remote/*/threads/*"];
const THREAD_REF = /^refs\/lane\/(?:remote\/.+\/)?threads\/([^/]+)$/;
const FIELD = "\x1f";
const RECORD = "\x1e";
const LOG_FORMAT = `--format=${["%H", "%P", "%S", "%ct", "%B"].join("%x1f")}%x1e`;
// Messages are whole tool payloads until slice 5 truncates them. A repo over this fails loudly
// with ENOBUFS rather than returning half a timeline.
const MAX_LOG_BYTES = 256 * 1024 * 1024;

// One git call for every lane commit. `--topo-order --reverse` gives each thread's chain oldest
// first, parent before child, which commit dates cannot: hooks land within the same second.
// `--source` (%S) says which ref reached the commit, so even an unreadable commit knows its thread.
function readCommits(cwd: string): Commit[] {
  const output = execFileSync(
    "git",
    ["log", "--source", "--topo-order", "--reverse", LOG_FORMAT, ...REF_GLOBS],
    { cwd, encoding: "utf8", maxBuffer: MAX_LOG_BYTES },
  );

  const commits: Commit[] = [];
  for (const record of output.split(RECORD)) {
    const text = record.replace(/^\n/, "");
    if (!text) continue;

    const [sha, parents, source, seconds, ...messageParts] = text.split(FIELD);
    const thread = THREAD_REF.exec(source)?.[1];
    if (!thread) continue;

    commits.push({
      sha,
      parent: parents.split(" ")[0] || null,
      thread,
      committedAt: new Date(Number(seconds) * 1000).toISOString(),
      message: messageParts.join(FIELD),
    });
  }
  return commits;
}

// A commit that is not a lane event is a row of type `bad`, so it is seen and not skipped. It has
// no event time, so it takes the commit time, which git only keeps to the second.
function badRow(commit: Commit, reason: string): Row {
  return {
    id: commit.sha,
    parent: commit.parent,
    thread: commit.thread,
    ts: commit.committedAt,
    type: "bad",
    summary: `Unreadable lane commit: ${reason}`,
    error: reason,
  };
}

// The message is `<summary>\n\n<event JSON>\n` (src/hook/capture.ts).
function toRow(commit: Commit): Row {
  const split = commit.message.indexOf("\n\n");
  if (split < 0) return badRow(commit, "no event JSON in the message");

  let event: Record<string, unknown>;
  try {
    event = JSON.parse(commit.message.slice(split + 2));
  } catch (err) {
    return badRow(commit, `event JSON does not parse (${(err as Error).message})`);
  }

  if (event === null || typeof event !== "object") return badRow(commit, "event is not an object");
  if (event.schema !== "lane.v1") return badRow(commit, `unknown schema ${String(event.schema)}`);
  if (typeof event.type !== "string") return badRow(commit, "event has no type");
  if (typeof event.ts !== "string" || Number.isNaN(Date.parse(event.ts))) {
    return badRow(commit, "event has no valid ts");
  }

  const summary = typeof event.summary === "string" ? event.summary : event.type;
  // The ref a commit sits on is the thread; id and parent are git's, not the event's.
  return { ...event, summary, id: commit.sha, parent: commit.parent, thread: commit.thread } as Row;
}

// Each thread's rows in chain order. A commit reachable from both a local and a fetched ref is
// one row: git log lists it once.
function readChains(cwd: string): Map<string, Row[]> {
  const chains = new Map<string, Row[]>();
  for (const commit of readCommits(cwd)) {
    const chain = chains.get(commit.thread) ?? [];
    chain.push(toRow(commit));
    chains.set(commit.thread, chain);
  }
  return new Map([...chains].sort(([a], [b]) => a.localeCompare(b)));
}

export function getThreads(cwd: string = process.cwd()): Thread[] {
  const threads: Thread[] = [];
  for (const [id, chain] of readChains(cwd)) {
    const good = chain.filter((row) => row.type !== "bad");
    const firstPrompt = chain.find((row) => row.type === "prompt");
    const text = typeof firstPrompt?.text === "string" ? firstPrompt.text : "";
    const lastBranch = good.at(-1)?.branch;
    threads.push({
      id,
      branch: typeof lastBranch === "string" ? lastBranch : null,
      title: text.split("\n")[0].slice(0, 120),
      startedAt: chain[0].ts,
      endedAt: chain[chain.length - 1].ts,
      rows: chain.length,
    });
  }
  return threads.sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));
}

// Merge the chains by event time. Each chain keeps its own order whatever its timestamps say:
// two concurrent hooks can commit in the opposite order to the one they started in.
function mergeByTime(chains: Row[][]): Row[] {
  const cursors = chains.map(() => 0);
  const merged: Row[] = [];

  while (true) {
    let next = -1;
    let nextTime = 0;
    for (let i = 0; i < chains.length; i++) {
      const head = chains[i][cursors[i]];
      if (!head) continue;
      const time = Date.parse(head.ts);
      if (next < 0 || time < nextTime) {
        next = i;
        nextTime = time;
      }
    }
    if (next < 0) return merged;
    merged.push(chains[next][cursors[next]]);
    cursors[next]++;
  }
}

function parseTime(name: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const time = Date.parse(value);
  if (Number.isNaN(time)) throw new BadInput(`bad ${name}: ${JSON.stringify(value)} is not a date`);
  return time;
}

function namesPath(row: Row, wanted: string[]): boolean {
  const named = Array.isArray(row.paths) ? row.paths : [];
  return named.some((path) =>
    wanted.some((want) => path === want || path.startsWith(`${want.replace(/\/$/, "")}/`)),
  );
}

export function getTimeline(filter: TimelineFilter = {}, cwd: string = process.cwd()): Row[] {
  const since = parseTime("since", filter.since);
  const until = parseTime("until", filter.until);
  const wanted = filter.paths?.length ? filter.paths : undefined;

  const rows = mergeByTime([...readChains(cwd).values()]);
  return rows.filter((row) => {
    const time = Date.parse(row.ts);
    if (since !== undefined && time < since) return false;
    if (until !== undefined && time > until) return false;
    if (wanted && !namesPath(row, wanted)) return false;
    return true;
  });
}

const COMMIT_ID = /^[0-9a-f]{40}$/;

// What one lane commit changed in one file, as a unified diff with 3 lines of context. Empty when
// the commit did not touch it. `path` is repo-relative like a row's `paths`, so `cwd` must be the
// repo root. Literal pathspecs: the path names a file, it is not a pattern.
export function getDiff(sha: string, path: string, cwd: string = process.cwd()): string {
  if (!COMMIT_ID.test(sha))
    throw new BadInput(`bad sha: ${JSON.stringify(sha)} is not a commit id`);
  if (!path) throw new BadInput("bad path: empty");

  const args = ["--literal-pathspecs", "show", "--format=", "--no-color", "--no-ext-diff", "-U3"];
  try {
    return execFileSync("git", [...args, sha, "--", path], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: MAX_LOG_BYTES,
    });
  } catch (err) {
    const stderr = String((err as { stderr?: unknown }).stderr ?? "");
    if (stderr.includes("bad object")) throw new BadInput(`unknown commit ${sha}`);
    throw err;
  }
}
