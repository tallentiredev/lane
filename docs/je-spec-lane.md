# JE Spec: lane

> Generated 2026-09-01, revised 2026-10-10. Hand this to Claude Code as context when you're ready to build.
>
> The project, repo, CLI and ref namespace are all called `lane`. One name, and it describes what you're looking at. Plain `lane` is taken on npm by an abandoned 2022 package, so publish under the `@tallentiredev` scope. The command is still `lane`.

## How the Project Fits Together

Three documents with one contract between them. Each one can be handed to Claude Code on its own.

| Document | Covers | Depends on |
|---|---|---|
| `je-spec-lane.md` (this one) | Capture, read model, reviews, `lane serve`, `lane export`, `lane sync` | Nothing. Lane works with no server at all. |
| `schema-lane-v1.md` | The `lane.v1` event shape, versioning rules, what's never exported, redaction guarantees | Nothing |
| `je-spec-collector.md` | The team server: ingest, storage, access, retention, deletion, team view | `schema-lane-v1.md` only |

`note-pinrail.md` holds the parked idea of blocking reviews via Pinrail.

Source repo layout (`tallentiredev/lane`), using npm workspaces:

```
lane/
  docs/              the documents above, plus hooks.md from step 0
  packages/
    schema/          @tallentiredev/lane-schema
                     lane.v1 JSON Schema, generated TS types, fixtures
    lane/            @tallentiredev/lane (bin: lane)
                     CLI, hook, read model, review store, serve, sync
    collector/       @tallentiredev/lane-collector
                     created when the collector build starts
```

`lane` and `collector` both depend on `schema`. Neither depends on the other. If the collector ever needs to import from `lane`, the schema is missing something, so fix the schema.

## What It Does

Lane records every change a Claude Code agent makes in this repo as a commit on a side git ref, and renders all agent threads as vertical lanes on one shared time axis so a human can review the process rather than only the final diff.

## Who Uses It

One engineer (or a small team sharing a repo) reviewing the work of two to six Claude Code agents running in parallel worktrees. Capture, the timeline and reviews all run locally on one machine. Reviews are committed to git so they show up in pull requests. When someone else needs to see a recording, either push the thread to the same git remote or sync its events to a team collector (see `je-spec-collector.md`).

## Three Words Applied

### No

The refusals matter more than the features here, because every one of them is a place this tool could balloon.

- **No separate event store.** The ref *is* the log. One commit per hook invocation, event JSON in the commit message body, tree = the working tree at that moment. So `git log refs/lane/threads/<tid>` is the stream, and sharing it is `git push`. No JSONL sidecar, no SQLite, no index to go stale, and no timestamp correlation between two mechanisms.
- **No network in the hook path.** `lane hook` writes a local commit and exits. It never makes a network call, never reads sync config and never waits on anything remote. A network call would blow the 50ms budget, fail offline and lose events whenever a server is down. A local commit does none of that. Shipping events anywhere else is `lane sync`'s job, in its own process.
- **No plugin system.** Extensibility is one command, `lane export`, emitting a schema-versioned ndjson stream. Every consumer is a pipe, including `lane sync`. No registry, no lifecycle hooks.
- **No inference about how threads connect.** The renderer draws what the events say. If a session was resumed and the event doesn't say what from, the lane starts unattached and shows a visible gap. A gap is honest; a guessed join is a lie you'll spend a week debugging.
- **No structural re-anchoring of stale review notes.** Content hash matches or the note is marked stale. Line-similarity fallbacks are where tools like this go to die. Rounds (see Reviews) are the answer to stale notes: the old note stays where it was, beside the new round.
- **No auto-injection of reviews into a running agent in v1.** The agent reads its inbox when asked. Watch the manual path work before automating it.
- **No blocking the agent on a review in v1.** Reviews are after the fact. An agent that stops and waits for a decision is a different tool; see `note-pinrail.md`.
- **No merging of concurrent reviews.** Two reviewers on one thread produce two review directories and two prompts. The agent handles both.
- **No file tree as the primary view.** Files are a filter over the stream, never the navigation. This is the whole point of the tool. The review screen's side panel lists files that carry notes; that's a list of notes grouped by file, not a way into the stream.
- **No AI summarisation or automated review.** There are good tools for that already. The job here is to make the stream legible to a human.
- **No automatic sharing.** Recordings contain your prompts and file contents. `lane push` is per thread and by hand. `lane sync` only runs when you start it, does nothing until `sync.url` is set, and never ships trees.
- **No storing of `Read` output.** The event records that a file was read and which file. The contents are already in the tree or were never meant to be recorded.
- **No VS Code extension.** A task in `.vscode/tasks.json` that runs `lane serve`. That's the entire IDE integration.

