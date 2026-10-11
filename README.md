# lane

Lane records every change a Claude Code agent makes in this repo as a commit on a side git ref, and renders all agent threads as vertical lanes on one shared time axis so a human can review the process rather than only the final diff.

Early build. The spec is `docs/je-spec-lane.md`. Only `lane init` exists so far.

## Run

```
npm install
npm run build
(cd packages/lane && npm link)   # puts `lane` on your PATH
lane init                        # in a git repo
```

`lane init` writes `.lane/config.json` and adds a `lane hook` entry for each hook event to `.claude/settings.json`. It is safe to run twice.

`lane hook` records every hook event (tool calls, prompts, session start, resume and compaction, subagent start and return, stop) as one commit on `refs/lane/threads/<session id>`, and logs every call to `<git-common-dir>/lane/lane.log`. It has no redaction yet, so keep it off repos with secrets that are not gitignored. Read a thread back with `git log refs/lane/threads/<session id>`.

## Test

```
npm test            # builds, then node --test
npm run typecheck
npm run lint        # lint and format check, writes nothing
npm run format      # rewrites files: formatting plus safe lint fixes
```
