import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sessionStatus } from "../liveStatusFormatting";
import type { AgentProvider, AgentState, Instance, LiveStatus } from "../types";
import { Sidebar } from "./Sidebar";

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

describe("Sidebar usage of Gemini", () => {
  it("says unknown without a quota, never 0, and shows the limits it has", () => {
    const status: LiveStatus = { available: true, provider: "gemini", model: "Gemini A", contextPct: 3, updatedAt: NOW_ISO };
    const unknown = render("gemini", status);
    expect(unknown).toContain("Usage");
    expect(unknown).toContain("Unknown");
    expect(unknown).not.toContain("5-hour limit");
    const known = render("gemini", { ...status, sevenDayPct: 40, sevenDayResetsAt: NOW_SECONDS + 3600 });
    expect(known).not.toContain("Unknown");
    expect(known).toContain("7-day limit");
  });
});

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

describe("inspector sections", () => {
  it("shows the four V4 sections in order", () => {
    const markup: string = render("claude", claudeStatus, "idle");
    const positions: number[] = ["Session", "Location", "Provider status", "Actions"].map((title) =>
      markup.indexOf(`<h3 class="text-[10px] font-bold uppercase leading-[12px] tracking-[.09em] text-txt-secondary">${title}</h3>`),
    );
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((first, second) => first - second)).toEqual(positions);
  });

  it("lists model and effort in Session only when reported", () => {
    expect(render("claude", claudeStatus)).toContain("claude-opus-4-5");
    expect(render("codex", codexStatus)).not.toContain("Effort");
  });
});

describe("provider status rows", () => {
  it("treats a native cost of 0 as no cost", () => {
    const markup: string = render("claude", { available: true, provider: "claude", sessionCostUsd: 0, updatedAt: NOW_ISO });
    expect(markup).not.toContain("Session cost");
    expect(markup).not.toContain("Provider status");
  });

  it("shows session cost for a Claude status and no tokens row", () => {
    const markup: string = render("claude", claudeStatus);
    expect(markup).toContain("Session cost");
    expect(markup).toContain("$1.32");
    expect(markup).not.toContain(">Tokens<");
    expect(markup).not.toContain("7-day limit");
  });

  it("shows tokens and both limits with their reset marker for a Codex status and no cost row", () => {
    const markup: string = render("codex", codexStatus);
    expect(markup).toContain(">Tokens<");
    expect(markup).toContain("5-hour limit");
    expect(markup).toContain("7-day limit");
    expect(markup.match(/→/g)?.length).toBe(2);
    expect(markup).not.toContain("Session cost");
  });

  it("drops a limit whose reset time has passed", () => {
    const markup: string = render("codex", { ...codexStatus, sevenDayResetsAt: NOW_SECONDS - 60 });
    expect(markup).not.toContain("7-day limit");
  });

  it("renders no Provider status section and no placeholder when nothing is reported", () => {
    const markup: string = render("claude", { available: true, provider: "claude", branch: "main", updatedAt: NOW_ISO });
    expect(markup).not.toContain("Provider status");
    expect(markup).not.toContain("N/A");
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
    expect(markup).not.toContain("Provider status");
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

  it("draws no bar for an extra usage limit of zero", () => {
    const markup: string = render("claude", { available: true, provider: "claude", extraUsd: 0, extraLimitUsd: 0 });
    expect(markup).toContain("Extra usage");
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

  it("gives an orchestrator its own Capacity section", () => {
    const markup: string = render("claude", claudeStatus, "idle", orchestrator);
    expect(markup).toContain(">Capacity</h3>");
    expect(markup).toMatch(/>Active children<\/span><span[^>]*>0 \/ 13</);
  });

  it("writes the location in one line", () => {
    expect(render("claude", claudeStatus)).toContain(">projects / shop<");
    const worktree: Partial<Instance> = {
      worktree: { sourcePath: "/workspace/web", branch: "feature/x", created: true },
    };
    expect(render("claude", claudeStatus, "idle", worktree)).toContain(">workspace / web / worktree<");
  });

  it("shows the push state, pull request and no push state for another branch", () => {
    const status: LiveStatus = {
      ...claudeStatus,
      upstream: { branch: "feature/checkout", state: "tracking", ahead: 0, behind: 0, remoteName: "origin", pushRef: "x" },
      review: { state: "found", number: 45, kind: "github", url: "https://example.invalid/45", checkedAt: NOW_ISO, stale: false },
    };
    const markup: string = render("claude", status);
    expect(markup).toMatch(/>Remote<\/span><span[^>]*><span[^>]*>Pushed</);
    expect(markup).toContain(">#45</a>");
    expect(render("claude", { ...status, branch: "other" })).not.toContain(">Remote<");
  });
});