One honest limitation to name up front: the hook fires after each tool call and snapshots whatever changed on disk, so changes made by shell commands *are* captured — but they can only be attributed to the tool call they followed, not to a specific line of reasoning. That's better than Claude Code's built-in checkpointing, which doesn't track bash changes at all, and it's still not perfect attribution.

### Ok (The 80/20)

**Capture**

- Hooks: `PostToolUse` on every tool, `UserPromptSubmit`, `SessionStart`, `PreCompact`, `SubagentStop` and `Stop`.
- One commit per invocation on `refs/lane/threads/<thread-id>`. Commit message: a one-line summary, blank line, then the event as JSON. Tree is the working tree at that moment. Read-only tools (`Read`, `Grep`, `Glob`, `WebFetch`, `WebSearch`) skip the scan and reuse the parent's tree, so a change made behind the agent's back appears at the next tool that can write.
- Events that changed nothing (a `Read`, a prompt, a `session.start`) still commit, reusing the parent's tree. Unchanged trees are free in git, so this costs almost nothing.
- Each event records the branch checked out in the agent's worktree, so a reader can tell which piece of work it belongs to.
- Prompts are recorded via `UserPromptSubmit`. Half of reviewing a process is knowing what the agent was asked.
- Model reasoning is **not** recorded in v1. The hook payloads don't carry it. Reading it from `transcript_path` is possible but goes in "Later".
- Explicit thread events, each mapped to a hook:

  | Event | Source |
  |---|---|
  | `session.start` | `SessionStart` (`source: startup`, `clear` or `fork`). `/clear` and a fork mint a new `session_id` with no link back, so each is a new, unattached thread. |
  | `session.resume` | `SessionStart` (`source: resume`), from `--resume` or `--continue`. Same `session_id` as before, so it lands on the same thread. |
  | `compact` | `PreCompact` and `SessionStart` with `source: compact`. Both fire for one compaction. |
  | `subagent.spawn` | `SubagentStart`. The `PostToolUse` for the `Agent` tool is recorded as an ordinary `tool` event. |
  | `subagent.return` | `SubagentStop` where `agent_type` is non-empty. An empty `agent_type` is an internal helper, not a subagent: logged, not committed. |
  | `stop` | `Stop`. Fires at the end of each turn, not the end of the session. |

  Verified against Claude Code 2.1.296. See `docs/hooks.md`. A subagent's tool calls carry the parent's `session_id` plus `agent_id` and `agent_type`, so they are distinguishable, and a `prompt` whose text starts `<agent-message from=` is a subagent's hand-back, not a human.

- Payload limits: `tool_response` for `Read` is never stored. Any other `tool_input`, `tool_response` or prompt over 16 KB is cut to its first 16 KB, and the original byte length is kept. `schema-lane-v1.md` defines how cut and withheld fields appear in exported events.
- Never touches the user's branch, index or working tree.

**Sharing by git**

- `lane push [thread]` — `git push origin refs/lane/threads/<tid>`.
- `lane fetch [remote]` — `git fetch origin 'refs/lane/threads/*:refs/lane/remote/<remote>/threads/*'`.
- `lane gc [thread]` — drop local thread refs and let git prune. Local only; see warnings.
- Thin wrappers over refspecs. Auth, transport, compression, dedup and access control all come from the existing remote. Nothing new to run.
- `lane push` stays as the no-server option. Whether to drop it once a collector is in real use is in "Later".
- `capture.redact` in `.lane/config.json`: a glob list applied **at capture time to both the tree and the event payload**. A redacted path never enters a tree, and any event whose `tool_input` names a redacted path has its `tool_input` and `tool_response` dropped, keeping only the path and the fact that it was redacted. Redacting on export is too late.

