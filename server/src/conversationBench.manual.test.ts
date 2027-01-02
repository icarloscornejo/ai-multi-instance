// The performance budget of the conversation view: docs/mi-3.0/adr-002, "Benchmarks". The limits are
// the ADR's and are not moved: a miss is a failing test and a ticket.
//
// Opt-in, because it writes over 400 MB of synthetic transcripts, starts tmux and runs for minutes:
//   RUN_CONVERSATION_BENCH=1 npx vitest run src/conversationBench.manual.test.ts
//
// Three sleeps are left and none waits for an event. Two are the load: the pace of the events, per
// second (ADR-002 sets it for the live append and at the caps), and of the typing. The third, in the
// slow consumer, is the deadline of a race that ends as soon as the socket closes. The latency and
// memory of a real process have no unit test, so these tests stay.
import { execFileSync, fork, type ChildProcess } from "node:child_process";
import { appendFileSync, closeSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { cpus, tmpdir, totalmem } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket, type RawData } from "ws";
import type { BenchInstance } from "./conversationBench.server";

const MB = 1024 * 1024;
const INSTANCES = 20;
const MAX_IDENTITIES = 16;

let root: string;
let server: ChildProcess;
let base: string;
let env: NodeJS.ProcessEnv;
let instances: BenchInstance[];
const open = new Set<WebSocket>();
const results: string[] = [];

const note = (scenario: string, measured: string, limit: string): void => {
  results.push(`| ${scenario} | ${measured} | ${limit} |`);
};
const p95 = (samples: number[]): number => [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1];
const ms = (value: number): string => `${value.toFixed(0)} ms`;

let serial = 0;
// One Claude record: a user prompt or an assistant reply, padded to about `bytes`.
function record(text: string, bytes: number): string {
  serial += 1;
  const role = serial % 2 === 0 ? "assistant" : "user";
  const body = `${text} ${"lorem ipsum dolor sit amet ".repeat(Math.max(0, Math.floor((bytes - 250) / 27)))}`;
  return `${JSON.stringify({
    type: role,
    uuid: `u${serial}`,
    timestamp: "2026-12-14T10:00:00.000Z",
    version: "2.1.346",
    ...(role === "user"
      ? { promptSource: "typed", message: { role, content: body } }
      : { message: { role, id: `m${serial}`, content: [{ type: "text", text: body }] } }),
  })}\n`;
}

function writeTranscript(file: string, records: number, size: number): void {
  const handle: number = openSync(file, "w");
  for (let index = 0; index < records; index += 1) writeSync(handle, record(`event ${index}`, size / records));
  closeSync(handle);
}

interface Client {
  socket: WebSocket;
  messages: Array<{ at: number; body: { type: string; event?: { text?: string }; before?: string | null } }>;
  closed: Promise<number>;
  first: Promise<number>;
}

// Time from the upgrade request to the first message, which is the snapshot.
function connect(id: string): Client {
  const started: number = performance.now();
  const socket = new WebSocket(`ws://${base}/ws/conversation/${id}`);
  const messages: Client["messages"] = [];
  let done: (elapsed: number) => void;
  let failed: (error: Error) => void;
  const first = new Promise<number>((resolve, reject) => ((done = resolve), (failed = reject)));
  first.catch(() => {});
  socket.on("message", (data: RawData) => {
    const at: number = performance.now();
    messages.push({ at, body: JSON.parse(data.toString()) });
    if (messages.length === 1) done(at - started);
  });
  const closed = new Promise<number>((resolve) =>
    socket.on("close", (code) => {
      open.delete(socket);
      failed(new Error(`closed ${code} before a message`));
      resolve(code);
    })
  );
  socket.on("error", () => {});
  open.add(socket);
  return { socket, messages, closed, first };
}

async function closeAll(): Promise<void> {
  const closing = [...open].map((socket) => new Promise((resolve) => (socket.once("close", resolve), socket.terminate())));
  await Promise.all(closing);
}

const stats = async (): Promise<{ rss: number; peakRss: number; ptys: number; watchers: number }> =>
  (await fetch(`http://${base}/stats`)).json() as never;

// The server lets go of a conversation 30 s after its last client left; ADR-002 gives it 35 s.
const released = (): Promise<void> =>
  expect.poll(async () => (await stats()).watchers, { timeout: 35_000, interval: 500 }).toBe(0);

