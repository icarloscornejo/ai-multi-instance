import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildProviderLaunchCommand, PROVIDERS, quoteForShell, sessionKeyFor } from "./providers";
import type { AgentProvider, InstanceRecord } from "./types";
import { eachRow } from "../../test-support/eachRow";

function instance(provider: AgentProvider, overrides: Partial<InstanceRecord> = {}): InstanceRecord {
  return {
    id: "instance-1",
    label: "My Agent",
    locationPath: "/tmp/project with space",
    tmuxSession: "ccdash-instance-1",
    provider,
    command: provider === "cursor" ? "agent" : provider,
    model: "test-model",
    effort: provider === "claude" ? "high" : null,
    fontSize: 13,
    createdAt: "2026-07-17T00:00:00.000Z",
    ...overrides,
  };
}

describe("the agy launch command", () => {
  it("passes its status line, the conversation to resume, the model and the effort", () => {
    const command = buildProviderLaunchCommand(instance("gemini", { command: "agy", effort: "low" }), "conv-1234-5678");
    expect(command).toContain("AI_MULTI_INSTANCE_ID='instance-1' 'agy' --settings '");
    expect(command).toContain("dashboard-gemini-statusline.mjs");
    expect(command).toContain('"stack_with_default":true');
    expect(command).toContain("--conversation 'conv-1234-5678' --model 'test-model' --effort 'low'");
  });
});

const HOOK_EVENTS = [
  "PermissionRequest",
  "Notification",
  "PreToolUse",
  "UserPromptSubmit",
  "PostToolUse",
  "PostToolUseFailure",
  "Stop",
  "StopFailure",
  "SessionStart",
  "SessionEnd",
  "SubagentStart",
  "SubagentStop",
];

// The --settings value as the shell hands it to claude: run through the shell's own un-quoting.
function injectedSettings(command: string): { hooks: Record<string, { matcher?: string; hooks: Record<string, unknown>[] }[]> } & Record<string, unknown> {
  const quoted: string | undefined = /--settings ('(?:[^']|'\\'')*')/.exec(command)?.[1];
  expect(quoted).toBeDefined();
  return JSON.parse(execSync(`printf %s ${quoted}`, { encoding: "utf8" }));
}