**Sharing by sync**

- `lane sync [--thread <tid>] [--watch]` ships `lane.v1` events to a collector. It's a separate process. The hook never knows it exists.
- Off until `sync.url` is set in `.lane/config.json`. The token comes from the `LANE_SYNC_TOKEN` environment variable, never from config, because config is committed.
- Ships local threads only (`refs/lane/threads/*`), never `refs/lane/remote/*`. You can't re-ship someone else's recording under your name.
- Sends exactly the `lane export` stream: events and per-event diffs, never trees. Posted as ndjson to `POST <sync.url>/api/ingest` in batches of up to 500 events or 5 MB.
- Keeps a per-thread cursor (the last event id the collector accepted) in `<git-common-dir>/lane/sync.json`. It only advances past events the collector accepted or already had. Ingest is idempotent, so re-sending after a crash is safe.
- If the collector rejects an event, sync stops that thread at that event and logs why. It never skips an event to keep going.
- `--watch` polls `git for-each-ref refs/lane/threads/` every 5 seconds and syncs any thread whose tip moved. No file watchers. If the collector is down it backs off and retries. Capture carries on regardless.

**Extensibility**

- `lane export --thread <tid> --since <iso> --format ndjson` — one event per line in the `lane.v1` shape defined in `schema-lane-v1.md`. Each event carries the diffs of the files it changed, never the whole tree.
- That's the only integration surface. `lane sync` is its first built-in consumer. A Slack notifier, a CI gate or a dataset all read the same stream: `lane export --since 1h | curl -X POST --data-binary @- …`.

**View**

- `lane serve` — one Node process, JSON API and a single HTML page on `localhost:7777`.
- Vertical lane view: one shared time axis top to bottom, one lane per thread, rows collapsed by default, expand for the diff hunk, tool payload or prompt.
- Ordering uses the timestamp in the event JSON, not the commit date.
- Four seam types drawn: resume/fork, subagent spawn and return, compaction, collision.
- Collision markers: two lanes touching the same path within a configurable window (default 120s) get linked markers on both lanes. Across separate worktrees this is a **likely merge conflict**, not an on-disk clash, and the UI label says so. Cheapest high-value signal in the tool.
- Path filter narrows the stream without changing the layout.

**Reviews**

The review screen borrows its layout from Pinrail's code-review view ([forgeplane/pinrail](https://github.com/forgeplane/pinrail), Apache 2.0). The direction is reversed: in Pinrail the agent proposes findings and you rule on them; in lane you write the notes and the agent answers them.

*Storage*

- Directories under `.lane/reviews/<review-id>/`, committed to git. One file per note, so the filesystem is the concurrency control and two reviewers can't clobber each other.
- Reviews stay in git, next to the pull requests they're about. They're not part of `lane.v1` and never go to the collector.
- Two anchor types: `line` (sha, path, line range, content hash, plus the quoted lines) and `event` (a point in the stream, no file, plus the event summary). The second is what makes stream review possible — "why did you change the assertion instead of fixing the code" belongs on the event.
- Anchors carry enough quoted context to be read without the ref. A line anchor's sha points at a lane commit that only exists where that thread was recorded or fetched.
- Severity tags: `must-fix | suggestion | nit | question`. The agent can triage on these.

*Note state*

- Each note has a state: `open | addressed | wontfix`. New notes are `open`.
- The agent answers a note with `lane review reply <review-id> <note-id> --state addressed|wontfix --text "…"`. The reply is a separate file next to the note (`<note-id>.reply.md`), so a reply never rewrites what the reviewer wrote.
- A `wontfix` reply needs text. A rejection without a reason is useless to the reviewer.
- A review's overall state follows from its notes: `draft` until sent, `sent` while any note is `open`, `resolved` when none are.

*Review screen*

- Separate from the timeline. Opened from a review, or by selecting rows in the timeline and choosing "review these".
- Notes show inline in the diff, under the lines they anchor to, with a severity badge and a state badge. Event-anchored notes show in a strip above the diff, with the event summary quoted.
- Header: review title, thread, severity counts ("1 must-fix · 3 suggestion · 1 nit") and state counts ("2 addressed · 1 wontfix · 2 open").
- Side panel: files that carry notes, each with an "n/m resolved" count and its notes listed under it. Clicking a note scrolls to it.
- One overall note box at the foot of the screen. It goes out with the review, at the top of `prompt.md`.
- The timeline shows severity counts and state on any row a note is anchored to, so open notes are visible without opening the review.

