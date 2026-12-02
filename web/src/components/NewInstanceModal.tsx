import { useEffect, useState } from "react";
import { api, ApiError, type LaunchEvent } from "../api";
import { applyLaunchEvent, type LaunchStepView } from "../launchSteps";
import type { AgentProvider, BranchAction, CreateInstancePayload, Instance, LocationBranches, LocationInfo } from "../types";
import { Modal } from "./Modal";
import { BranchSearchModal, type SourceSelection } from "./BranchSearchModal";
import { ResumeSessionModal } from "./ResumeSessionModal";
import { btnGhost, btnPrimary, errorTextClassName, fieldLabelClassName, hintTextClassName, inputClassName, inputErrorClassName } from "../ui";
import { previewCommand, PROVIDER_OPTIONS } from "../providerOptions";
import { draftFromConfig, parseOrchestratorDraft, type OrchestratorDraft } from "../orchestratorConfig";
import { OrchestratorFields } from "./OrchestratorFields";

const EFFORT_OPTIONS: { value: string; label: string }[] = [
  { value: "", label: "Default" },
  { value: "low", label: "low" },
  { value: "medium", label: "medium" },
  { value: "high", label: "high" },
  { value: "xhigh", label: "xhigh" },
  { value: "max", label: "max" },
];

interface NewInstanceModalProps {
  instances: Instance[];
  enabledProviders: AgentProvider[];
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

export function NewInstanceModal({ instances, enabledProviders, onCreate, onClose }: NewInstanceModalProps) {
  const visibleProviders = PROVIDER_OPTIONS.filter((option) => enabledProviders.includes(option.value));
  const initialProvider: AgentProvider = enabledProviders[0] ?? "claude";

  const [locations, setLocations] = useState<LocationInfo[] | null>(null);
  const [locationPath, setLocationPath] = useState<string>("");
  const [label, setLabel] = useState<string>("");
  const [labelEditedManually, setLabelEditedManually] = useState<boolean>(false);
  const [provider, setProvider] = useState<AgentProvider>(initialProvider);
  const [command, setCommand] = useState<string>(
    PROVIDER_OPTIONS.find((option) => option.value === initialProvider)?.command ?? ""
  );
  const [model, setModel] = useState<string>(initialProvider === "claude" ? "opusplan" : "");
  const [effort, setEffort] = useState<string>(initialProvider === "claude" ? "high" : "");
  const [shellOnly, setShellOnly] = useState<boolean>(false);
  const [isOrchestrator, setIsOrchestrator] = useState<boolean>(false);
  const [orchestratorDraft, setOrchestratorDraft] = useState<OrchestratorDraft>(() => draftFromConfig());
  // A shell has no agent to orchestrate with, so the option and its values are ignored there.
  const orchestrator = isOrchestrator && !shellOnly ? parseOrchestratorDraft(orchestratorDraft) : null;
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
        const firstLocation: LocationInfo | undefined = loadedLocations[0];
        setLocationPath(firstLocation?.path ?? "");
        if (!labelEditedManually) {
          setLabel(firstLocation?.folderName ?? "");
        }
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

  const handleLocationChange = (newLocationPath: string): void => {
    setLocationPath(newLocationPath);
    if (!labelEditedManually) {
      const matchingLocation: LocationInfo | undefined = (locations ?? []).find(
        (location) => location.path === newLocationPath
      );
      setLabel(matchingLocation?.folderName ?? "");
    }
  };

  const handleSourceSelect = (selection: SourceSelection): void => {
    if (selection.branch === null) {
      setPendingAction(null);
      handleLocationChange(selection.location.path);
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
    handleLocationChange(selection.location.path);
  };

  const trimmedLabel: string = label.trim();
  const nameTaken: boolean = instances.some(
    (existing) => existing.locationPath === locationPath && existing.label === trimmedLabel
  );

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
      (!shellOnly && command.trim() === "")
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
  const providerLabel: string = PROVIDER_OPTIONS.find((option) => option.value === provider)?.label ?? provider;
  const launchPreview: string = shellOnly ? "(shell only)" : previewCommand(provider, command, model, effort);
  const currentLocation: LocationInfo | undefined = (locations ?? []).find(
    (location) => location.path === locationPath
  );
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
        footer={
          <>
            <button type="button" onClick={onClose} disabled={submitting} className={btnGhost}>
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleSubmit()}
              disabled={
                locationPath.trim() === "" ||
                trimmedLabel === "" ||
                nameTaken ||
                submitting ||
                noLocations ||
                orchestratorInvalid ||
                (!shellOnly && command.trim() === "")
              }
              title={noLocations ? "No locations configured" : undefined}
              className={`${btnPrimary} flex items-center gap-[7px]`}
            >
              {submitting && <span className="spinner spinner-on-accent h-[12px] w-[12px]" />}
              {submitting ? "Launching..." : "Launch"}
            </button>
          </>
        }
      >
        <div>
          <label className={fieldLabelClassName}>Source</label>
          <button
            type="button"
            onClick={() => setSourcePickerOpen(true)}
            disabled={locations === null || noLocations}
            className="flex w-full flex-col gap-[2px] rounded-sm border border-border-strong bg-app px-[11px] py-[9px] text-left disabled:opacity-50"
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
            className={nameTaken ? inputErrorClassName : inputClassName}
            value={label}
            placeholder="instance-name"
            autoFocus
            onChange={(event) => {
              setLabel(event.target.value);
              setLabelEditedManually(true);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                void handleSubmit();
              }
            }}
          />
          {nameTaken && <div className={errorTextClassName}>An instance named '{trimmedLabel}' is already running here</div>}
        </div>

