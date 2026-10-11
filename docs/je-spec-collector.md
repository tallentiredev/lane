# JE Spec: lane collector

> Generated 2026-10-10. Hand this to Claude Code together with `schema-lane-v1.md`. It doesn't need the lane spec.
>
> Don't start building until `schema-lane-v1.md` is marked Frozen and `packages/schema/fixtures/` exists. Build against those fixtures, not guessed events.

## What It Does

The collector receives `lane.v1` events from engineers' machines, stores them, and shows a team the agent threads they're allowed to see, across repos and machines, without anyone fetching git refs.

## Who Uses It

A small team: three to ten engineers running agents, plus a lead or reviewer who wasn't at the keyboard. One instance per team.

It exists for three things lane on its own can't do: a live view of agents on machines you're not sitting at, one view across repos, and an audience that isn't the person who ran the agent. It also does two things git can't: delete a recording, and limit who sees it.

Rough sizing: 10 engineers with 4 agents each, about 4 events a minute for 4 active hours a day, is around 40,000 events a day. At an average of 5 KB with diffs that's about 200 MB a day, or about 6 GB at 30-day retention. One SQLite file handles that comfortably.

## Three Words Applied

### No

- **No capture logic.** It never talks to Claude Code and never reads a repo. If it needs something the events don't carry, change the schema, not the collector.
- **No git.** No trees, no clones, no fetching refs. It stores events and diffs only. That smaller exposure is part of the reason it exists.
- **No reviews.** Reviews live in git next to the pull requests they're about. The collector doesn't show, create or answer them.
- **No talking back.** Data flows one way, in. No commands to agents, no config pushed to `lane`.
- **No accounts of its own.** People log in through an existing OIDC proxy. The collector only stores ingest tokens and who owns them.
- **No groups, roles or permission editor.** A thread is `team` or `private`, and there's a list of admins in an env var. Anything finer is "Later".
- **No search over content in v1.** Filter by repo, owner, branch and date. Full-text search over prompts and Bash output is also the quickest way to find the secrets redaction missed, for everyone on the team.
- **No analytics, scoring or AI summaries.** Same reason as lane: make the stream legible, don't grade it.
- **No message queue, second database or extra services.** One process, one SQLite file.
- **No re-shaping of events.** The line lane sent is the line stored. A few columns are copied out for indexing; nothing else is transformed.

### Ok (The 80/20)

**Ingest**

- `POST /api/ingest`, body `application/x-ndjson`, header `Authorization: Bearer <token>`.
- Each line is validated against the JSON Schema for the version it declares. Only `lane.v1` for now.
- Lines over 1 MiB and bodies over 10 MB are rejected.
- Idempotent. An event `id` that's already stored counts as `duplicate`, not an error.
- The first person to send a thread owns it. Ownership is by email, so the same person syncing from two machines is fine. Events for that thread from anyone else are rejected.
- Response: `{ "accepted": 412, "duplicate": 88, "rejected": [{ "line": 3, "id": "…", "error": "…" }] }`. Status 200 whenever the request itself was valid, even if some lines were rejected. 401 for a bad token, 413 for a body that's too large.

**Storage**

- One SQLite file. Tables:
  - `events` — `id`, `repo_id`, `thread`, `ts`, `type`, `line` (the JSON text exactly as received).
  - `threads` — `repo_id`, `thread`, `owner`, `visibility`, `first_ts`, `last_ts`, `last_type`, `branch`, `event_count`, `files_changed`.
  - `repos` — `id`, latest `name` seen.
  - `tokens` — `id`, `owner`, `hash`, `created`, `last_used`, `revoked`.
  - `audit` — `ts`, `actor`, `action`, `target`, `detail`.
- `PRAGMA secure_delete = ON`, so deleted rows are overwritten, not just unlinked.

**Access**

