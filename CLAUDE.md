# lane

Lane records every change a Claude Code agent makes in this repo as a commit on a side git ref, and renders all agent threads as vertical lanes on one shared time axis so a human can review the process rather than only the final diff.

## Stack

| Part | Choice |
|---|---|
| Language | TypeScript on Node 22 LTS |
| Framework | None (one HTML file and an esbuild bundle) |
| Storage | Git refs (`refs/lane/threads/<tid>`). No database. |
| Repo layout | npm workspaces: `packages/schema`, `packages/lane` (collector later) |
| Tests | `node:test` |
| Deploy | None. `lane serve` on localhost:7777 |

## Design principles

1. **The ref is the log.** One mechanism: one commit per hook invocation, event JSON in the message. No sidecar store, no index to go stale.
2. **The hook stays local and fast.** No network, under ~50ms, never touches the user's branch, index or working tree.
3. **Complexity lives in the read model only.** Everything else is thin. The web app is a dumb renderer.

## Key files

- `docs/je-spec-lane.md`: the spec for this project. Read it before building anything.
- `docs/schema-lane-v1.md`: the `lane.v1` event contract. Read before touching event shapes.
- `docs/je-spec-collector.md`: team server spec. Not built yet; do not start it.
- `docs/hooks.md`: what Claude Code's hook payloads actually carry. Read before touching capture.

Build order is "What Claude Code Should Build First" in `docs/je-spec-lane.md`, steps 0 to 8, one commit each.

Rules auto-load from `.claude/rules/`.
