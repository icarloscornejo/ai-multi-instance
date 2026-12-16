import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DashboardState, InstanceRecord } from "./types";

const world = vi.hoisted(() => ({ instances: [] as unknown[] }));
vi.mock("./store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./store")>()),
  loadState: vi.fn(async () => ({ instances: world.instances }) as unknown as DashboardState),
}));
// The agent is faked (there is no claude process here); tmux is the real one.
vi.mock("./agentState", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./agentState")>()),
  readAgentStateFile: vi.fn(async () =>
    JSON.stringify({ state: "idle", updatedAt: new Date().toISOString(), paneJobPid: 1, promptedAt: Date.now() })),
  probePaneAgent: vi.fn(),
  resolveAgentStates: vi.fn(async (instances: InstanceRecord[]) => ({
    [instances[0].id]: { state: "idle", updatedAt: new Date().toISOString() },
  })),
}));

import {
  _resetChildMessageDeliveryForTests,
  _useChildMessageFileForTests,
  deliverQueuedMessages,
  enqueueChildMessage,
  listChildMessages,
} from "./childMessage";
import { getOriginalPaneId, killSession, lastPasteAt, pasteToSession, submitPaste } from "./tmux";

const execFileAsync = promisify(execFile);

describe("queued child messages (real tmux)", () => {
  const parent = { id: "orch0001", createdAt: "2026-01-01T00:00:00.000Z", tmuxSession: "ccdash-real-orch" } as InstanceRecord;
  const child = {
    id: "kid00001",
    createdAt: "2026-01-01T00:00:01.000Z",
    tmuxSession: "ccdash-real-kid",
    parentId: "orch0001",
    provider: "claude",
  } as InstanceRecord;
  const previous: Record<string, string | undefined> = {};
  let folder: string;
  let received: string;

  // A private tmux server, as in tmux.real.test.ts: with TMUX set, every call here would reach the
  // real dashboard server.
  beforeAll(async () => {
    folder = await fs.mkdtemp(path.join(os.tmpdir(), "ccdash-msg-test-"));
    for (const name of ["TMUX_TMPDIR", "TMUX", "TMUX_PANE"]) {
      previous[name] = process.env[name];
      delete process.env[name];
    }
    process.env.TMUX_TMPDIR = folder;
    received = path.join(folder, "received.txt");
    // An input box like Claude's: the typed text stays between the rules until Enter.
    const script = path.join(folder, "prompt.sh");
    const rule = "─".repeat(40);
    await fs.writeFile(
      script,
      `while :; do printf '\\033[2J\\033[H%s\\n> \\n%s\\n\\033[2A\\033[3G' '${rule}' '${rule}'; IFS= read -r line || exit; printf '%s\\n' "$line" >> '${received}'; done\n`
    );
    await execFileAsync("tmux", ["new-session", "-d", "-s", child.tmuxSession, "-x", "80", "-y", "24", `bash '${script}'`]);
    _useChildMessageFileForTests(path.join(folder, "child-messages.json"));
    _resetChildMessageDeliveryForTests();
    world.instances = [parent, child];
  });

  afterAll(async () => {
    await killSession(child.tmuxSession).catch(() => undefined);
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await fs.rm(folder, { recursive: true, force: true });
  });

  it("delivers a queued message, and submits with Enter only a paste left without one", async () => {
    const lines = (): Promise<string> => fs.readFile(received, "utf8").catch(() => "");
    await enqueueChildMessage(child, parent, "queued message");
    await deliverQueuedMessages();
    expect(await listChildMessages(child.id, parent)).toEqual([expect.objectContaining({ status: "delivered" })]);
    await expect.poll(lines).toBe("queued message\n");

    const pane: string = await getOriginalPaneId(child.tmuxSession);
    await expect(pasteToSession(child.tmuxSession, "left behind", pane, async () => false)).resolves.toEqual({ submitted: false });
    const left = { atMs: lastPasteAt(child.tmuxSession) as number, clientInput: null };
    await expect.poll(() => submitPaste(child.tmuxSession, pane, left)).toBe("submitted");
    await expect.poll(lines).toBe("queued message\nleft behind\n");
  });
});
