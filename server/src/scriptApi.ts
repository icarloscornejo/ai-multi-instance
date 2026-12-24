// What a script may do to a session: type a line, press Enter, press Escape (MI-110). Same session
// lock and agent state checks as the web sender, none of its Conversation-view identity checks.
// The typed text is never logged and never echoed back.
import os from "node:os";
import path from "node:path";
import type { AgentStateEntry } from "./agentState";
import { defaultHistoryDeps, reportedAgentState } from "./conversationHistory";
import { withSessionLock } from "./sessionLock";
import { assertPasteable, getOriginalPaneId, hasSession, sendEnterToPane, sendKeyToPane, sendTextToPane } from "./tmux";
import type { InstanceRecord } from "./types";

// The corporate Claude profile: its sessions are never a target.
const WORK_CONFIG_DIR_NAME = ".claude-in";
// Everything but tab: a terminal program acts on any of them, and a new line would press Enter.
const CONTROL = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/;

export const isWorkInstance = (instance: InstanceRecord): boolean =>
  instance.configDir !== undefined && path.basename(instance.configDir.replace(/\/+$/, "")) === WORK_CONFIG_DIR_NAME;

export type TargetResolution =
  | { status: "one"; instance: InstanceRecord }
  | { status: "none" | "many"; matches: InstanceRecord[] };

// By id, else by name without regard to case. The work instance does not exist for a script.
export function resolveTarget(instances: InstanceRecord[], reference: string): TargetResolution {
  const visible: InstanceRecord[] = instances.filter((instance) => !isWorkInstance(instance));
  const byId: InstanceRecord | undefined = visible.find((instance) => instance.id === reference);
  if (byId !== undefined) return { status: "one", instance: byId };
  const wanted: string = reference.trim().toLowerCase();
  const matches: InstanceRecord[] = visible.filter((instance) => instance.label.trim().toLowerCase() === wanted);
  if (matches.length === 1) return { status: "one", instance: matches[0] };
  return { status: matches.length === 0 ? "none" : "many", matches };
}

const normalize = (text: string): string =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

function editDistance(first: string, second: string): number {
  let previous: number[] = Array.from({ length: second.length + 1 }, (_unused, index) => index);
  for (let row = 1; row <= first.length; row += 1) {
    const current: number[] = [row];
    for (let column = 1; column <= second.length; column += 1) {
      current[column] = Math.min(
        previous[column] + 1,
        current[column - 1] + 1,
        previous[column - 1] + (first[row - 1] === second[column - 1] ? 0 : 1)
      );
    }
    previous = current;
  }
  return previous[second.length];
}

// Lower is better, null is no match: the name contains the text; else every word of the text is
// in the name or one typo away from a word of it; else the whole name is a couple of typos away.
function matchScore(name: string, query: string): number | null {
  if (name.includes(query)) return name.indexOf(query) / 100;
  const nameWords: string[] = name.split(/\s+/);
  const allowed = (word: string): number => (word.length <= 3 ? 0 : word.length <= 6 ? 1 : 2);
  let total = 0;
  for (const word of query.split(/\s+/)) {
    const distance: number = Math.min(
      ...nameWords.map((candidate) => (candidate.includes(word) ? 0 : editDistance(candidate, word)))
    );
    if (distance > allowed(word)) return searchWholeName(name, query);
    total += distance;
  }
  return 1 + total;
}

function searchWholeName(name: string, query: string): number | null {
  const distance: number = editDistance(name, query);
  return distance <= Math.max(1, Math.floor(query.length / 4)) ? 10 + distance : null;
}

// The sessions whose name contains the text or is close to it, case and accents ignored, best first.
// An empty text keeps them all in their own order.
export function searchInstances(instances: InstanceRecord[], query: string): InstanceRecord[] {
  const wanted: string = normalize(query);
  if (wanted === "") return instances;
  return instances
    .map((instance) => ({ instance, score: matchScore(normalize(instance.label), wanted) }))
    .filter((entry): entry is { instance: InstanceRecord; score: number } => entry.score !== null)
    .sort((first, second) => first.score - second.score || first.instance.label.length - second.instance.label.length)
    .map((entry) => entry.instance);
}

// What a script sees of a session. `mac` is this server's host: each Mac answers for its own.
export const scriptView = (instance: InstanceRecord, state: string): { id: string; name: string; mac: string; state: string } => ({
  id: instance.id,
  name: instance.label,
  mac: os.hostname(),
  state,
});

