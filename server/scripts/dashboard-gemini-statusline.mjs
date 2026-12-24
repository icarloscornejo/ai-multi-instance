#!/usr/bin/env node
// agy runs this on every state change, with its status payload on stdin. It writes the same two
// files Claude's statusline and state hook write, so the readers stay as they are, and prints
// nothing: agy's own line stays (stack_with_default).
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolvePaneIdentity } from "./lib/pane-identity.mjs";

// Before the top-level awaits below, which run before anything further down is initialized.
const WINDOWS = { "5h": "fiveHour", weekly: "sevenDay" };
const text = (value) => (typeof value === "string" && value !== "" ? value : undefined);
const number = (value) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const defined = (value) => Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));

let input = "";
for await (const chunk of process.stdin) input += chunk;
const payload = parse(input);
const identity = payload === null ? null : await resolvePaneIdentity();
if (identity !== null) {
  const folder = path.join(os.homedir(), "Library", "Application Support", "ai-multi-instance");
  await fs.mkdir(folder, { recursive: true });
  await writeSnapshot(folder, identity);
  await writeState(folder, identity);
}

function parse(text) {
  try {
    const value = JSON.parse(text);
    return value !== null && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

// The limits of the model's own group. A bucket that is absent, disabled or without a number is
// unknown and left out: never 0.
function limits() {
  const group = String(payload.model?.id ?? "").startsWith("gemini") ? "gemini" : "3p";
  const usage = {};
  let limitResetsAt;
  for (const [suffix, name] of Object.entries(WINDOWS)) {
    const bucket = payload.quota?.[`${group}-${suffix}`];
    const remaining = number(bucket?.remaining_fraction);
    if (remaining === undefined || bucket.disabled === true) continue;
    usage[`${name}Pct`] = (1 - remaining) * 100;
    const resetsAt = Date.parse(bucket.reset_time) / 1000;
    if (Number.isNaN(resetsAt)) continue;
    usage[`${name}ResetsAt`] = resetsAt;
    if (remaining <= 0) limitResetsAt = Math.max(limitResetsAt ?? 0, resetsAt);
  }
  return { usage, limitResetsAt };
}

async function writeSnapshot(folder, { instanceId, idSource, paneJobPid }) {
  await replace(folder, `${instanceId}.json`, defined({
    provider: "gemini",
    model: text(payload.model?.display_name),
    effort: text(payload.model?.effort),
    sessionId: text(payload.conversation_id),
    cwd: text(payload.cwd),
    contextUsed: number(payload.context_window?.total_input_tokens),
    contextSize: number(payload.context_window?.context_window_size),
    contextPct: number(payload.context_window?.used_percentage),
    ...limits().usage,
    idSource,
    paneJobPid: paneJobPid ?? undefined,
    updatedAt: new Date().toISOString(),
  }));
}

async function writeState(folder, { instanceId, paneJobPid }) {
  const agent = payload.agent_state;
  const state = payload.tool_confirmation_pending === true ? "waiting"
    : agent === "working" || agent === "tool_use" ? "working"
    : agent === "idle" || agent === "error" ? "idle"
    : null;
  // Starting or signing in: the screen is the better witness.
  if (state === null || paneJobPid === null) return;
  const name = `${instanceId}.state.json`;
  const previous = parse(await fs.readFile(path.join(folder, name), "utf8").catch(() => "")) ?? {};
  const same = previous.paneJobPid === paneJobPid && previous.sessionId === text(payload.conversation_id);
  const failure = agent === "error" ? { type: "error" } : undefined;
  const { limitResetsAt } = limits();
  // Rewriting an unchanged idle would move updatedAt and hold the queue back.
  if (same && previous.state === state && previous.limitResetsAt === limitResetsAt && previous.failure?.type === failure?.type) return;
  const now = new Date().toISOString();
  const started = state === "working" && !(same && previous.state !== "idle");
  await replace(folder, name, defined({
    state,
    paneJobPid,
    sessionId: text(payload.conversation_id),
    updatedAt: now,
    since: same && previous.state === state ? previous.since : now,
    turnStartedAt: state === "idle" ? undefined : started ? now : previous.turnStartedAt,
    promptedAt: started ? Date.now() : same ? previous.promptedAt : undefined,
    failure,
    limitResetsAt,
  }));
}

async function replace(folder, name, value) {
  const temporary = path.join(folder, `.${name}.${process.pid}.tmp`);
  await fs.writeFile(temporary, JSON.stringify(value), "utf8");
  await fs.rename(temporary, path.join(folder, name));
}
