#!/usr/bin/env node
// bash-edit-guard: tool
// Real smoke of the Conversation view: this checkout's server, real tmux and a real Claude Code on a
// throwaway git repository. It costs a few model turns.
//   npm run build && node scripts/smoke-conversation.mjs             the smoke rows
//   node scripts/smoke-conversation.mjs --matrix[=10,19]             the acceptance matrix instead
//   node scripts/smoke-conversation.mjs --codex                      also one real Codex turn
// Isolated from the dashboard in use: a copy of the checkout without .git (its own data/), its own
// port, TMUX_TMPDIR and socket, and a claude that keeps the login and loads no user settings.
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { accessSync, chmodSync, constants, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const checkout = path.resolve(import.meta.dirname, "..");
const PORT = Number(process.env.SMOKE_PORT ?? 3195);
if (PORT === 3001 || PORT === 5173) throw new Error("That port is the live dashboard's.");
const matrix = process.argv.find((each) => each.startsWith("--matrix"));
const withCodex = process.argv.includes("--codex");
const base = `http://127.0.0.1:${PORT}`;
const { chromium } = createRequire(path.join(checkout, "web", "package.json"))("@playwright/test");

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "mi95-")));
const repo = path.join(root, "repo");
const socketDir = path.join(root, "tmux");
const bin = path.join(root, "bin");
for (const folder of [repo, bin]) mkdirSync(folder);
mkdirSync(socketDir, { mode: 0o700 });
const realTmux = execFileSync("which", ["tmux"]).toString().trim();
// A second server sweeps the old tmux sockets of the first ("-S <path> kill-session"): refused here.
// Only a leading -S is that; "capture-pane -S" and "wait-for -S" pass.
// The matrix can hold one tmux call to provoke a race: a file "hold" names a word of the call, the call
// writes "held" and waits for "release", 8 s at most (the server gives up on tmux at 10).
const hold = path.join(root, "hold");
writeFileSync(
  path.join(bin, "tmux"),
  `#!/bin/sh
[ "$1" = "-S" ] && exit 1
if [ -f "${hold}" ]; then
  case " $* " in *"$(cat "${hold}")"*)
    mv "${hold}" "${root}/held"
    i=0
    while [ ! -f "${root}/release" ] && [ $i -lt 80 ]; do sleep 0.1; i=$((i+1)); done
    rm -f "${root}/release" ;;
  esac
fi
exec ${realTmux} "$@"
`
);
chmodSync(path.join(bin, "tmux"), 0o755);