        {visibleProviders.length > 1 && (
          <div>
            <label className={fieldLabelClassName}>Agent</label>
            <div className="grid grid-cols-2 gap-[8px]">
              {visibleProviders.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  disabled={shellOnly}
                  onClick={() => {
                    setProvider(option.value);
                    setCommand(option.command);
                    setModel(option.value === "claude" ? "opusplan" : "");
                    setEffort(option.value === "claude" ? "high" : "");
                  }}
                  className={`rounded-sm border px-[10px] py-[9px] text-left text-[12px] ${
                    provider === option.value
                      ? "border-accent bg-soft font-semibold text-txt-bright"
                      : "border-border-strong bg-app text-txt-secondary hover:bg-raised"
                  } disabled:opacity-40`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        )}

        <label className="flex items-center gap-[8px] text-[12px] text-txt-body">
          <input type="checkbox" checked={shellOnly} onChange={(event) => setShellOnly(event.target.checked)} />
          Open shell only
        </label>

        <label className="flex items-center gap-[8px] text-[12px] text-txt-body">
          <input type="checkbox" checked={isOrchestrator && !shellOnly} disabled={shellOnly} onChange={(event) => setIsOrchestrator(event.target.checked)} />
          Orchestrator
        </label>
        {orchestrator !== null && (
          <>
            <OrchestratorFields draft={orchestratorDraft} onChange={setOrchestratorDraft} />
            {"error" in orchestrator && <div className={errorTextClassName}>{orchestrator.error}</div>}
          </>
        )}

        {!shellOnly && (
          <div className="border-t border-border pt-[14px]">
            <div className="text-[11.5px] font-semibold text-txt-secondary">Advanced launch options</div>
            <div className="mt-[12px] flex flex-col gap-[12px]">
              <div>
                <label className={fieldLabelClassName} htmlFor="new-instance-command">{provider === "custom" ? "Command" : `${providerLabel} executable`}</label>
                <input
                  id="new-instance-command"
                  className={inputClassName}
                  value={command}
                  placeholder={provider === "custom" ? "your-cli --interactive" : PROVIDER_OPTIONS.find((option) => option.value === provider)?.command}
                  onChange={(event) => setCommand(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      void handleSubmit();
                    }
                  }}
                />
                <div className={hintTextClassName}>
                  {provider === "custom"
                    ? "Executed exactly as entered; AI Multi-Instance will not add flags."
                    : "Use an executable name from PATH or an absolute path."}
                </div>
              </div>
              {provider !== "custom" && <div className="flex gap-[10px]">
                <div className="flex-1">
                  <label className={fieldLabelClassName} htmlFor="new-instance-model">Model</label>
                  <input
                    id="new-instance-model"
                    className={inputClassName}
                    value={model}
                    placeholder="Inherit from CLI config"
                    onChange={(event) => setModel(event.target.value)}
                  />
                </div>
                {provider === "claude" && <div className="flex-1">
                  <label className={fieldLabelClassName} htmlFor="new-instance-effort">Effort</label>
                  <select
                    id="new-instance-effort"
                    className={inputClassName}
                    value={effort}
                    onChange={(event) => setEffort(event.target.value)}
                  >
                    {EFFORT_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>}
              </div>}
              <div>
                <label className={fieldLabelClassName}>Launch preview</label>
                <div className="break-all rounded-sm border border-border bg-raised p-[12px] font-mono text-[11px] text-txt-secondary">
                  {launchPreview}
                </div>
              </div>
            </div>
          </div>
        )}

        {errorMessage !== null && <div className={errorTextClassName}>{errorMessage}</div>}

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