export interface ScriptSenderDeps {
  agentState: (instance: InstanceRecord) => Promise<AgentStateEntry | undefined>;
  hasSession: (tmuxSession: string) => Promise<boolean>;
  paneOf: (tmuxSession: string) => Promise<string>;
  typeText: (pane: string, text: string) => Promise<void>;
  pressKey: (pane: string, key: "Enter" | "Escape") => Promise<void>;
}

export const defaultScriptDeps: ScriptSenderDeps = {
  agentState: (instance) => reportedAgentState(instance),
  hasSession: (tmuxSession) => hasSession(tmuxSession),
  paneOf: (tmuxSession) => getOriginalPaneId(tmuxSession),
  typeText: (pane, text) => sendTextToPane(pane, text),
  pressKey: (pane, key) => (key === "Enter" ? sendEnterToPane(pane) : sendKeyToPane(pane, key)),
};

export interface ScriptAnswer {
  status: number;
  body: Record<string, unknown>;
}

const refused = (status: number, error: string, message: string): ScriptAnswer => ({ status, body: { ok: false, error, message } });

// The line to type, or why not. Checked before any side effect.
function readText(body: unknown): { text: string; enter: boolean; raw: boolean } | string {
  const { text, enter = true, raw = false } = (body ?? {}) as Record<string, unknown>;
  if (typeof text !== "string" || text.trim() === "") return "text must be a non-empty string";
  if (typeof enter !== "boolean" || typeof raw !== "boolean") return "enter and raw must be true or false";
  if (CONTROL.test(text)) return "text must be one line without control characters";
  try {
    assertPasteable(text);
  } catch {
    return "text is over 4000 bytes, ends in a semicolon or holds an escape character";
  }
  return { text, enter, raw };
}

export function createScriptSender(deps: ScriptSenderDeps = defaultScriptDeps) {
  // Enter and text only reach an agent that is idle (or not an agent): a working one would queue
  // them, a waiting one would take them as the answer to its dialog. Escape is how a turn stops.
  async function run(
    instance: InstanceRecord | undefined,
    needsIdle: boolean,
    act: (pane: string) => Promise<ScriptAnswer>,
    raw: boolean = false
  ): Promise<ScriptAnswer> {
    if (instance === undefined || isWorkInstance(instance)) return refused(404, "no-match", "No such session.");
    try {
      return await withSessionLock(instance.tmuxSession, async () => {
        if (!(await deps.hasSession(instance.tmuxSession))) return refused(409, "not-ready", "The tmux session is not running.");
        // raw types like the keyboard would: the agent's state is not asked.
        if (raw) return act(await deps.paneOf(instance.tmuxSession));
        const state: AgentStateEntry["state"] | undefined = (await deps.agentState(instance))?.state;
        if (state === "waiting") return refused(409, "needs-terminal", "The agent waits on a dialog: answer it in the terminal.");
        if (needsIdle && state === "working") return refused(409, "busy", "The agent is working: send Escape to stop it, or wait.");
        return act(await deps.paneOf(instance.tmuxSession));
      });
    } catch (error) {
      // The name only: a tmux error can quote the text.
      console.error(`[server] script call on ${instance.id} failed (${(error as Error).name})`);
      return refused(500, "internal", "Could not reach the session.");
    }
  }

  return {
    async send(instance: InstanceRecord | undefined, body: unknown): Promise<ScriptAnswer> {
      const request = readText(body);
      if (typeof request === "string") return refused(400, "invalid-payload", request);
      return run(instance, true, async (pane) => {
        await deps.typeText(pane, request.text);
        if (request.enter) await deps.pressKey(pane, "Enter");
        const typed = { chars: request.text.length, enter: request.enter };
        return { status: 200, body: { ok: true, action: "send", typed, ...(request.raw ? { raw: true } : {}) } };
      }, request.raw);
    },

    async press(instance: InstanceRecord | undefined, key: "Enter" | "Escape"): Promise<ScriptAnswer> {
      // An Escape reaches a waiting dialog too, but the dialog is the person's to answer.
      return run(instance, key === "Enter", async (pane) => {
        await deps.pressKey(pane, key);
        return { status: 200, body: { ok: true, action: key.toLowerCase() } };
      });
    },
  };
}

export const scriptSender = createScriptSender();

// The state of each session as the list call shows it; one that cannot be read is "unknown".
export async function scriptStates(instances: InstanceRecord[]): Promise<Record<string, string>> {
  const entries = await Promise.all(
    instances.map(async (instance): Promise<[string, string]> => {
      try {
        return [instance.id, (await defaultScriptDeps.agentState(instance))?.state ?? "unknown"];
      } catch {
        return [instance.id, "unknown"];
      }
    })
  );
  return Object.fromEntries(entries);
}