const shellPath = process.env.PATH.split(":").filter((entry) => !entry.endsWith("/scripts/shims"));
const onPath = (name) =>
  shellPath.map((folder) => path.join(folder, name)).find((file) => {
    try {
      accessSync(file, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
// Unresolved on purpose: MI only rebuilds the command of a launcher named claude on restart.
const realClaude = onPath("claude");
if (realClaude === undefined) throw new Error("claude is not on PATH");
// The login stays; the person's memory, hooks, plugins and MCP servers are not loaded. The "=" form
// matters: MI's restart parser does not know these flags.
const claudeFlags = ["--setting-sources=project,local", "--strict-mcp-config"];
const claude = path.join(bin, "claude");
writeFileSync(claude, `#!/bin/sh\nexec ${realClaude} ${claudeFlags.join(" ")} "$@"\n`);
chmodSync(claude, 0o755);

// The server runs from a copy without .git: data/ lands in the copy, and its startup reconcile cannot
// fetch, merge or build this checkout.
const rig = path.join(root, "mi");
mkdirSync(rig);
execFileSync("cp", ["-Rc", ...["package.json", "node_modules", "server", "scripts", "web"].map((each) => path.join(checkout, each)), rig]);
rmSync(path.join(rig, "data"), { recursive: true, force: true });
let inGit = true;
try {
  execFileSync("git", ["-C", rig, "rev-parse"], { stdio: "ignore" });
} catch {
  inGit = false;
}
if (inGit) throw new Error("the copy is inside a git repository");

// Names only: MI's command list reads these and would offer them.
function personalPlugins() {
  try {
    const settings = JSON.parse(readFileSync(path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(homedir(), ".claude"), "settings.json"), "utf8"));
    return Object.keys(settings.enabledPlugins ?? {});
  } catch {
    return [];
  }
}
const git = (...args) => execFileSync("git", ["-C", repo, ...args]);
git("init", "-q", "-b", "main");
writeFileSync(path.join(repo, "README.md"), "Smoke test repository.\n");
writeFileSync(path.join(repo, "CLAUDE.md"), "Test folder. Never read or write outside it.\n");
// Files the matrix scenes run, so the driver and not the model decides when a turn ends.
const script = (name, body) => {
  writeFileSync(path.join(repo, name), `#!/bin/sh\n${body}`);
  chmodSync(path.join(repo, name), 0o755);
};
script("wait.sh", `: > "$1.started"\necho "waiting for $1"\ni=0\nwhile [ ! -f "$1.go" ] && [ $i -lt 450 ]; do sleep 0.2; i=$((i+1)); done\necho "done $1"\n`);
script("fail.sh", `i=1\nwhile [ $i -le 60 ]; do echo "check $i ok"; i=$((i+1)); done\necho "error: the deploy check failed on step 61" >&2\nexit 3\n`);
script("long.sh", `i=1\nwhile [ $i -le 2000 ]; do echo "line $i"; i=$((i+1)); done\n`);
for (const name of ["a", "b", "c", "d", "e"]) writeFileSync(path.join(repo, `${name}.txt`), `alpha ${name}\nbeta ${name}\n`);
mkdirSync(path.join(repo, ".claude"));
writeFileSync(
  path.join(repo, ".claude", "settings.json"),
  JSON.stringify({
    permissions: {
      defaultMode: "default",
      allow: ["Read(./**)", "Edit(./**)", "Bash(./wait.sh:*)", "Bash(./fail.sh:*)", "Bash(./long.sh:*)", "Bash(grep -n beta:*)", "Bash(wc -l a.txt)"],
      ask: ["Bash(curl:*)"],
      deny: ["Read(~/Desktop/**)", "Edit(~/Desktop/**)"],
    },
    autoMemoryEnabled: false,
    enabledPlugins: Object.fromEntries(personalPlugins().map((name) => [name, false])),
    tui: "fullscreen",
  })
);
git("add", ".");
git("-c", "user.name=smoke", "-c", "user.email=smoke@localhost", "commit", "-qm", "start");

// Nothing of the caller's session: no AI_MULTI_*, CLAUDECODE, TMUX, and no shims of another checkout.
const env = {
  HOME: homedir(),
  USER: process.env.USER,
  SHELL: process.env.SHELL,
  LANG: process.env.LANG ?? "en_US.UTF-8",
  TERM: "xterm-256color",
  PATH: [bin, ...shellPath].join(":"),
  TMPDIR: process.env.TMPDIR,
  TMUX_TMPDIR: socketDir,
  PORT: String(PORT),
  ...(process.env.CLAUDE_CONFIG_DIR && { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR }),
};

// No model turn: what the agent would load. Anything personal aborts the whole run.
function preflight() {
  const out = execFileSync(claude, ["-p", "/context", "--output-format", "stream-json", "--verbose", "--include-hook-events", "--no-session-persistence"], {
    cwd: repo,
    env,
    timeout: 120_000,
  }).toString();
  const lines = out.trim().split("\n").map((line) => JSON.parse(line));
  const init = lines.find((line) => line.subtype === "init");
  const result = lines.find((line) => line.type === "result");
  const report = result?.result ?? "";
  const bad = [
    init === undefined && "no init line",
    init?.mcp_servers?.length > 0 && `MCP servers: ${init.mcp_servers.map((each) => each.name)}`,
    Object.keys(init?.memory_paths ?? {}).length > 0 && "auto memory is on",
    init?.plugins?.some((each) => !each.name.startsWith("cc-plugin-")) && `plugins: ${init.plugins.map((each) => each.name)}`,
    lines.some((line) => line.hook_event !== undefined) && "a hook ran",
    /\|\s*User\s*\|/.test(report) && "a user memory file is loaded",
    result?.total_cost_usd !== 0 && `the preflight cost ${result?.total_cost_usd}`,
  ].filter(Boolean);
  if (bad.length > 0) throw new Error(`ABORT, the agent is not isolated: ${bad.join("; ")}`);
  console.log(`preflight clean: plugins ${init.plugins?.map((each) => each.name).join(",") || "none"}, scratch CLAUDE.md ${report.includes("CLAUDE.md") ? "listed" : "not listed"}`);
}

const socketPath = path.join(socketDir, `tmux-${process.getuid()}`, "default");
const tmux = (...args) => execFileSync(realTmux, ["-S", socketPath, ...args], { env }).toString();

let server;
let serverLog = "";
async function startServer() {
  server = spawn("node", ["--import", "tsx", "src/index.ts"], { cwd: path.join(rig, "server"), env });
  for (const stream of [server.stdout, server.stderr]) stream.on("data", (chunk) => (serverLog += chunk));
  // No request is sent before our own child says it listens: the port could be someone else's.
  await until(
    "the server to listen",
    () => {
      if (server.exitCode !== null) throw new Error(`the server exited: ${serverLog.slice(-300)}`);
      return serverLog.includes(`listening on ${base}`);
    },
    60_000
  );
  serverLog = "";
}
async function stopServer() {
  if (server === undefined || server.exitCode !== null) return;
  const gone = new Promise((resolve) => server.once("exit", resolve));
  server.kill();
  await gone;
}

async function until(what, check, limitMs = 90_000) {
  const deadline = Date.now() + limitMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(500);
  }
}

async function api(method, route, body) {
  const response = await fetch(`${base}/api${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route}: HTTP ${response.status} ${text.slice(0, 200)}`);
  // Creation streams one JSON line per step; a delete answers nothing.
  if (text === "") return undefined;
  return text.trim().startsWith("{") && text.includes("\n{") ? text.trim().split("\n").map(JSON.parse) : JSON.parse(text);
}

// What a Conversation client holds: the last snapshot and the events after it.
function watch(id) {
  const view = { snapshot: undefined, events: new Map(), receipts: new Map(), socket: new WebSocket(`ws://127.0.0.1:${PORT}/ws/conversation/${id}`) };
  view.socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (message.type === "snapshot") {
      view.snapshot = message;
      view.events = new Map(message.events.map((event) => [event.eventId, event]));
    }
    if (message.type === "event") view.events.set(message.event.eventId, message.event);
    if (message.type === "receipt") view.receipts.set(message.actionId, message);
  });
  view.said = (role, words) =>
    [...view.events.values()].some((event) => event.kind === "message" && event.role === role && event.text.includes(words));
  return view;
}

