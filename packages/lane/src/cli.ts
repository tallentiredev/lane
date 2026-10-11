#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { capture } from "./hook/capture.ts";
import { init } from "./init.ts";

const command = process.argv[2];

function fail(name: string, err: unknown): never {
  console.error(`lane ${name}: ${(err as Error).message}`);
  process.exit(1);
}

if (command === "init") {
  try {
    init(process.cwd());
  } catch (err) {
    fail("init", err);
  }
} else if (command === "hook") {
  // Hook output must stay empty: SessionStart stdout is injected into the agent's context.
  try {
    capture(readFileSync(0, "utf8"));
  } catch (err) {
    fail("hook", err);
  }
} else {
  console.error(`lane: unknown command ${JSON.stringify(command ?? "")}. Commands: init, hook`);
  process.exit(1);
}
