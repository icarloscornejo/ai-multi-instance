import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentEntriesContext } from "../agentState";
import { sessionStatus } from "../liveStatusFormatting";
import type { AgentProvider, AgentState, Instance, LiveStatus, SessionData } from "../types";
import { Sidebar } from "./Sidebar";

const session = vi.hoisted(() => ({ data: undefined as unknown }));
vi.mock("../hooks/useSessionData", () => ({ useSessionData: () => ({ data: session.data, unreachable: false }) }));
const setData = (data: SessionData): void => {
  session.data = data;
};
afterEach(() => {
  session.data = undefined;
});

const NOW = new Date("2026-03-02T12:00:00.000Z");
const NOW_ISO: string = NOW.toISOString();
const NOW_SECONDS: number = NOW.getTime() / 1000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

function instance(provider: AgentProvider): Instance {
  return {
    id: "i-1",
    label: "api-gateway",
    locationPath: "/Users/dev/projects/shop",
    tmuxSession: "t-1",
    provider,
    command: provider,
    model: null,
    effort: null,
    fontSize: 13,
    createdAt: NOW_ISO,
  };
}

function render(
  provider: AgentProvider,
  liveStatus: LiveStatus | null,
  agentState?: AgentState,
  overrides: Partial<Instance> = {},
): string {
  return renderToStaticMarkup(
    <Sidebar
      instance={{ ...instance(provider), ...overrides }}
      liveStatus={liveStatus}
      gitBranch="main"
      onUpdate={() => undefined}
      onDeleteRequest={() => undefined}
      agentState={agentState}
      restartPending={false}
      onRestartRequest={() => undefined}
    />,
  );
}

const claudeStatus: LiveStatus = {
  available: true,
  provider: "claude",
  model: "claude-opus-4-5",
  effort: "high",
  branch: "feature/checkout",
  contextUsed: 76000,
  contextSize: 200000,
  contextPct: 38,
  sessionCostUsd: 1.32,
  fiveHourPct: 24,
  fiveHourResetsAt: NOW_SECONDS + 3 * 3600,
  updatedAt: NOW_ISO,
};

const noAgent: LiveStatus = { available: false, reason: "no-agent" };
const ORCHESTRATOR: Partial<Instance> = { orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7 } } };

function homes(extra: Partial<Instance>, props: Partial<Parameters<typeof Sidebar>[0]> = {}, status: LiveStatus | null = null): string {
  return renderToStaticMarkup(
    <Sidebar
      instance={{ ...instance("claude"), ...extra }}
      liveStatus={status}
      gitBranch={null}
      onUpdate={() => undefined}
      onDeleteRequest={() => undefined}
      agentState={undefined}
      restartPending={false}
      onRestartRequest={() => undefined}
      {...props}
    />,
  );
}
const restartButton = (markup: string): string => markup.match(/<button[^>]*>Restart<\/button>/)?.[0] ?? "";

describe("Details has what only Board offered", () => {
  it("restarts a stopped orchestrator, but not a stopped plain session or a pending one", () => {
    const off = 'disabled=""';
    expect(restartButton(homes(ORCHESTRATOR, {}, noAgent))).not.toContain(off);
    expect(restartButton(homes({}, {}, noAgent))).toContain(off);
    expect(restartButton(homes(ORCHESTRATOR, { restartPending: true }, noAgent))).toContain(off);
  });

  it("offers History only for an orchestrator that has somewhere to open it", () => {
    const onOpenHistory = (): void => {};
    expect(homes(ORCHESTRATOR, { onOpenHistory })).toContain(">History</button>");
    expect(homes(ORCHESTRATOR)).not.toContain(">History</button>");
    expect(homes({}, { onOpenHistory })).not.toContain(">History</button>");
  });

  it("links the issue of a tag only over http", () => {
    const tagged = (link: string): string => homes({ parentId: "boss", tag: { label: "ABC-1", link } });
    expect(tagged("https://tracker.example/ABC-1")).toContain('href="https://tracker.example/ABC-1"');
    expect(tagged("javascript:alert(1)")).not.toContain("href=");
  });

  it("detaches a child, and only where the caller can do it", () => {
    const onDetach = async (): Promise<void> => {};
    expect(homes({ parentId: "boss" }, { onDetach })).toContain("Detach from orchestrator");
    expect(homes({ parentId: "boss" })).not.toContain("Detach from orchestrator");
    expect(homes({}, { onDetach })).not.toContain("Detach from orchestrator");
  });

  it("is named Details and never says Offline for a plain terminal", () => {
    expect(homes({})).toContain('aria-label="Details"');
    expect(homes({ shellOnly: true }, {}, noAgent)).not.toContain("Offline");
    expect(homes({ provider: "custom" }, {}, noAgent)).not.toContain("Offline");
    expect(homes({}, {}, noAgent)).toContain("Offline");
    expect(sessionStatus({ ...instance("claude"), shellOnly: true }, noAgent, undefined)).toBeNull();
    expect(sessionStatus(instance("claude"), noAgent, "idle")).toBe("stopped");
    expect(sessionStatus(instance("claude"), null, "idle")).toBe("idle");
  });
});

