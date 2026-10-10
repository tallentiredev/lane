# Hook payloads, as observed

Recorded 2026-10-11 with Claude Code 2.1.296 in a scratch repo, using `scripts/dump-hook.mjs`. One real session (start, six prompts, Write, Edit, Bash, parallel Read, two parallel subagents, `/compact`), then `--resume`. A second pass covered `/clear`, `--continue` and `--continue --fork-session`. 63 payloads, all in `packages/lane/test/fixtures/hooks/`, labelled `basic`, `resume`, `clear`, `continue` and `fork` in the file name; `timing.log` there holds the start and end of each hook run.

This is what one version did in one session. Re-check when Claude Code is upgraded.

## The three questions

### 1. What does `SessionStart` report on resume? Is there a link to the previous session?

There is nothing to link. `claude --resume` keeps the **same `session_id`** and the same `transcript_path`. The resume payload is `source: "resume"` plus `seconds_since_last_response`, `context_tokens`, `prompt_cache_likely_expired` and `estimated_cache_write_usd`. There is no `resumed_from` and no previous id.

So a resumed session lands on the same thread with a `session.resume` event in the middle. The same is true of `/compact`: `SessionStart` with `source: compact` has the same `session_id`.

The other ways in were run afterwards (`clear-*`, `continue-*`, `fork-*` fixtures):

| Action | `session_id` | `source` | Link to the old session |
|---|---|---|---|
| `--resume` | same | `resume` | none |
| `--continue` | same | `resume` | none |
| `/clear` | **new** | `clear` | none |
| `--continue --fork-session` | **new** | `fork` | none |

`clear` and `fork` payloads have no `model` and no parent id. `fork` carries the same `seconds_since_last_response` and `context_tokens` fields as `resume`. So `/clear` and a fork each start a **new, unattached thread**. The only things tying a fork to its parent are the same `cwd` and a short gap, which is a guess, and lane does not guess.

The new transcripts do contain the old id: after `/clear`, 9 lines of the new `.jsonl` carry the old id in a stale `session_id` key next to the new `sessionId`. That looks like bookkeeping, not a contract. Lane does not read transcripts (see "Later" in the spec), so nothing here relies on it.

### 2. Do subagent tool calls fire `PostToolUse` with the parent's session id? Is there a field that distinguishes them?

Yes to both. A subagent's `PostToolUse` carries the **parent's `session_id`** (all 50 payloads have one id), and it adds two fields the parent's own calls do not have:

- `agent_id`: e.g. `ac365a63ba42ad78f`
- `agent_type`: e.g. `general-purpose`, `Explore`

So a subagent can be told apart from its parent, but it has no session of its own. `SubagentStart` and `SubagentStop` carry the same two fields.

### 3. Can parallel tool calls fire concurrent `PostToolUse` hooks?

Yes, sometimes. The dump script holds each `PostToolUse` open for 300ms, so overlapping `[start, end]` intervals show concurrency:

| Scenario | Starts (ms, relative) | Result |
|---|---|---|
| Two `Agent` calls in one turn | 0 and 16 | Overlap for 285ms. Concurrent. |
| Three parallel `Read`s | 0, 284, 510 | Overlap of 16ms and 75ms. Concurrent, staggered. |
| Three `Write`s in one turn | 0, 390, 782 | No overlap. |

`start_ms` is taken after Node boots, so real spawns were a little earlier than shown. Overlap proves concurrency; no overlap proves nothing. Test 6 stands, and a lock is needed.

## Common fields

| Field | On | Notes |
|---|---|---|
| `session_id` | every event | One per session. Thread id derives from this. |
| `transcript_path`, `cwd`, `scratchpad_dir` | every event | Absolute paths. `cwd` is the agent's worktree. |
| `hook_event_name` | every event | |
| `prompt_id` | everything except `SessionStart` startup and resume | Groups every event caused by one user prompt. Not in the spec. |
| `permission_mode`, `effort` | most events | Not on `SessionStart`, `PreCompact` or `SubagentStart`. |
| `agent_id`, `agent_type` | anything done by or about a subagent | Absent on the parent's own events. |
| `tool_use_id`, `duration_ms` | `PostToolUse` | |

