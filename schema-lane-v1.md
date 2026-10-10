# Schema: lane.v1

> Status: **Draft.** It freezes at lane build step 4, once `lane export` has run against real recorded sessions and the output is committed to `packages/schema/fixtures/`. Until then anything here can change and nothing outside the lane repo may depend on it. Once frozen, the versioning rules below apply.

## What It Is

The shape of the events `lane export` emits, one JSON object per line (ndjson). It's the only thing `lane` and the collector share. Anything that reads lane's output reads this.

Short on purpose. It should change rarely, and a change here is a change for every consumer.

## Source of Truth

| File | Role |
|---|---|
| `packages/schema/lane.v1.schema.json` | JSON Schema (draft 2020-12). **The source of truth.** |
| `packages/schema/src/types.ts` | Generated from the JSON Schema with `json-schema-to-typescript`. Committed. A test fails if regenerating it changes anything. |
| `packages/schema/fixtures/*.ndjson` | Real `lane export` output. Never hand-edited. |
| This document | Explains the schema. If it disagrees with the JSON Schema, the JSON Schema wins and this document gets fixed. |

## Envelope

Every event has these fields.

| Field | Type | Meaning |
|---|---|---|
| `schema` | `"lane.v1"` | Always present. |
| `id` | string, 40 hex | The lane commit sha. Unique; consumers dedupe on it. |
| `parent` | string or `null` | The previous event's `id` on this thread. `null` for the first. |
| `thread` | string | Thread id. Opaque. Unique within a repo. |
| `repo` | `{ "id": string, "name": string }` | `id` is the UUID `lane init` writes to `.lane/config.json`. `name` defaults to the repo directory name. |
| `branch` | string or `null` | Branch checked out in the agent's worktree. `null` when detached. |
| `ts` | string | ISO 8601, UTC, milliseconds. Taken when the hook ran, not the commit date. |
| `type` | string | One of the types below. |
| `summary` | string | One line, at most 120 characters, e.g. `Edit src/deliver.ts`. |
| `producer` | string | `lane/<version>`. For debugging only. |
| `agent` | `{ "id": string, "type": string }` | Only present on events made by a subagent. Absent for the main agent. |
| `changes` | array | Files this event changed. Empty when nothing changed. |
| `changes_omitted` | integer | Only present when more than 1,000 files changed. The number left out of `changes`. |
| `withheld` | object | Only present when a content field on this event was withheld. Keyed by field name. See "Withheld content". |

## Event Types

| `type` | Extra fields | Comes from |
|---|---|---|
| `prompt` | `text` | `UserPromptSubmit` |
| `tool` | `tool`, `paths`, `input`, `response` | `PostToolUse` |
| `session.start` | `session`, `source` (`startup`, `clear` or `fork`) | `SessionStart`. `clear` and `fork` start a new thread; Claude Code reports no link to the old one, so they are unattached. |
| `session.resume` | `session` | `SessionStart` (`source: resume`). Same thread as the session it resumes, so there is no `resumed_from`. |
| `compact` | `session`, `trigger` (optional: `manual` or `auto`; only `PreCompact` has it) | `PreCompact` and `SessionStart` (`source: compact`). Both fire for one compaction. |
| `subagent.spawn` | `subagent` (`{ "id": string, "type": string }`) | `SubagentStart` |
| `subagent.return` | `subagent` (`{ "id": string, "type": string }`) | `SubagentStop` with a non-empty `agent_type` |
| `stop` | none | `Stop`. Fires when the agent finishes a turn, not when the session ends. Subagents can still be running. |

A `prompt` whose `text` starts `<agent-message from=` is a subagent handing back its report, not a human. It stays a `prompt` event.

Every event made by a subagent also carries `agent` in the envelope, so a reader can tell it from its parent's. Verified against Claude Code 2.1.296; see `docs/hooks.md`.

On `tool` events:

- `tool` is Claude Code's tool name: `Edit`, `Bash`, `Read` and so on.
- `paths` lists the repo-relative paths the tool input names, for filtering. It can be empty.
- `input` is `tool_input` and `response` is `tool_response`, as Claude Code produced them. Either can be `null`, with a matching entry in `withheld`.

## Changes

Each entry in `changes` is one file that differs between this event's tree and its parent event's tree.

| Field | Type | Meaning |
|---|---|---|
| `path` | string | Repo-relative, forward slashes. |
| `status` | `added`, `modified`, `deleted` or `renamed` | |
| `from` | string | Old path. Only on `renamed`. |
| `diff` | string or `null` | Unified diff against the parent tree, 3 lines of context. `null` when withheld. |
| `withheld` | object | Only present when `diff` is `null`. A single withheld record. |

## Withheld Content

