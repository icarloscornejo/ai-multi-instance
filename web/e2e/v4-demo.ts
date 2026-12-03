// The demo data of docs/mi-2.0/design/mi-v4.html (its seed('15') scenario) in the app's own API
// shapes, so a V4 screen and the same app screen show the same content. Used by the comparison
// spec and meant for the snapshots too. Times are relative to FIXED_ISO: fix the clock of both
// pages to it.
import type { Page } from "@playwright/test";
import type { AgentStatesResponse, HistoryRecord, Instance, LiveStatus, SessionData, TicketQueue } from "../src/types";
import { FIXED_ISO, mockApi } from "./fixtures";

const minutesAgo = (minutes: number): string => new Date(Date.parse(FIXED_ISO) - minutes * 60_000).toISOString();
const epochAgo = (minutes: number): number => Date.parse(FIXED_ISO) - minutes * 60_000;

const TITLES: string[] = [
  "Refine request handling",
  "Update navigation states",
  "Add integration coverage",
  "Review cache behavior",
  "Improve accessibility labels",
  "Clean up retry logic",
  "Validate response schema",
  "Optimize background sync",
  "Document API contracts",
  "Resolve pagination edge cases",
  "Improve error recovery",
  "Audit storage limits",
];
const REPOS: string[] = ["api", "web", "mobile"];
const IDLE_THRESHOLD_MINUTES = 10;

const repoPath = (repo: string): string => `/workspace/${repo}`;

// Mirrors the V4's make(): every value follows from the index.
function make(id: string, label: string, parentId: string | null, index: number) {
  const codex: boolean = index % 3 === 1;
  const waiting: boolean = index % 7 === 0;
  const idle: boolean = !waiting && index % 5 === 0;
  const repo: string = REPOS[index % 3];
  const ticket: string | null =
    parentId !== null && index % 4 !== 3 ? `TASK-${100 + index + (parentId === "o2" ? 100 : 0)}` : null;
  return {
    id,
    label,
    parentId,
    ticket,
    repo,
    branch: `feature/task-${100 + index}`,
    codex,
    state: waiting ? ("waiting" as const) : idle ? ("idle" as const) : ("working" as const),
    sinceMinutes: waiting ? 18 - (index % 12) : idle ? (index % 10 === 0 ? 14 : 4) : 2,
    startedMinutes: index + 10,
    contextPct: 25 + (index % 55),
    tokens: 12000 + index * 1300,
    costUsd: codex ? null : 1.2 + index * 0.18,
    limitPct: 43 + (index % 30),
  };
}
type Demo = ReturnType<typeof make>;

const CHILD_COUNT = 15;
const SESSIONS: Demo[] = [
  { ...make("m1", "Development", null, 2), state: "working" },
  { ...make("m2", "Release review", null, 0), sinceMinutes: 25 },
  { ...make("o1", "Orchestrator 01", null, 1), state: "working" },
  { ...make("o2", "Orchestrator 02", null, 2), state: "working" },
  ...Array.from({ length: CHILD_COUNT }, (_unused, index) =>
    make(`a${index}`, TITLES[index % 12], index < Math.ceil(CHILD_COUNT * 0.7) ? "o1" : "o2", index),
  ),
];

export const DEMO_INSTANCES: Instance[] = SESSIONS.map((session) => ({
  id: session.id,
  label: session.label,
  locationPath: repoPath(session.repo),
  tmuxSession: session.id,
  provider: session.codex ? "codex" : "claude",
  command: session.codex ? "codex" : "claude",
  model: session.codex ? "Codex" : "Sonnet",
  effort: null,
  fontSize: 13,
  createdAt: minutesAgo(session.startedMinutes),
  ...(session.parentId !== null && {
    parentId: session.parentId,
    worktree: { sourcePath: repoPath(session.repo), branch: session.branch, created: true },
  }),
  ...(session.ticket !== null && {
    tag: { label: session.ticket, link: `https://example.invalid/ticket/${session.ticket}` },
  }),
  ...(session.id === "o1" && {
    orchestrator: {
      config: { jiraProjects: ["TASK", "CORE"], maxChildren: 13, idleThresholdMinutes: 10, historyRetentionDays: 30 },
    },
  }),
  ...(session.id === "o2" && { orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 30 } } }),
}));

export const DEMO_AGENT_STATES: AgentStatesResponse = Object.fromEntries(
  SESSIONS.map((session) => {
    // Stalled in the V4: an idle child past its parent's threshold.
    const stalled: boolean =
      session.state === "idle" && session.parentId !== null && session.sinceMinutes >= IDLE_THRESHOLD_MINUTES;
    const needSince: string | undefined =
      session.state === "waiting"
        ? minutesAgo(session.sinceMinutes)
        : stalled
          ? minutesAgo(session.sinceMinutes - IDLE_THRESHOLD_MINUTES)
          : undefined;
    const childState = stalled ? ("stalled" as const) : undefined;
    return [session.id, { state: session.state, updatedAt: minutesAgo(session.sinceMinutes), needSince, childState }];
  }),
);

