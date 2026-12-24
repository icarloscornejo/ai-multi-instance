// Delivery to a Codex child through the real state resolver: only tmux, the pane probe and the
// registry are faked.
import { promises as fs, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DashboardState, InstanceRecord } from "./types";

const world = vi.hoisted(() => ({ instances: [] as unknown[], screen: "", agent: {} as unknown }));
vi.mock("./store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./store")>()),
  loadState: vi.fn(async () => ({ instances: world.instances }) as unknown as DashboardState),
}));
vi.mock("./tmux", () => ({
  getOriginalPaneId: vi.fn(async () => "%1"),
  pasteToSession: vi.fn(async () => ({ submitted: true })),
  lastPasteAt: vi.fn(),
  hasUnsubmittedPaste: vi.fn(async () => false),
  lastClientInput: vi.fn(async () => null),
  isPaneInMode: vi.fn(async () => false),
  submitPaste: vi.fn(),
  // Like tmux: the escapes only come when they are asked for.
  capturePane: vi.fn(async (_pane: string, _lines: number, escapes?: boolean) =>
    escapes === true ? world.screen : world.screen.replace(/\x1b\[[\d;]*m/g, "")),
}));
vi.mock("./paneAgent", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./paneAgent")>()),
  findPaneAgent: vi.fn(async () => world.agent),
}));

import { capturePane, lastClientInput, pasteToSession, submitPaste } from "./tmux";
import {
  _resetChildMessageDeliveryForTests,
  _useChildMessageFileForTests,
  deliverQueuedMessages,
  enqueueChildMessage,
  listChildMessages,
} from "./childMessage";

const screen = (name: string): string => readFileSync(path.join(import.meta.dirname, `fixtures/screens/${name}.txt`), "utf8");
const parent = {
  id: "orch0001",
  createdAt: "2026-01-01T00:00:00.000Z",
  tmuxSession: "ccdash-orch0001",
  locationPath: "/work/repo",
  provider: "claude",
  orchestrator: { config: { idleThresholdMinutes: 10 } },
} as unknown as InstanceRecord;
const child = {
  id: "kid00001",
  createdAt: "2026-01-01T00:00:01.000Z",
  tmuxSession: "ccdash-kid00001",
  locationPath: "/work/repo/kid",
  parentId: "orch0001",
  provider: "codex",
} as InstanceRecord;
const running = { kind: "agent", provider: "codex", paneJobPid: 1, agentPid: 2, startedAtMs: 0, resumeId: null };

let folder: string;
let home: string | undefined;

beforeEach(async () => {
  folder = await fs.mkdtemp(path.join(os.tmpdir(), "mi-codex-messages-"));
  home = process.env.HOME;
  process.env.HOME = folder;
  _useChildMessageFileForTests(path.join(folder, "child-messages.json"));
  _resetChildMessageDeliveryForTests();
  world.instances = [parent, child];
  world.agent = running;
  world.screen = screen("codex-input");
  vi.mocked(pasteToSession).mockClear();
});

afterEach(async () => {
  process.env.HOME = home;
  await fs.rm(folder, { recursive: true, force: true });
});

describe("a message for a Gemini child", () => {
  const gemini = { ...child, provider: "gemini" } as InstanceRecord;
  const writeState = async (extra: Record<string, unknown>): Promise<void> => {
    const cache = path.join(folder, "Library", "Application Support", "ai-multi-instance");
    await fs.mkdir(cache, { recursive: true });
    await fs.writeFile(path.join(cache, `${gemini.id}.state.json`),
      JSON.stringify({ state: "idle", paneJobPid: 1, updatedAt: new Date().toISOString(), ...extra }));
  };

  beforeEach(() => {
    world.instances = [parent, gemini];
    world.agent = { ...running, provider: "gemini" };
    world.screen = screen("gemini-input");
  });

  it("goes into the empty input and is delivered once agy reports a prompt after the paste", async () => {
    await enqueueChildMessage(gemini, parent, "start");
    await deliverQueuedMessages();
    expect(pasteToSession).toHaveBeenCalledWith(gemini.tmuxSession, "start", "%1", expect.any(Function));
    await writeState({ promptedAt: Date.now() + 1000 });
    await deliverQueuedMessages();
    expect((await listChildMessages(gemini.id, parent))[0].status).toBe("delivered");
  });

  it("waits on a question dialog", async () => {
    world.screen = screen("gemini-question");
    await enqueueChildMessage(gemini, parent, "start");
    await deliverQueuedMessages();
    expect(pasteToSession).not.toHaveBeenCalled();
  });
});

