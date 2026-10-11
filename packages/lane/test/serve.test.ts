import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { getDiff, getThreads, getTimeline } from "../src/read/model.ts";
import { cli, git, lane, makeRepo, recordTwoThreads } from "./helpers.ts";

// Runs the built `lane serve` in `dir` on a port the OS picks, and returns its address.
async function startServe(t: TestContext, dir: string): Promise<{ base: string; port: number }> {
  const child = spawn("node", [cli, "serve", "--port", "0"], { cwd: dir });
  t.after(() => child.kill());

  const line = await new Promise<string>((resolve, reject) => {
    let out = "";
    child.stdout.on("data", (chunk) => {
      out += chunk;
      if (out.includes("\n")) resolve(out);
    });
    child.once("exit", (code) => reject(new Error(`serve exited ${code} before listening`)));
  });
  const match = /http:\/\/127\.0\.0\.1:(\d+)/.exec(line);
  assert.ok(match, `no address in ${JSON.stringify(line)}`);
  return { base: match[0], port: Number(match[1]) };
}

async function get(url: string): Promise<{ status: number; body: unknown }> {
  const response = await fetch(url);
  return { status: response.status, body: await response.json() };
}

test("each endpoint returns exactly what the read model returns, and every request is logged", async (t) => {
  const dir = makeRepo(t);
  recordTwoThreads(dir);
  const { base } = await startServe(t, dir);
  const rows = getTimeline({}, dir);

  assert.deepEqual((await get(`${base}/api/threads`)).body, getThreads(dir));
  assert.deepEqual((await get(`${base}/api/timeline`)).body, rows);

  const narrowed = await get(
    `${base}/api/timeline?since=${encodeURIComponent(rows[2].ts)}&until=${encodeURIComponent(rows[3].ts)}`,
  );
  assert.deepEqual(narrowed.body, getTimeline({ since: rows[2].ts, until: rows[3].ts }, dir));
  assert.equal((narrowed.body as unknown[]).length, 2);

  const byPath = await get(`${base}/api/timeline?path=a.txt&path=docs`);
  assert.deepEqual(byPath.body, getTimeline({ paths: ["a.txt", "docs"] }, dir));
  assert.equal((byPath.body as unknown[]).length, 2);

  const edit = rows[1];
  const diff = await get(`${base}/api/diff?sha=${edit.id}&path=a.txt`);
  assert.equal(diff.status, 200);
  assert.equal(diff.body, getDiff(edit.id, "a.txt", dir));
  assert.match(String(diff.body), /^diff --git a\/a\.txt b\/a\.txt\n/);
  assert.match(String(diff.body), /^-one$/m);

  const logPath = join(git(dir, "rev-parse", "--absolute-git-dir"), "lane", "lane.log");
  const served = readFileSync(logPath, "utf8")
    .split("\n")
    .filter((l) => l.includes(" serve "));
  assert.equal(served.length, 5);
  assert.match(served[0], / serve method=GET url=\/api\/threads status=200 ms=\d+$/);
});

test("the page and its bundle are served, and the bundle is the client for these endpoints", async (t) => {
  const dir = makeRepo(t);
  const { base } = await startServe(t, dir);

  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type") ?? "", /^text\/html/);
  assert.match(await page.text(), /<script src="\/app\.js"><\/script>/);

  const bundle = await fetch(`${base}/app.js`);
  assert.equal(bundle.status, 200);
  assert.match(bundle.headers.get("content-type") ?? "", /^text\/javascript/);
  const source = await bundle.text();
  assert.match(source, /\/api\/timeline/);
  assert.match(source, /\/api\/threads/);
  assert.match(source, /\/api\/diff/);
});

test("a request that cannot be answered says why, and does not take the server down", async (t) => {
  const dir = makeRepo(t);
  recordTwoThreads(dir);
  const { base } = await startServe(t, dir);
  const sha = getTimeline({}, dir)[1].id;

  const cases: [string, number, RegExp][] = [
    ["/api/nothing", 404, /no such endpoint/],
    ["/api/timeline?since=tuesday-ish", 400, /bad since/],
    ["/api/diff?sha=main&path=a.txt", 400, /bad sha/],
    [`/api/diff?sha=${"0".repeat(40)}&path=a.txt`, 400, /unknown commit/],
    [`/api/diff?sha=${sha}`, 400, /sha and path are required/],
  ];
  for (const [path, status, message] of cases) {
    const result = await get(`${base}${path}`);
    assert.equal(result.status, status, path);
    assert.match((result.body as { error: string }).error, message, path);
  }

  const post = await fetch(`${base}/api/threads`, { method: "POST" });
  assert.equal(post.status, 405);

  assert.equal((await get(`${base}/api/threads`)).status, 200);
});

test("a request addressed to another host name is refused", async (t) => {
  const dir = makeRepo(t);
  recordTwoThreads(dir);
  const { port } = await startServe(t, dir);

  // What a page on evil.example sees after pointing its DNS name at 127.0.0.1.
  const status = await new Promise<number>((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, path: "/api/timeline", headers: { host: "evil.example" } },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.once("error", reject);
    req.end();
  });

  assert.equal(status, 403);
});

test("the server listens on loopback and nowhere else", async (t) => {
  const external = Object.values(networkInterfaces())
    .flat()
    .find((address) => address && address.family === "IPv4" && !address.internal);
  if (!external) {
    t.skip("no non-loopback interface on this machine");
    return;
  }
  const dir = makeRepo(t);
  const { port } = await startServe(t, dir);

  const outcome = await new Promise<string>((resolve) => {
    const socket = connect({ host: external.address, port });
    socket.once("connect", () => {
      socket.destroy();
      resolve("connected");
    });
    socket.once("error", (err: NodeJS.ErrnoException) => resolve(err.code ?? "error"));
  });

  assert.equal(outcome, "ECONNREFUSED");
});

test("serve refuses bad arguments and a port that is taken, with a non-zero exit", async (t) => {
  const dir = makeRepo(t);

  const badPort = lane(dir, ["serve", "--port", "nope"]);
  assert.equal(badPort.status, 1);
  assert.match(badPort.stderr, /usage: lane serve/);

  const stray = lane(dir, ["serve", "--prot", "1"]);
  assert.equal(stray.status, 1);
  assert.match(stray.stderr, /usage: lane serve/);

  const { port } = await startServe(t, dir);
  const taken = lane(dir, ["serve", "--port", String(port)]);
  assert.equal(taken.status, 1);
  assert.match(taken.stderr, /EADDRINUSE/);
});
