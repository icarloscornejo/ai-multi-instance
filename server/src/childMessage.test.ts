import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DashboardState, InstanceRecord } from "./types";

const world = vi.hoisted(() => ({
  instances: [] as unknown[],
  agent: { state: "working", updatedAt: "2026-01-01T00:00:00Z" },
}));
vi.mock("./store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./store")>()),
  loadState: vi.fn(async () => ({ instances: world.instances }) as unknown as DashboardState),
}));
vi.mock("./tmux", () => ({
  getOriginalPaneId: vi.fn(async () => "%1"),
  pasteToSession: vi.fn(),
  lastPasteAt: vi.fn(),
  hasUnsubmittedPaste: vi.fn(),
}));
vi.mock("./agentState", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./agentState")>()),
  readAgentStateFile: vi.fn(async () => JSON.stringify({ ...world.agent, paneJobPid: 1 })),
  probePaneAgent: vi.fn(),
  resolveAgentStates: vi.fn(async (instances: InstanceRecord[]) => ({ [instances[0].id]: { ...world.agent } })),
}));

import { hasUnsubmittedPaste, lastPasteAt, pasteToSession } from "./tmux";
import {
  _resetChildMessageDeliveryForTests,
  _useChildMessageFileForTests,
  deliverQueuedMessages,
  enqueueChildMessage,
  listChildMessages,
} from "./childMessage";

const parent = { id: "orch0001", createdAt: "2026-01-01T00:00:00.000Z", tmuxSession: "ccdash-orch0001" } as InstanceRecord;
const child = {
  id: "kid00001",
  createdAt: "2026-01-01T00:00:01.000Z",
  tmuxSession: "ccdash-kid00001",
  parentId: "orch0001",
  provider: "claude",
} as InstanceRecord;
const PRIVATE_TEXT = "very private instruction";

let folder: string;
let file: string;

function at(time: string): void {
  vi.setSystemTime(new Date(time));
}

function idleSince(updatedAt: string): void {
  world.agent = { state: "idle", updatedAt };
}

const pasted = (): string[] => vi.mocked(pasteToSession).mock.calls.map((call) => call[1]);
const statuses = async (): Promise<string[]> => (await listChildMessages(child.id, parent)).map((message) => message.status);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at("2026-01-02T10:00:00.000Z");
  folder = await fs.mkdtemp(path.join(os.tmpdir(), "mi-messages-"));
  file = path.join(folder, "child-messages.json");
  _useChildMessageFileForTests(file);
  _resetChildMessageDeliveryForTests();
  world.instances = [parent, child];
  world.agent = { state: "working", updatedAt: "2026-01-02T09:59:00Z" };
  vi.mocked(pasteToSession).mockReset().mockResolvedValue({ submitted: true });
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete process.env.MI_CHILD_MESSAGE_EXPIRY_HOURS;
  await fs.rm(folder, { recursive: true, force: true });
});