describe("provider launch commands", () => {
  it("injects the agent state hooks through --settings for Claude", () => {
    const settings = injectedSettings(buildProviderLaunchCommand(instance("claude")));

    expect(Object.keys(settings.hooks).sort()).toEqual([...HOOK_EVENTS].sort());
    const scriptPath: string = (settings.hooks.Stop[0].hooks[0] as { command: string }).command;
    expect(path.isAbsolute(scriptPath)).toBe(true);
    expect(path.basename(scriptPath)).toBe("dashboard-agent-state.sh");
    for (const eventName of HOOK_EVENTS) {
      const groups = settings.hooks[eventName];
      expect(groups).toHaveLength(1);
      // A permission request also gets the hook that waits for an answer from MI.
      const waiting = { type: "command", command: path.join(path.dirname(scriptPath), "dashboard-permission.sh"), timeout: 310 };
      expect(groups[0].hooks).toEqual([{ type: "command", command: scriptPath, timeout: 5 }, ...(eventName === "PermissionRequest" ? [waiting] : [])]);
      // only PreToolUse is narrowed to one tool
      if (eventName === "PreToolUse") expect(groups[0].matcher).toBe("AskUserQuestion");
      else expect(groups[0].matcher).toBeUndefined();
    }
    expect(settings.statusLine).toBeDefined();
  });

  it("injects no hooks for <row> (every row)", () => eachRow(["codex", "cursor"] as const, (provider) => {
    const command = buildProviderLaunchCommand(instance(provider));
    expect(command).not.toContain("hooks");
    expect(command).not.toContain("dashboard-agent-state.sh");
  }));

  it("injects no hooks into a custom command", () => {
    const custom = "my-cli --flag";
    expect(buildProviderLaunchCommand(instance("custom", { command: custom, model: null }))).not.toContain("dashboard-agent-state.sh");
  });

  it("adds only Claude-specific flags to Claude", () => {
    const command = buildProviderLaunchCommand(instance("claude"), "claude-session");
    expect(command).toContain("'claude' --resume 'claude-session'");
    expect(command).toContain("--settings");
    expect(command).toContain("-n 'My Agent'");
    expect(command).toContain("--effort 'high'");
  });

  it("uses the Codex resume subcommand without Claude flags", () => {
    const command = buildProviderLaunchCommand(instance("codex"), "codex-session");
    expect(command).toContain("scripts/shims/codex' resume 'codex-session' --model 'test-model'");
    expect(command).not.toContain("--settings");
    expect(command).not.toContain(" -n ");
    expect(command).not.toContain("--effort");
  });

  it("launches Codex through the shim by absolute path, passing the real executable, for fresh and resumed sessions", () => {
    // An absolute user-edited command must not bypass the shim (and with it the session watcher).
    const custom = instance("codex", { command: "/opt/homebrew/bin/codex" });
    for (const command of [buildProviderLaunchCommand(custom), buildProviderLaunchCommand(custom, "codex-session")]) {
      expect(command).toMatch(/^AI_MULTI_INSTANCE_ID='instance-1' AI_MULTI_REAL_CODEX='\/opt\/homebrew\/bin\/codex' '\/.*\/scripts\/shims\/codex'/);
      expect(command).not.toContain("codex-session-watcher");
    }
  });

  it("gives a Codex child its own rollout and effort, and leaves a session that is not a child as it was", () => {
    const child = buildProviderLaunchCommand(instance("codex", { parentId: "boss", effort: "low" }), "codex-session");
    expect(child).toContain("AI_MULTI_CODEX_OWN_ROLLOUT=1 ");
    expect(child).toContain("resume 'codex-session' --no-daemon -c check_for_update_on_startup=false --model 'test-model' -c 'model_reasoning_effort=low'");
    expect(buildProviderLaunchCommand(instance("codex"), "codex-session")).not.toMatch(/no-daemon|check_for_update|OWN_ROLLOUT|reasoning/);
  });

  it("builds a Codex command with no syntax errors", () => {
    expect(() => execSync(`zsh -n -c ${quoteForShell(buildProviderLaunchCommand(instance("codex")))}`)).not.toThrow();
  });

  it("resumes Cursor with its chat ID", () => {
    const command = buildProviderLaunchCommand(instance("cursor"), "cursor-chat");
    expect(command).toContain("'agent' --resume 'cursor-chat' --model 'test-model'");
    expect(command).not.toContain("--settings");
  });

  it("uses the Cursor launcher to allocate and persist a fresh chat", () => {
    const command = buildProviderLaunchCommand(instance("cursor"));
    expect(command).toContain("cursor-session-launcher.mjs");
    expect(command).toContain("AI_MULTI_INSTANCE_ID='instance-1'");
    expect(command).toContain("'agent' 'instance-1'");
  });

  it("exposes live metrics for Cursor", () => {
    expect(PROVIDERS.cursor.capabilities.liveMetrics).toBe(true);
  });

  it("returns a custom command byte-for-byte", () => {
    const custom = "my-cli --flag 'already quoted'";
    expect(buildProviderLaunchCommand(instance("custom", { command: custom, model: null }))).toBe(custom);
  });

  it("quotes shell values and namespaces session keys", () => {
    expect(quoteForShell("it's safe")).toBe("'it'\\''s safe'");
    expect(sessionKeyFor("codex", "/repo", "main")).toBe("codex::/repo::main");
  });
});

describe("orchestrator playbook", () => {
  const orchestrator = { config: { idleThresholdMinutes: 10, historyRetentionDays: 30 } };
  const pluginDirectory = (command: string): string | undefined => /--plugin-dir '([^']+)'/.exec(command)?.[1];

  it("loads MI's plugin into an orchestrator's session, fresh or resumed", () => {
    for (const sessionId of [undefined, "session-123"]) {
      const directory: string | undefined = pluginDirectory(buildProviderLaunchCommand(instance("claude", { orchestrator }), sessionId));

      expect(directory).toBeDefined();
      expect(existsSync(path.join(directory as string, ".claude-plugin", "plugin.json"))).toBe(true);
    }
  });

  it("loads nothing into any other instance, children included", () => {
    expect(buildProviderLaunchCommand(instance("claude"))).not.toContain("--plugin-dir");
    expect(buildProviderLaunchCommand(instance("claude", { parentId: "parent-1" }))).not.toContain("--plugin-dir");
  });
});