- Two ways in. People in a browser arrive through the proxy with their email in a header. `lane sync` arrives with a bearer token.
- A thread is either `team` (anyone who can log in) or `private` (its owner and admins). New threads take `DEFAULT_VISIBILITY`, which defaults to `team`.
- The owner can change a thread's visibility or delete it. Admins (`ADMINS`, a comma-separated list of emails) can see and delete any thread. "Private" means private from the team, not from admins, and the UI says so.
- Tokens are created and revoked by a logged-in person on a tokens page, and shown once. They're 32 random bytes, stored as a SHA-256 hash. A slow password hash buys nothing for a random token.

**Retention and deletion**

- `RETENTION_DAYS`, default 30. A job every hour deletes whole threads whose last event is older than that. Never half a thread.
- Delete is a hard delete of the thread's events and its row. The audit table records who, when, which thread and how many events, never the content.
- Nightly backup with SQLite's online backup, keeping the last 7. A deleted thread is gone from backups within a week. Write that number down wherever the deployment gets approved.

**Audit**

- A row for each ingest (owner, thread, counts), thread view, visibility change, delete, expiry, and token create or revoke.
- Admins see it at `/audit`. Kept for `AUDIT_RETENTION_DAYS`, default 365.

**Team view**

- Threads page: one row per thread with repo, branch, owner, started, last event, event count, files changed and a state:
  - `working` — an event in the last 2 minutes, and the last one isn't `stop`.
  - `waiting` — the last event is `stop`. The agent finished its turn and is waiting on a person.
  - `idle` — anything else.
- Filter by repo, owner, branch and date. No repo filter is the cross-repo view.
- The threads page polls every 10 seconds. No websockets.
- Thread page: one lane, events in `parent` order, rows collapsed. Expand for the prompt, tool payload or diff. Withheld fields show their reason. A `parent` the collector has never seen shows as a gap.
- Events with an unknown `type` show as a generic row with their summary, not an error.

**Config**

All env vars: `PORT` (default 7788), `DB_PATH`, `BASE_PATH` (e.g. `/lane`), `AUTH_EMAIL_HEADER` (default `X-Auth-Request-Email`), `ADMINS`, `DEFAULT_VISIBILITY`, `RETENTION_DAYS`, `AUDIT_RETENTION_DAYS`, `BACKUP_DIR`. Plus `GET /healthz`.

### Later

Noted so they're not forgotten, not built now.

- **Cross-machine collision markers.** Two threads in one repo changing the same path within 120 seconds on different machines. Lane can't see this; the collector can, with one query over the changed paths. Build it when the team first asks why a merge went badly.
- **A shared time axis across machines.** Lane's multi-lane layout, built from events instead of refs. See the warning before starting it.
- **Metadata-only ingest.** Events arriving with prompts, payloads and diffs withheld, if the data classification answer is "no content off the machine". The schema already allows it as a new withheld `reason`.
- **Org scale.** Visibility scoped to groups, admins from SSO group claims, audit shipped to a central log, Postgres instead of SQLite. When more than one team shares an instance, not before.
- **Content search**, after its own conversation about secrets.
- **Accepting `lane.v2`** alongside v1, when it exists.
- **Links to pull requests.** A thread page linking to the PR built from its branch. Reviews still stay in git.

## Data Classification

This is the hardest constraint, and it isn't technical. Answer the questions below in writing before syncing from a client repo, or from anything inside a regulated organisation. Until then, dogfood on your own repos only.

**What the collector holds**

- Prompts, as engineers typed them.
- Tool inputs and outputs: Bash commands and their output, the old and new text of every Edit (source code), search results, fetched web pages.
- Unified diffs of source files.
- File paths, branch names, repo names, timestamps, and the absolute paths inside tool payloads, which include usernames.
- Who sent each thread, and an audit trail of who viewed it.

**What it never holds**

- Full trees or whole files, `Read` output, contents of redacted paths, model reasoning, reviews.

**Questions to answer**

