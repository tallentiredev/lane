import type { Row, Thread } from "../read/model.ts";

// A dumb renderer (docs/je-spec-lane.md, Web app): it draws what the read model returned and works
// nothing out. All text goes in with textContent, never as markup: tool payloads are whatever the
// agent happened to read.

function el(tag: string, className?: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  const body = await response.json();
  if (!response.ok) throw new Error(`${url}: ${body.error ?? response.status}`);
  return body as T;
}

// JSON.stringify writes a newline inside a string as `\n`, which makes a Bash output or a file
// unreadable. Show it as the newline it is. (A literal backslash-n in the data shows as a
// backslash and a newline: wrong, and rare enough to live with in a viewer.)
function pretty(value: unknown): string {
  return JSON.stringify(value, null, 2).replaceAll("\\n", "\n");
}

function diffLineClass(line: string): string {
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+") && !line.startsWith("+++")) return "add";
  if (line.startsWith("-") && !line.startsWith("---")) return "del";
  return "ctx";
}

function diffBlock(diff: string): HTMLElement {
  const pre = el("pre", "diff");
  for (const line of diff.trimEnd().split("\n")) {
    pre.append(el("span", diffLineClass(line), `${line}\n`));
  }
  return pre;
}

function labelled(label: string, text: string): Node[] {
  return [el("div", "label", label), el("pre", "payload", text)];
}

// What an expanded row shows. A prompt is its text. A tool call is the diff of every path it names
// (nothing when the call did not change the file, as with `Read`), then its input and response.
// Anything else is the row as the read model returned it.
async function detailNodes(row: Row): Promise<Node[]> {
  if (row.type === "prompt") return [el("pre", "payload", String(row.text ?? ""))];
  if (row.type !== "tool") return [el("pre", "payload", pretty(row))];

  const nodes: Node[] = [];
  for (const path of row.paths ?? []) {
    const url = `/api/diff?sha=${row.id}&path=${encodeURIComponent(path)}`;
    const diff = await getJson<string>(url);
    if (diff) nodes.push(el("div", "label", path), diffBlock(diff));
  }
  nodes.push(
    ...labelled("input", pretty(row.input)),
    ...labelled("response", pretty(row.response)),
  );
  return nodes;
}

function renderRow(row: Row, lane: number): HTMLElement {
  const details = el("details", "row");
  details.dataset.type = row.type;

  const time = el("time", "time", new Date(row.ts).toLocaleTimeString([], { hour12: false }));
  time.title = row.ts;

  // Column 1 is the time gutter, so lane 0 is column 2.
  const card = el("span", "card");
  card.style.gridColumn = String(lane + 2);
  card.append(el("span", "type", row.type));
  if (row.agent) card.append(el("span", "agent", row.agent.type));
  card.append(el("span", "text", row.summary));

  const summary = el("summary");
  summary.append(time, card);
  details.append(summary);

  // Loaded on first open, so a long session does not fire a diff request per row on page load.
  details.addEventListener("toggle", async () => {
    if (!details.hasAttribute("open") || details.querySelector(".detail")) return;
    const detail = el("div", "detail", "Loading…");
    details.append(detail);
    try {
      detail.replaceChildren(...(await detailNodes(row)));
    } catch (err) {
      detail.textContent = `Could not load: ${(err as Error).message}`;
      detail.classList.add("error");
    }
  });

  return details;
}

function renderHead(threads: Thread[]): HTMLElement {
  const head = el("div", "head");
  head.append(el("div"));
  for (const thread of threads) {
    const lane = el("div", "lane-title");
    lane.title = thread.id;
    lane.append(
      el("strong", undefined, thread.title || thread.id.slice(0, 8)),
      el("small", undefined, `${thread.branch ?? "no branch"} · ${thread.rows} rows`),
    );
    head.append(lane);
  }
  return head;
}

async function main(app: HTMLElement): Promise<void> {
  // Rows first: a thread that appears between the two calls then only adds an empty lane, where the
  // other order could leave a row with no lane to sit in.
  const rows = await getJson<Row[]>("/api/timeline");
  const threads = await getJson<Thread[]>("/api/threads");

  if (threads.length === 0) {
    app.replaceChildren(
      el(
        "p",
        "message",
        "No lane threads in this repo yet. Run `lane init`, then use Claude Code.",
      ),
    );
    return;
  }

  const laneOf = new Map(threads.map((thread, index) => [thread.id, index]));
  app.style.setProperty("--lanes", String(threads.length));
  app.replaceChildren(
    renderHead(threads),
    ...rows.map((row) => renderRow(row, laneOf.get(row.thread) ?? 0)),
  );
}

const app = document.getElementById("app") as HTMLElement;
main(app).catch((err: Error) => {
  app.replaceChildren(el("p", "message error", `Could not load the timeline: ${err.message}`));
});