*Sending*

- `lane review send <id>` writes `prompt.md` and flips state to `sent`. It warns if any anchored thread hasn't been pushed, since other people won't be able to resolve those shas.
- `prompt.md` format, borrowed from Pinrail's decision output:

  ```txt
  review r_0142 · thread a3f9 · 5 notes

  Overall: tests were weakened to pass in two places; fix the code instead.

  - **#1 must-fix** `src/deliver.ts:42` — sleeps in-process for the whole retry sequence
    > Re-enqueue with runAt instead.
  - **#2 question** event `Edit test/deliver.test.ts` at 10:14:03
    > Why was the assertion changed rather than the code?
  …

  Reply to each note with: lane review reply r_0142 <note> --state addressed|wontfix --text "…"
  ```

- `lane review show <id> --json` emits the same content for scripts.
- `.claude/commands/review-inbox.md` — committed slash command telling the agent to read reviews targeted at its own thread and reply to every open note.

*Rounds*

- `lane review new --after <id>` starts a new round on the same thread. The new review stores `previous: <id>`.
- The review screen shows the previous round's notes, with their states and replies, beside the new one. A note whose content hash no longer matches stays in the old round, marked stale. It's never moved.

### Later

Noted so they're not forgotten, not built now.

- **Blocking reviews via Pinrail.** Parked. See `note-pinrail.md`.
- **Whether to keep `lane push`.** Once a collector is in real use, push may only matter for teams with no server. Don't decide until the collector has been used for real.
- **Metadata-only sync.** `lane sync --metadata-only`, sending tool names, paths and timings with prompts, payloads and diffs withheld, if data classification rules out content leaving the machine. The schema's `withheld` marker already has room for it.
- Reasoning capture from `transcript_path`, behind its own redaction review.
- `SessionStart` hook that injects pending reviews automatically.
- Structural re-anchoring for stale notes.
- Emitting `agent-trace` records (the Cursor/Cognition attribution spec) for line-level provenance interop.
- A `git range-diff` view showing where an agent revised its own earlier attempt.

## Cut Points

Five. Complexity is allowed to live in the read model and nowhere else.

### Capture

- **What it does:** turns a hook invocation into one commit.
- **Interface:** `lane hook` (reads hook JSON on stdin, exits). Internally one function: `record(threadId, event): Sha`.
- **Hides:** git plumbing, the per-thread index, ref locking, redaction of trees and payloads, payload truncation, the shape of Claude Code's hook payloads, thread-id derivation.
- This is a single mechanism. An earlier draft had a snapshot commit *and* an appended event file; folding the event into the commit message deleted a whole storage layer and the correlation logic that came with it.

### Read model

- **What it does:** assembles threads, lanes, seams and collisions by walking the refs, and turns commits into `lane.v1` events.
- **Interface:** `getThreads()`, `getTimeline({ since, until, paths })`, `getDiff(sha, path)`, `exportEvents({ thread, since, after })`.
- **Hides:** commit walking, event parsing, lane assignment, seam linking, collision detection, diff generation, mapping commits to the `lane.v1` shape, applying size limits and redaction to exported diffs. This is the one place that knows how the ref is laid out, and the only place that's allowed to be complicated. `lane serve`, `lane export` and `lane sync` are all thin callers of it.

### Review store

- **What it does:** creates and mutates review directories on disk.
- **Interface:** `create(target, { previous? })`, `addNote(reviewId, note)`, `reply(reviewId, noteId, state, text)`, `get(reviewId)`, `list(filter)`, `send(reviewId)`.
- **Hides:** file layout, id generation, hash staleness checks, anchor context quoting, note and review state, round linking, `prompt.md` and JSON rendering.
- `get()` returns notes with their state, reply, severity and stale flag already worked out, plus the previous round if there is one. The web app never derives any of these itself.

### Sync

