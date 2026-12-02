import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Instance } from "../types";
import { InstanceRail } from "./InstanceRail";

const BASE: Instance = {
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
const ORCHESTRATOR: Instance = {
  ...BASE,
  id: "o-1",
  label: "kestra",
  orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7 } },
};
const CHILD: Instance = { ...BASE, id: "c-1", label: "stuck-child", parentId: "o-1" };

beforeEach(() => {
  vi.stubGlobal("localStorage", { getItem: (): null => null, setItem: (): void => {} });
});

function render(extra: { stalledIds?: ReadonlySet<string>; onWorkspaceClick?: () => void } = {}): string {
  const noop = (): void => {};
  return renderToStaticMarkup(
    <InstanceRail
      instances={[BASE, ORCHESTRATOR, CHILD]}
      activeInstanceId={null}
      agentStates={{ "c-1": "idle" }}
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
      needCount={1}
      needsOpen={false}
      onToggleNeeds={noop}
      historyOpen={false}
      onToggleHistory={noop}
      {...extra}
    />,
  );
}

describe("InstanceRail V4", () => {
  it("shows a stalled session as Stalled on a red tint", () => {
    const markup: string = render({ stalledIds: new Set(["c-1"]) });
    expect(markup).toContain(">Stalled<");
    expect(markup).not.toContain(">Idle<");
    expect(markup).toContain("var(--color-red)_7%");
  });

  it("offers the Workspace row only when it can open something", () => {
    expect(render()).not.toContain(">Workspace<");
    const markup: string = render({ onWorkspaceClick: () => {} });
    expect(markup).toContain(">Workspace<");
    expect(markup.indexOf(">Workspace<")).toBeLessThan(markup.indexOf(">Orchestrators<"));
  });
});
