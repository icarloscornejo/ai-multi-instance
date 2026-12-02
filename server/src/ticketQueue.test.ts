import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildQueue,
  extractFiles,
  fetchBlockerStatuses,
  fetchOpenTickets,
  JiraConfigError,
  loadJiraConfig,
  loadQueue,
  type JiraConfig,
  type QueueTicket,
} from "./ticketQueue";

// Built at runtime so no credential-looking literal sits in the source.
const DUMMY_CREDENTIAL: string = ["fake", "credential", String(123)].join("-");
const CONFIG: JiraConfig = { baseUrl: "https://example.atlassian.net", email: "dev@example.com", token: DUMMY_CREDENTIAL };

function ticket(key: string, overrides: Partial<QueueTicket> = {}): QueueTicket {
  return { key, summary: `summary ${key}`, category: "new", files: [], blockers: [], ...overrides };
}

describe("extractFiles", () => {
  it("finds paths and bare names, normalizes them and ignores urls", () => {
    const text: string =
      "Touch `server/src/a.ts:12`, {{./web/src/b.tsx}}, README.md. and see https://example.com/docs/page.html for more. Again server/src/a.ts";
    expect(extractFiles(text).sort()).toEqual(["README.md", "server/src/a.ts", "web/src/b.tsx"]);
  });

  it("treats ./README.md and README.md as the same file", () => {
    expect(extractFiles("./README.md and README.md")).toEqual(["README.md"]);
  });

  it("returns nothing when no file is named", () => {
    expect(extractFiles("just prose, version 2.0 and e.g. nothing")).toEqual([]);
  });
});

describe("buildQueue blockers", () => {
  it("marks a ticket blocked by an open blocker and names it", () => {
    const queue = buildQueue([ticket("MI-1"), ticket("MI-2", { blockers: [{ key: "MI-1", category: "new" }] })]);
    expect(queue.ready.map((entry) => entry.key)).toEqual(["MI-1"]);
    expect(queue.blocked).toEqual([{ key: "MI-2", summary: "summary MI-2", blockedBy: ["MI-1"] }]);
  });

  it("does not block on a Done blocker", () => {
    const queue = buildQueue([ticket("MI-2", { blockers: [{ key: "MI-1", category: "done" }] })]);
    expect(queue.ready.map((entry) => entry.key)).toEqual(["MI-2"]);
    expect(queue.blocked).toEqual([]);
  });

  it("keeps a blocker with unknown category blocking unless it was resolved", () => {
    const tickets: QueueTicket[] = [ticket("MI-2", { blockers: [{ key: "MI-1", category: null }] })];
    expect(buildQueue(tickets).blocked.map((entry) => entry.key)).toEqual(["MI-2"]);
    expect(buildQueue(tickets, new Map([["MI-1", "done"]])).ready.map((entry) => entry.key)).toEqual(["MI-2"]);
    expect(buildQueue(tickets, new Map([["MI-1", "indeterminate"]])).blocked.map((entry) => entry.key)).toEqual(["MI-2"]);
  });

  it("offers only the head of a chain and releases the next link when it is done", () => {
    const chain: QueueTicket[] = [
      ticket("MI-1"),
      ticket("MI-2", { blockers: [{ key: "MI-1", category: "new" }] }),
      ticket("MI-3", { blockers: [{ key: "MI-2", category: "new" }] }),
    ];
    const whileOpen = buildQueue(chain);
    expect(whileOpen.ready.map((entry) => entry.key)).toEqual(["MI-1"]);
    expect(whileOpen.blocked.map((entry) => entry.key)).toEqual(["MI-2", "MI-3"]);

    const afterFirstDone = buildQueue(chain.slice(1).map((entry) => (entry.key === "MI-2" ? { ...entry, blockers: [{ key: "MI-1", category: "done" }] } : entry)));
    expect(afterFirstDone.ready.map((entry) => entry.key)).toEqual(["MI-2"]);
    expect(afterFirstDone.blocked).toEqual([{ key: "MI-3", summary: "summary MI-3", blockedBy: ["MI-2"] }]);
  });

  it("returns three empty lists for an empty queue", () => {
    expect(buildQueue([])).toEqual({ ready: [], blocked: [], sequenced: [] });
  });
});

