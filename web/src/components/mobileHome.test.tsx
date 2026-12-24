import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Need } from "../needsYou";
import type { AgentState, Instance, ReportedConductor } from "../types";
import { MobileHome } from "./MobileHome";
import { RemoteOrchestratorView } from "./WorkspaceViews";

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
const ORCHESTRATOR: Instance = {
  ...INSTANCE,
  id: "o-1",
  label: "kestra",
  orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7 } },
};
const CHILD: Instance = { ...INSTANCE, id: "c-1", label: "child-one", parentId: "o-1" };

function renderHome(
  instances: Instance[],
  needs: Need[] = [],
  agentStates: Record<string, AgentState> = {},
  conductors: ReportedConductor[] = [],
): string {
  const noop = (): void => {};
  return renderToStaticMarkup(
    <MobileHome
      conductors={conductors}
      collapsedIds={[]}
      onToggleGroup={noop}
      onOpenRemote={noop}
      instances={instances}
      agentStates={agentStates}
      needs={needs}
      needCount={needs.length}
      onOpenInstance={noop}
      onOpenChild={noop}
      onNewInstance={noop}
      onSettingsClick={noop}
      onDeleteRequest={noop}
      onNeedsClick={noop}
      onHistoryClick={noop}
    />,
  );
}

const need = (instance: Instance, parent?: Instance): Need => ({ instance, parent, kind: "waiting", state: "waiting", since: "2026-03-02T12:00:00.000Z" });

describe("MobileHome", () => {
  it("heads the workspace with the live count and a single New instance button", () => {
    const markup: string = renderHome([INSTANCE, ORCHESTRATOR, CHILD]);
    expect(markup).toContain(">Workspace<");
    expect(markup).toContain(">Your sessions<");
    expect(markup).toContain("3 live instances across your workspace.");
    expect(markup.match(/title="New instance"/g)).toHaveLength(1);
    expect(markup).not.toContain("fixed bottom");
  });

  it("summarizes the orchestrator and lists its instances under it", () => {
    const markup: string = renderHome([INSTANCE, ORCHESTRATOR, CHILD], [need(CHILD, ORCHESTRATOR)]);
    expect(markup).toContain("1 child sessions · 1 need you");
    expect(markup.indexOf(">Orchestrators<")).toBeLessThan(markup.indexOf(">Instances<"));
    expect(markup).toContain("Claude Code · shop");
    expect(markup.slice(markup.indexOf(">Orchestrators<"), markup.indexOf(">Instances<"))).toContain(">child-one<");
    expect(markup).toContain("All sessions →");
  });

  it("gives another computer's orchestrator a card with no state, which drivers sit under", () => {
    const remote: ReportedConductor = {
      name: "north",
      orchestrator: { name: "Atlas", computer: "Studio Laptop", sameComputer: false },
      children: [],
      reportAgeMs: 0,
    };
    const markup: string = renderHome([{ ...INSTANCE, id: "d-1", label: "driven", parentId: "conductor:north" }], [], {}, [remote]);
    const group: string = markup.slice(markup.indexOf(">Orchestrators<"), markup.indexOf(">Instances<"));
    expect(group.indexOf("Atlas (Studio Laptop)")).toBeLessThan(group.indexOf(">north<"));
    expect(group.indexOf(">north<")).toBeLessThan(group.indexOf(">driven<"));
    expect(group).not.toContain("Unknown");
  });

  it("shows only text for another computer's orchestrator", () => {
    const markup: string = renderToStaticMarkup(<RemoteOrchestratorView remote={{ name: "Atlas", computer: "Studio Laptop" }} />);
    expect(markup).toContain("Atlas runs on Studio Laptop");
    expect(markup).toContain("Go to that computer to see it.");
    expect(markup).toContain("This one only runs its drivers.");
    expect(markup).not.toMatch(/<button|<a |role="tab/);
  });

  it("keeps a child listed when its orchestrator is gone", () => {
    expect(renderHome([CHILD])).toContain(">child-one<");
  });

  it("groups a conductor's children with their count and waiting count, away from Instances", () => {
    const first: Instance = { ...INSTANCE, id: "d-1", label: "drvr-one", parentId: "conductor:drvr" };
    const second: Instance = { ...INSTANCE, id: "d-2", label: "drvr-two", parentId: "conductor:drvr" };
    const markup: string = renderHome([first, second], [{ ...need(first), kind: "waiting", state: "waiting" }]);
    const group: string = markup.slice(markup.indexOf(">Orchestrators<"), markup.indexOf(">Instances<"));
    expect(group).toContain(">drvr<");
    expect(group).toContain(">Driver<");
    expect(group).toContain("2 child sessions · 1 need you");
    expect(group).toContain(">drvr-one<");
    expect(group).toContain(">drvr-two<");
    expect(markup.slice(markup.indexOf(">Instances<"))).toContain("No standalone instances.");
  });

  it("shows the two empty boxes with no instances", () => {
    const markup: string = renderHome([]);
    expect(markup).toContain("You’re all caught up. No sessions need attention.");
    expect(markup).toContain("No standalone instances.");
    expect(markup).not.toContain(">Orchestrators<");
    expect(markup).toContain(">History<");
  });

  it("writes the card state with an icon", () => {
    const markup: string = renderHome([INSTANCE], [], { "i-1": "idle" });
    expect(markup).toContain("</svg>Idle</span>");
  });
});