- **What it does:** ships new events from local threads to a collector.
- **Interface:** `lane sync [--thread <tid>] [--watch]`. Internally `syncOnce(threads?): Report`.
- **Hides:** HTTP, batching, the cursor file, retry and backoff, reading `LANE_SYNC_TOKEN`.
- Small on purpose: cursor, batch, retry. If it grows past that, the extra belongs in the read model or the collector.

### Web app

- **What it does:** renders the timeline JSON and the review screen, and captures selections.
- **Interface:** `GET /api/threads`, `GET /api/timeline`, `GET /api/diff`, `GET /api/reviews`, `GET /api/reviews/:id`, `POST /api/reviews`, `POST /api/reviews/:id/notes`, `POST /api/reviews/:id/send`.
- **Hides:** nothing. It's a dumb renderer, deliberately. If logic starts creeping in here, it belongs in the read model or the review store.

## Technology Choices

| Component | Choice | Why (boring reason) |
|---|---|---|
| Language | TypeScript on Node 22 LTS | Chosen by the user. LTS is supported until 2027. |
| Repo layout | npm workspaces | Built into npm. Three packages don't need Nx or Turborepo. |
| Framework | None | One HTML file and a bundle. A stream UI is a list with absolute positioning; a framework buys nothing here. |
| Bundler | esbuild | One binary, one config line, sub-second builds. |
| Storage | Git refs | Content-addressed, deduplicated, already installed, already backed up wherever your remote is. |
| Transport | Existing git remote for `lane push`; HTTPS for `lane sync` | Push needs nothing new. Sync uses Node's built-in `fetch`. |
| Git access | `child_process` calling the `git` CLI | The CLI is the most documented, most stable git interface there is. No isomorphic-git, no libgit2 bindings. |
| Diff rendering | `git diff` output, parsed | Already installed, already correct on binary files and renames. |
| HTTP server | `node:http` | Two dozen lines. Express would be the larger dependency. |
| Export format | ndjson in the `lane.v1` shape | Pipeable. `jq` works on it. The JSON Schema lives in `packages/schema`; no registry. |
| Database | None | See Storage. |
| Tests | `node:test` | In the runtime. No Jest config to maintain. |
| Deploy target | None — `lane serve` on localhost | Single user, single machine. The collector's deployment is in its own spec. |

## How to Debug This System

- **Paths:** everything under the git directory resolves via `git rev-parse --git-common-dir`, never a hard-coded `.git/`. In a worktree `.git` is a file, not a directory. Refs under `refs/lane/` are shared across all worktrees of a repo, which is what we want: every agent's lane is visible from anywhere.
- **Logging:** the hook, server and sync all append to `<git-common-dir>/lane/lane.log` — timestamp, command, thread id, duration in ms, outcome. Sync also logs each batch: events sent, accepted, duplicate, rejected, and the first and last event id. This is a diagnostic log, not the event store; it's local, disposable and never committed. The hook logs every invocation including no-ops, because a hook that silently stops firing is the most likely failure and the log is how you'll notice. Log duration so you can see the 50ms budget being missed before anyone complains.
- **Request tracing:** not needed locally — single process, single machine. Between sync and the collector, the first and last event id of each batch appear in both logs, which is enough to line them up.
- **Test strategy:** integration tests at the boundary. A fixture repo in `tmp`, run the hook binary with recorded hook payloads, assert on `getTimeline()` output. Nine cases carry most of the value:
  1. Three edits produce three commits with parseable events.
  2. An event that changes nothing reuses its parent tree.
  3. A resumed session produces one lane with a seam.
  4. Two threads editing one file produce linked collision markers.
  5. A fixture with a `.env` matched by `capture.redact`: a `Read` and an `Edit` of it leave no trace of its contents in any tree or commit message (`git log -p` and `git cat-file` grep clean).
  6. Two hook invocations for one thread fired concurrently both land, in order, with no lost commit.
  7. A review round trip: create a review with a line note and an event note, send it, reply `addressed` to one and `wontfix` to the other, then start a second round. `get()` on the second round shows both earlier notes with their states and replies, and the review is `resolved`.
  8. Every line `lane export` emits for the recorded sessions validates against the `lane.v1` JSON Schema. A file recorded, then added to `capture.redact`, then deleted, exports with its deletion diff withheld.
  9. `lane sync` against a stub HTTP server: ships every local event exactly once across two runs, never sends anything from `refs/lane/remote/*`, resumes from its cursor after the stub returns 500 mid-batch, and no request body contains the `.env` contents from case 5.

  Unit tests only for the diff parser, the redaction globs, payload truncation, the hash staleness check and `prompt.md` rendering (snapshot).