describe("buildQueue file overlap", () => {
  it("walks keys numerically so MI-2 is ready before MI-10", () => {
    const queue = buildQueue([ticket("MI-10", { files: ["a/b.ts"] }), ticket("MI-2", { files: ["a/b.ts"] })]);
    expect(queue.ready.map((entry) => entry.key)).toEqual(["MI-2"]);
    expect(queue.sequenced).toEqual([{ key: "MI-10", summary: "summary MI-10", waitingFor: "MI-2", sharedFiles: ["a/b.ts"] }]);
  });

  it("offers tickets with disjoint files and tickets with no files together", () => {
    const queue = buildQueue([ticket("MI-1", { files: ["a.ts"] }), ticket("MI-2", { files: ["b.ts"] }), ticket("MI-3")]);
    expect(queue.ready.map((entry) => entry.key)).toEqual(["MI-1", "MI-2", "MI-3"]);
  });

  it("sequences a candidate that overlaps an in-progress ticket, which is never offered", () => {
    const queue = buildQueue([ticket("MI-5", { category: "indeterminate", files: ["a.ts"] }), ticket("MI-6", { files: ["a.ts"] })]);
    expect(queue.ready).toEqual([]);
    expect(queue.sequenced).toEqual([{ key: "MI-6", summary: "summary MI-6", waitingFor: "MI-5", sharedFiles: ["a.ts"] }]);
  });

  it("lists an in-progress ticket with an open blocker as blocked and still holds its files", () => {
    const queue = buildQueue([
      ticket("MI-5", { category: "indeterminate", files: ["a.ts"], blockers: [{ key: "MI-4", category: "new" }] }),
      ticket("MI-6", { files: ["a.ts"] }),
    ]);
    expect(queue.blocked).toEqual([{ key: "MI-5", summary: "summary MI-5", blockedBy: ["MI-4"] }]);
    expect(queue.sequenced.map((entry) => entry.key)).toEqual(["MI-6"]);
    expect(queue.ready).toEqual([]);
  });

  it("waits for the numerically lowest holder and reports only the files shared with it", () => {
    const queue = buildQueue([
      ticket("MI-10", { category: "indeterminate", files: ["x.ts", "y.ts"] }),
      ticket("MI-9", { category: "indeterminate", files: ["y.ts"] }),
      ticket("MI-11", { files: ["x.ts", "y.ts"] }),
    ]);
    expect(queue.sequenced).toEqual([{ key: "MI-11", summary: "summary MI-11", waitingFor: "MI-9", sharedFiles: ["y.ts"] }]);
  });

  it("keeps the lowest key as holder of a file whatever the input order", () => {
    const first = buildQueue([ticket("MI-2", { category: "indeterminate", files: ["a.ts"] }), ticket("MI-10", { category: "indeterminate", files: ["a.ts"] }), ticket("MI-11", { files: ["a.ts"] })]);
    const second = buildQueue([ticket("MI-11", { files: ["a.ts"] }), ticket("MI-10", { category: "indeterminate", files: ["a.ts"] }), ticket("MI-2", { category: "indeterminate", files: ["a.ts"] })]);
    expect(first.sequenced[0].waitingFor).toBe("MI-2");
    expect(second.sequenced[0].waitingFor).toBe("MI-2");
  });

  it("does not let a sequenced ticket hold files for later tickets", () => {
    const queue = buildQueue([ticket("MI-1", { files: ["a.ts"] }), ticket("MI-2", { files: ["a.ts", "b.ts"] }), ticket("MI-3", { files: ["b.ts"] })]);
    expect(queue.ready.map((entry) => entry.key)).toEqual(["MI-1", "MI-3"]);
    expect(queue.sequenced.map((entry) => entry.key)).toEqual(["MI-2"]);
  });
});

function jsonResponse(body: unknown, status: number = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function rawIssue(key: string, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    key,
    fields: { summary: `summary ${key}`, description: null, status: { statusCategory: { key: "new" } }, issuelinks: [], ...fields },
  };
}

