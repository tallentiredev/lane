#!/usr/bin/env node
// Throwaway for build step 0. Dumps each raw hook payload to a file and logs start/end times,
// so a real session can show what the payloads carry and whether PostToolUse hooks overlap.
// Delete when `lane hook` exists (slice 3).
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = process.env.LANE_DUMP_DIR ?? join(here, "../packages/lane/test/fixtures/hooks");
const scenario = process.env.LANE_SCENARIO ?? "unlabelled";
const startedMs = Date.now();

const raw = readFileSync(0, "utf8");
let payload = {};
try {
  payload = JSON.parse(raw);
} catch {
  // keep the raw text anyway; an unparseable payload is itself a finding
}

const event = payload.hook_event_name ?? "unparsed";
const tool = payload.tool_name;
const name = [scenario, startedMs, process.pid, event, tool].filter(Boolean).join("-");

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, `${name}.json`), raw);

// Hold PostToolUse open for 300ms. If parallel tool calls run their hooks concurrently,
// the [start, end] intervals in timing.log overlap. If they run one at a time, they don't.
if (event === "PostToolUse") await new Promise((resolve) => setTimeout(resolve, 300));

const line = {
  scenario,
  event,
  tool,
  pid: process.pid,
  start_ms: startedMs,
  end_ms: Date.now(),
  session_id: payload.session_id,
  tool_use_id: payload.tool_use_id,
};
appendFileSync(join(outDir, "timing.log"), JSON.stringify(line) + "\n");
