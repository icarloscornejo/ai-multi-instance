import { describe, expect, it } from "vitest";
import { draftFromConfig, parseOrchestratorDraft } from "./orchestratorConfig";

describe("orchestrator draft", () => {
  it("starts with a 10 minute threshold, 30 days of retention and the optional fields empty", () => {
    expect(draftFromConfig()).toEqual({ jiraProjects: "", maxChildren: "", idleThresholdMinutes: "10", historyRetentionDays: "30" });
    expect(parseOrchestratorDraft(draftFromConfig())).toEqual({ config: { idleThresholdMinutes: 10, historyRetentionDays: 30 } });
  });

  it("round trips a full config and splits Jira keys on commas or spaces", () => {
    const config = { idleThresholdMinutes: 5, historyRetentionDays: 7, maxChildren: 3, jiraProjects: ["MI", "ACT"] };
    expect(parseOrchestratorDraft(draftFromConfig(config))).toEqual({ config });
    expect(parseOrchestratorDraft({ ...draftFromConfig(), jiraProjects: " MI  ACT, " })).toMatchObject({ config: { jiraProjects: ["MI", "ACT"] } });
  });

  it("names the field that is out of range or malformed", () => {
    const cases: [Partial<ReturnType<typeof draftFromConfig>>, RegExp][] = [
      [{ maxChildren: "0" }, /Max children/],
      [{ maxChildren: "101" }, /Max children/],
      [{ idleThresholdMinutes: "" }, /Idle threshold/],
      [{ idleThresholdMinutes: "1.5" }, /Idle threshold/],
      [{ historyRetentionDays: "366" }, /retention/i],
      [{ jiraProjects: "MI, 1BAD" }, /Jira/],
    ];
    for (const [change, message] of cases) {
      const parsed = parseOrchestratorDraft({ ...draftFromConfig(), ...change });
      expect("error" in parsed && parsed.error, JSON.stringify(change)).toMatch(message);
    }
  });
});