function client(fetchStub: ReturnType<typeof vi.fn>, signal: AbortSignal = new AbortController().signal) {
  return { fetch: fetchStub as unknown as typeof fetch, config: CONFIG, signal };
}

describe("fetchOpenTickets", () => {
  it("sends an authenticated, field-limited, quoted query and parses issues and links", async () => {
    const fetchStub = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        isLast: true,
        issues: [
          rawIssue("MI-2", {
            description: "Edit server/src/a.ts please",
            issuelinks: [
              { type: { name: "Blocks" }, inwardIssue: { key: "MI-1", fields: { status: { statusCategory: { key: "indeterminate" } } } } },
              { type: { name: "Blocks" }, outwardIssue: { key: "MI-9" } },
              { type: { name: "Relates" }, inwardIssue: { key: "MI-8", fields: { status: { statusCategory: { key: "new" } } } } },
              { type: { name: "Blocks" }, inwardIssue: { key: "OTHER-1" } },
            ],
          }),
        ],
      })
    );
    const tickets = await fetchOpenTickets(client(fetchStub), "MI");

    expect(tickets).toEqual([
      {
        key: "MI-2",
        summary: "summary MI-2",
        category: "new",
        files: ["server/src/a.ts"],
        blockers: [
          { key: "MI-1", category: "indeterminate" },
          { key: "OTHER-1", category: null },
        ],
      },
    ]);
    const [requestUrl, init] = fetchStub.mock.calls[0] as [string, RequestInit];
    const parsed: URL = new URL(requestUrl);
    expect(parsed.origin + parsed.pathname).toBe("https://example.atlassian.net/rest/api/2/search/jql");
    expect(parsed.searchParams.get("jql")).toBe('project = "MI" AND statusCategory != Done');
    expect(parsed.searchParams.get("fields")).toBe("summary,description,status,issuelinks");
    expect(init.redirect).toBe("error");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from(`dev@example.com:${DUMMY_CREDENTIAL}`).toString("base64")}`);
  });

  it("reads an ADF description without fusing a line break into the next word", async () => {
    const adf = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "notes" }, { type: "hardBreak" }, { type: "text", text: "server/" }, { type: "text", text: "a.ts" }] },
        { type: "codeBlock", content: [{ type: "text", text: "see" }] },
        { type: "paragraph", content: [{ type: "text", text: "web/src/b.ts" }] },
      ],
    };
    const fetchStub = vi.fn().mockResolvedValueOnce(jsonResponse({ isLast: true, issues: [rawIssue("MI-2", { description: adf })] }));
    const [only] = await fetchOpenTickets(client(fetchStub), "MI");
    expect(only.files.sort()).toEqual(["server/a.ts", "web/src/b.ts"]);
  });

  it("follows nextPageToken to the last page", async () => {
    const fetchStub = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ isLast: false, nextPageToken: "tok2", issues: [rawIssue("MI-1")] }))
      .mockResolvedValueOnce(jsonResponse({ isLast: true, issues: [rawIssue("MI-2")] }));
    const tickets = await fetchOpenTickets(client(fetchStub), "MI");
    expect(tickets.map((entry) => entry.key)).toEqual(["MI-1", "MI-2"]);
    expect(new URL((fetchStub.mock.calls[1] as [string])[0]).searchParams.get("nextPageToken")).toBe("tok2");
  });

  it("throws instead of returning a partial list at the page cap", async () => {
    const fetchStub = vi.fn().mockImplementation(async () => jsonResponse({ isLast: false, nextPageToken: "more", issues: [rawIssue("MI-1")] }));
    await expect(fetchOpenTickets(client(fetchStub), "MI")).rejects.toThrow();
    expect(fetchStub).toHaveBeenCalledTimes(10);
  });

  it("throws when Jira says there is more but gives no cursor", async () => {
    const fetchStub = vi.fn().mockResolvedValueOnce(jsonResponse({ isLast: false, issues: [] }));
    await expect(fetchOpenTickets(client(fetchStub), "MI")).rejects.toThrow();
  });

  it("throws on a non-ok answer without leaking the token or the url", async () => {
    const fetchStub = vi.fn().mockResolvedValueOnce(jsonResponse({ errorMessages: ["nope"] }, 401));
    const failure: Error = await fetchOpenTickets(client(fetchStub), "MI").then(
      () => new Error("did not throw"),
      (error: Error) => error
    );
    expect(failure.message).not.toContain("did not throw");
    expect(failure.message).not.toContain(DUMMY_CREDENTIAL);
    expect(failure.message).not.toContain("atlassian.net");
  });

  it("throws on a malformed body", async () => {
    const fetchStub = vi.fn().mockResolvedValueOnce(jsonResponse({ unexpected: true }));
    await expect(fetchOpenTickets(client(fetchStub), "MI")).rejects.toThrow();
  });

  it("rejects a project key that could alter the query", async () => {
    const fetchStub = vi.fn();
    await expect(fetchOpenTickets(client(fetchStub), 'MI" OR project = "X')).rejects.toThrow();
    expect(fetchStub).not.toHaveBeenCalled();
  });
});

describe("fetchBlockerStatuses", () => {
  it("makes no call when there is nothing to look up", async () => {
    const fetchStub = vi.fn();
    expect((await fetchBlockerStatuses(client(fetchStub), [])).size).toBe(0);
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it("looks up valid keys once each and skips malformed keys", async () => {
    const fetchStub = vi.fn().mockResolvedValueOnce(
      jsonResponse({ isLast: true, issues: [{ key: "MI-1", fields: { status: { statusCategory: { key: "done" } } } }] })
    );
    const statuses = await fetchBlockerStatuses(client(fetchStub), ["MI-1", "MI-1", 'bad" OR x', "MI-7"]);
    expect(statuses.get("MI-1")).toBe("done");
    expect(statuses.has("MI-7")).toBe(false);
    const jql: string | null = new URL((fetchStub.mock.calls[0] as [string])[0]).searchParams.get("jql");
    expect(jql).toBe('key in ("MI-1","MI-7")');
  });

  it("lets a network failure during the lookup fail the queue", async () => {
    const fetchStub = vi.fn().mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(fetchBlockerStatuses(client(fetchStub), ["MI-1"])).rejects.toBeInstanceOf(TypeError);
  });

  it("splits more than 50 keys into several queries and passes the shared signal", async () => {
    const keys: string[] = Array.from({ length: 51 }, (_unused, index) => `MI-${index + 1}`);
    const fetchStub = vi.fn().mockImplementation(async () => jsonResponse({ isLast: true, issues: [] }));
    const controller: AbortController = new AbortController();
    await fetchBlockerStatuses(client(fetchStub, controller.signal), keys);
    expect(fetchStub).toHaveBeenCalledTimes(2);
    expect((fetchStub.mock.calls[0] as [string, RequestInit])[1].signal).toBe(controller.signal);
  });

  it("answers with no statuses when Jira refuses the lookup, so the keys keep blocking", async () => {
    const fetchStub = vi.fn().mockResolvedValueOnce(jsonResponse({ errorMessages: ["An issue with key does not exist"] }, 400));
    expect((await fetchBlockerStatuses(client(fetchStub), ["MI-1"])).size).toBe(0);
  });
});

describe("loadQueue", () => {
  it("releases a dependent whose Done blocker the open-only search hides", async () => {
    const fetchStub = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ isLast: true, issues: [rawIssue("MI-2", { issuelinks: [{ type: { name: "Blocks" }, inwardIssue: { key: "MI-1" } }] })] })
      )
      .mockResolvedValueOnce(jsonResponse({ isLast: true, issues: [{ key: "MI-1", fields: { status: { statusCategory: { key: "done" } } } }] }));
    const result = await loadQueue({ fetch: fetchStub as unknown as typeof fetch, config: CONFIG }, "MI");
    expect(result.project).toBe("MI");
    expect(result.baseUrl).toBe(CONFIG.baseUrl);
    expect(Number.isNaN(Date.parse(result.generatedAt))).toBe(false);
    expect(result.ready.map((entry) => entry.key)).toEqual(["MI-2"]);
    expect(fetchStub).toHaveBeenCalledTimes(2);
  });

  it("uses the open set as the answer for a blocker it already fetched, with no second call", async () => {
    const fetchStub = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        isLast: true,
        issues: [rawIssue("MI-1"), rawIssue("MI-2", { issuelinks: [{ type: { name: "Blocks" }, inwardIssue: { key: "MI-1" } }] })],
      })
    );
    const result = await loadQueue({ fetch: fetchStub as unknown as typeof fetch, config: CONFIG }, "MI");
    expect(result.ready.map((entry) => entry.key)).toEqual(["MI-1"]);
    expect(result.blocked.map((entry) => entry.key)).toEqual(["MI-2"]);
    expect(fetchStub).toHaveBeenCalledTimes(1);
  });

  it("answers an empty project with three empty lists", async () => {
    const fetchStub = vi.fn().mockResolvedValueOnce(jsonResponse({ isLast: true, issues: [] }));
    const result = await loadQueue({ fetch: fetchStub as unknown as typeof fetch, config: CONFIG }, "MI");
    expect([result.ready, result.blocked, result.sequenced]).toEqual([[], [], []]);
  });
});

describe("loadJiraConfig", () => {
  let directory: string;
  let configPath: string;

  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), "ticket-queue-"));
    configPath = path.join(directory, "config.json");
  });

  afterEach(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });

  async function writeConfig(overrides: Record<string, unknown> = {}): Promise<void> {
    const body = { jira_base_url: "https://example.atlassian.net", jira_token_env: "JIRA_PERSONAL_TOKEN", jira_auth_email: "dev@example.com", ...overrides };
    await fs.writeFile(configPath, JSON.stringify(body));
  }

  it("loads a valid config and reads the token from the named variable", async () => {
    await writeConfig();
    expect(await loadJiraConfig({ JIRA_PERSONAL_TOKEN: DUMMY_CREDENTIAL }, configPath)).toEqual(CONFIG);
  });

  it.each(["MY_JIRA_TOKEN", "JIRA_PERSONAL_TOKEN"])("accepts %s as the token variable name", async (name) => {
    await writeConfig({ jira_token_env: name });
    expect((await loadJiraConfig({ [name]: DUMMY_CREDENTIAL }, configPath)).token).toBe(DUMMY_CREDENTIAL);
  });

  it.each(["GITLAB_TOKEN", "DASHBOARD_PASSWORD", "GITHUB_TOKEN", "GITHUB_JIRA_TOKEN", "GH_JIRA_TOKEN", "path", "JIRA TOKEN"])(
    "rejects %s as the token variable name",
    async (name) => {
      await writeConfig({ jira_token_env: name });
      await expect(loadJiraConfig({ [name]: DUMMY_CREDENTIAL }, configPath)).rejects.toBeInstanceOf(JiraConfigError);
    }
  );

  it.each([
    ["an http base url", { jira_base_url: "http://example.atlassian.net" }],
    ["a base url with credentials", { jira_base_url: "https://user:pass@example.atlassian.net" }],
    ["a missing email", { jira_auth_email: undefined }],
    ["a non-string base url", { jira_base_url: 5 }],
  ])("rejects %s", async (_label, overrides) => {
    await writeConfig(overrides);
    await expect(loadJiraConfig({ JIRA_PERSONAL_TOKEN: DUMMY_CREDENTIAL }, configPath)).rejects.toBeInstanceOf(JiraConfigError);
  });

  it("rejects a missing file, malformed json and an unset token", async () => {
    await expect(loadJiraConfig({ JIRA_PERSONAL_TOKEN: DUMMY_CREDENTIAL }, configPath)).rejects.toBeInstanceOf(JiraConfigError);
    await fs.writeFile(configPath, "{not json");
    await expect(loadJiraConfig({ JIRA_PERSONAL_TOKEN: DUMMY_CREDENTIAL }, configPath)).rejects.toBeInstanceOf(JiraConfigError);
    await writeConfig();
    await expect(loadJiraConfig({}, configPath)).rejects.toBeInstanceOf(JiraConfigError);
  });
});
