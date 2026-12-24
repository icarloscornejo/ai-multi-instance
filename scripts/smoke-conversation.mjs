#!/usr/bin/env node
// bash-edit-guard: tool
// Real smoke of the Conversation view: this checkout's server, real tmux and a real Claude Code (and
// one Codex turn) on a throwaway git repository. It costs a few model turns.
//   npm run build && node scripts/smoke-conversation.mjs
// Isolated from the dashboard in use: its own port, data/ (this checkout's, which must be empty),
// TMUX_TMPDIR and socket. Use it from a worktree, never from the checkout the live dashboard runs.
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const checkout = path.resolve(import.meta.dirname, "..");
const PORT = Number(process.env.SMOKE_PORT ?? 3195);
if (PORT === 3001 || PORT === 5173) throw new Error("That port is the live dashboard's.");
// It is removed at the end.
if (existsSync(path.join(checkout, "data"))) throw new Error("This checkout has a data/ folder: run the smoke from a clean worktree.");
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
writeFileSync(path.join(bin, "tmux"), `#!/bin/sh\n[ "$1" = "-S" ] && exit 1\nexec ${realTmux} "$@"\n`);
chmodSync(path.join(bin, "tmux"), 0o755);
const git = (...args) => execFileSync("git", ["-C", repo, ...args]);
git("init", "-q", "-b", "main");
writeFileSync(path.join(repo, "README.md"), "Smoke test repository.\n");
// The owner may allow every command: this repository still asks for curl, so there is a prompt to answer.
mkdirSync(path.join(repo, ".claude"));
writeFileSync(path.join(repo, ".claude", "settings.json"), JSON.stringify({ permissions: { ask: ["Bash(curl:*)"] } }));
git("add", ".");
git("-c", "user.name=smoke", "-c", "user.email=smoke@localhost", "commit", "-qm", "start");

// Nothing of the caller's session: no AI_MULTI_*, CLAUDECODE, TMUX, and no shims of another checkout.
const env = {
  HOME: homedir(),
  USER: process.env.USER,
  SHELL: process.env.SHELL,
  LANG: process.env.LANG ?? "en_US.UTF-8",
  TERM: "xterm-256color",
  PATH: [bin, ...process.env.PATH.split(":").filter((entry) => !entry.endsWith("/scripts/shims"))].join(":"),
  TMPDIR: process.env.TMPDIR,
  TMUX_TMPDIR: socketDir,
  PORT: String(PORT),
};
const socketPath = path.join(socketDir, `tmux-${process.getuid()}`, "default");
const tmux = (...args) => execFileSync(realTmux, ["-S", socketPath, ...args], { env }).toString();

let server;
let serverLog = "";
async function startServer() {
  server = spawn("node", ["--import", "tsx", "src/index.ts"], { cwd: path.join(checkout, "server"), env });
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
    still = shown === last ? still + 1 : 0;
    last = shown;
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

const created = [];
let browser;
try {
  await startServer();
  await api("PUT", "/config", { locations: [repo] });
  await api("PUT", "/config/conversation", { providers: { claude: { write: true, answer: true } } });
  const create = async (provider, label, model) => {
    await api("POST", "/instances", { locationPath: repo, label, provider, model });
    const instance = (await api("GET", "/instances")).find((each) => each.label === label);
    expect(instance !== undefined, `${provider} instance was not created`);
    created.push(instance.id);
    return instance;
  };

  const claude = await create("claude", "smoke-claude", "haiku");
  const session = claude.tmuxSession;
  let terminal = attach(claude.id);
  await terminal.ready;
  await passTrust(session, terminal);
  let view = watch(claude.id);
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
  const idle = () => until("the agent to be idle", async () => (await api("GET", "/instances/agent-states"))[claude.id]?.state === "idle");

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
    await api("POST", `/instances/${claude.id}/restart`);
    await until("a new process", () => agentPid(session) !== "" && agentPid(session) !== before.pid);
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

  await row("Codex: a terminal turn read in Conversation", "protocol, read only", async () => {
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
} finally {
  const versions = ["claude", "codex"].map((name) => {
    try {
      return execFileSync(name, ["--version"], { env }).toString().trim();
    } catch {
      return `${name} not found`;
    }
  });
  console.log(`\n${versions.join(", ")}\n| Row | Proves | Result | Evidence |\n|---|---|---|---|\n${rows.join("\n")}`);
  await browser?.close();
  // Only what this run made: its instances, its server, its tmux server.
  for (const id of created) await api("DELETE", `/instances/${id}`).catch((error) => console.log(error.message));
  await stopServer();
  try {
    tmux("kill-server");
  } catch {
    // It ends with its last session.
  }
  rmSync(path.join(checkout, "data"), { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
  process.exitCode = rows.some((each) => each.includes("| FAIL |")) || rows.length === 0 ? 1 : 0;
}