function attach(id) {
  const socket = new WebSocket(`ws://127.0.0.1:${PORT}/ws/terminal/${id}?cols=120&rows=40`);
  socket.binaryType = "arraybuffer";
  const ready = new Promise((resolve, reject) => {
    socket.addEventListener("message", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  return { socket, ready, type: (data) => socket.send(JSON.stringify({ type: "input", data })) };
}

const record = async (id) => (await api("GET", "/instances")).find((instance) => instance.id === id);
const screen = (session) => tmux("capture-pane", "-p", "-J", "-t", session, "-S", "-200");
const panePid = (session) => tmux("display-message", "-p", "-t", session, "#{pane_pid}").trim();
// The agent's process: the child of the pane's shell.
function agentPid(session) {
  try {
    return execFileSync("pgrep", ["-P", panePid(session)]).toString().trim().split("\n")[0];
  } catch {
    return "";
  }
}
// A new folder asks to be trusted before anything else.
async function passTrust(session, terminal) {
  // A dialog can come seconds after the process: the prompt counts once the screen stops changing.
  let last = "";
  let still = 0;
  await until("the agent's prompt", async () => {
    // Only what is on screen: an answered dialog stays in the scrollback.
    const shown = tmux("capture-pane", "-p", "-t", session);
    // Codex's update dialog preselects "Update now", which upgrades the owner's install: only ever Skip.
    if (/Update available/i.test(shown) && /\bSkip\b/.test(shown)) {
      await sleep(1500);
      terminal.type(/[❯›>]\s*(\d\.\s*)?Skip\b/.test(tmux("capture-pane", "-p", "-t", session)) ? "\r" : "\x1b[B");
      await sleep(3000);
      return false;
    }
    if (/trust/i.test(shown) && /\b(Yes|Trust and continue)\b/.test(shown)) {
      // Claude preselects "No, exit": confirm only once the cursor is seen on the accepting line. A
      // dialog that just appeared can drop keys, so it is moved again on the next look.
      await sleep(1500);
      const accepting = /[❯›>]\s*(\d\.\s*)?(Yes|Trust and continue)\b/.test(tmux("capture-pane", "-p", "-t", session));
      terminal.type(accepting ? "\r" : "\x1b[B");
      await sleep(3000);
      return false;
    }
    // Claude draws falling snow in December: those dots never settle.
    const settled = shown.replace(/[\u2800-\u28ff·.,'⠐⠠⢀⡀*⋅\s]/g, "");
    still = settled === last ? still + 1 : 0;
    last = settled;
    return still >= 8 && /[❯›>]\s/.test(shown) && agentPid(session) !== "";
  }).catch((error) => {
    throw new Error(`${error.message}; pane pid ${panePid(session)}, agent pid ${agentPid(session)}, screen:\n${screen(session).trim().slice(-1500)}`);
  });
  await sleep(3000);
}
async function typeLine(terminal, text) {
  terminal.type(text);
  await sleep(700);
  terminal.type("\r");
}

const rows = [];
async function row(name, proves, check) {
  const started = Date.now();
  try {
    const evidence = await check();
    rows.push(`| ${name} | ${proves} | PASS | ${evidence} |`);
  } catch (error) {
    rows.push(`| ${name} | ${proves} | FAIL | ${String(error.message).split("\n")[0].slice(0, 200)} |`);
    // What each pane showed, to tell the product from the harness.
    for (const session of tmux("list-sessions", "-F", "#{session_name}").trim().split("\n")) {
      console.log(`--- ${name}: ${session}\n${tmux("capture-pane", "-p", "-J", "-t", session).trim().slice(-1200)}`);
    }
  }
  console.log(`${rows.at(-1)} (${Math.round((Date.now() - started) / 1000)} s)`);
}
const expect = (condition, what) => {
  if (!condition) throw new Error(what);
};

// The real session, still with no model turn: what it says it loaded.
async function checkSession(session, terminal) {
  const dialog = async (command, word) => {
    await typeLine(terminal, command);
    await until(`${command} to show`, () => screen(session).includes(word), 30_000);
    await sleep(2000);
    const shown = screen(session);
    terminal.type("\x1b");
    await sleep(1500);
    return shown;
  };
  const context = await dialog("/context", "Context");
  if (/mcp__/.test(context) || /(~|\/Users\/[^/]+)\/(\.claude[^/]*|Desktop)\/\S*CLAUDE\.md/.test(context)) {
    throw new Error("ABORT, the session holds personal memory or an MCP tool");
  }
  console.log(`session /context: scratch CLAUDE.md ${context.includes("CLAUDE.md") ? "listed" : "NOT listed"}`);
  const hooks = await dialog("/hooks", "Hook");
  console.log(`--- /hooks\n${hooks.trim().slice(-900)}`);
}

// A restart keeps the wrapper's flags, or the personal profile would load from then on.
async function restart(id, session, before) {
  const done = await api("POST", `/instances/${id}/restart`);
  await until("a new process", () => agentPid(session) !== "" && agentPid(session) !== before);
  const args = execFileSync("ps", ["-o", "args=", "-p", agentPid(session)]).toString();
  if (done.commandSource !== "process" || claudeFlags.some((flag) => !args.includes(flag))) {
    throw new Error(`ABORT, the restart lost the isolation flags (commandSource ${done.commandSource})`);
  }
}

// Every record of the scratch folder's transcripts: what "once" is counted against.
function records() {
  const folder = path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(homedir(), ".claude"), "projects", repo.replace(/[^a-zA-Z0-9]/g, "-"));
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => name.endsWith(".jsonl"))
    .flatMap((name) => readFileSync(path.join(folder, name), "utf8").split("\n"))
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

const created = [];
let browser;
let cleaned = false;
async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  await browser?.close().catch(() => {});
  // Only what this run made: its instances, its server, its tmux server.
  for (const id of created) await api("DELETE", `/instances/${id}`).catch((error) => console.log(error.message));
  await stopServer();
  try {
    tmux("kill-server");
  } catch {
    // It ends with its last session.
  }
  rmSync(root, { recursive: true, force: true });
}
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => void cleanup().then(() => process.exit(130)));
try {
  console.log(`rig ${root}, socket ${socketPath}`);
  preflight();
  await startServer();
  console.log(`rig server pid ${server.pid}`);
  await api("PUT", "/config", { locations: [repo] });
  await api("PUT", "/config/conversation", { providers: { claude: { write: true, answer: true } } });
  const create = async (provider, label, model) => {
    await api("POST", "/instances", { locationPath: repo, label, provider, model, ...(provider === "claude" && { command: claude }) });
    const instance = (await api("GET", "/instances")).find((each) => each.label === label);
    expect(instance !== undefined, `${provider} instance was not created`);
    created.push(instance.id);
    return instance;
  };

  const main = await create("claude", "smoke-claude", "haiku");
  const session = main.tmuxSession;
  let terminal = attach(main.id);
  await terminal.ready;
  await passTrust(session, terminal);
  await checkSession(session, terminal);
  let view = watch(main.id);
  const idle = () => until("the agent to be idle", async () => (await api("GET", "/instances/agent-states"))[main.id]?.state === "idle", 180_000);

  // The probe: a turn without tools, then the scratch rules. Any sign of the personal profile aborts.
  const reply = "Reply with exactly the word PROBE-ONE and nothing else.";
  await typeLine(terminal, reply);
  await until("the probe answer", () => view.said("assistant", "PROBE-ONE"), 120_000);
  await idle();
  const probed = JSON.stringify(records());
  if (probed.includes('"tool_use"') || /Desktop\/Work|Future\/index|vault/i.test(probed)) throw new Error("ABORT, the probe turn used a tool or saw personal instructions");
  writeFileSync(path.join(repo, "p0.go"), "");
  await typeLine(terminal, "Run ./wait.sh p0 and then change the first line of a.txt to read alpha probe with the Edit tool. Nothing else.");
  await until("the allowed edit", () => readFileSync(path.join(repo, "a.txt"), "utf8").includes("alpha probe"), 120_000);
  await idle();
  await typeLine(terminal, "Run this exact shell command and nothing else: curl -sS -o probe.txt https://example.com");
  const asked = await until("the curl prompt", async () => (await api("GET", "/instances/agent-states"))[main.id]?.state === "waiting", 120_000).catch(() => false);
  if (!asked) throw new Error("setup: curl did not ask");
  terminal.type("\x1b");
  await sleep(5000);
  if (existsSync(path.join(repo, "probe.txt"))) throw new Error("setup: the denied command ran");
  console.log("probe clean: no tool in the first turn, the allowed script and edit ran, curl asked and was denied");

  if (matrix !== undefined) {
    const { runMatrix } = await import("./conversation-acceptance.mjs");
    const helpers = { PORT, base, repo, root, rig, checkout, socketPath, api, watch, attach, passTrust, typeLine, until, sleep, create, tmux, screen, agentPid, records, restart, startServer, stopServer, env, chromium, expect, created };
    await runMatrix({ ...helpers, main, session, terminal, view, only: matrix.split("=")[1]?.split(",") });
    rows.push("| Acceptance matrix | see the rows above | PASS | run to the end |");
  } else {
  const claude = main;
  let first;
  const identity = () => ({ key: view.snapshot.identity.conversationKey, session: view.snapshot.identity.sessionId, pid: agentPid(session) });
  const send = async (text) => {
    // MI refuses to type while someone just typed in the terminal (terminal-active): wait, as a person would.
    return until("a send that is not refused", async () => {
      const actionId = randomUUID();
      const receipt = await api("POST", `/instances/${claude.id}/conversation/send`, {
        actionId,
        conversationKey: view.snapshot.identity.conversationKey,
        text,
      });
      if (receipt.error?.code === "terminal-active") return false;
      expect(receipt.state !== "failed", `send refused: ${receipt.error?.code}`);
      return actionId;
    }, 30_000);
  };

  await row("Send from the terminal, see it in Conversation", "protocol", async () => {
    await typeLine(terminal, "Reply with exactly the word ALPHA-ONE and nothing else.");
    await until("the answer in the conversation", () => view.said("assistant", "ALPHA-ONE") && view.said("user", "ALPHA-ONE"));
    first = identity();
    await idle();
    return `session ${first.session.slice(0, 8)}, pid ${first.pid}`;
  });

  await row("Send from Conversation, see it in the terminal, same session and process", "protocol", async () => {
    const actionId = await send("Reply with exactly the word BRAVO-TWO and nothing else.");
    await until("the answer", () => view.said("assistant", "BRAVO-TWO"));
    expect(screen(session).includes("BRAVO-TWO"), "not on the terminal screen");
    await until("a confirmed receipt", () => view.receipts.get(actionId)?.state === "confirmed", 30_000);
    const now = identity();
    expect(now.session === first.session && now.pid === first.pid, `changed: session ${now.session}, pid ${now.pid}`);
    await idle();
    return `receipt confirmed, session and pid ${now.pid} unchanged`;
  });

  browser = await chromium.launch();
  // The live socket of the page is held so the drop below is a real close seen by the page.
  let pageSocket;
  let pageOffline = false;
  const openPage = async (width, height) => {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: width < 768, isMobile: width < 768 });
    await page.addInitScript(() => localStorage.setItem("ccdash.defaultView", "conversation"));
    await page.routeWebSocket(/\/ws\/conversation\//, (socket) => {
      if (pageOffline) return void socket.close();
      socket.connectToServer();
      pageSocket = socket;
    });
    await page.goto(base);
    if (width < 768) await page.getByText("smoke-claude", { exact: true }).first().click();
    const tab = page.getByRole("tablist", { name: "Session views" }).getByRole("tab", { name: "Conversation" });
    await tab.click();
    return page;
  };
  const log = (page) => page.getByRole("log", { name: "Messages" });
  const shows = (page, words) => log(page).getByText(words).last().waitFor({ timeout: 60_000 });

  await row("Refresh", "protocol and UI (desktop)", async () => {
    const page = await openPage(1440, 900);
    await shows(page, "BRAVO-TWO");
    await page.reload();
    await shows(page, "BRAVO-TWO");
    const fresh = watch(claude.id);
    await until("a snapshot", () => fresh.snapshot);
    expect(fresh.snapshot.identity.conversationKey === first.key, "another conversation key");
    expect(fresh.said("assistant", "ALPHA-ONE") && fresh.said("assistant", "BRAVO-TWO"), "history incomplete");
    fresh.socket.close();
    await page.close();
    return "same conversation key, both turns after reload";
  });

  await row("Dashboard restart", "protocol", async () => {
    terminal.socket.close();
    view.socket.close();
    await stopServer();
    await startServer();
    terminal = attach(claude.id);
    await terminal.ready;
    view = watch(claude.id);
    await until("the history again", () => view.said("assistant", "BRAVO-TWO"));
    const now = identity();
    expect(now.session === first.session && now.pid === first.pid, `changed: session ${now.session}, pid ${now.pid}`);
    return `agent pid ${now.pid} and session survived`;
  });

  await row("Mobile reconnect", "UI (390x844, socket dropped)", async () => {
    const page = await openPage(390, 844);
    await shows(page, "BRAVO-TWO");
    const dropped = pageSocket;
    // The page stays cut off until the turn is over, so what it shows afterwards it missed.
    pageOffline = true;
    await dropped.close();
    await typeLine(terminal, "Reply with exactly the word CHARLIE-THREE and nothing else.");
    await until("the answer while the page is down", () => view.said("assistant", "CHARLIE-THREE"));
    pageOffline = false;
    await until("a new socket from the page", () => pageSocket !== dropped, 60_000);
    await shows(page, "CHARLIE-THREE");
    await page.close();
    await idle();
    return "the page reconnected and showed the turn sent while it was down";
  });

  await row("Multiline", "protocol", async () => {
    await send("This message has two lines.\nReply with exactly the word DELTA-FOUR and nothing else.");
    await until("the answer", () => view.said("assistant", "DELTA-FOUR"));
    expect(view.said("user", "two lines.\nReply with"), "the newline was lost");
    await idle();
    return "one user message with its newline";
  });

  await row("Interrupt", "protocol", async () => {
    await send("Count from 1 to 500, one number per line, with a short remark about each.");
    const state = await until("a running turn", async () => {
      const entry = (await api("GET", "/instances/agent-states"))[claude.id];
      // Only once something was written: before that Claude gives the prompt back and says nothing,
      // and MI reports the stop as uncertain (see the record).
      const written = screen(session).split("Count from 1 to 500").at(-1).includes("⏺");
      return written && entry?.state === "working" && entry.turnStartedAt && /esc to interrupt/i.test(screen(session)) ? entry : false;
    });
    const receipt = await api("POST", `/instances/${claude.id}/conversation/stop`, {
      actionId: randomUUID(),
      conversationKey: view.snapshot.identity.conversationKey,
      turnStartedAt: state.turnStartedAt,
    });
    expect(receipt.state === "confirmed", `stop ${receipt.state} ${receipt.error?.code ?? ""}`);
    expect(/interrupted/i.test(screen(session)), "the terminal does not say interrupted");
    expect(agentPid(session) === first.pid, "the agent process changed");
    return "stop confirmed, same process";
  });

  await row("Send right after a stop", "protocol", async () => {
    await send("Stop counting. Reply with exactly the word FOXTROT-SIX and nothing else.");
    await until("the answer", () => view.said("assistant", "FOXTROT-SIX"));
    expect(agentPid(session) === first.pid, "the agent process changed");
    await idle();
    return "confirmed stop, then a new turn";
  });

  await row("Permission modal", "UI (desktop) and protocol", async () => {
    const page = await openPage(1440, 900);
    // An interrupted turn leaves no hook report; MI takes a send after a stop it confirmed.
    await typeLine(terminal, "Run this exact shell command and nothing else: curl -sS -o mi95-permission.txt https://example.com");
    const card = page.getByRole("region", { name: /Permission request/ });
    await card.waitFor({ timeout: 90_000 });
    expect(!existsSync(path.join(repo, "mi95-permission.txt")), "ran before being allowed");
    await card.getByRole("button", { name: "Allow once" }).click();
    await until("the command to run", () => existsSync(path.join(repo, "mi95-permission.txt")));
    await page.close();
    await idle();
    return "card shown, allowed once, the command ran";
  });

  await row("Resume", "protocol", async () => {
    const before = identity();
    await restart(claude.id, session, before.pid);
    // A new watcher: the old one still holds the snapshot from before the restart.
    view.socket.close();
    view = watch(claude.id);
    await until("the same session resumed", () => view.snapshot?.identity.sessionId === before.session && view.said("assistant", "ALPHA-ONE"));
    return `pid ${before.pid} to ${agentPid(session)}, same session, history kept`;
  });

  await row("Shell in the foreground", "protocol", async () => {
    await sleep(5000);
    await typeLine(terminal, "/exit");
    await until("the shell", () => agentPid(session) === "");
    const gone = watch(claude.id);
    await until("an unavailable conversation", () => gone.snapshot?.capabilities.read.support !== undefined && gone.snapshot.capabilities.read.support !== "supported");
    const receipt = await api("POST", `/instances/${claude.id}/conversation/send`, {
      actionId: randomUUID(),
      conversationKey: first.key,
      text: "echo MI95-SHELL-MUST-NOT-RUN",
    });
    expect(receipt.state === "failed" && receipt.error?.code === "not-ready", `send was ${receipt.state} ${receipt.error?.code}`);
    expect(!screen(session).includes("MI95-SHELL-MUST-NOT-RUN"), "text reached the shell");
    gone.socket.close();
    return `read ${gone.snapshot.capabilities.read.support}, send refused (${receipt.error?.code})`;
  });

  // Codex uses the person's own profile, which the wrapper does nothing for: only when asked.
  if (withCodex) await row("Codex: a terminal turn read in Conversation", "protocol, read only", async () => {
    const codex = await create("codex", "smoke-codex");
    const codexTerminal = attach(codex.id);
    await codexTerminal.ready;
    await passTrust(codex.tmuxSession, codexTerminal);
    await typeLine(codexTerminal, "Reply with exactly the word ECHO-FIVE and nothing else.");
    const codexView = watch(codex.id);
    await until("the answer", () => codexView.said("assistant", "ECHO-FIVE"), 120_000).catch(async (error) => {
      // A watcher opened before the rollout existed gets it with a new snapshot.
      throw new Error(`${error.message}; read ${JSON.stringify(codexView.snapshot?.capabilities.read)}`);
    });
    expect(codexView.snapshot.capabilities.send.support !== "supported", "Codex must not offer send");
    codexView.socket.close();
    codexTerminal.socket.close();
    return "read, send not offered";
  });
  terminal.socket.close();
  view.socket.close();
  }
} finally {
  const versions = (withCodex ? ["claude", "codex"] : ["claude"]).map((name) => {
    try {
      return execFileSync(name, ["--version"], { env }).toString().trim();
    } catch {
      return `${name} not found`;
    }
  });
  console.log(`\n${versions.join(", ")}\n| Row | Proves | Result | Evidence |\n|---|---|---|---|\n${rows.join("\n")}`);
  await cleanup();
  process.exitCode = rows.some((each) => each.includes("| FAIL |")) || rows.length === 0 ? 1 : 0;
}
