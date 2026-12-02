import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Instance } from "../types";
import { EmptyState } from "./EmptyState";
import { InstanceRail } from "./InstanceRail";
import { WorkspaceHeader } from "./WorkspaceHeader";

const INSTANCE: Instance = {
  id: "i-1",
  label: "api-gateway",
  locationPath: "/tmp/shop",
  tmuxSession: "t-1",
  provider: "claude",
  command: "claude",
  model: null,
  effort: null,
  fontSize: 13,
  createdAt: "2026-03-02T12:00:00.000Z",
};

beforeEach(() => {
  // InstanceRail reads its saved width and the update popover memory while rendering.
  vi.stubGlobal("localStorage", { getItem: (): null => null, setItem: (): void => {} });
});

function renderRail(): string {
  const noop = (): void => {};
  return renderToStaticMarkup(
    <InstanceRail
      instances={[INSTANCE]}
      activeInstanceId="i-1"
      agentStates={{ "i-1": "waiting" }}
      updateStatus={null}
      updateRequired={false}
      countdownMs={0}
      applying={false}
      onSelect={noop}
      onRename={noop}
      onReorder={noop}
      onAddClick={noop}
      onUpdateClick={noop}
      onApplyNow={noop}
      onSettingsClick={noop}
      onCloseRequest={noop}
      theme="light"
      onToggleTheme={noop}
      onEditingChange={noop}
    />,
  );
}

describe("InstanceRail shell", () => {
  it("is 248 px wide by default with 37 px rows", () => {
    const markup: string = renderRail();
    expect(markup).toContain("width:248px");
    expect(markup).toContain("h-[37px]");
    expect(markup).not.toContain("h-[38px] w-full");
  });

  it("lists the footer as Appearance, Update, Settings", () => {
    const markup: string = renderRail();
    const appearance: number = markup.indexOf("Appearance");
    const update: number = markup.indexOf(">Update<");
    const settings: number = markup.indexOf("Settings");
    expect(appearance).toBeGreaterThan(-1);
    expect(update).toBeGreaterThan(appearance);
    expect(settings).toBeGreaterThan(update);
  });

  it("writes the state as a word in sentence case", () => {
    const markup: string = renderRail();
    const stateSpan: string = /<span class="[^"]*">Waiting<\/span>/.exec(markup)?.[0] ?? "";
    expect(stateSpan).not.toBe("");
    expect(stateSpan).not.toContain("uppercase");
  });

  it("shows no orchestration entries yet", () => {
    const markup: string = renderRail();
    for (const unwanted of ["Needs you", "Orchestrators", "History"]) {
      expect(markup).not.toContain(unwanted);
    }
  });
});

describe("WorkspaceHeader", () => {
  const noop = (): void => {};

  it("is 58 px tall with the name, the state word and the toggle", () => {
    const markup: string = renderToStaticMarkup(
      <WorkspaceHeader label="api-gateway" agentState="working" inspectorOpen onToggleInspector={noop} />,
    );
    expect(markup).toContain("<header");
    expect(markup).toContain("h-[58px]");
    expect(markup).toContain("api-gateway");
    expect(markup).toContain("Working");
    expect(markup).toContain("Hide inspector");
    expect(markup).toContain('aria-expanded="true"');
  });

  it("offers to show a closed inspector and omits an unknown state", () => {
    const markup: string = renderToStaticMarkup(
      <WorkspaceHeader label="scratch" agentState={undefined} inspectorOpen={false} onToggleInspector={noop} />,
    );
    expect(markup).toContain("Show inspector");
    expect(markup).toContain('aria-expanded="false"');
    for (const state of ["Waiting", "Working", "Idle"]) {
      expect(markup).not.toContain(state);
    }
  });

  it("renders no Terminal or Board switch yet", () => {
    const markup: string = renderToStaticMarkup(
      <WorkspaceHeader label="api-gateway" agentState="idle" inspectorOpen onToggleInspector={noop} />,
    );
    expect(markup).not.toContain("Board");
    expect(markup).not.toContain("Terminal");
  });
});

describe("EmptyState", () => {
  it("is a dashed panel with a heading, a hint and the primary action", () => {
    const markup: string = renderToStaticMarkup(<EmptyState onNewInstance={() => {}} />);
    expect(markup).toContain("border-dashed");
    expect(markup).toContain("No active instances");
    expect(markup).toContain("New instance");
    expect(markup).toContain("bg-accent");
  });
});