## What Claude Code Should Build First

0. **Verify the hook payloads.** Before writing capture code, run a throwaway hook that dumps raw stdin to a file, then exercise a real session: start, prompt, edit, bash, a subagent, `/compact`, resume, stop. Save the payloads as test fixtures in `packages/lane/test/fixtures/hooks/`. Answer three questions in `docs/hooks.md`:
   - What does `SessionStart` report on resume — is there any link to the previous session id?
   - Do a subagent's tool calls fire `PostToolUse` with the parent's session id? Is there any field that distinguishes them? If not, subagent work shares the parent lane and `subagent.spawn`/`return` mark a span within it rather than a separate lane.
   - Can parallel tool calls fire concurrent `PostToolUse` hooks?

   Adjust the event table in this spec, and the event types in `schema-lane-v1.md`, to match what you find. Commit.
1. **Scaffold.** npm workspaces with `packages/schema` and `packages/lane`. No `packages/collector` yet. TypeScript, Node 22, esbuild, `node:test`, formatter and linter. A `lane` bin with `lane init` that writes `.lane/config.json` (a `repo.id` UUID, a `repo.name` defaulting to the directory name, and a default `capture.redact` of `.env*`, `*.pem`, `*.key`), the hook entries into `.claude/settings.json`, `.claude/commands/review-inbox.md`, and the `.vscode/tasks.json` entry. No UI, no server yet. Commit.
2. **Capture and sharing by git.** `lane hook` handling every hook in the event table; one commit per invocation on `refs/lane/threads/<thread-id>` with the event in the message body; redaction applied to tree and payload before anything is written; payload truncation. Then `lane push`, `lane fetch` and `lane gc`. See the warnings on the index and ref updates. Integration tests 1, 2, 5 and 6. Commit.
3. **Read model, serve and export.** `getTimeline()` walking the refs; `lane serve` exposing `/api/threads` and `/api/timeline`; `lane export` emitting `lane.v1` ndjson with per-event diffs. No UI. Integration tests 3 and 4. Verify both callers with `curl` and `jq`. Commit.
4. **Freeze `lane.v1`.** Record real sessions covering every event type, a redacted file, a truncated payload and two colliding threads. Run `lane export` over them and commit the output to `packages/schema/fixtures/`. Finish the JSON Schema to match, generate the TS types, make integration test 8 pass, and mark `schema-lane-v1.md` Frozen with the date. From here the collector can be built in parallel, against these fixtures. Commit.
5. **UI.** Single page: shared vertical time axis, one lane per thread, collapsed rows, expandable diff hunks and prompts, the four seam types, collision markers labelled as likely merge conflicts, path filter. Commit.
6. **Review store and CLI.** Storage, note state, `lane review new|send|reply|show`, `prompt.md` rendering, the unpushed-thread warning on send, rounds. No UI. Integration test 7. Commit.
7. **Review screen.** Inline notes with severity and state badges, the event-note strip, header counts, side panel with resolved counts, the overall note, selection-to-note from the timeline, the previous round shown beside the current one, and note badges on timeline rows. Then the `/review-inbox` command working end to end against a real agent, replies included. Commit.
8. **`lane sync`.** Cursor, batching, retry, `--watch`, local threads only. Integration test 9 against a stub server, then point it at a real collector. Until this step exists, `lane export | curl` is enough to feed a collector under development. Commit.

## Diagram (ASCII)

