import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const watcher: string = fileURLToPath(new URL("../orchestrator-plugin/skills/orchestrator/watch.mjs", import.meta.url));
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

// A fake `mi` that answers each call with the next of the given lists, then repeats the last one.
async function watch(lists: object[][], args: string[] = []): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ai-mi-watch-"));
  directories.push(directory);
  await Promise.all(lists.map((list, call) => fs.writeFile(path.join(directory, `${call}.json`), JSON.stringify(list))));
  await fs.writeFile(
    path.join(directory, "mi"),
    `#!/bin/bash\ncalls=$(cat "${directory}/calls" 2>/dev/null || echo 0)\necho $((calls + 1)) > "${directory}/calls"\n` +
      `[ -f "${directory}/$calls.json" ] || calls=${lists.length - 1}\ncat "${directory}/$calls.json"\n`,
  );
  await fs.chmod(path.join(directory, "mi"), 0o755);
  return execFileSync(process.execPath, [watcher, ...args], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${directory}:${process.env.PATH}`, MI_WATCH_POLL_MS: "1" },
    timeout: 10_000,
  });
}

const child = (id: string, state: string, session = "present") => ({ id, label: `APP-${id}`, state, session });

describe("watching children", () => {
  it("waits while they work and reports the one that delivered", async () => {
    expect(await watch([[child("1", "working")], [child("1", "delivered"), child("2", "working")]])).toBe("1 APP-1 delivered\n");
  });

  it("reports a state only when it shows twice in a row, so a passing one is ignored", async () => {
    const output = await watch([[child("1", "delivered")], [child("1", "working")], [child("1", "idle")], [child("1", "idle")]]);

    expect(output).toBe("1 APP-1 idle\n");
  });

  it("skips the ids it is given and reports a lost session", async () => {
    const output = await watch([[child("1", "waiting"), child("2", "unknown", "absent")]], ["1"]);

    expect(output).toBe("2 APP-2 absent\n");
  });

  it("ends when there is nothing to watch", async () => {
    expect(await watch([[]])).toBe("no children to watch\n");
  });
});
