import type { OrchestratorConfig } from "./types";

// What the four inputs hold while the person types.
export interface OrchestratorDraft {
  jiraProjects: string;
  maxChildren: string;
  idleThresholdMinutes: string;
  historyRetentionDays: string;
}

export function draftFromConfig(config?: OrchestratorConfig): OrchestratorDraft {
  return {
    jiraProjects: (config?.jiraProjects ?? []).join(", "),
    maxChildren: config?.maxChildren === undefined ? "" : String(config.maxChildren),
    idleThresholdMinutes: String(config?.idleThresholdMinutes ?? 10),
    historyRetentionDays: String(config?.historyRetentionDays ?? 30),
  };
}

// Same bounds as isValidOrchestrator in server/src/store.ts, which stays the authority.
export function parseOrchestratorDraft(draft: OrchestratorDraft): { config: OrchestratorConfig } | { error: string } {
  const inRange = (text: string, max: number): number | null => {
    const value: number = Number(text.trim());
    return /^\d+$/.test(text.trim()) && value >= 1 && value <= max ? value : null;
  };
  const jiraProjects: string[] = draft.jiraProjects.split(/[\s,]+/).filter((key) => key !== "");
  if (jiraProjects.length > 50 || !jiraProjects.every((key) => /^[A-Za-z][A-Za-z0-9_]{0,19}$/.test(key))) {
    return { error: "Jira projects must be up to 50 project keys, such as ABC." };
  }
  const maxChildren: number | null = inRange(draft.maxChildren, 100);
  if (draft.maxChildren.trim() !== "" && maxChildren === null) return { error: "Max children must be empty or from 1 to 100." };
  const idleThresholdMinutes: number | null = inRange(draft.idleThresholdMinutes, 1440);
  if (idleThresholdMinutes === null) return { error: "Idle threshold must be from 1 to 1440 minutes." };
  const historyRetentionDays: number | null = inRange(draft.historyRetentionDays, 365);
  if (historyRetentionDays === null) return { error: "History retention must be from 1 to 365 days." };
  return {
    config: {
      idleThresholdMinutes,
      historyRetentionDays,
      ...(maxChildren === null ? {} : { maxChildren }),
      ...(jiraProjects.length === 0 ? {} : { jiraProjects }),
    },
  };
}
