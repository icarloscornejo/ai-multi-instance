import { useEffect, useState } from "react";
import { api, ApiError, type LaunchEvent } from "../api";
import { applyLaunchEvent, type LaunchStepView } from "../launchSteps";
import type { AgentProvider, BranchAction, CreateInstancePayload, Instance, LocationBranches, LocationInfo } from "../types";
import { Modal } from "./Modal";
import { BranchSearchModal, type SourceSelection } from "./BranchSearchModal";
import { ResumeSessionModal } from "./ResumeSessionModal";
import { btnPrimary, btnSecondary, errorTextClassName, fieldLabelClassName, hintTextClassName, inputClassName } from "../ui";
import { GEMINI_MISSING, previewCommand, PROVIDER_OPTIONS } from "../providerOptions";
import { draftFromConfig, parseOrchestratorDraft } from "../orchestratorConfig";

const EFFORT_OPTIONS: { value: string; label: string }[] = [
  { value: "", label: "Default" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "Extra high" },
  { value: "max", label: "Max" },
];

const defaultModel = (provider: AgentProvider): string => (provider === "claude" ? "opusplan" : "");
const defaultEffort = (provider: AgentProvider): string => (provider === "claude" ? "high" : "");

const checkLabelClassName: string = "flex items-center gap-[9px] text-[13px] leading-[24px] text-txt-primary";
const selectClassName: string = `${inputClassName} h-[36px]`;

interface NewInstanceModalProps {
  instances: Instance[];
  enabledProviders: AgentProvider[];
  geminiMissing?: boolean;
  onCreate: (payload: CreateInstancePayload, onProgress?: (event: LaunchEvent) => void) => Promise<void>;
  onClose: () => void;
}

