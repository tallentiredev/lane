# Grug Plan: lane

> Sliced from: je-spec-lane.md (with schema-lane-v1.md for the export slices)
> Generated: 2026-10-11
> Slices: 23

## How to Use This Plan
Pick the next unchecked slice, top to bottom. The numbers are names, not order: slices 8, 11 and 15 were pulled forward so the UI can be used on this repo (see the notes at the end). Run `/grug-new-feature {slice title}`.
After it lands, come back here. Check the box. Ask: does the next slice still make sense?
Reorder, skip, or add slices as the codebase teaches you. The plan serves you, not the other way around.

"Test N" below means integration test N from the spec's "How to Debug This System" section.
"Spec step N" means the numbered list under "What Claude Code Should Build First".

## Slices

### [x] 1. Verify the hook payloads
**What:** Run a throwaway hook that dumps raw stdin through a real session (start, prompt, edit, bash, subagent, `/compact`, resume, stop, and one turn with parallel tool calls), and write down what the payloads actually carry.
**Cut point:** none — groundwork for Capture (spec step 0)
**Done when:** payloads are saved under `packages/lane/test/fixtures/hooks/`, `docs/hooks.md` answers the three questions (resume link, subagent session id, concurrent `PostToolUse`), and the event tables in both spec documents match what was found.
**Depends on:** nothing
**Needs a human:** you have to drive the real session. Not something an agent can do alone.
**Result (2026-10-11):** see `docs/hooks.md`. `--resume` and `--continue` keep the same `session_id` and have no link; `/clear` and `--fork-session` mint a new `session_id` (`source: clear` / `fork`) with no link either. Subagent calls carry the parent's `session_id` plus `agent_id` and `agent_type`. `PostToolUse` hooks do run concurrently. **Decided:** one thread per `session_id`; events carry `agent: {id, type}`; the read model decides how subagents are drawn (lane or span). Capture stays out of that question. `scripts/dump-hook.mjs` and `scripts/dump-hooks.settings.json` are throwaway: delete them when slice 3 lands.