## Per event

| Event | Fields beyond the common ones |
|---|---|
| `SessionStart` | `source` (`startup`, `resume`, `compact`, `clear`, `fork`), `model` (only on `startup` and `compact`) |
| `UserPromptSubmit` | `prompt` |
| `PostToolUse` | `tool_name`, `tool_input`, `tool_response` |
| `PreCompact` | `trigger` (`manual` seen), `custom_instructions` |
| `SubagentStart` | `agent_id`, `agent_type` only |
| `SubagentStop` | `agent_transcript_path`, `last_assistant_message`, `stop_hook_active`, `background_tasks`, `session_crons` |
| `Stop` | `last_assistant_message`, `stop_hook_active`, `background_tasks`, `session_crons` |

Tool payload shapes that matter for redaction and truncation:

- `Read`: contents are at `tool_response.file.content`.
- `Write`: contents appear twice, in `tool_input.content` and `tool_response.content`.
- `Edit`: `tool_response.originalFile` is the **whole file before the edit**, alongside `structuredPatch`. Largest payload risk for the 16 KB cut.
- `Bash`: `tool_response.stdout` and `stderr`.
- `Agent` (the spawn tool): `tool_response` is `status: "async_launched"` with `agentId`. It fires at launch, not on return.

## Things the spec did not expect

1. **`SubagentStop` fires after almost every `Stop`, for helpers that are not subagents.** Of 9 `SubagentStop` events in the main session, 7 had `agent_type: ""` and no matching `SubagentStart`. Their `last_assistant_message` was `commit these files`, `make it more formal`, `read c.txt to confirm the edit`, and (after `/compact`) the ~7 KB compaction summary. These look like prompt-suggestion and summariser agents. Mapping every `SubagentStop` to `subagent.return` would put roughly one false return on every turn. The two real ones had a non-empty `agent_type` and a matching `SubagentStart`.
2. **A subagent's report comes back as a `UserPromptSubmit`.** The parent receives `<agent-message from="<agent_id>">[Subagent hand-back] …` through the prompt hook, and the subagent calls a tool named `SubagentHandback` first. A `prompt` event is therefore not always a human.
3. **`Stop` is per turn, and it fired while subagents were still running.** `background_tasks` listed both as `running`. The subagents carried on, and their work arrived after the parent's `Stop`.
4. **`PreCompact` and `SessionStart` (`source: compact`) both fire for one compaction**, 17 seconds apart in this run.
5. **Subagents are asynchronous.** `PostToolUse` for `Agent` and `SubagentStart` fired in the same millisecond. Edits by the parent and by two subagents interleave in one working tree.
6. **No hook marks the end of a session.** `SessionEnd` exists in this version but is not in the spec's hook list, so a session that is closed looks the same as one that is idle.

## Mapping settled

| Hook | Lane event |
|---|---|
| `SessionStart` `startup`, `clear`, `fork` | `session.start`, with `source`. A new thread, unattached: Claude Code gives no link. |
| `SessionStart` `resume` | `session.resume`, same thread |
| `PreCompact`, `SessionStart` `compact` | `compact` (two events per compaction) |
| `SubagentStart` | `subagent.spawn` |
| `SubagentStop` with non-empty `agent_type` | `subagent.return` |
| `SubagentStop` with empty `agent_type` | no commit; logged to `lane.log` |
| `PostToolUse` | `tool`, with `agent_id`/`agent_type` when present |
| `UserPromptSubmit` | `prompt`; a text starting `<agent-message from=` is a hand-back |
| `Stop` | `stop` |

Decided: one thread per `session_id`, events carry `agent`, and the read model decides whether a subagent is drawn as its own lane or a span in its parent's (plan slice 9).
