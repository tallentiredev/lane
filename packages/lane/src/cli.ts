#!/usr/bin/env node
import { init } from "./init.ts";

const command = process.argv[2];

if (command === "init") {
  try {
    init(process.cwd());
  } catch (err) {
    console.error(`lane init: ${(err as Error).message}`);
    process.exit(1);
  }
} else {
  console.error(`lane: unknown command ${JSON.stringify(command ?? "")}. Commands: init`);
  process.exit(1);
}