const titles = (markup: string): string[] => [...markup.matchAll(/<h3[^>]*>([^<]+)<\/h3>/g)].map((match) => match[1]);

const codexStatus: LiveStatus = {
  available: true,
  provider: "codex",
  model: "gpt-5-codex",
  branch: "feature/checkout",
  contextUsed: 76000,
  contextSize: 200000,
  contextPct: 38,
  inputTokens: 120000,
  outputTokens: 18000,
  fiveHourPct: 24,
  fiveHourResetsAt: NOW_SECONDS + 3 * 3600,
  sevenDayPct: 51,
  sevenDayResetsAt: NOW_SECONDS + 3 * 86400,
  updatedAt: NOW_ISO,
};

const conductor = (name: string, children: string[], orchestrator = "api-gateway", sameComputer = true) => ({
  name,
  orchestrator: { name: orchestrator, computer: "here", sameComputer },
  children,
  reportAgeMs: 0,
});
const withConductors = (conductors: unknown[], extra: Partial<Instance>, activeChildren = 0): string =>
  renderToStaticMarkup(
    <AgentEntriesContext.Provider value={{ conductors } as never}>
      <Sidebar
        instance={{ ...instance("claude"), ...extra }}
        liveStatus={claudeStatus}
        gitBranch="main"
        onUpdate={() => undefined}
        onDeleteRequest={() => undefined}
        agentState="idle"
        restartPending={false}
        onRestartRequest={() => undefined}
        activeChildren={activeChildren}
      />
    </AgentEntriesContext.Provider>,
  );
const row = (label: string, value: string): RegExp => new RegExp(`>${label}</span><span[^>]*>${value}<`);
const stages = (updatedAt: string | null, stale = false): SessionData => ({
  snapshot: { stages: { names: ["plan", "build", "ship"], current: 1 } },
  stale,
  updatedAt,
});
const CHILD: Partial<Instance> = { parentId: "conductor:north" };
const FULL = ["Session", "Limits", "Cost", "Location", "Advanced"];