describe("a message for a Codex child", () => {
  it("goes into the empty input of a fresh child that has no rollout yet", async () => {
    await enqueueChildMessage(child, parent, "start");
    await deliverQueuedMessages();
    expect(pasteToSession).toHaveBeenCalledWith(child.tmuxSession, "start", "%1", expect.any(Function));
    expect(capturePane).toHaveBeenCalledWith("%1", 0, true);
  });

  it("is confirmed by a turn of its rollout that started after the paste", async () => {
    await enqueueChildMessage(child, parent, "start");
    await deliverQueuedMessages();
    expect((await listChildMessages(child.id, parent))[0].status).toBe("queued");

    const sessions = path.join(folder, "sessions", "2026", "01", "01");
    await fs.mkdir(sessions, { recursive: true });
    const sessionFile = path.join(sessions, "rollout-a.jsonl");
    const at = new Date(Date.now() + 1000).toISOString();
    await fs.writeFile(sessionFile, [
      { timestamp: at, type: "session_meta", payload: { id: "s1", cwd: child.locationPath, source: "cli" } },
      { timestamp: at, type: "event_msg", payload: { type: "task_started" } },
    ].map((line) => JSON.stringify(line)).join("\n"));
    const cache = path.join(folder, "Library", "Application Support", "ai-multi-instance");
    await fs.mkdir(cache, { recursive: true });
    await fs.writeFile(path.join(cache, `${child.id}.json`), JSON.stringify({ provider: "codex", sessionId: "s1", sessionFile, paneJobPid: 1 }));

    await deliverQueuedMessages();
    expect((await listChildMessages(child.id, parent))[0].status).toBe("delivered");
  });

  // A Codex that is still starting draws the input and drops the Enter.
  it("presses Enter again, never the text, while no turn starts", async () => {
    await enqueueChildMessage(child, parent, "start");
    await deliverQueuedMessages();
    await deliverQueuedMessages();
    expect(submitPaste).not.toHaveBeenCalled();

    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5000);
    await deliverQueuedMessages();
    vi.mocked(Date.now).mockRestore();
    expect(submitPaste).toHaveBeenCalledWith(child.tmuxSession, "%1", expect.anything(), "codex", true);
    expect(pasteToSession).toHaveBeenCalledTimes(1);
  });

  it("never presses Enter again once a person has been at the terminal", async () => {
    await enqueueChildMessage(child, parent, "start");
    await deliverQueuedMessages();
    vi.mocked(submitPaste).mockClear();

    vi.mocked(lastClientInput).mockResolvedValueOnce(1_700_000_000);
    await deliverQueuedMessages();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5000);
    await deliverQueuedMessages();
    vi.mocked(Date.now).mockRestore();
    expect(submitPaste).not.toHaveBeenCalled();
  });

  it.each([
    ["a dialog", () => (world.screen = screen("codex-trust-dialog"))],
    ["an agent that ended", () => (world.agent = { kind: "none" })],
    ["a screen nobody can read", () => (world.screen = "loading")],
  ])("waits on %s", async (_name, happen) => {
    await enqueueChildMessage(child, parent, "start");
    happen();
    await deliverQueuedMessages();
    expect(pasteToSession).not.toHaveBeenCalled();
    expect((await listChildMessages(child.id, parent))[0].status).toBe("queued");
  });
});
