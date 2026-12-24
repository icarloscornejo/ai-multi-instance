import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentState, Instance, ReportedConductor } from "../types";
import { InstanceRail } from "./InstanceRail";
import { WorkspaceHeader } from "./WorkspaceHeader";
import { SessionTabs } from "./WorkspaceViews";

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

function renderRail(
  instances: Instance[] = [INSTANCE],
  agentStates: Record<string, AgentState> = { "i-1": "waiting" },
  extra: { conductors?: ReportedConductor[]; collapsedIds?: string[] } = {},
): string {
  const noop = (): void => {};
  return renderToStaticMarkup(
    <InstanceRail
      collapsedIds={[]}
      onToggleGroup={noop}
      onOpenRemote={noop}
      {...extra}
      instances={instances}
      activeInstanceId="i-1"
      agentStates={agentStates}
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
      needCount={3}
      needsOpen={false}
      onToggleNeeds={noop}
      historyOpen={false}
      onToggleHistory={noop}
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
    // The word follows the state icon.
    const stateSpan: string = /<span class="[^"]*"><svg [^>]*><path [^>]*><\/path><\/svg>Your turn<\/span>/.exec(markup)?.[0] ?? "";
    expect(stateSpan).not.toBe("");
    expect(stateSpan).not.toContain("uppercase");
  });

  it("shows no orchestration entries without an orchestrator", () => {
    const markup: string = renderRail();
    expect(markup).not.toContain("Orchestrators");
  });

  it("offers History in the footer, between Appearance and Update", () => {
    const markup: string = renderRail();
    expect(markup.indexOf(">History<")).toBeGreaterThan(markup.indexOf("Appearance"));
    expect(markup.indexOf(">History<")).toBeLessThan(markup.indexOf("Update"));
  });

  it("always offers Needs you with its count, above the instances", () => {
    const markup: string = renderRail();
    expect(markup).toContain('aria-label="Needs you, 3 sessions"');
    expect(markup.indexOf("Needs you")).toBeLessThan(markup.indexOf(">Instances<"));
  });
});

describe("InstanceRail orchestrator groups", () => {
  const orchestrator: Instance = {
    ...INSTANCE,
    id: "o-1",
    label: "kestra",
    orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7 } },
  };
  const child = (id: string, extra: Partial<Instance> = {}): Instance => ({ ...INSTANCE, id, label: id, parentId: "o-1", ...extra });
  const children: Instance[] = [child("idle-child", { tag: { label: "MI-19" } }), child("silent-child"), child("waiting-child")];

  it("puts Orchestrators above Instances with the orchestrator's state", () => {
    const markup: string = renderRail([INSTANCE, orchestrator, ...children], { "o-1": "working" });
    expect(markup.indexOf(">Orchestrators<")).toBeGreaterThan(-1);
    expect(markup.indexOf(">Orchestrators<")).toBeLessThan(markup.indexOf(">Instances<"));
    expect(markup.indexOf(">kestra<")).toBeLessThan(markup.indexOf("Working</span>"));
    expect(markup).not.toContain("child sessions");
  });

  const north = (extra: Partial<ReportedConductor> = {}): ReportedConductor => ({
    name: "north",
    orchestrator: { name: "kestra", computer: "desk", sameComputer: true },
    children: [],
    reportAgeMs: 0,
    ...extra,
  });
  const drivenChild: Instance = child("driven", { parentId: "conductor:north" });

  it("shows drivers first, each with its count, Free or Not reporting", () => {
    const markup: string = renderRail([orchestrator, ...children, drivenChild], {}, {
      conductors: [north(), north({ name: "south", reportAgeMs: 600_000 })],
    });
    expect(markup.indexOf(">north<")).toBeLessThan(markup.indexOf(">south<"));
    expect(markup.indexOf(">south<")).toBeLessThan(markup.indexOf(">silent-child<"));
    expect(markup.match(/>Driver</g)).toHaveLength(2);
    expect(markup).toContain(">Free<");
    expect(markup.match(/>Not reporting</g)).toHaveLength(1);
    expect(markup).toContain('aria-expanded="true"');
  });

  it("hides the children of a closed driver", () => {
    const markup: string = renderRail([orchestrator, drivenChild], {}, { conductors: [north()], collapsedIds: ["conductor:north"] });
    expect(markup).not.toContain(">driven<");
  });

  it("gives another computer's orchestrator no state and no session actions", () => {
    const markup: string = renderRail([drivenChild], {}, {
      conductors: [north({ orchestrator: { name: "Atlas", computer: "Studio Laptop", sameComputer: false }, children: [] })],
      collapsedIds: ["conductor:north"],
    });
    const group: string = markup.slice(markup.indexOf(">Orchestrators<"), markup.indexOf(">Instances<"));
    expect(group).toContain("Atlas (Studio Laptop)");
    expect(group).not.toMatch(/Unknown|Close instance|aria-keyshortcuts/);
  });

  it("keeps a ticket key in a span of its own", () => {
    const markup: string = renderRail([orchestrator, child("kid", { tag: { label: "ABCD-1234 search" } })], {});
    expect(markup).toContain('<span data-ticket-key="true" class="whitespace-nowrap">ABCD-1234</span>');
  });

  it("lists waiting children first, by tag or label, with a state word and an icon", () => {
    const markup: string = renderRail([orchestrator, ...children], { "idle-child": "idle", "waiting-child": "waiting" });
    expect(markup.indexOf(">waiting-child<")).toBeLessThan(markup.indexOf(">MI-19<"));
    expect(markup.indexOf(">MI-19<")).toBeLessThan(markup.indexOf(">silent-child<"));
    expect(markup).toContain("h-[32px]");
    expect(markup).toContain(">Idle<");
    expect(markup).toContain("</svg>Your turn</span>");
    expect(markup).toContain("Unknown");
    expect(markup).toContain('title="MI-19 · idle-child (double-click to rename)"');
  });
});

