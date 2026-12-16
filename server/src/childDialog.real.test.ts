import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DashboardState, InstanceRecord } from "./types";

const world = vi.hoisted(() => ({ instances: [] as unknown[], paneJobPid: 0 }));
vi.mock("./store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./store")>()),
  loadState: vi.fn(async () => ({ instances: world.instances }) as unknown as DashboardState),
}));
// The worst case for the paste: a report that says idle while a dialog is on screen.
vi.mock("./agentState", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./agentState")>()),
  readAgentStateFile: vi.fn(async () =>
    JSON.stringify({ state: "idle", updatedAt: new Date().toISOString(), paneJobPid: world.paneJobPid })),
}));

import { probePaneAgent, resolveAgentStates } from "./agentState";
import { _resetChildMessageDeliveryForTests, _useChildMessageFileForTests, deliverQueuedMessages, enqueueChildMessage, listChildMessages } from "./childMessage";
import { capturePane, getOriginalPaneId, killSession } from "./tmux";

const execFileAsync = promisify(execFile);

describe("a child that opens with an onboarding dialog (real tmux)", () => {
  const parent = {
    id: "orch0001", createdAt: "2026-01-01T00:00:00.000Z", tmuxSession: "ccdash-real-orch", provider: "claude",
    orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7 } },
  } as InstanceRecord;
  const child = {
    id: "kid00001", createdAt: "2026-01-01T00:00:01.000Z", tmuxSession: "ccdash-real-dialog-kid", parentId: "orch0001", provider: "claude",
  } as InstanceRecord;
  const previous: Record<string, string | undefined> = {};
  let folder: string;

  // A private tmux server, as in tmux.real.test.ts.
  beforeAll(async () => {
    folder = await fs.mkdtemp(path.join(os.tmpdir(), "ccdash-dialog-test-"));
    for (const name of ["TMUX_TMPDIR", "TMUX", "TMUX_PANE"]) {
      previous[name] = process.env[name];
      delete process.env[name];
    }
    process.env.TMUX_TMPDIR = folder;
    // The process probe looks for a process called claude. It shows the trust dialog and keeps what is typed.
    const screen: string = path.join(import.meta.dirname, "fixtures/screens/trust-dialog.txt");
    await fs.writeFile(
      path.join(folder, "claude.c"),
      `#include <stdio.h>\nint main(void){FILE*s=fopen("${screen}","r");int c;while((c=fgetc(s))!=EOF)putchar(c);fflush(stdout);FILE*o=fopen("${folder}/typed","a");while((c=getchar())!=EOF){fputc(c,o);fflush(o);}return 0;}\n`
    );
    await execFileAsync("cc", ["-o", path.join(folder, "claude"), path.join(folder, "claude.c")]);
    await execFileAsync("tmux", ["new-session", "-d", "-s", child.tmuxSession, "-x", "100", "-y", "30", path.join(folder, "claude")]);
    _useChildMessageFileForTests(path.join(folder, "child-messages.json"));
    _resetChildMessageDeliveryForTests();
    world.instances = [parent, child];
  }, 60_000);

  afterAll(async () => {
    await killSession(child.tmuxSession).catch(() => undefined);
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await fs.rm(folder, { recursive: true, force: true });
  });

  it("is blocked_by_dialog and gets nothing typed into it", async () => {
    const resolve = async () =>
      (await resolveAgentStates([parent, child], {
        readState: async () => null,
        findAgent: (instance) => probePaneAgent(instance, { bypassCache: true }),
        readScreen: async (instance) => capturePane(await getOriginalPaneId(instance.tmuxSession), 0),
      }))[child.id];
    await expect.poll(resolve, { timeout: 15_000 }).toMatchObject({
      childState: "blocked_by_dialog", agent: "running", dialog: "Accessing workspace:",
    });
    const found = await probePaneAgent(child, { bypassCache: true });
    world.paneJobPid = found.kind === "agent" ? found.paneJobPid : 0;

    await enqueueChildMessage(child, parent, "do the work");
    await deliverQueuedMessages();
    expect(await listChildMessages(child.id, parent)).toEqual([expect.objectContaining({ status: "queued" })]);
    expect(await fs.readFile(path.join(folder, "typed"), "utf8").catch(() => "")).toBe("");
  });
});