describe("which sections each kind of session shows", () => {
  it("lists each conductor of an orchestrator with its children or Free, and no other", () => {
    const markup: string = withConductors(
      [conductor("north", ["a", "b"]), conductor("south", []), conductor("east", ["c"], "someone-else"), conductor("west", ["d"], "api-gateway", false)],
      ORCHESTRATOR,
      5,
    );
    expect(titles(markup)).toEqual(["Session", "Drivers", "Limits", "Cost", "Location", "Advanced"]);
    expect(markup).toMatch(row("north", "2 children"));
    expect(markup).toMatch(row("south", "Free"));
    expect(markup).not.toContain("east");
    expect(markup).not.toContain("west");
    expect(markup).not.toContain("Active children");
  });

  it("shows own children without conductors, and nothing without either", () => {
    const own: string = withConductors([], ORCHESTRATOR, 2);
    expect(titles(own)).toEqual(["Session", "Children", "Limits", "Cost", "Location", "Advanced"]);
    expect(own).toMatch(row("Active children", "2"));
    expect(titles(withConductors([], ORCHESTRATOR))).toEqual(FULL);
  });

  it("shows the ticket stage and driver of a child", () => {
    setData(stages(NOW_ISO));
    const markup: string = withConductors([], CHILD);
    expect(titles(markup)).toEqual(["Session", "Ticket", "Limits", "Cost", "Location", "Advanced"]);
    expect(markup).toMatch(row("Stage", "build, 2 of 3"));
    expect(markup).toMatch(row("Driver", "north"));
    const acting: string = withConductors([conductor("south", ["i-1"])], { parentId: "boss" });
    expect(acting).toMatch(row("Driver", "south"));
    expect(withConductors([], { parentId: "boss" })).not.toContain(">Driver<");
  });

  it("shows no stage older than the session and dates a stale one", () => {
    for (const data of [stages(new Date(NOW.getTime() - 60_000).toISOString()), stages(null)]) {
      setData(data);
      expect(titles(withConductors([], CHILD))).toEqual(FULL);
    }
    setData(stages(NOW_ISO, true));
    expect(withConductors([], CHILD)).toContain("Updated 0 min ago");
  });

  it("shows no Ticket for a session without a parent", () => {
    setData(stages(NOW_ISO));
    expect(titles(render("claude", claudeStatus, "idle"))).toEqual(FULL);
  });

  it("leaves Limits and Cost out of a shell", () => {
    expect(titles(render("custom", noAgent, undefined, { shellOnly: true }))).toEqual(["Session", "Location", "Advanced"]);
  });

  it("leaves out what it does not know, with no zero or dash", () => {
    const markup: string = render("claude", { available: true, provider: "claude", sessionCostUsd: 0, dayTotalUsd: 0, contextPct: Number.NaN });
    expect(titles(markup)).toEqual(["Session", "Location", "Advanced"]);
    expect(markup).not.toContain("$0");
    expect(markup).not.toContain("N/A");
  });

  it("draws nothing of the external data but the pending question of a session without a parent", () => {
    setData({
      snapshot: { question: { text: "Keep it?", options: [{ label: "Yes", text: "yes" }] }, cost: 9.99, budget: 77, events: [{ time: 1, text: "gate passed" }] } as never,
      stale: false,
      updatedAt: NOW_ISO,
    });
    const asking: string = render("claude", claudeStatus, "waiting");
    expect(asking.indexOf("Keep it?")).toBeGreaterThan(-1);
    expect(asking.indexOf("Keep it?")).toBeLessThan(asking.indexOf(">Session</h3>"));
    for (const gone of ["External", "9.99", "77", "gate passed"]) expect(asking).not.toContain(gone);
    expect(render("claude", claudeStatus, "working")).not.toContain("Keep it?");
    expect(render("claude", claudeStatus, "waiting", { parentId: "boss" })).not.toContain("Keep it?");
  });

  it("draws no question band while waiting without a pending question", () => {
    setData({ snapshot: {}, stale: false, updatedAt: NOW_ISO });
    const markup: string = render("claude", claudeStatus, "waiting");
    expect(markup).not.toContain("Terminal awaiting input");
  });

  it("writes the model alone without an effort, and no limit a Gemini quota does not give", () => {
    expect(render("codex", codexStatus)).toMatch(row("Model", "gpt-5-codex"));
    const gemini: string = render("gemini", { available: true, provider: "gemini", model: "Gemini A", contextPct: 3, updatedAt: NOW_ISO });
    expect(gemini).not.toContain("5-hour limit");
    expect(gemini).not.toContain("Unknown");
  });

  it("offers the GitHub updates choice inside Advanced", () => {
    const markup: string = render("claude", claudeStatus, "idle");
    expect(markup.indexOf("GitHub updates")).toBeGreaterThan(markup.indexOf("<details"));
  });
});

