import { useState } from "react";
import { draftFromConfig, parseOrchestratorDraft, type OrchestratorDraft } from "../orchestratorConfig";
import type { OrchestratorConfig } from "../types";
import { btnSecondary, errorTextClassName, fieldLabelClassName, inputClassName } from "../ui";

const FIELDS: { key: keyof OrchestratorDraft; label: string; placeholder?: string }[] = [
  { key: "jiraProjects", label: "Jira projects", placeholder: "Optional, e.g. ABC, XYZ" },
  { key: "maxChildren", label: "Max children", placeholder: "No limit" },
  { key: "idleThresholdMinutes", label: "Idle threshold (minutes)" },
  { key: "historyRetentionDays", label: "History retention (days)" },
];

// The editable config of an existing orchestrator. There is no control for the mark itself.
// The caller keys it by instance and stored values, so a new one starts the draft over.
export function OrchestratorSettings({ config, onSave }: { config: OrchestratorConfig; onSave: (config: OrchestratorConfig) => void }) {
  const [draft, setDraft] = useState<OrchestratorDraft>(() => draftFromConfig(config));
  const parsed = parseOrchestratorDraft(draft);
  const unchanged: boolean = JSON.stringify(draft) === JSON.stringify(draftFromConfig(config));
  return (
    <div className="flex flex-col gap-[10px]">
      <OrchestratorFields draft={draft} onChange={setDraft} />
      {"error" in parsed && <div className={errorTextClassName}>{parsed.error}</div>}
      <button
        type="button"
        className={`${btnSecondary} self-start`}
        disabled={unchanged || "error" in parsed}
        onClick={() => "config" in parsed && onSave(parsed.config)}
      >
        Save orchestrator
      </button>
    </div>
  );
}

// Shared by New Instance and the orchestrator's settings, so both offer exactly the same fields.
export function OrchestratorFields({ draft, onChange }: { draft: OrchestratorDraft; onChange: (draft: OrchestratorDraft) => void }) {
  return (
    <div className="flex flex-col gap-[10px]">
      {FIELDS.map((field) => (
        <label key={field.key} className="block">
          <span className={fieldLabelClassName}>{field.label}</span>
          <input
            className={inputClassName}
            inputMode={field.key === "jiraProjects" ? "text" : "numeric"}
            value={draft[field.key]}
            placeholder={field.placeholder}
            onChange={(event) => onChange({ ...draft, [field.key]: event.target.value })}
          />
        </label>
      ))}
    </div>
  );
}