```
  Claude Code agent
        |
        |  PostToolUse / UserPromptSubmit / SessionStart
        |  PreCompact / SubagentStop / Stop
        v
  +-----------+  redact + truncate     +-------------------------+
  | lane hook | ---------------------> | refs/lane/threads/<tid> |
  +-----------+  one commit per event  | tree = working tree     |
                 no network            +-------------------------+
                                          |              ^
                               lane push  |              | lane fetch
                                          v              |
                                       +-------------------+
                                       | git remote        |
                                       +-------------------+

  refs/lane/* (local and fetched)
        |
        |  walks the refs
        v
  +------------+
  | read model |
  +------------+
     |           |                      |
     | timeline  | lane export          | lane sync (own process,
     | JSON      v                      v  local threads only)
     |      any pipe: jq, CI,      +--------------------------+
     |      notifier, dataset      | collector                |
     v                             | see je-spec-collector.md |
  +------------+                   +--------------------------+
  | lane serve |
  +------------+
     |
     v
  +----------------------------+
  | single-page UI             |
  | timeline + review screen   |
  +----------------------------+
     |
     |  POST note / send
     v
  .lane/reviews/<id>/   (committed, shared as normal code)
     |        ^
     |        |  lane review reply
     v        |
  Claude Code agent (/review-inbox)
```

## Warnings

- **Never use `git add` or `git commit` in the hook.** They touch the user's index, and the user is mid-session in the same repo. Set `GIT_INDEX_FILE` and use `git add -A`, `git write-tree`, `git commit-tree`, `git update-ref`. Getting this wrong will silently stage things for the person you're trying to help.
- **Use one persistent index per thread, not a fresh temp file.** Keep it at `<git-common-dir>/lane/index-<tid>`. A fresh empty index makes `git add -A` hash every file in the tree on every tool call, which blows the latency budget on any real repo. A persistent index lets git's stat cache make each snapshot incremental.
- **Keep the hook under about 50ms.** It runs on every single tool call. If it gets slow the agent feels sluggish and someone will turn it off, which costs you the whole recording.
- **Keep sync out of the hook.** If anything under `src/hook/` imports from `src/sync/` or reads `sync.url`, that's the bug. Add a test that fails if it does.
- **Ref updates can race.** Parallel tool calls can fire two hooks for one thread at once. Always update with compare-and-swap (`git update-ref <ref> <new> <old>`) and retry on failure, and hold a per-thread lock file around the index, since two `git add` runs on one index will collide.
- **Redaction covers payloads, not just trees.** A `Read` or `Bash` of a secret file puts its contents in the event, and the event lives in the commit message. That's why `Read` output is never stored and redacted paths blank the whole payload. `Bash` output can still contain secrets that no glob will catch (`cat .env | grep KEY`, a printed token) — this is the residual risk, and the reason sharing is never automatic.
- **Adding a redact glob doesn't clean what's already recorded.** Older commits on the ref still hold the file. Export withholds diffs for any path matching the current globs, so a later deletion diff can't leak it through sync, but `lane push` would still ship the old trees. `lane gc` the thread if that matters.
- **Pushing a recording is close to irreversible.** Commits contain full file contents and the message bodies contain your prompts and tool output. Deleting a remote ref doesn't remove objects from clones that already fetched it. Get the redaction globs right before the first `lane push`; integration test 5 exists for this.
- **`lane sync --watch` ships threads you haven't looked at.** It's the one path where data leaves the machine without a per-thread decision. Check the redact globs and the collector's default visibility before turning it on in a repo that holds anything sensitive.
- **`.gitignore` is respected, untracked secrets are not.** `git add -A` honours `.gitignore`, so ignored build output and ignored secrets stay out. A secret file that isn't ignored will be captured unless a redact glob matches it. Ship sensible redact defaults in `lane init`.
- **`lane gc` only prunes locally.** Once a thread is pushed, dropping the local ref doesn't shrink the remote. Decide per thread whether it's disposable or shared, and don't push threads by reflex.
- **Don't let the review screen grow into Pinrail.** It's a good-looking app and the pull to copy all of it will be strong. Copy the layout, not the inbox, plugins or desktop shell. If you find yourself wanting those, that's `note-pinrail.md`, not more lane.
- **Watch the read model.** It's the one place complexity is allowed, which makes it the one place complexity will accumulate past what's justified. It now has three callers, so the pull to add caller-specific options will be strong. If the web app starts needing to know about seam types or note states to render them, that's the signal the read model or review store isn't finishing its job.