1. What classification do this repo's source code and the engineers' prompts carry?
2. Where may that data be hosted: which provider, which region, or on-premises only?
3. Is "everyone on the team" an acceptable default audience, or should `DEFAULT_VISIBILITY` be `private`?
4. What retention period, and how quickly must a deletion take effect, backups included?
5. Is Bash output acceptable off the machine, given that redaction can't catch secrets printed to it? If not, the answer is metadata-only (see "Later"), and this deployment waits for it.
6. Does view and delete auditing need to go to a central log, not just the `/audit` page?

Keep the answers in the deployment repo next to the env vars that enforce them.

## Cut Points

Four. Complexity lives in the store and nowhere else.

### Ingest

- **What it does:** turns an ndjson body into stored events or line-level rejections.
- **Interface:** `ingest(body, sender): IngestResult`.
- **Hides:** line splitting, size limits, schema validation per version, dedupe, thread ownership, repo name updates, the ingest audit row.

### Store

- **What it does:** holds events, threads, tokens and audit, and decides who may see what.
- **Interface:** `listThreads(filter, viewer)`, `getThread(key, viewer)`, `getEvents(key, viewer)`, `setVisibility(key, visibility, viewer)`, `deleteThread(key, viewer)`, `expire(now)`, `createToken(owner)`, `revokeToken(id, viewer)`, `findTokenOwner(token)`, `listAudit(filter, viewer)`, `backup(dir)`.
- **Hides:** SQLite, access checks, secure delete, retention, backups, audit writes.
- Every read takes a viewer. There's no way to read events without one, so the web app can't forget an access check.

### Auth edge

- **What it does:** tells the collector who's asking.
- **Interface:** `viewerFrom(request): Email | null` reads `AUTH_EMAIL_HEADER`. `senderFrom(request): Email | null` reads the bearer token and calls `findTokenOwner`.
- **Hides:** header names and token parsing.
- The login itself is the proxy's job. The collector never sees a password or an OIDC token.

### Web app

- **What it does:** renders the threads page, a thread, tokens and the audit log.
- **Interface:** `POST /api/ingest`, `GET /api/threads`, `GET /api/threads/:repo/:thread`, `GET /api/threads/:repo/:thread/events`, `PATCH /api/threads/:repo/:thread`, `DELETE /api/threads/:repo/:thread`, `GET /api/tokens`, `POST /api/tokens`, `DELETE /api/tokens/:id`, `GET /api/audit`, `GET /healthz`.
- **Hides:** nothing. A dumb renderer. If it needs to know about visibility rules, the store isn't finishing its job.

## Technology Choices

| Component | Choice | Why (boring reason) |
|---|---|---|
| Language | TypeScript on Node 22 LTS | Same toolchain as lane. One workspace, one test runner. |
| Framework | None, `node:http` | A dozen routes. |
| Database | SQLite via `better-sqlite3` | One file, synchronous API, stable for years. 6 GB is well within what SQLite handles. Swap to `node:sqlite` once it's marked stable. |
| Validation | `ajv` against `packages/schema` | The most used JSON Schema validator. The schema package is the only shared code. |
| UI | One HTML page, esbuild bundle, no framework | Same as lane. |
| Login | The existing OIDC proxy: oauth2-proxy behind Traefik on the VPS, the organisation's own proxy elsewhere | Login is solved. Don't build it. |
| Deploy | One container, one volume for the database and backups, one docker-compose file in the infra repo | Matches how the other apps on the VPS are deployed. |
| Where it runs | Dogfooding: `apps.tallentire.dev/lane`. Anything else: wherever the data classification answers allow. | Don't pick a host before those questions are answered. |
| Backups | SQLite online backup, nightly, last 7 kept | Built into `better-sqlite3`. No Litestream until there's a reason. |
| Tests | `node:test` | Same as lane. |

On Traefik, `/lane/api/ingest` and `/lane/healthz` get their own router without the oauth2-proxy middleware. The collector checks the bearer token itself. Everything else goes through the login.

## How to Debug This System