describe("queued child messages", () => {
  it("waits while the child works, however long, and delivers when it is idle", async () => {
    await enqueueChildMessage(child, parent, PRIVATE_TEXT);
    await deliverQueuedMessages();
    at("2026-01-02T13:00:00.000Z");
    await deliverQueuedMessages();
    expect(pasted()).toEqual([]);
    expect(await statuses()).toEqual(["queued"]);

    idleSince("2026-01-02T12:59:00Z");
    await deliverQueuedMessages();
    expect(pasteToSession).toHaveBeenCalledWith(child.tmuxSession, PRIVATE_TEXT, "%1");
    expect(await listChildMessages(child.id, parent)).toEqual([
      expect.objectContaining({ status: "delivered", createdAt: "2026-01-02T10:00:00.000Z", deliveredAt: "2026-01-02T13:00:00.000Z" }),
    ]);
  });

  it("stays queued while the input holds a text MI never submitted", async () => {
    await enqueueChildMessage(child, parent, PRIVATE_TEXT);
    vi.mocked(hasUnsubmittedPaste).mockResolvedValueOnce(true);
    idleSince("2026-01-02T09:59:00Z");
    await deliverQueuedMessages();
    expect(pasted()).toEqual([]);
    expect(await statuses()).toEqual(["queued"]);
    await deliverQueuedMessages();
    expect(await statuses()).toEqual(["delivered"]);
  });

  it("delivers one at a time, in order, and not again on the idle from before the paste", async () => {
    await enqueueChildMessage(child, parent, "first");
    await enqueueChildMessage(child, parent, "second");
    idleSince("2026-01-02T09:59:00Z");
    await deliverQueuedMessages();
    await deliverQueuedMessages();
    // The hook writes whole seconds: an idle in the same second as the paste is not newer.
    idleSince("2026-01-02T10:00:00Z");
    await deliverQueuedMessages();
    expect(pasted()).toEqual(["first"]);

    at("2026-01-02T10:00:05.000Z");
    idleSince("2026-01-02T10:00:04Z");
    await deliverQueuedMessages();
    expect(pasted()).toEqual(["first", "second"]);
    expect(await statuses()).toEqual(["delivered", "delivered"]);
  });

  it("does not paste on an idle from before someone else's paste", async () => {
    await enqueueChildMessage(child, parent, "queued");
    idleSince("2026-01-02T09:59:00Z");
    vi.mocked(lastPasteAt).mockReturnValue(Date.now() - 1000);
    await deliverQueuedMessages();
    expect(pasted()).toEqual([]);

    idleSince("2026-01-02T10:00:00Z");
    at("2026-01-02T10:00:40.000Z");
    await deliverQueuedMessages();
    expect(pasted()).toEqual(["queued"]);
  });

  it("goes on after 30 s when the paste never changed the state", async () => {
    await enqueueChildMessage(child, parent, "/clear");
    await enqueueChildMessage(child, parent, "second");
    idleSince("2026-01-02T09:59:00Z");
    await deliverQueuedMessages();
    at("2026-01-02T10:00:31.000Z");
    await deliverQueuedMessages();
    expect(pasted()).toEqual(["/clear", "second"]);
  });

  it("survives a restart: a fresh process over the same file delivers", async () => {
    await enqueueChildMessage(child, parent, PRIVATE_TEXT);
    _resetChildMessageDeliveryForTests();
    idleSince("2026-01-02T09:59:00Z");
    await deliverQueuedMessages();
    expect(pasted()).toEqual([PRIVATE_TEXT]);
  });

  it.each([
    ["closed", [parent]],
    ["detached", [parent, { ...child, parentId: undefined }]],
    ["a reused id", [parent, { ...child, createdAt: "2026-01-03T00:00:00.000Z" }]],
  ])("drops the message of a child that is %s", async (_case, instances) => {
    await enqueueChildMessage(child, parent, PRIVATE_TEXT);
    world.instances = instances;
    idleSince("2026-01-02T09:59:00Z");
    await deliverQueuedMessages();
    expect(pasted()).toEqual([]);
    expect(await statuses()).toEqual(["dropped"]);
  });

  it.each([
    [undefined, "2026-01-03T09:59:00.000Z", "2026-01-03T10:01:00.000Z"],
    ["2", "2026-01-02T11:59:00.000Z", "2026-01-02T12:01:00.000Z"],
  ])("expires after the configured hours (%s, default 24)", async (hours, before, after) => {
    if (hours !== undefined) process.env.MI_CHILD_MESSAGE_EXPIRY_HOURS = hours;
    await enqueueChildMessage(child, parent, PRIVATE_TEXT);
    at(before);
    await deliverQueuedMessages();
    expect(await statuses()).toEqual(["queued"]);
    at(after);
    idleSince(after);
    await deliverQueuedMessages();
    expect(await statuses()).toEqual(["expired"]);
    expect(pasted()).toEqual([]);
  });

  it("never pastes again when the paste threw", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(pasteToSession).mockRejectedValueOnce(new Error("Could not paste into the tmux session"));
    await enqueueChildMessage(child, parent, PRIVATE_TEXT);
    idleSince("2026-01-02T09:59:00Z");
    await deliverQueuedMessages();
    await deliverQueuedMessages();
    expect(pasteToSession).toHaveBeenCalledTimes(1);
    expect(await statuses()).toEqual(["dropped"]);
  });

  it("only retries the save when it failed after a paste, before anything else is pasted", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await enqueueChildMessage(child, parent, PRIVATE_TEXT);
    await enqueueChildMessage(child, parent, "second");
    idleSince("2026-01-02T09:59:00Z");
    vi.spyOn(fs, "rename").mockRejectedValueOnce(Object.assign(new Error("full"), { code: "ENOSPC" }));
    await deliverQueuedMessages();
    at("2026-01-02T10:00:02.000Z");
    await deliverQueuedMessages();
    expect(pasteToSession).toHaveBeenCalledTimes(1);
    // The retry pass does not paste the next one on the idle from before the first paste.
    expect(await listChildMessages(child.id, parent)).toEqual([
      expect.objectContaining({ status: "delivered", deliveredAt: "2026-01-02T10:00:00.000Z" }),
      expect.objectContaining({ status: "queued" }),
    ]);
  });

  it("keeps the text private: 0600 file, removed once finished, never listed or logged", async () => {
    const spies = (["log", "info", "warn", "error"] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => undefined));
    vi.mocked(pasteToSession).mockResolvedValue({ submitted: false });
    await enqueueChildMessage(child, parent, PRIVATE_TEXT);
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    expect(JSON.stringify(await listChildMessages(child.id, parent))).not.toContain(PRIVATE_TEXT);
    idleSince("2026-01-02T09:59:00Z");
    await deliverQueuedMessages();
    expect(await fs.readFile(file, "utf8")).not.toContain(PRIVATE_TEXT);
    expect(JSON.stringify(spies.flatMap((spy) => spy.mock.calls))).not.toContain(PRIVATE_TEXT);
  });

  it("moves a corrupt file aside without logging its content", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await fs.writeFile(file, `{"messages": "${PRIVATE_TEXT}`);
    await enqueueChildMessage(child, parent, "next");
    expect(await statuses()).toEqual(["queued"]);
    expect((await fs.readdir(folder)).some((name) => name.includes("corrupt"))).toBe(true);
    expect(JSON.stringify(error.mock.calls)).not.toContain(PRIVATE_TEXT);
  });

  it("refuses a message over the queue limit of one child", async () => {
    for (let index = 0; index < 50; index += 1) await enqueueChildMessage(child, parent, "x");
    await expect(enqueueChildMessage(child, parent, "x")).rejects.toThrow(/50/);
  });

  it("shows a parent only its own records", async () => {
    await enqueueChildMessage(child, parent, PRIVATE_TEXT);
    expect(await listChildMessages(child.id, { ...parent, id: "orch0002" })).toEqual([]);
    expect(await listChildMessages(child.id, { ...parent, createdAt: "2026-01-05T00:00:00.000Z" })).toEqual([]);
  });
});