export const DEMO_QUEUE: TicketQueue = {
  project: "TASK",
  generatedAt: FIXED_ISO,
  baseUrl: "https://example.invalid",
  ready: [{ key: "TASK-201", summary: "Validate request payloads" }],
  blocked: [{ key: "TASK-202", summary: "Review migration ordering", blockedBy: ["TASK-100"] }],
  sequenced: [{ key: "TASK-203", summary: "Update reference tests", waitingFor: "TASK-101", sharedFiles: ["src/api.ts"] }],
};

const RESULTS: HistoryRecord["result"][] = [
  { status: "completed", text: "Changes integrated" },
  { status: "completed", text: "Changes integrated" },
  { status: "failed", text: "Verification failed" },
  { status: "cancelled", text: "By user" },
  null,
  { status: "completed", text: "Changes integrated" },
];

export const DEMO_HISTORY: HistoryRecord[] = RESULTS.map((result, index) => {
  const parentId: string = index < 4 ? "o1" : "o2";
  const session: Demo = make(`h${index}`, TITLES[(index + 6) % 12], parentId, index + 20);
  return {
    recordId: session.id,
    id: session.id,
    label: session.label,
    tag: session.ticket === null ? null : { label: session.ticket },
    repo: repoPath(session.repo),
    branch: session.branch,
    parentId,
    parentName: index < 4 ? "Orchestrator 01" : "Orchestrator 02",
    parentCreatedAt: minutesAgo(11),
    result,
    costUsd: session.costUsd,
    startedAt: minutesAgo((index + 2) * 60),
    endedAt: minutesAgo((index + 1) * 30 + (index === 5 ? 24 * 60 : 0)),
  };
});

function sessionData(id: string): SessionData {
  const empty: SessionData = { snapshot: null, stale: false, updatedAt: null };
  if (id === "a0") {
    return {
      stale: false,
      updatedAt: minutesAgo(1),
      snapshot: {
        stages: { names: ["Research", "Implement", "Validate"], current: 1 },
        question: {
          text: "Should I preserve the existing response format or introduce the new contract?",
          options: [
            { label: "Preserve format", text: "Preserve the existing response format." },
            { label: "Use new contract", text: "Introduce the new contract." },
          ],
        },
        budget: 5,
        events: [{ time: epochAgo(500 / 60), text: "Research complete" }],
        tabs: [
          {
            name: "Notes",
            type: "markdown",
            content:
              "# Implementation notes\nPreserve compatibility with existing clients.\n- Validate edge cases\n- Keep the public interface stable",
          },
          { name: "Checks", type: "table", columns: ["Check", "Result"], rows: [["Compatibility", "Passed"], ["Integration", "Pending"]] },
        ],
      },
    };
  }
  if (id === "a1") {
    return {
      stale: true,
      updatedAt: minutesAgo(8),
      snapshot: {
        stages: { names: ["Prepare", "Execute", "Review"], current: 1 },
        tabs: [{ name: "Artifacts", type: "key-value", values: { Output: "Draft available", Version: "2" } }],
      },
    };
  }
  return empty;
}

function liveStatus(session: Demo): LiveStatus {
  return {
    available: true,
    live: true,
    provider: session.codex ? "codex" : "claude",
    model: session.codex ? "Codex" : "Sonnet",
    cwd: repoPath(session.repo),
    branch: session.branch,
    contextPct: session.contextPct,
    inputTokens: session.tokens,
    outputTokens: 0,
    sessionCostUsd: session.costUsd ?? undefined,
    fiveHourPct: session.limitPct,
    updatedAt: FIXED_ISO,
  };
}

// mockApi plus the demo data on top. Returns the same list of unmocked calls.
export async function mockDemoApi(page: Page): Promise<string[]> {
  const unmocked: string[] = await mockApi(page, "app");
  await page.route(
    (url) => /^\/api\/(instances|history|ticket-queue)/.test(url.pathname),
    async (route) => {
      if (route.request().method() !== "GET") {
        return route.fallback();
      }
      const url = new URL(route.request().url());
      const json = (body: unknown): Promise<void> =>
        route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
      if (url.pathname === "/api/instances") return json(DEMO_INSTANCES);
      if (url.pathname === "/api/instances/agent-states") return json(DEMO_AGENT_STATES);
      if (url.pathname === "/api/history") return json(DEMO_HISTORY);
      if (url.pathname === "/api/ticket-queue") {
        const project: string = url.searchParams.get("project") ?? "";
        return json(project === "TASK" ? DEMO_QUEUE : { ...DEMO_QUEUE, project, ready: [], blocked: [], sequenced: [] });
      }
      const match = /^\/api\/instances\/([^/]+)\/(session-data|live-status|terminal-tail)$/.exec(url.pathname);
      const session: Demo | undefined = SESSIONS.find((candidate) => candidate.id === match?.[1]);
      if (match === null || session === undefined) {
        return route.fallback();
      }
      if (match[2] === "session-data") return json(sessionData(session.id));
      if (match[2] === "live-status") return json(liveStatus(session));
      const question: string | undefined = sessionData(session.id).snapshot?.question?.text;
      // The V4 gives Release review a last line of its own.
      const last: string = session.id === "m2" ? "Review complete. Run the integration suite?" : "Awaiting confirmation before continuing.";
      return json({ lines: question === undefined ? [`Working on ${session.label}.`, last] : [question] });
    },
  );
  return unmocked;
}
