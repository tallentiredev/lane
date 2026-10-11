#!/usr/bin/env node
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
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
} else if (command === "serve") {
  // Imported here, not at the top: the hook runs on every tool call and must not load the server.
  const { DEFAULT_PORT, serve } = await import("./serve/server.ts");
  try {
    const args = process.argv.slice(3);
    const port = args.length === 0 ? DEFAULT_PORT : Number(args[1]);
    const valid = args.length === 0 || (args.length === 2 && args[0] === "--port");
    if (!valid || !Number.isInteger(port) || port < 0 || port > 65535) {
      throw new Error("usage: lane serve [--port <0-65535>]");
    }
    const server = await serve(process.cwd(), port);
    const { port: bound } = server.address() as AddressInfo;
    console.log(`lane serve: http://127.0.0.1:${bound}`);
  } catch (err) {
    fail("serve", err);
  }
} else {
  console.error(
    `lane: unknown command ${JSON.stringify(command ?? "")}. Commands: init, hook, serve`,
  );
  process.exit(1);
}
