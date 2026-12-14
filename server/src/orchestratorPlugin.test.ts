import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const pluginDirectory: string = fileURLToPath(new URL("../orchestrator-plugin", import.meta.url));
const read = (file: string): string => readFileSync(`${pluginDirectory}/${file}`, "utf8");
const skill = (): string => read("skills/orchestrator/SKILL.md");

describe("orchestrator plugin", () => {
  it("prints the whole playbook into the session when it starts", () => {
    const hooks = JSON.parse(read("hooks/hooks.json")) as { hooks: { SessionStart: { hooks: { command: string }[] }[] } };
    const command: string = hooks.hooks.SessionStart[0].hooks[0].command;

    const printed: string = execFileSync("sh", ["-c", command], {
      encoding: "utf8",
      env: { ...process.env, CLAUDE_PLUGIN_ROOT: pluginDirectory },
    });

    expect(printed).toBe(skill());
  });

  // Claude Code saves hook output over 10,000 characters to a file instead of showing it.
  it("fits in the hook output limit", () => {
    expect(skill().length).toBeLessThan(10_000);
  });

  it("is versioned with MI", () => {
    const manifest = JSON.parse(read(".claude-plugin/plugin.json")) as { version: string };
    const serverPackage = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

    expect(manifest.version).toBe(serverPackage.version);
  });

  it("ships a run rules template drvr can fill", () => {
    expect(read("skills/orchestrator/run-rules.md")).toContain("{KEY}");
  });
});