### [x] 2. Scaffold and `lane init`
**What:** npm workspaces with `packages/schema` and `packages/lane`, TypeScript, esbuild, `node:test`, formatter and linter, and a `lane` bin whose `init` writes `.lane/config.json` and the hook entries in `.claude/settings.json`. Move the three spec documents into `docs/` as the spec's layout says, and fix the paths in `CLAUDE.md` and `README.md`.
**Cut point:** none — infrastructure (spec step 1)
**Done when:** a test runs `lane init` in a temp repo and finds a `repo.id` UUID, `repo.name` and the default redact globs in the config, and all seven hook entries in settings (the spec's six plus `SubagentStart`); running it twice changes nothing; an existing `settings.json` keeps its other keys. `npm test`, lint and format all pass, and the commands are recorded in `.claude/rules/code-style.md`.
**Depends on:** nothing (1 only for knowing the hook names are right)

### [x] 3. Capture one tool call
**What:** `lane hook` turns a `PostToolUse` payload into one commit on `refs/lane/threads/<tid>` (`<tid>` is the payload's `session_id`) using a persistent per-thread index, with the event JSON in the message, the branch recorded, `agent: {id, type}` when the payload has `agent_id`, and a line in `lane.log` with the duration. Also deletes `scripts/dump-hook.mjs` and `scripts/dump-hooks.settings.json`.
**Cut point:** Capture
**Done when:** tests 1 and 2 pass (read back with plain `git log`, since the read model doesn't exist yet); the user's `HEAD`, index and `git status` are identical before and after; the same test passes from inside a linked worktree.
**Depends on:** 1, 2
**Result (2026-10-11):** `src/hook/capture.ts`. Ref update is compare-and-swap with no retry yet (slice 6); no redaction until slice 5. Measured on a 7,048-file, 69 MB repo, in-process (wall is about 4 ms more): **read-only tools (`Read`, `Grep`, `Glob`, `WebFetch`, `WebSearch`) about 29 ms**, they reuse the parent's tree and skip the scan; **writing tools about 50 ms**, at the budget with no headroom; **first call of a session about 55 ms**, down from 215, because the thread's index is seeded from a copy of the user's. Node's own start-up is 15 ms, the bundle's imports another 7 ms. Tried and dropped: untracked cache (10.7 vs 10.9 ms, no gain), compile cache (21.5 vs 21.3 ms, no gain), built-in fsmonitor (unsupported on Linux git). The remaining cost is `git add -A` statting every tracked file (about 11 ms) plus `write-tree` (5 ms); it scales with file count.

### [x] 4. Capture every hook event
**What:** Handle `UserPromptSubmit`, `SessionStart` (startup, resume, compact, clear, fork), `PreCompact`, `SubagentStart`, `SubagentStop` and `Stop`, using the mapping table in `docs/hooks.md`. A `SubagentStop` with an empty `agent_type` is an internal helper: log it, commit nothing.
**Cut point:** Capture
**Done when:** feeding each recorded fixture payload to the hook binary produces one commit of the expected type, except the 8 empty-`agent_type` `SubagentStop` fixtures, which produce a log line and no commit; the `resume` and `continue` fixtures land on the same thread as the session they resume; and the `clear` and `fork` fixtures start new threads with `source` recorded.
**Depends on:** 3
**Result (2026-10-11):** one `classify()` in `src/hook/capture.ts` maps each hook to its event type and fields; all 63 recorded payloads replay through the built bin into 4 threads and 55 commits, with the 8 helper `SubagentStop`s logged as `ignored`. Only read-only *tool calls* skip the snapshot, so prompts, `Stop` and `session.resume` snapshot: a human's edit between turns is captured at the next prompt instead of being blamed on the agent's next `Edit`. Dropped `session` from the `lane.v1` extras (it would only repeat `thread`). Median hook time on the tiny replay repo is 31 ms.

### [x] 8. Read model: threads and timeline
**What:** `getThreads()` and `getTimeline({ since, until, paths })` walk local and fetched refs, parse the events, order within a thread by parent links and across threads by event timestamp. A thread is a session, so rows made by subagents sit in their parent's thread and keep their `agent` field. The read model, not capture, decides how that is drawn.
**Cut point:** Read model
**Done when:** a fixture repo recorded through the hook binary with two threads gives rows in the right order, `since`/`until` and `paths` narrow the result, and a commit with an unparseable message shows up as a visible bad row instead of crashing the walk. Rows from a subagent carry `agent`; the main agent's do not.
**Depends on:** 4
**Result (2026-10-11):** `src/read/model.ts`, tests in `test/read.test.ts` (recorded through the built hook bin; the model is imported from source, there is no CLI for it yet). One `git log --source --topo-order --reverse` over `refs/lane/threads/*` and `refs/lane/remote/*/threads/*`; `%S` names the thread, so a bad commit still has one. Order is chain order within a thread and a merge by event `ts` across threads, so concurrent hooks that commit out of timestamp order do not reorder their own thread. A row is the event plus `id` and `parent`; an unreadable commit is `type: "bad"` with `summary` and `error`, timed by commit time (to the second). `paths` matches the paths an event names, exact or under a directory, so a `Bash` edit does not match until `changes` exist (slice 12); rows naming no path, bad ones included, never match a path filter. `since`/`until` are inclusive and a bad date throws. **Watch:** each call walks and parses every message, and until slice 5 truncates them a long session's `Read` output is in there; `maxBuffer` is 256 MB and fails loudly. If `lane serve` feels slow, that is the first place to look. `getThreads` adds a `title` (first line of the first prompt) so lanes are not UUIDs.

### [x] 11. `lane serve` API
**What:** One `node:http` process on `localhost:7777` exposing `/api/threads`, `/api/timeline` and `/api/diff` (with `getDiff`), plus the `.vscode/tasks.json` entry in `lane init`.
**Cut point:** Web app (API half)
**Done when:** a test starts the server on a free port and each endpoint returns exactly what the read model returns; checked once by hand with `curl` and `jq`.
**Depends on:** 8
**Result (2026-10-11):** `src/serve/server.ts`; `lane serve [--port N]` (default 7777, `--port 0` lets the OS pick, which is how the tests run it). `GET /api/threads`, `/api/timeline?since=&until=&path=&path=`, `/api/diff?sha=&path=`: each is the read model's answer as JSON, the diff a JSON string (`jq -r`). A new `BadInput` error from the read model maps to 400, anything else to 500, other routes 404, non-GET 405. **Binds 127.0.0.1 only, and refuses any `Host` other than `localhost:<port>` or `127.0.0.1:<port>` with 403**: without that, a web page whose DNS name points at 127.0.0.1 could read every tool payload. Each request is a line in `lane.log` (`serve method= url= status= ms=`). **Hook cost:** a static `import "node:http"` is hoisted by esbuild to the top of the bundle and added 13 ms to every hook (21.8 to 35.4 ms); it is imported inside `serve()` instead, back at 21.8 ms. Keep it that way for anything the server needs. `lane init` adds a `lane serve` task to `.vscode/tasks.json`, keeping other tasks; a tasks.json with comments (JSONC) is left alone with the entry printed, not fatal. `test/helpers.ts` now holds the repo and fixture scaffolding (third user). **Watch:** `getDiff` takes a root-relative path and the server runs git from the repo root, so a diff for a `Bash`-made change needs a path the caller already knows; the UI gets those from `changes` in slice 12, and until then only from a tool row's `paths`. No page is served yet (`/` is a 404): slice 15.

### [x] 15. Timeline UI: lanes and rows
**What:** Single HTML page and an esbuild bundle: one shared vertical time axis, one lane per thread, rows collapsed by default, expand for diff hunk, tool payload or prompt.
**Cut point:** Web app
**Done when:** a smoke test gets the page and bundle from `lane serve`; you open it against this repo's own threads from a real session and can read what each agent did, in order. The second half is a human check; there is no honest automated test for "legible".
**Depends on:** 11
**Result (2026-10-11):** `src/web/index.html` (page and CSS) and `src/web/app.ts` (about 150 lines, no dependencies); the build writes both to `dist/web/` and `serve` reads them per request, so a rebuild shows on reload. `GET /` and `GET /app.js`; `Reply` gained an optional `type` for non-JSON bodies. Layout: a CSS grid, time gutter plus one column per thread, each row a `<details>` whose card sits in its thread's column; the expanded panel spans every lane and loads on first open (one `/api/diff` per path the row names, empty diffs are not shown, then `input` and `response`). The rows are in the read model's merged order and the gutter shows the clock, so spacing is **not** proportional to time: a ten-minute gap looks like a one-second one (slice 9's gaps are where that gets said). Text goes in with `textContent` only. **Checked by eye** against this repo's two live threads in a headless Chromium: lanes, sticky header, a prompt, a `Write` diff and a `Bash` response all read; no console errors. **Watch:** a `Read` row's `response` holds the whole file until slice 5; opening it shows all of it. The prompt rows read "PROMPT Prompt: …" because capture's summary already says `Prompt:`.

### [ ] 6. Concurrent hooks
**What:** A per-thread lock file around the index and compare-and-swap `git update-ref` with retry.
**Cut point:** Capture
**Done when:** test 6 passes: two (then ten) hook invocations for one thread fired at once all land, in a single chain, none lost. Slice 1 saw this for real: a parent and its subagents write to one thread concurrently, so this is the normal case, not an edge.
**Depends on:** 3

### [ ] 5. Redaction and truncation at capture
**What:** Apply `capture.redact` to both the tree and the event payload before anything is written, never store `Read` output, and cut any payload over 16 KB while keeping the original byte length. Mind the shapes in `docs/hooks.md`: `Read` content is at `tool_response.file.content`, `Write` content appears twice, and `Edit`'s `originalFile` is the whole pre-edit file.
**Cut point:** Capture
**Done when:** test 5 passes (`git log -p` and `git cat-file` grep clean for the `.env` contents). Unit tests for the redact globs and for truncation at a UTF-8 boundary.
**Depends on:** 3

### [ ] 7. `lane push`, `lane fetch`, `lane gc`
**What:** Three thin wrappers over refspecs.
**Cut point:** none — thin CLI over git
**Done when:** a test with a bare repo as the remote pushes one thread, fetches it into a second clone under `refs/lane/remote/origin/threads/*`, and `lane gc` removes the local ref and its index file. The spec lists no test for this; add this one.
**Depends on:** 5 (nothing gets pushed before redaction works)

### [ ] 9. Seams
**What:** Mark resume, subagent spawn/return and compaction in the timeline output, drawing only what the events say. **The open question lives here:** a subagent is either its own lane or a span inside its parent's. Settle it against the recorded fixtures and emit the answer as fields on the rows, so the UI stays dumb. Resume (`--resume`, `--continue`) is a `session.resume` row inside one thread. `/clear` and a fork are a new thread with `source: clear` or `fork` and no link to the old one.
**Cut point:** Read model
**Done when:** test 3 passes (a resumed session is one thread with a seam row); a `clear` or `fork` thread comes out unattached, labelled by its `source`, with a gap and not a guessed join, even though the same `cwd` and a short gap make a guess easy; a subagent's spawn, its tool calls and its return can be traced from the output by `agent.id`; and the parent's `Stop` landing before its subagents finish is shown as it happened, not tidied.
**Depends on:** 8

### [ ] 10. Collisions
**What:** Two threads touching one path inside the window (default 120s, set in config) get linked markers on both.
**Cut point:** Read model
**Done when:** test 4 passes, and the same two edits 121s apart produce no marker.
**Depends on:** 8

### [ ] 12. `lane export`
**What:** `exportEvents({ thread, since, after })` and `lane export --thread --since` emit one `lane.v1` event per line with the full envelope and per-file `changes` diffs.
**Cut point:** Read model
**Done when:** exporting the fixture repo gives ndjson where every line parses, `parent` chains are intact, and an edit carries a unified diff with 3 lines of context. Unit test for the diff parser (added, modified, deleted, renamed).
**Depends on:** 8

### [ ] 13. Export limits and withheld content
**What:** The `withheld` records (`redacted`, `read-output`, `truncated`, `binary`, `budget`), the size limits, `changes_omitted`, and withholding diffs for paths that match the current redact globs.
**Cut point:** Read model
**Done when:** the second half of test 8 passes (a file recorded, then added to `capture.redact`, then deleted, exports with its deletion diff withheld); a binary file, a 20 KB diff and a 1,001-file change each export with the right marker.
**Depends on:** 5, 12

### [ ] 14. Freeze `lane.v1`
**What:** Record real sessions for every fixture scenario, commit the export output to `packages/schema/fixtures/`, finish the JSON Schema, generate the TS types, mark `schema-lane-v1.md` Frozen.
**Cut point:** none — the contract (spec step 4)
**Done when:** test 8 passes in full; every fixture line validates; every `type` and every `reason` appears in at least one fixture; regenerating the types changes nothing. The fixtures include a session with parallel subagents, so `agent` and the `<agent-message from=` prompt are in the frozen contract with a real example.
**Depends on:** 4, 9, 10, 13
**Needs a human:** real recorded sessions again, and a last look at the size limits before they become permanent.

### [ ] 16. Timeline UI: seams, collisions, path filter
**What:** Draw the four seam types, the collision markers labelled "likely merge conflict", and a path filter that narrows without changing the layout. Subagents are drawn however slice 9 decided; the client reads the field and does not work it out.
**Cut point:** Web app
**Done when:** against the `resume`, `subagent`, `compact` and `collision` sessions each seam is visible and correct by eye, and the client code has no seam or collision logic of its own (it renders fields the read model already worked out).
**Depends on:** 9, 10, 15

### [ ] 17. Review store: reviews, notes, anchors
**What:** `create`, `addNote`, `get`, `list` writing `.lane/reviews/<id>/` with one file per note, `line` and `event` anchors with quoted context, severity, and the content-hash stale flag. CLI: `lane review new` and `lane review show [--json]`.
**Cut point:** Review store
**Done when:** a test creates a review with a line note and an event note and `get()` returns both with severity, state `open` and stale `false`; changing the anchored lines flips stale to `true`. Unit test for the hash check.
**Depends on:** 8 (anchors point at lane commits and events)

### [ ] 18. Review send and reply
**What:** `send` writes `prompt.md` and flips the review to `sent` (warning if an anchored thread is unpushed), `reply` writes `<note-id>.reply.md`, review state follows from note states. CLI: `lane review send` and `lane review reply`. `lane init` now also writes `.claude/commands/review-inbox.md`.
**Cut point:** Review store
**Done when:** test 7 up to the replies passes; `wontfix` without text is refused; a reply never changes the note file; snapshot test for `prompt.md`.
**Depends on:** 17, 7 (for the unpushed check)

### [ ] 19. Review rounds
**What:** `lane review new --after <id>` stores `previous`, and `get()` returns the previous round's notes with their states and replies.
**Cut point:** Review store
**Done when:** test 7 passes in full.
**Depends on:** 18

### [ ] 20. Review screen
**What:** The review API endpoints and a second screen: notes inline under their lines with severity and state badges, the event-note strip, header counts, side panel with "n/m resolved", the overall note box, and the previous round beside the current one.
**Cut point:** Web app
**Done when:** an API test creates a review, posts a note and sends it over HTTP, and the files on disk match what the store would have written; by eye, a two-round review reads correctly.
**Depends on:** 15, 19

### [ ] 21. Timeline-to-review links and `/review-inbox` end to end
**What:** Select rows in the timeline and "review these", note badges on timeline rows, then run `/review-inbox` against a real agent and watch it reply to every open note.
**Cut point:** Web app, plus the full loop
**Done when:** a note written in the browser is answered by a real agent through `lane review reply` and shows as addressed on the timeline row.
**Depends on:** 20
**Needs a human:** yes.

### [ ] 22. `lane sync` once
**What:** `syncOnce`: read `sync.url` and `LANE_SYNC_TOKEN`, post the export stream in batches of 500 events or 5 MB, keep the per-thread cursor, stop a thread at a rejected event, local threads only.
**Cut point:** Sync
**Done when:** test 9 passes against a stub server, and a test fails if anything under `src/hook/` imports from `src/sync/` or reads `sync.url`.
**Depends on:** 13 (14 preferred, so it ships the frozen shape)

### [ ] 23. `lane sync --watch`
**What:** Poll `git for-each-ref refs/lane/threads/` every 5 seconds, sync threads whose tip moved, back off and retry when the collector is down.
**Cut point:** Sync
**Done when:** with the stub server down, then up, a thread recorded in between arrives exactly once, and capture kept working the whole time.
**Depends on:** 22

## Skipped
- **`--format ndjson` flag on `lane export`.** There is one format. A flag with one legal value is a promise about a second format nobody has asked for. Add it when the second format exists.
- **"Point it at a real collector" (end of spec step 8).** The collector is a different spec and isn't built. The stub server proves sync; the real one gets tested when it exists.

## Later (from spec)
- Blocking reviews via Pinrail. Parked. See `note-pinrail.md`.
- Whether to keep `lane push` once a collector is in real use.
- Metadata-only sync (`lane sync --metadata-only`).
- Reasoning capture from `transcript_path`, behind its own redaction review.
- `SessionStart` hook that injects pending reviews automatically.
- Structural re-anchoring for stale notes.
- Emitting `agent-trace` records for line-level provenance interop.
- A `git range-diff` view showing where an agent revised its own earlier attempt.
- The collector itself (`je-spec-collector.md`). It can start any time after slice 14.

## Grug's Slicing Notes
- **Slices 8, 11 and 15 were pulled forward (2026-10-11) so lane can be used on this repo.** Capture works after slice 4, so the shortest path to a timeline you can open is read model (8), `lane serve` API (11), UI (15). Everything between them and the spec's order is deferred, with these costs:
  - **Concurrent hooks (6) come straight after the UI, before redaction (5).** Until 6 lands, a parent and its subagents racing on one thread can lose events (compare-and-swap with no retry); `lane.log` shows each loss. The timeline will look short on parallel turns. Do not read gaps as agent behaviour until 6 is in.
  - **Redaction (5) stays before push (7).** Nothing leaves the machine until then, and `.gitignore` already covers `.env*` here, so running unredacted locally in the meantime is acceptable. Don't `lane push` before 5.
  - **The UI is built before the contract freezes (14) and before seams (9) and collisions (10).** It renders what the read model emits, so new row fields land in 16 as additions. A subagent's rows sit in the parent's lane tagged with `agent` until 9 decides lane or span.
  - **Start capturing now, before the read model exists.** Build the bundle, put `lane` on the PATH (`npm link` in `packages/lane`), run `lane init` in this repo. Real threads accumulate in `refs/lane/threads/*` and slice 8 has something to read. Hooks run the built bundle, so a broken rebuild breaks capture for the session that is editing lane; `lane.log` is where you'll see it.
- **Slice 1 reshaped slices 3, 4, 5, 6, 8, 9 and 14 (done, 2026-10-11).** Subagent calls carry the parent's session id plus `agent_id`, so they can be told apart; resume has no link and keeps the session id. Decided: one thread per `session_id`, events tagged with `agent`, and the read model (slice 9) chooses lane or span. Test 3 holds trivially for resume. `/clear` and fork were checked afterwards: both start a new thread with no link, so the spec's "unattached lane with a gap" case is real and stays in slice 9.
- **The 50ms budget held on a 7k-file repo (measured in slice 3), with no headroom for writing tools.** Read-only tools are about 29 ms, writing tools about 50 ms. A repo several times larger will go over on writes, because `git add -A` stats every tracked file; `lane.log` will show it. The levers that did not pay are listed in slice 3's result. What is left is a bigger design change (snapshot only the paths a tool names, which loses Bash attribution), and it should wait for a real repo that actually goes over. Original note follows.
  **The 50ms budget is the biggest risk to the design, and slice 3 is where you find out.** Node's own start-up plus four or five `git` subprocesses per call is a lot to fit in 50ms. Log the duration from the first commit, measure it on a real-sized repo in slice 3, and decide then whether the budget, the bundle or the number of git calls has to give. Don't wait for slice 6.
- **Two things moved out of spec step 1.** `review-inbox.md` now lands with the review CLI (slice 18) and the `.vscode/tasks.json` entry with `lane serve` (slice 11), so `lane init` never writes a pointer to a command that doesn't exist yet. Say so if you'd rather keep init whole.
- **Slice 14 picks two dependencies the spec half-names:** `json-schema-to-typescript` (named in the schema doc) and a JSON Schema validator for the tests (not named). Choose the validator deliberately in that slice.
- **The review store has no CLI for adding a note.** The spec's CLI is `new|send|reply|show`; notes are written from the browser. Slices 17 to 19 test through the store functions, which is fine, but it means the review loop can't be tried by hand until slice 20.
- **`note-pinrail.md` is referenced by the spec but isn't in the repo.**