describe("WorkspaceHeader", () => {
  const noop = (): void => {};
  const bar = (detailsOpen: boolean, state?: "working"): string =>
    renderToStaticMarkup(
      <WorkspaceHeader label="api-gateway" state={state} tabs={<b>tabs</b>} detailsOpen={detailsOpen} onToggleDetails={noop} />,
    );

  it("is one 48 px bar: tabs, then the name and its state, then the Details button", () => {
    const markup: string = bar(true, "working");
    expect(markup).toContain("<header");
    expect(markup).toContain("h-[48px]");
    expect(markup).toContain("font-[650]");
    expect(markup).toContain("api-gateway");
    expect(markup).toContain("<svg");
    expect(markup).not.toContain("Board");
    expect(markup).toContain('title="api-gateway"');
    expect(markup).toContain("Working");
    expect(markup.indexOf("tabs")).toBeLessThan(markup.indexOf("api-gateway"));
    expect(markup.indexOf("api-gateway")).toBeLessThan(markup.indexOf('aria-label="Details"'));
    expect(markup).toContain('aria-expanded="true"');
  });

  it("puts the size buttons between the name and Details", () => {
    const markup: string = renderToStaticMarkup(
      <WorkspaceHeader label="api-gateway" tabs={<b>tabs</b>} textSize={<i>sizes</i>} detailsOpen onToggleDetails={noop} />,
    );
    expect(markup.indexOf("api-gateway")).toBeLessThan(markup.indexOf("<i>sizes</i>"));
    expect(markup.indexOf("<i>sizes</i>")).toBeLessThan(markup.indexOf('aria-label="Details"'));
  });

  it("shows no state word without a state, and says when Details is closed", () => {
    const markup: string = bar(false);
    expect(markup).not.toContain("Working");
    expect(markup).toContain('aria-expanded="false"');
  });
});

describe("SessionTabs", () => {
  // The desktop bar writes each name; the phone's icon tabs carry it in aria-label.
  const names = (inBar: boolean, conversation: boolean): string[] =>
    [
      ...renderToStaticMarkup(
        <SessionTabs value="terminal" inBar={inBar} conversation={conversation} onChange={() => {}} onKeyboardFocus={() => {}} />,
      ).matchAll(inBar ? /role="tab"[^>]*>([^<]+)</g : /role="tab"[^>]*aria-label="([^"]+)"/g),
    ].map((match) => match[1]);

  it("has no Details tab in the desktop bar, keeps it on a phone, and drops Conversation where there is none", () => {
    expect(names(true, true)).toEqual(["Terminal", "Conversation"]);
    expect(names(true, false)).toEqual(["Terminal"]);
    expect(names(false, true)).toEqual(["Terminal", "Conversation", "Details"]);
  });
});