// Appends `count` records to the transcripts of `ids` at `perSecond`, and returns the p95 of each
// client, every one on one of those ids, from the line written to the event received.
async function appendAndTime(ids: number[], clients: Client[], count: number, perSecond: number, bytes = 1024): Promise<number[]> {
  const written = new Map<string, number>();
  const started: number = performance.now();
  for (let index = 0; index < count; index += 1) {
    await sleep(Math.max(0, started + (index * 1000) / perSecond - performance.now()));
    for (const id of ids) {
      const mark = `live-${serial}-${id}-`;
      written.set(mark, performance.now());
      appendFileSync(instances[id].transcript, record(mark, bytes));
    }
  }
  const latencies = (): number[][] =>
    clients.map((client) =>
      client.messages.flatMap(({ at, body }) => {
        const mark: string | undefined = /live-\d+-\d+-/.exec(body.event?.text ?? "")?.[0];
        const since: number | undefined = mark === undefined ? undefined : written.get(mark);
        return since === undefined ? [] : [at - since];
      })
    );
  // Every event written has to arrive: a lost or very late one is not left out of the p95.
  await expect.poll(() => latencies().map((each) => each.length), { timeout: 2000 }).toEqual(clients.map(() => count));
  return latencies().map(p95);
}

// A terminal on the pane of an instance, which runs `cat`: each key comes back.
async function attach(id = 0): Promise<{ socket: WebSocket; echo: () => Promise<number> }> {
  const socket = new WebSocket(`ws://${base}/ws/terminal/i${id}`);
  open.add(socket);
  let seen = "";
  let waiting: (() => void) | undefined;
  socket.on("message", (data: RawData) => {
    seen += data.toString();
    waiting?.();
  });
  socket.on("close", () => open.delete(socket));
  // The first escape sequence is tmux drawing the pane: from there on it takes keys.
  await new Promise<void>((resolve, reject) => {
    waiting = () => seen.includes("\x1b") && resolve();
    socket.once("error", reject);
  });
  let key = 0;
  return {
    socket,
    async echo(): Promise<number> {
      key += 1;
      const mark = `~${key}~`;
      seen = "";
      const started: number = performance.now();
      const arrived = new Promise<void>((resolve) => {
        waiting = () => {
          // tmux may wrap or redraw around the echo: only the digits between the tildes matter.
          if (seen.includes(mark)) resolve();
        };
      });
      socket.send(JSON.stringify({ type: "input", data: `${mark}\r` }));
      await arrived;
      return performance.now() - started;
    },
  };
}

async function echoP95(echo: () => Promise<number>): Promise<number> {
  const samples: number[] = [];
  for (let index = 0; index < 100; index += 1) {
    samples.push(await echo());
    await sleep(50);
  }
  return p95(samples);
}

