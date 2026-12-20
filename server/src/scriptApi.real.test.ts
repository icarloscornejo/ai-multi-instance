import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createScriptSender, defaultScriptDeps } from "./scriptApi";
import { capturePane, getOriginalPaneId, killSession } from "./tmux";
import type { InstanceRecord } from "./types";

const execFileAsync = promisify(execFile);

// A private tmux server as in childMessage.real.test.ts; only the agent state is faked.
describe("script sender (real tmux)", () => {
  const target = { id: "scrpt001", label: "Future", tmuxSession: "ccdash-real-script", provider: "claude" } as InstanceRecord;
  const previous: Record<string, string | undefined> = {};
  let folder: string;
  let received: string;

  beforeAll(async () => {
    folder = await fs.mkdtemp(path.join(os.tmpdir(), "ccdash-script-test-"));
    for (const name of ["TMUX_TMPDIR", "TMUX", "TMUX_PANE"]) {
      previous[name] = process.env[name];
      delete process.env[name];
    }
    process.env.TMUX_TMPDIR = folder;
    received = path.join(folder, "received.txt");
    await execFileAsync("tmux", [
      "new-session", "-d", "-s", target.tmuxSession, "-x", "80", "-y", "24",
      `bash -c 'while IFS= read -r line; do printf "%s\\n" "$line" >> "${received}"; done'`,
    ]);
  });

  afterAll(async () => {
    await killSession(target.tmuxSession).catch(() => undefined);
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await fs.rm(folder, { recursive: true, force: true });
  });

  it("types hola and Enter, and reads it back from the pane and the program", async () => {
    const sender = createScriptSender({ ...defaultScriptDeps, agentState: async () => ({ state: "idle", updatedAt: new Date().toISOString() }) });
    const answer = await sender.send(target, { text: "hola", enter: false });
    expect(answer.body).toEqual({ ok: true, action: "send", typed: { chars: 4, enter: false } });
    const pane: string = await getOriginalPaneId(target.tmuxSession);
    await expect.poll(() => capturePane(pane, 5)).toContain("hola");
    expect(await fs.readFile(received, "utf8").catch(() => "")).toBe("");
    await sender.press(target, "Enter");
    await expect.poll(() => fs.readFile(received, "utf8").catch(() => "")).toBe("hola\n");
  });
});