- **Logging:** one JSON line per request to stdout: timestamp, method, path, viewer or sender, status, duration, and for ingest the accepted, duplicate and rejected counts plus the first and last event id. Never log request or response bodies; they're the confidential part.
- **Request tracing:** not needed — single process. The first and last event id of each batch appear in both the `lane sync` log and the collector log, which is enough to line them up.
- **Test strategy:** integration tests through the HTTP API, against a real SQLite file in `tmp`, fed from `packages/schema/fixtures/`:
  1. Ingest every fixture. Thread rows and counts match. Ingesting the same files again gives all `duplicate`.
  2. A line that fails validation is rejected by line number, and the rest of the batch lands.
  3. A second person's events for an existing thread are rejected.
  4. A `private` thread doesn't appear in another person's thread list, and its events return 404 for them.
  5. Delete a thread, then search the raw bytes of the SQLite file for a distinctive string from that fixture's prompt. It's gone.
  6. Expiry deletes a thread whose last event is past retention and leaves a newer thread alone.
  7. A line with an unknown `type` and an unknown withheld `reason` is stored and renders as a generic row. This line is written in the test, not added to the fixtures.

  Unit tests only for line splitting and the thread state rules.

## What Claude Code Should Build First

0. **Check the precondition.** `schema-lane-v1.md` is marked Frozen and `packages/schema/fixtures/` exists. If not, stop and say so.
1. **Scaffold.** `packages/collector` in the existing workspace, depending on `@tallentiredev/lane-schema` only. `node:http` server with `/healthz`, env config, JSON request log, `BASE_PATH` support. Commit.
2. **Ingest and store.** SQLite tables, `ingest()`, dedupe, ownership, size limits, `POST /api/ingest` with bearer tokens. Seed a token with `collector token create <email>` for now. Tests 1 to 3. Try it by hand with `lane export | curl -H "Authorization: Bearer $TOKEN" --data-binary @- http://localhost:7788/api/ingest`. Commit.
3. **Access and read API.** Viewer from the header, visibility, admins, the thread and event endpoints. Tests 4 and 7. Commit.
4. **UI.** Threads page with filters and states, thread page with expandable events, withheld reasons and gaps, tokens page. Commit.
5. **Deletion, retention, audit and backups.** Tests 5 and 6. Audit page for admins. Commit.
6. **Dogfood.** Deploy at `apps.tallentire.dev/lane` behind the existing proxy, with the separate ingest route. Commit the compose file to the infra repo. Point `sync.url` at it from your own repos once `lane sync` exists. Until then, `lane export | curl` is enough.

## Diagram (ASCII)

```
  engineers' machines                     collector (one container)
  -------------------                     -------------------------
                                          +--------+     +----------------+
  lane sync -- POST /api/ingest --------> | ingest | --> | store          |
               bearer token               +--------+     | SQLite file    |
                                                         | access checks  |
                                          +---------+    | retention      |
  browser --> OIDC proxy -- email ------> | web app | <-> | audit, backups |
              (login)       header        +---------+    +----------------+
```

## Warnings

- **Only the proxy may reach the collector.** It trusts the email header. If anything can reach it without going through the proxy, anyone can claim to be anyone. Bind it to the proxy's network, never a public port.
- **Never log bodies.** Not on errors, not at debug level. The bodies are prompts and code.
- **Deletion only covers the collector.** Anyone who viewed a thread may have copied it, and backups hold it for up to a week. Say both on the delete confirmation.
- **Don't add search without thinking about secrets.** Search over Bash output is the quickest way to find the secrets redaction missed.
- **Don't import from lane.** If you need something lane knows, it belongs in the schema.
- **Don't rebuild lane's timeline here.** It's the first thing anyone will ask for. It needs seam and lane logic that lives in lane's read model, and a second copy is how two read models start to drift. If it's ever built, decide first whether the schema should carry what's needed.
- **First sender owns the thread, and that's deliberately simple.** If a thread is ever rejected because someone else owns it, find out why before adding shared ownership. Lane only syncs local threads, so it shouldn't happen.