describe.runIf(process.env.RUN_CONVERSATION_BENCH === "1")("conversation performance budget (ADR-002)", () => {
  beforeAll(async () => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), "mi95-bench-")));
    mkdirSync(path.join(root, "projects", "p"), { recursive: true });
    mkdirSync(path.join(root, "tmux"), { mode: 0o700 });
    // 100 MB with 10,000 events, 300 MB, 10 MB, and 1 MB for the other seventeen.
    const shapes: Array<[number, number]> = [[10_000, 100 * MB], [30_000, 300 * MB], [1_000, 10 * MB]];
    instances = Array.from({ length: INSTANCES }, (_, index) => {
      const transcript: string = path.join(root, "projects", "p", `s${index}.jsonl`);
      const [records, size] = shapes[index] ?? [100, MB];
      writeTranscript(transcript, records, size);
      return {
        profile: root,
        transcript,
        record: {
          id: `i${index}`,
          label: `i${index}`,
          locationPath: root,
          tmuxSession: `ccdash-bench-${index}`,
          provider: "custom",
          command: "cat",
          model: null,
          effort: null,
          fontSize: 13,
          createdAt: "",
        },
      };
    });
    // A private tmux server: without TMUX cleared, tmux would talk to the caller's own.
    env = { ...process.env, TMUX_TMPDIR: path.join(root, "tmux") };
    delete env.TMUX;
    delete env.TMUX_PANE;
    for (const { record: each } of instances) {
      execFileSync("tmux", ["new-session", "-d", "-s", each.tmuxSession, "-c", root, "cat"], { env });
    }
    writeFileSync(path.join(root, "instances.json"), JSON.stringify(instances));
    server = fork(path.join(import.meta.dirname, "conversationBench.server.ts"), [path.join(root, "instances.json")], {
      env,
      execArgv: ["--import", "tsx"],
    });
    base = await new Promise((resolve, reject) => {
      server.once("message", (message) => resolve(`127.0.0.1:${(message as { port: number }).port}`));
      server.once("exit", (code) => reject(new Error(`bench server exited ${code}`)));
    });
  }, 300_000);

  afterAll(async () => {
    await closeAll();
    server?.kill();
    try {
      // The socket by name: a setup that failed early leaves no env, and the caller's $TMUX would win.
      const socket: string = path.join(root, "tmux", `tmux-${process.getuid?.()}`, "default");
      execFileSync("tmux", ["-S", socket, "kill-server"], { stdio: "ignore" });
    } catch {
      // No session was left to hold the server.
    }
    rmSync(root, { recursive: true, force: true });
    const machine = `${cpus()[0].model}, ${cpus().length} cores, ${Math.round(totalmem() / MB / 1024)} GB, Node ${process.version}`;
    console.log(`\nMachine: ${machine}\n| Scenario | Measured | Limit |\n|---|---|---|\n${results.join("\n")}\n`);
  });

  it.each([
    ["normal, 10 MB", 2],
    ["100 MB, 10,000 events", 0],
    ["huge, 300 MB", 1],
  ])("first snapshot, %s", { timeout: 60_000 }, async (name, index) => {
    const samples: number[] = [];
    for (let run = 0; run < 20; run += 1) {
      const client: Client = connect(`i${index}`);
      samples.push(await client.first);
      expect(client.messages[0].body.type).toBe("snapshot");
      client.socket.close();
      await client.closed;
    }
    note(`First snapshot, ${name}`, `p95 ${ms(p95(samples))}, cold ${ms(samples[0])}`, "p95 500 ms");
    expect(p95(samples)).toBeLessThanOrEqual(500);
    // The cold read is one sample in 20, which the p95 drops.
    expect(samples[0]).toBeLessThanOrEqual(500);
  });

  it("history page on 300 MB", { timeout: 60_000 }, async () => {
    let body = (await (await fetch(`http://${base}/page/i1`)).json()) as { before: string | null; events: unknown[] };
    const samples: number[] = [];
    while (samples.length < 40 && body.before !== null) {
      const started: number = performance.now();
      const reply: Response = await fetch(`http://${base}/page/i1?before=${encodeURIComponent(body.before)}`);
      body = (await reply.json()) as never;
      samples.push(performance.now() - started);
      expect(reply.status).toBe(200);
    }
    expect(samples.length).toBe(40);
    note("History page, 300 MB", `p95 ${ms(p95(samples))}`, "p95 500 ms");
    expect(p95(samples)).toBeLessThanOrEqual(500);
  });

  it("live append to one identity with 4 clients at 10 events/s", { timeout: 60_000 }, async () => {
    const clients: Client[] = Array.from({ length: 4 }, () => connect("i0"));
    await Promise.all(clients.map((client) => client.first));
    const worst: number = Math.max(...(await appendAndTime([0], clients, 100, 10)));
    note("Live append, 4 clients, 10 events/s, on 100 MB", `p95 ${ms(worst)}`, "p95 1 s");
    await closeAll();
    expect(worst).toBeLessThanOrEqual(1000);
  });

  it("two terminals, and viewers that add no PTY", { timeout: 60_000 }, async () => {
    const first = await attach();
    const second = await attach();
    const before: number = (await stats()).ptys;
    const viewers: Client[] = Array.from({ length: 8 }, () => connect("i0"));
    await Promise.all(viewers.map((client) => client.first));
    const during: number = (await stats()).ptys;
    note("PTYs with 2 terminals, without and with 8 viewers", `${before} and ${during}`, "no PTY per viewer");
    expect([before, during]).toEqual([2, 2]);
    first.socket.close();
    second.socket.close();
    await closeAll();
  });

  // The ticket's own load. The web keeps a terminal mounted for every instance, and a conversation
  // socket only for the one or two it shows.
  it("20 instances and two clients, with and without conversations open", { timeout: 180_000 }, async () => {
    const terminals = [];
    for (let client = 0; client < 2; client += 1) {
      for (let id = 0; id < INSTANCES; id += 1) terminals.push(await attach(id));
    }
    const [typing] = terminals;
    const quiet: number = await echoP95(typing.echo);
    await released();
    const rest = await stats();
    const viewers: Client[] = [0, 1, 2, 0].map((id) => connect(`i${id}`));
    await Promise.all(viewers.map((client) => client.first));
    const load = appendAndTime([0, 1, 2], viewers, 50, 5);
    const busy: number = await echoP95(typing.echo);
    await load;
    const after = await stats();
    const increase: number = (after.peakRss - rest.rss) / MB;
    note("20 instances, 2 clients: PTYs without and with conversations", `${rest.ptys} and ${after.ptys}`, "no PTY per viewer");
    note("20 instances, 2 clients: terminal echo p95", `${quiet.toFixed(1)} ms and ${busy.toFixed(1)} ms`, "added p95 10 ms");
    note("20 instances, 2 clients: RSS increase with conversations", `${increase.toFixed(0)} MiB`, "150 MiB");
    for (const terminal of terminals) terminal.socket.close();
    await closeAll();
    expect([rest.ptys, after.ptys]).toEqual([40, 40]);
    expect(busy - quiet).toBeLessThanOrEqual(10);
    expect(increase).toBeLessThanOrEqual(150);
  });

  it("at the caps: 16 identities and 64 sockets, memory, 503, 4008 and terminal echo", { timeout: 180_000 }, async () => {
    // Twenty instances exist; sixteen can be watched at once.
    const terminal = await attach();
    const quiet: number = await echoP95(terminal.echo);
    await released();
    const rest = await stats();
    // One identity with 8 clients, 13 with 4, 2 with 2.
    const perIdentity: number[] = [8, ...Array<number>(13).fill(4), 2, 2];
    const clients: Client[] = perIdentity.flatMap((count, index) => Array.from({ length: count }, () => connect(`i${index}`)));
    expect(clients).toHaveLength(64);
    await Promise.all(clients.map((client) => client.first));
    expect(clients.filter((client) => client.messages[0].body.type !== "snapshot")).toHaveLength(0);

    const extra = new WebSocket(`ws://${base}/ws/conversation/i0`);
    const refused: number = await new Promise((resolve) => {
      extra.once("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0));
      extra.once("open", () => resolve(101));
      extra.on("error", () => {});
    });
    note("A 65th socket", `HTTP ${refused}`, "503");

    const load = appendAndTime(perIdentity.map((_, index) => index), clients, 20, 1);
    const busy: number = await echoP95(terminal.echo);
    await load;
    const { peakRss } = await stats();
    const increase: number = (peakRss - rest.rss) / MB;
    note("At the caps, server RSS increase", `${increase.toFixed(0)} MiB`, "150 MiB");
    note("Terminal echo, idle and at the caps", `p95 ${quiet.toFixed(1)} ms and ${busy.toFixed(1)} ms`, "added p95 10 ms");

    // Sockets free again: a ninth client of one identity, and a seventeenth identity.
    for (const client of clients.slice(-4)) client.socket.close();
    await Promise.all(clients.slice(-4).map((client) => client.closed));
    const ninth: number = await connect("i0").closed;
    note("A 9th client of one identity", `close ${ninth}`, "4008");
    clients.slice(-6, -4).forEach((client) => client.socket.close());
    await Promise.all(clients.slice(-6, -4).map((client) => client.closed));
    const fresh: Client[] = [16, 17, 18, 19].map((index) => connect(`i${index}`));
    const answers: string = (
      await Promise.all(fresh.map((client) => Promise.race([client.closed.then(String), client.first.then(() => "snapshot")])))
    ).join(", ");
    note("Instances 17 to 20, once two identities emptied", answers, "watched or 4008");

    terminal.socket.close();
    await closeAll();
    expect(refused).toBe(503);
    expect(ninth).toBe(4008);
    expect(increase).toBeLessThanOrEqual(150);
    expect(busy - quiet).toBeLessThanOrEqual(10);
  });

  it("slow consumer: one of 4 clients stops reading", { timeout: 120_000 }, async () => {
    const clients: Client[] = Array.from({ length: 4 }, () => connect("i2"));
    await Promise.all(clients.map((client) => client.first));
    const [slow, ...others] = clients;
    // Stops reading the TCP socket: the queue builds up in the server.
    (slow.socket as unknown as { _socket: { pause: () => void; resume: () => void } })._socket.pause();
    // The others are timed while the stalled one's queue grows with 60 KB events, past the 4 MiB and
    // the kernel's buffers. A paused socket shows its close only once it reads again, so what is checked
    // is the close code; the size of the server's queue is not measured here.
    const worst: number = Math.max(...(await appendAndTime([2], others, 200, 20, 60 * 1024)));
    (slow.socket as unknown as { _socket: { resume: () => void } })._socket.resume();
    const closedWith: number = await Promise.race([slow.closed, sleep(20_000, 0)]);
    note("Slow consumer", `closed ${closedWith}; others p95 ${ms(worst)}`, "close 4009; 1 s");
    await closeAll();
    expect(closedWith).toBe(4009);
    expect(worst).toBeLessThanOrEqual(1000);
  });

  it("release: nothing watched or open 35 s after the last client left", { timeout: 60_000 }, async () => {
    const client: Client = connect("i0");
    await client.first;
    await closeAll();
    await released();
    const { watchers } = await stats();
    const held: number = execFileSync("lsof", ["-p", String(server.pid)])
      .toString()
      .split("\n")
      .filter((line) => line.endsWith(".jsonl")).length;
    note("Release, within 35 s", `${watchers} watchers, ${held} transcript descriptors`, "0 and 0");
    expect([watchers, held]).toEqual([0, 0]);
  });
});
