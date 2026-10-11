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

`lane init` writes `.lane/config.json` and adds a `lane hook` entry for each hook event to `.claude/settings.json`. It is safe to run twice. `lane hook` itself is not built yet, so don't run init in a repo you are using.

## Test

```
npm test            # builds, then node --test
npm run typecheck
npm run lint        # lint and format check, writes nothing
npm run format      # rewrites files: formatting plus safe lint fixes
```