describe("rows", () => {
  it("joins model and effort, and keeps the command in a closed Advanced", () => {
    const markup: string = render("claude", claudeStatus, "idle");
    expect(markup).toMatch(row("Model", "claude-opus-4-5, high"));
    expect(markup).not.toContain(">Effort<");
    const advanced: number = markup.indexOf("<details");
    expect(markup).not.toMatch(/<details[^>]*\sopen/);
    expect(markup.indexOf('aria-label="Command"')).toBeGreaterThan(advanced);
    expect(markup.indexOf(">Provider<")).toBeGreaterThan(advanced);
  });

  it("shows this session and today only above zero", () => {
    const markup: string = render("claude", { ...claudeStatus, dayTotalUsd: 41.2 });
    expect(markup).toMatch(row("This session", "\\$1\\.32"));
    expect(markup).toMatch(row("Today", "\\$41\\.20"));
  });

  it("shows both limits with their reset marker and no cost section for a Codex status", () => {
    const markup: string = render("codex", codexStatus);
    expect(titles(markup)).not.toContain("Cost");
    expect(markup).not.toContain(">Tokens<");
    expect(markup).toContain("5-hour limit");
    expect(markup).toContain("7-day limit");
    expect(markup.match(/→/g)?.length).toBe(2);
  });

  it("drops a limit whose reset time has passed", () => {
    const markup: string = render("codex", { ...codexStatus, sevenDayResetsAt: NOW_SECONDS - 60 });
    expect(markup).not.toContain("7-day limit");
  });

  it("shows used and size without a percent or a bar when the percent is missing", () => {
    const markup: string = render("claude", { available: true, provider: "claude", contextUsed: 76000, contextSize: 200000 });
    expect(markup).toContain("76k/200k");
    expect(markup).not.toContain("%");
    expect(markup).not.toContain("data-meter");
  });

  it("still warns about a stale reading when no metric is reported", () => {
    const staleIso: string = new Date(NOW.getTime() - 3 * 3600 * 1000).toISOString();
    const markup: string = render("claude", { available: true, provider: "claude", model: "claude-opus-4-5", updatedAt: staleIso });
    expect(titles(markup)).not.toContain("Limits");
    expect(markup).toContain("Updated 3h ago");
  });

  it("shows no context row for a percent that is not a number", () => {
    const markup: string = render("claude", { available: true, provider: "claude", contextPct: Number.NaN });
    expect(markup).not.toContain("Context");
  });

  it("shows the percent alone when only the percent is reported", () => {
    const markup: string = render("claude", { available: true, provider: "claude", contextPct: 38 });
    expect(markup).toContain("Context");
    expect(markup).toContain("38%");
  });

  it("shows only the token count when the window size is unknown", () => {
    const markup: string = render("claude", { available: true, provider: "claude", contextUsed: 5000 });
    expect(markup).toContain("5k tokens");
    expect(markup).not.toContain("data-meter");
  });
});

describe("actions", () => {
  it("keeps Restart disabled with its reason while the session is not idle", () => {
    const markup: string = render("claude", claudeStatus, "working");
    expect(markup).toContain("Wait until the session is idle");
    expect(markup).toMatch(/<button[^>]*\sdisabled=""[^>]*>Restart</);
  });

  it("enables Restart on an idle session and still offers Close", () => {
    const markup: string = render("claude", claudeStatus, "idle");
    expect(markup).not.toMatch(/<button[^>]*\sdisabled=""[^>]*>[^<]*Restart</);
    expect(markup).toContain(">Close instance<");
  });

  it("words the close action as cancelling for a child session", () => {
    const markup: string = render("claude", claudeStatus, "idle", { parentId: "boss" });
    expect(markup).toContain(">Cancel session<");
    expect(markup).not.toContain("Close instance");
  });
});

describe("V4 inspector", () => {
  const orchestrator: Partial<Instance> = {
    orchestrator: { config: { maxChildren: 13, idleThresholdMinutes: 10, historyRetentionDays: 30 } },
  };

  it("titles the panel by kind of instance", () => {
    expect(render("claude", claudeStatus)).toContain(">Instance details</h2>");
    expect(render("claude", claudeStatus, "idle", orchestrator)).toContain(">Orchestrator details</h2>");
  });

  it("opens Session with the status and shows the uptime", () => {
    const createdAt: string = new Date(NOW.getTime() - 11 * 60 * 1000).toISOString();
    const markup: string = render("claude", claudeStatus, "working", { createdAt });
    expect(markup).toContain("</svg>Working<");
    expect(markup.indexOf("Working")).toBeLessThan(markup.indexOf(">Provider<"));
    expect(markup).toMatch(/>Uptime<\/span><span[^>]*>11m</);
  });

  it("writes the location in one line", () => {
    expect(render("claude", claudeStatus)).toContain(">projects / shop<");
    const worktree: Partial<Instance> = {
      worktree: { sourcePath: "/workspace/web", branch: "feature/x", created: true },
    };
    expect(render("claude", claudeStatus, "idle", worktree)).toContain(">workspace / web / worktree<");
  });

  it("writes the branch and its remote state in one line, with the pull request", () => {
    const status: LiveStatus = {
      ...claudeStatus,
      upstream: { branch: "feature/checkout", state: "tracking", ahead: 0, behind: 0, remoteName: "origin", pushRef: "x" },
      review: { state: "found", number: 45, kind: "github", url: "https://example.invalid/45", checkedAt: NOW_ISO, stale: false },
    };
    const markup: string = render("claude", status);
    expect(markup).toContain("feature/checkout, pushed");
    expect(markup).not.toContain(">Remote<");
    expect(markup).toContain(">#45</a>");
    expect(render("claude", { ...status, branch: "other" })).not.toContain(", pushed");
  });
});