A content field (`text`, `input`, `response` or a change's `diff`) is either its real value, or `null` with a withheld record saying why. Real values are never replaced by marker objects, so a tool response that happens to contain a `redacted` key can't be mistaken for one.

```json
{ "reason": "truncated", "bytes": 48213, "head": "first 16 KB of the original text" }
```

| `reason` | Means | Extra fields |
|---|---|---|
| `redacted` | The path matches `capture.redact`. | `path` |
| `read-output` | The response to a `Read`. Never stored. | none |
| `truncated` | The original was over the size limit. | `bytes` (original size), `head` (the start of the original) |
| `binary` | A diff of a binary file. | `bytes` |
| `budget` | The event's total diff budget was spent on earlier files. | `bytes` |

`head` holds the first 16 KB of the original as text, cut at a UTF-8 character boundary. For `input` and `response` that's the start of their JSON serialisation, so it won't parse as JSON.

Consumers must treat an unknown `reason` as withheld for a reason they don't know about, and carry on. That's how new reasons, such as a metadata-only mode, can arrive without a new version.

## Size Limits

Sizes are UTF-8 bytes. For `input` and `response`, it's the size of their JSON text.

| Thing | Limit |
|---|---|
| `text`, `input`, `response` | 16 KB each |
| One file's diff | 16 KB |
| All diffs in one event, including `head`s of truncated diffs | 256 KB |
| Entries in `changes` | 1,000 |
| One line | 1 MiB. Producers never exceed it. Consumers may reject longer lines. |

These numbers are proposals until the freeze. Check them against the recorded sessions in step 4.

## Examples

Shown pretty-printed. On the wire each event is one line.

A full `tool` event:

```json
{
  "schema": "lane.v1",
  "id": "d69ed3a247a72ee6db32416776510a46f63b8765",
  "parent": "77dbeb0fe3f153a9a23920925253a3de420e31f9",
  "thread": "a3f9",
  "repo": { "id": "30e1b708-5d39-48a5-9517-97461289ea43", "name": "billing" },
  "branch": "agent/retry-fix",
  "ts": "2026-10-10T10:14:03.412Z",
  "type": "tool",
  "summary": "Edit src/deliver.ts",
  "producer": "lane/0.1.0",
  "tool": "Edit",
  "paths": ["src/deliver.ts"],
  "input": {
    "file_path": "/work/billing/src/deliver.ts",
    "old_string": "await sleep(backoff);",
    "new_string": "return requeue(job, { runAt: Date.now() + backoff });"
  },
  "response": { "success": true },
  "changes": [
    {
      "path": "src/deliver.ts",
      "status": "modified",
      "diff": "--- a/src/deliver.ts\n+++ b/src/deliver.ts\n@@ -40,7 +40,7 @@\n   if (res.status >= 500) {\n     const backoff = delays[attempt];\n-    await sleep(backoff);\n+    return requeue(job, { runAt: Date.now() + backoff });\n   }\n"
    }
  ]
}
```

A `Read` (envelope fields left out):

```json
{
  "type": "tool",
  "summary": "Read src/queue.ts",
  "tool": "Read",
  "paths": ["src/queue.ts"],
  "input": { "file_path": "/work/billing/src/queue.ts" },
  "response": null,
  "withheld": { "response": { "reason": "read-output" } },
  "changes": []
}
```

An `Edit` of a redacted file. The file never enters the tree, so `changes` is empty:

```json
{
  "type": "tool",
  "summary": "Edit .env.local",
  "tool": "Edit",
  "paths": [".env.local"],
  "input": null,
  "response": null,
  "withheld": {
    "input": { "reason": "redacted", "path": ".env.local" },
    "response": { "reason": "redacted", "path": ".env.local" }
  },
  "changes": []
}
```

A `Bash` call with long output:

```json
{
  "type": "tool",
  "summary": "Bash npm test",
  "tool": "Bash",
  "paths": [],
  "input": { "command": "npm test" },
  "response": null,
  "withheld": {
    "response": { "reason": "truncated", "bytes": 48213, "head": "{\"stdout\":\"> billing@1.4.0 test\\n> node --test\\n..." }
  },
  "changes": []
}
```

## Ordering

- Within a thread, follow the `parent` links. Don't sort a thread by `ts` alone.
- Across threads, order by `ts`. Clocks on different machines drift, so don't read anything into sub-second ordering between machines.
- A `parent` the consumer has never seen means a gap. Show it. Don't guess what's missing.

## Never Exported

- Trees or whole files. Only diffs of the files an event changed.
- `Read` output.
- Contents of paths matching `capture.redact`.
- Model reasoning. Lane doesn't capture it in v1.
- Reviews. They live in git under `.lane/reviews/` and aren't part of this schema.
- Git identity. There's no author name or email on an event. A receiver decides who sent it from its own authentication.

## Redaction Guarantees

What a consumer can rely on:

1. No content from a path that matched the redact globs when it was captured.
2. No diff of a path that matches the redact globs when it's exported. Adding a glob later stops that file's contents leaking out through a deletion diff.
3. No `Read` output.
4. No field bigger than the size limits.

What is **not** guaranteed:

- Bash output, prompts and Edit inputs can contain secrets no glob will catch: `cat .env`, a pasted token, a printed connection string.
- `input` and `response` are as Claude Code produced them. They hold absolute paths, and with them usernames and directory layouts.
- Redaction is glob-based. A secret in a file the globs don't match is captured like any other content.

Treat every event as confidential.

## Versioning

- The version is the `schema` field. There's no minor version; additive changes don't need one.
- **Allowed within v1:** new optional fields, new `type` values, new withheld `reason` values.
- **Not allowed within v1:** removing or renaming a field, changing a field's type or meaning, making an optional field required, changing a size limit.
- **Consumers must:** ignore fields they don't know; store and show events with an unknown `type` generically rather than reject them; treat an unknown `reason` as withheld.
- **A breaking change means `lane.v2`:** a new schema file alongside this one, new fixtures, and the collector accepting both until a cut-off date written into its spec. Lane emits one version at a time.

## Fixtures

- One `.ndjson` file per scenario in `packages/schema/fixtures/`: `edit-basic`, `read-only`, `resume`, `compact`, `subagent`, `redacted`, `truncated`, `collision` (two threads), `limits` (budget and `changes_omitted`).
- Each comes from running `lane export` over a real recorded session. The limit cases come from a script that makes the large changes in a scratch repo with the real hook running. Still real lane output.
- Never hand-edit a fixture. If it's wrong, fix lane and regenerate.
- `fixtures/README.md` has one line per fixture saying what session produced it.
- Tests in `packages/schema` check that every fixture line validates, that the generated types are current, and that every `type` and every `reason` appears in at least one fixture.

## Change Log

| Date | Change |
|---|---|
| 2026-10-10 | Draft written. |
