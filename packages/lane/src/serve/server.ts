import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import type { IncomingMessage, Server } from "node:http";
import { join } from "node:path";
import { BadInput, getDiff, getThreads, getTimeline } from "../read/model.ts";

export const DEFAULT_PORT = 7777;
// Loopback only: this API serves tool payloads, which can hold anything the agent read.
const HOST = "127.0.0.1";

// `body` is sent as JSON, unless `type` is set: then it is a string sent as is with that type.
type Reply = { status: number; body: unknown; type?: string };

// The page and its bundle are built next to the CLI bundle (`npm run build`). Read on every
// request, so a rebuild shows on reload without restarting the server.
const WEB_DIR = new URL("./web/", import.meta.url);

function ok(body: unknown): Reply {
  return { status: 200, body };
}

function fail(status: number, error: string): Reply {
  return { status, body: { error } };
}

function webFile(name: string, type: string): Reply {
  return { status: 200, body: readFileSync(new URL(name, WEB_DIR), "utf8"), type };
}

// The API is the read model's answer as JSON. The only other thing served is the page and its bundle.
function answer(url: URL, root: string): Reply {
  const params = url.searchParams;

  switch (url.pathname) {
    case "/":
      return webFile("index.html", "text/html; charset=utf-8");

    case "/app.js":
      return webFile("app.js", "text/javascript; charset=utf-8");

    case "/api/threads":
      return ok(getThreads(root));

    case "/api/timeline":
      return ok(
        getTimeline(
          {
            since: params.get("since") ?? undefined,
            until: params.get("until") ?? undefined,
            paths: params.getAll("path"),
          },
          root,
        ),
      );

    case "/api/diff": {
      const sha = params.get("sha");
      const path = params.get("path");
      if (!sha || !path) return fail(400, "sha and path are required");
      return ok(getDiff(sha, path, root));
    }

    default:
      return fail(404, `no such endpoint ${url.pathname}`);
  }
}

// A page on another origin can reach this server if its DNS name is pointed at 127.0.0.1, and then
// it can read everything. Browsers send the name they used as the Host header, so accept only ours.
function hostIsOurs(req: IncomingMessage): boolean {
  const port = req.socket.localPort;
  return req.headers.host === `localhost:${port}` || req.headers.host === `127.0.0.1:${port}`;
}

function respond(req: IncomingMessage, root: string): Reply & { detail?: string } {
  if (!hostIsOurs(req)) return fail(403, `host ${req.headers.host} is not this server`);
  if (req.method !== "GET") return fail(405, "GET only");

  try {
    return answer(new URL(req.url ?? "/", "http://localhost"), root);
  } catch (err) {
    const message = (err as Error).message;
    if (err instanceof BadInput) return fail(400, message);
    return { ...fail(500, message), detail: message.split("\n")[0] };
  }
}

// Resolves once listening, rejects if the port is taken. `port` 0 lets the OS pick.
export async function serve(cwd: string, port: number): Promise<Server> {
  // Not a top-level import: esbuild hoists those to the top of the bundle, and loading node:http
  // there costs every hook about 13ms of its 50.
  const { createServer } = await import("node:http");

  const [root, commonDir] = execFileSync(
    "git",
    ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  )
    .trim()
    .split("\n");
  const laneDir = join(commonDir, "lane");
  mkdirSync(laneDir, { recursive: true });
  const logPath = join(laneDir, "lane.log");

  const server = createServer((req, res) => {
    const started = performance.now();
    const { status, body, type, detail } = respond(req, root);

    res.writeHead(status, {
      "content-type": type ?? "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    res.end(type ? String(body) : JSON.stringify(body));

    const ms = Math.round(performance.now() - started);
    const error = detail ? ` error=${JSON.stringify(detail)}` : "";
    appendFileSync(
      logPath,
      `${new Date().toISOString()} serve method=${req.method} url=${req.url} status=${status} ms=${ms}${error}\n`,
    );
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, HOST, () => {
      server.off("error", reject);
      resolve(server);
    });
  });
}