function formatStepDuration(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

function describeBranch(branchInfo: LocationBranches, branchAction: BranchAction | null): string {
  if (branchAction !== null) {
    return branchAction.type === "create" ? `${branchAction.branch} (new)` : branchAction.branch;
  }
  return branchInfo.currentBranch ?? "";
}

export function NewInstanceModal({ instances, enabledProviders, geminiMissing = false, onCreate, onClose }: NewInstanceModalProps) {
  const visibleProviders = PROVIDER_OPTIONS.filter((option) => enabledProviders.includes(option.value));
  const initialProvider: AgentProvider = enabledProviders[0] ?? "claude";

  const [locations, setLocations] = useState<LocationInfo[] | null>(null);
  const [locationPath, setLocationPath] = useState<string>("");
  // Null until the user types: until then the name follows the source folder
  const [typedLabel, setTypedLabel] = useState<string | null>(null);
  const [provider, setProvider] = useState<AgentProvider>(initialProvider);
  // Empty means the default: the server picks the provider's executable and the CLI its own model
  const [command, setCommand] = useState<string>("");
  const [model, setModel] = useState<string>(defaultModel(initialProvider));
  const [effort, setEffort] = useState<string>(defaultEffort(initialProvider));
  const [shellOnly, setShellOnly] = useState<boolean>(false);
  const [isOrchestrator, setIsOrchestrator] = useState<boolean>(false);
  // A shell has no agent to orchestrate with, so the option is ignored there. The orchestrator
  // settings are not shown: every orchestrator starts with the defaults.
  const orchestrator = isOrchestrator && !shellOnly ? parseOrchestratorDraft(draftFromConfig()) : null;
  const orchestratorInvalid: boolean = orchestrator !== null && "error" in orchestrator;
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [launchSteps, setLaunchSteps] = useState<LaunchStepView[]>([]);

  const [branchInfo, setBranchInfo] = useState<LocationBranches | null>(null);
  const [branchAction, setBranchAction] = useState<BranchAction | null>(null);
  const [sourcePickerOpen, setSourcePickerOpen] = useState<boolean>(false);
  const [pendingAction, setPendingAction] = useState<BranchAction | null>(null);
  const [resumePromptOpen, setResumePromptOpen] = useState<boolean>(false);

  useEffect(() => {
    api
      .listLocations()
      .then((loadedLocations) => {
        setLocations(loadedLocations);
        setLocationPath(loadedLocations[0]?.path ?? "");
      })
      .catch(() => setLocations([]));
  }, []);

  useEffect(() => {
    setBranchAction(null);
    if (locationPath === "") {
      setBranchInfo(null);
      return;
    }
    api
      .getLocationBranches(locationPath)
      .then((info) => {
        setBranchInfo(info);
        setPendingAction((currentPendingAction) => {
          if (currentPendingAction !== null) {
            if (currentPendingAction.type === "create") {
              setBranchAction(currentPendingAction);
            } else {
              setBranchAction(
                currentPendingAction.branch === info.currentBranch ? null : currentPendingAction
              );
            }
          }
          return null;
        });
      })
      .catch(() => {
        setBranchInfo(null);
        setPendingAction(null);
      });
  }, [locationPath]);

  const handleSourceSelect = (selection: SourceSelection): void => {
    if (selection.branch === null) {
      setPendingAction(null);
      setLocationPath(selection.location.path);
      return;
    }
    const action: BranchAction =
      selection.create !== undefined
        ? { type: "create", branch: selection.branch, baseBranch: selection.create.baseBranch }
        : { type: "checkout", branch: selection.branch };
    if (selection.location.path === locationPath) {
      setBranchAction(action.type === "checkout" && action.branch === branchInfo?.currentBranch ? null : action);
      return;
    }
    setPendingAction(action);
    setLocationPath(selection.location.path);
  };

  const currentLocation: LocationInfo | undefined = (locations ?? []).find(
    (location) => location.path === locationPath
  );
  const label: string = typedLabel ?? currentLocation?.folderName ?? "";
  const trimmedLabel: string = label.trim();
  const nameTaken: boolean = instances.some(
    (existing) => existing.locationPath === locationPath && existing.label === trimmedLabel
  );

  // Only a custom agent has no default executable to fall back to
  const commandMissing: boolean = !shellOnly && provider === "custom" && command.trim() === "";
  // An executable of the user's own may well be there.
  const notAvailable: boolean = !shellOnly && provider === "gemini" && geminiMissing && command.trim() === "";

  const launchInstance = async (resumeSession?: boolean): Promise<void> => {
    setSubmitting(true);
    setErrorMessage(null);
    setLaunchSteps([]);
    try {
      await onCreate(
        {
          locationPath: locationPath.trim(),
          label: trimmedLabel,
          provider,
          command: shellOnly ? undefined : command.trim() === "" ? undefined : command.trim(),
          model: shellOnly ? undefined : model === "" ? undefined : model,
          effort: shellOnly ? undefined : effort === "" ? undefined : effort,
          branchAction: branchAction ?? undefined,
          shellOnly: shellOnly || undefined,
          resumeSession,
          orchestrator: orchestrator !== null && "config" in orchestrator ? orchestrator : undefined,
        },
        (event) => setLaunchSteps((previousSteps) => applyLaunchEvent(previousSteps, event))
      );
    } catch (error) {
      setErrorMessage(error instanceof ApiError ? error.message : "Unexpected error creating the instance.");
      setSubmitting(false);
    }
  };

  const handleResumeChoice = (resumeSession: boolean): void => {
    setResumePromptOpen(false);
    void launchInstance(resumeSession);
  };

  const handleSubmit = async (): Promise<void> => {
    if (
      locationPath.trim() === "" ||
      trimmedLabel === "" ||
      nameTaken ||
      submitting ||
      orchestratorInvalid ||
      commandMissing
    ) {
      return;
    }
    if (shellOnly) {
      await launchInstance();
      return;
    }
    setSubmitting(true);
    try {
      const { hasSession } = await api.getResumableSession(provider, locationPath.trim(), trimmedLabel);
      if (hasSession) {
        setSubmitting(false);
        setResumePromptOpen(true);
        return;
      }
    } catch {
      // Couldn't check for a resumable session; fall through and launch fresh as usual
    }
    await launchInstance();
  };

  const noLocations: boolean = locations !== null && locations.length === 0;
  const launchPreview: string = shellOnly ? "$SHELL" : previewCommand(provider, command, model, effort);
  const sourceLabel: string =
    branchInfo?.isGitRepo === true ? describeBranch(branchInfo, branchAction) : currentLocation?.folderName ?? "";
  const sourceSublabel: string =
    branchInfo?.isGitRepo === true ? currentLocation?.folderName ?? "" : "not a git repository";

  return (
    <>
      <Modal
        title="New instance"
        onClose={onClose}
        dismissable={!submitting}
      >
        <form
          className="flex flex-col gap-[10px]"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSubmit();
          }}
        >
        <div>
          <label className={fieldLabelClassName}>Source</label>
          <button
            type="button"
            onClick={() => setSourcePickerOpen(true)}
            disabled={locations === null || noLocations}
            className="flex w-full flex-col gap-[2px] rounded-sm border border-txt-dim bg-app px-[11px] py-[9px] text-left disabled:opacity-50"
          >
            <span className="flex items-center justify-between">
              <span className="font-mono text-[12.5px] font-semibold text-txt-bright">{sourceLabel}</span>
              <span className="flex items-center gap-[3px] text-[11px] text-txt-secondary">
                Change
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="h-[10px] w-[10px]"
                >
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </span>
            </span>
            <span className="text-[11px] text-txt-secondary">{sourceSublabel}</span>
          </button>
          {noLocations && <div className={hintTextClassName}>No locations configured. Add them from Settings.</div>}
        </div>

        <div>
          <label className={fieldLabelClassName} htmlFor="new-instance-name">Name</label>
          <input
            id="new-instance-name"
            className={inputClassName}
            value={label}
            placeholder="Session name"
            autoFocus
            aria-invalid={nameTaken}
            onChange={(event) => setTypedLabel(event.target.value)}
          />
        </div>

        {visibleProviders.length > 1 && (
          <div>
            <label className={fieldLabelClassName} htmlFor="new-instance-agent">Agent</label>
            <select
              id="new-instance-agent"
              className={selectClassName}
              value={provider}
              disabled={shellOnly}
              onChange={(event) => {
                const nextProvider = event.target.value as AgentProvider;
                setProvider(nextProvider);
                setCommand("");
                setModel(defaultModel(nextProvider));
                setEffort(defaultEffort(nextProvider));
              }}
            >
              {visibleProviders.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                  {option.value === "gemini" && geminiMissing ? " (not available)" : ""}
                </option>
              ))}
            </select>
          </div>
        )}

        <label className={checkLabelClassName}>
          <input type="checkbox" checked={shellOnly} onChange={(event) => setShellOnly(event.target.checked)} />
          Open shell only
        </label>

        <label className={checkLabelClassName}>
          <input type="checkbox" checked={isOrchestrator && !shellOnly} disabled={shellOnly} onChange={(event) => setIsOrchestrator(event.target.checked)} />
          Orchestrator
        </label>

        {!shellOnly && (
          // A custom agent needs its command to launch, so its options cannot start folded
          <details open={provider === "custom" ? true : undefined}>
            <summary className="cursor-pointer text-[13px] leading-[normal] text-txt-primary">Advanced launch options</summary>
            <div className="mt-[12px] flex flex-col gap-[10px]">
              <div>
                <label className={fieldLabelClassName} htmlFor="new-instance-command">{provider === "custom" ? "Command" : "Executable"}</label>
                <input
                  id="new-instance-command"
                  className={inputClassName}
                  value={command}
                  placeholder={provider === "custom" ? "your-cli --interactive" : "Default"}
                  onChange={(event) => setCommand(event.target.value)}
                />
                {provider === "custom" && (
                  <div className={hintTextClassName}>Executed exactly as entered; AI Multi-Instance will not add flags.</div>
                )}
              </div>
              {provider !== "custom" && (
                <div>
                  <label className={fieldLabelClassName} htmlFor="new-instance-model">Model (optional)</label>
                  <input
                    id="new-instance-model"
                    className={inputClassName}
                    value={model}
                    placeholder="Provider default"
                    onChange={(event) => setModel(event.target.value)}
                  />
                </div>
              )}
              {provider === "claude" && (
                <div>
                  <label className={fieldLabelClassName} htmlFor="new-instance-effort">Effort</label>
                  <select
                    id="new-instance-effort"
                    className={selectClassName}
                    value={effort}
                    onChange={(event) => setEffort(event.target.value)}
                  >
                    {EFFORT_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          </details>
        )}

        <div>
          <div className={fieldLabelClassName}>Launch preview</div>
          <pre
            data-testid="launch-preview"
            className="m-0 whitespace-pre-wrap break-all rounded-sm border border-border bg-raised p-[12px] font-mono text-[12px] leading-[1.65] text-txt-primary"
          >
            {launchPreview}
          </pre>
        </div>

        {nameTaken && !submitting && (
          <div role="alert" className={`${errorTextClassName} leading-[normal]`}>An instance with that name already exists.</div>
        )}

        {launchSteps.length > 0 && (
          <ol className="flex flex-col gap-[6px] border-t border-border pt-[12px]">
            {launchSteps.map((step) => (
              <li key={step.id} className="flex items-start gap-[8px] text-[11.5px]">
                <span className="mt-[1px] flex h-[13px] w-[13px] shrink-0 items-center justify-center">
                  {step.status === "running" && <span className="spinner h-[11px] w-[11px]" />}
                  {step.status === "done" && <span className="text-diff-added">✓</span>}
                  {step.status === "warning" && <span className="text-status-warn">!</span>}
                  {step.status === "failed" && <span className="text-diff-removed">✗</span>}
                </span>
                <span className="flex-1">
                  <span className={step.status === "failed" ? "text-diff-removed" : "text-txt-body"}>
                    {step.label}
                  </span>
                  {step.message !== undefined && (
                    <span className="mt-[2px] block text-txt-secondary">{step.message}</span>
                  )}
                </span>
                {step.status === "done" && step.ms !== undefined && (
                  <span className="shrink-0 font-mono text-[10.5px] text-txt-secondary">
                    {formatStepDuration(step.ms)}
                  </span>
                )}
              </li>
            ))}
          </ol>
        )}

        {notAvailable && <div className={errorTextClassName}>{GEMINI_MISSING}</div>}
        {errorMessage !== null && <div className={errorTextClassName}>{errorMessage}</div>}

        <div className="flex items-center justify-between gap-[10px]">
          <button type="button" onClick={onClose} disabled={submitting} className={btnSecondary}>
            Cancel
          </button>
          <button
            type="submit"
            disabled={
              locationPath.trim() === "" ||
              trimmedLabel === "" ||
              nameTaken ||
              submitting ||
              noLocations ||
              orchestratorInvalid ||
              commandMissing ||
              notAvailable
            }
            title={noLocations ? "No locations configured" : undefined}
            className={btnPrimary}
          >
            {submitting ? "Preparing session…" : "Launch"}
          </button>
        </div>
        </form>
      </Modal>

      {sourcePickerOpen && locations !== null && (
        <BranchSearchModal
          locations={locations}
          onSelect={handleSourceSelect}
          onClose={() => setSourcePickerOpen(false)}
        />
      )}

      {resumePromptOpen && (
        <ResumeSessionModal
          label={trimmedLabel}
          onChoose={handleResumeChoice}
          onClose={() => setResumePromptOpen(false)}
        />
      )}
    </>
  );
}
