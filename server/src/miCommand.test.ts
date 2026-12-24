import { execFile, execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

const miScript: string = fileURLToPath(new URL("../scripts/shims/mi", import.meta.url));
const TOKEN = "t".repeat(64);

interface RecordedRequest {
  method: string;
  url: string;
  authorization: string | undefined;
  cookie: string | undefined;
  body: unknown;
}

interface FakeReply {
  status: number;
  // A string is sent as is (NDJSON, plain text); anything else as JSON.
  body?: unknown;
  // Chunks written one by one, then the response ends; used to cut a stream short.
  chunks?: string[];
  // Destroy the socket after the chunks instead of ending cleanly.
  destroyAfter?: boolean;
  // Never answer: lets the CLI's own timeout fire.
  hang?: boolean;
}

interface MiResult {
  code: number;
  stdout: string;
  stderr: string;
}

let server: http.Server;
let baseUrl: string;
let requests: RecordedRequest[] = [];
let reply: FakeReply = { status: 200, body: {} };

beforeAll(async () => {
  server = http.createServer((request, response) => {
    const parts: Buffer[] = [];
    request.on("data", (part: Buffer) => parts.push(part));
    request.on("end", () => {
      const raw: string = Buffer.concat(parts).toString("utf8");
      requests.push({
        method: request.method ?? "",
        url: request.url ?? "",
        authorization: request.headers.authorization,
        cookie: request.headers.cookie,
        body: raw === "" ? undefined : JSON.parse(raw),
      });
      if (reply.hang) return;
      // The password login the conductor commands start with; its answer is not the test's reply.
      if (request.url === "/api/auth/login") {
        response.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": "ccdash_auth=abc; Path=/; HttpOnly" });
        response.end("{}");
        return;
      }
      if (reply.chunks !== undefined) {
        response.writeHead(reply.status, { "Content-Type": "application/x-ndjson" });
        for (const chunk of reply.chunks) response.write(chunk);
        if (reply.destroyAfter) response.destroy();
        else response.end();
        return;
      }
      const isText: boolean = typeof reply.body === "string";
      response.writeHead(reply.status, { "Content-Type": isText ? "text/plain" : "application/json" });
      response.end(isText ? (reply.body as string) : JSON.stringify(reply.body ?? {}));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  requests = [];
  reply = { status: 200, body: {} };
});

// Async on purpose: the fake server lives in this process, so a blocking spawn would deadlock it.
function runMi(args: string[], env: Record<string, string | undefined> = {}, input?: string): Promise<MiResult> {
  const fullEnvironment: Record<string, string> = {
    PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
    MI_URL: baseUrl,
    MI_TOKEN: TOKEN,
    MI_INSTANCE_ID: "orchestrator-1",
  };
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) delete fullEnvironment[name];
    else fullEnvironment[name] = value;
  }
  return new Promise((resolve) => {
    const spawned = execFile(miScript, args, { env: fullEnvironment, timeout: 20_000 }, (error, stdout, stderr) => {
      const code: number = error === null ? 0 : typeof error.code === "number" ? error.code : 99;
      resolve({ code, stdout, stderr });
    });
    if (input !== undefined) spawned.stdin?.end(input);
  });
}

const createdInstance = { id: "child-1", label: "MI-17", locationPath: "/repos/app", worktree: { branch: "MI-17-thing", path: "/wt" } };
const doneLine: string = JSON.stringify({ type: "done", instance: createdInstance }) + "\n";

describe("mi child create", () => {
  it("posts the child to the orchestrator route with the bearer token and prints it", async () => {
    reply = {
      status: 201,
      chunks: [
        JSON.stringify({ type: "step", id: "worktree", label: "Creating worktree" }) + "\n",
        JSON.stringify({ type: "step-done", id: "worktree", ms: 5 }) + "\n",
        doneLine,
      ],
    };
    const result = await runMi([
      "child", "create", "--repo", "/repos/app", "--branch", "MI-17-thing", "--base", "develop",
      "--label", "MI-17", "--link", "https://example.com/MI-17", "--message", "do the thing",
    ]);
    expect(result.code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ method: "POST", url: "/api/orchestrator/children", authorization: `Bearer ${TOKEN}` });
    expect(requests[0].body).toEqual({
      locationPath: "/repos/app",
      label: "MI-17-thing",
      branchAction: { type: "create", branch: "MI-17-thing", baseBranch: "develop" },
      tag: { label: "MI-17", link: "https://example.com/MI-17" },
      message: "do the thing",
    });
    expect(result.stdout.trim()).toBe("created child-1 (MI-17-thing)");
    expect(result.stderr).toContain("Creating worktree");
  });

  it("defaults the base branch to main and sends no tag, message or label it was not given", async () => {
    reply = { status: 201, chunks: [doneLine] };
    await runMi(["child", "create", "--repo", "/repos/app", "--branch", "feature"]);
    expect(requests[0].body).toEqual({
      locationPath: "/repos/app",
      label: "feature",
      branchAction: { type: "create", branch: "feature", baseBranch: "main" },
    });
  });

  describe("--branch on a real repository", () => {
    let workFolder: string;
    let repoPath: string;

    const git = (cwd: string, ...args: string[]): void => {
      execFileSync("git", args, { cwd, stdio: "ignore", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } });
    };

    beforeEach(async () => {
      workFolder = await fs.mkdtemp(path.join(os.tmpdir(), "mi-branch-"));
      const originPath: string = path.join(workFolder, "origin.git");
      repoPath = path.join(workFolder, "repo");
      git(workFolder, "init", "--bare", "-b", "main", originPath);
      git(workFolder, "clone", originPath, repoPath);
      git(repoPath, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--allow-empty", "-m", "first");
      git(repoPath, "push", "origin", "main");
      reply = { status: 201, chunks: [doneLine] };
    });

    afterEach(async () => {
      await fs.rm(workFolder, { recursive: true, force: true });
    });

    it("checks the branch out when it already exists locally", async () => {
      git(repoPath, "branch", "GATE-81-reland-1");
      await runMi(["child", "create", "--repo", repoPath, "--branch", "GATE-81-reland-1", "--base", "develop"]);
      expect(requests[0].body).toMatchObject({ branchAction: { type: "checkout", branch: "GATE-81-reland-1" } });
    });

    it("checks the branch out when it exists only on origin, even if not fetched yet", async () => {
      const otherClone: string = path.join(workFolder, "other");
      git(workFolder, "clone", path.join(workFolder, "origin.git"), otherClone);
      git(otherClone, "push", "origin", "main:remote-only");
      await runMi(["child", "create", "--repo", repoPath, "--branch", "remote-only"]);
      expect(requests[0].body).toMatchObject({ branchAction: { type: "checkout", branch: "remote-only" } });
    });

    it("creates the branch from --base when it exists nowhere", async () => {
      await runMi(["child", "create", "--repo", repoPath, "--branch", "brand-new", "--base", "develop"]);
      expect(requests[0].body).toMatchObject({ branchAction: { type: "create", branch: "brand-new", baseBranch: "develop" } });
    });
  });

  it("sends --command, --model and --effort, and refuses them empty", async () => {
    reply = { status: 201, chunks: [doneLine] };
    await runMi(["child", "create", "--repo", "/repos/app", "--command", " /bin/wrap.sh ", "--model", "opus", "--effort", "high"]);
    expect(requests[0].body).toEqual({ locationPath: "/repos/app", command: "/bin/wrap.sh", model: "opus", effort: "high" });
    const refused = await runMi(["child", "create", "--repo", "/repos/app", "--command", " "]);
    expect(refused.code).toBe(2);
    expect(requests).toHaveLength(1);
  });

  it("sends --provider only when given, and refuses an unknown one", async () => {
    reply = { status: 201, chunks: [doneLine] };
    await runMi(["child", "create", "--repo", "/repos/app", "--provider", "codex"]);
    expect(requests[0].body).toEqual({ locationPath: "/repos/app", provider: "codex" });
    const refused = await runMi(["child", "create", "--repo", "/repos/app", "--provider", "cursor"]);
    expect(refused.code).toBe(2);
    expect(requests).toHaveLength(1);
  });

  it("uses --name as the instance label when there is no branch", async () => {
    reply = { status: 201, chunks: [doneLine] };
    await runMi(["child", "create", "--repo", "/repos/app", "--name", "second"]);
    expect(requests[0].body).toEqual({ locationPath: "/repos/app", label: "second" });
  });

  it("resolves a relative repo path before sending it", async () => {
    reply = { status: 201, chunks: [doneLine] };
    await runMi(["child", "create", "--repo", "some/dir"]);
    expect((requests[0].body as { locationPath: string }).locationPath).toBe(path.resolve("some/dir"));
  });

  it("names the branch it was asked for when the instance has no worktree, and none when unknown", async () => {
    reply = { status: 201, chunks: [JSON.stringify({ type: "done", instance: { id: "c2", label: "x" } }) + "\n"] };
    const withBranch = await runMi(["child", "create", "--repo", "/r", "--branch", "feat"]);
    expect(withBranch.stdout.trim()).toBe("created c2 (feat)");
    const withoutBranch = await runMi(["child", "create", "--repo", "/r"]);
    expect(withoutBranch.stdout.trim()).toBe("created c2");
  });

  it("prints only the instance as JSON with --json and keeps progress off stdout", async () => {
    reply = { status: 201, chunks: [JSON.stringify({ type: "step", id: "a", label: "Step A" }) + "\n", doneLine] };
    const result = await runMi(["child", "create", "--repo", "/r", "--json"]);
    expect(JSON.parse(result.stdout)).toEqual(createdInstance);
  });

  it("reads an event split across chunks and shows a warning without failing", async () => {
    const warning: string = JSON.stringify({ type: "step-warning", id: "fetch", message: "slow remote" }) + "\n";
    reply = { status: 201, chunks: [warning.slice(0, 10), warning.slice(10), doneLine.slice(0, 7), doneLine.slice(7)] };
    const result = await runMi(["child", "create", "--repo", "/r"]);
    expect(result.code).toBe(0);
    expect(result.stderr).toContain("slow remote");
  });

  it("fails with the stream's error message", async () => {
    reply = { status: 201, chunks: [JSON.stringify({ type: "error", message: "git exploded" }) + "\n"] };
    const result = await runMi(["child", "create", "--repo", "/r"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("mi: git exploded");
    expect(result.stdout).toBe("");
  });

  it.each([
    ["the stream ends with no final event", { status: 201, chunks: [JSON.stringify({ type: "step", id: "a", label: "A" }) + "\n"] } as FakeReply],
    ["the connection drops mid stream", { status: 201, chunks: ['{"type":"step","id"'], destroyAfter: true } as FakeReply],
  ])("exits 1 without retrying when %s", async (_name, scenario) => {
    reply = scenario;
    const result = await runMi(["child", "create", "--repo", "/r", "--json"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("no confirmation");
    expect(result.stderr).toContain("mi child list");
    expect(result.stdout).toBe("");
    expect(requests).toHaveLength(1);
  });

  it("accepts a final event the server did not end with a newline", async () => {
    reply = { status: 201, chunks: [doneLine.trimEnd()] };
    const result = await runMi(["child", "create", "--repo", "/r"]);
    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe("created child-1 (MI-17-thing)");
  });

  it("treats a garbled stream line as unconfirmed and shows why", async () => {
    reply = { status: 201, chunks: ["this is not json\n"] };
    const result = await runMi(["child", "create", "--repo", "/r"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("stream read failed");
    expect(result.stderr).toContain("no confirmation");
  });

  it("does not take -h as help when it is the value of a flag", async () => {
    reply = { status: 201, chunks: [doneLine] };
    // Spaced form: a usage error, not the help text. The = form carries the value through.
    const spaced = await runMi(["child", "create", "--repo", "/r", "--message", "-h"]);
    expect(spaced.code).toBe(2);
    expect(spaced.stdout).toBe("");
    const joined = await runMi(["child", "create", "--repo", "/r", "--message=-h"]);
    expect(joined.code).toBe(0);
    expect((requests[0].body as { message: string }).message).toBe("-h");
  });

  it("says MI answered something that is not JSON on a 200 with a bad body", async () => {
    reply = { status: 200, body: "<html>not the api</html>" };
    const result = await runMi(["child", "list"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("not JSON");
    expect(result.stderr).not.toContain("cannot reach");
  });

  it.each([
    ["the cap","This orchestrator already has 2 children, its limit."],
    ["a duplicate name", "An instance named 'x' is already running here"],
    ["no locations", "Configure locations first."],
  ])("shows a 409 for %s as a conflict with the server text", async (_name, text) => {
    reply = { status: 409, body: { error: text } };
    const result = await runMi(["child", "create", "--repo", "/r"]);
    expect(result.code).toBe(1);
    expect(result.stderr.trim()).toBe(`mi: conflict: ${text}`);
  });
});

describe("mi child send and messages", () => {
  const message = { id: "m1", status: "queued", createdAt: "2026-01-01T00:00:00.000Z", deliveredAt: null };

  it("posts the text to the messages route", async () => {
    reply = { status: 201, body: message };
    const result = await runMi(["child", "send", "a1", "go on"]);
    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe("queued m1");
    expect(requests).toEqual([expect.objectContaining({ method: "POST", url: "/api/orchestrator/children/a1/messages", body: { text: "go on" } })]);
  });

  it("takes a text that starts with a dash after --, even --help", async () => {
    reply = { status: 201, body: message };
    const result = await runMi(["child", "send", "a1", "--", "--help"]);
    expect(result.code).toBe(0);
    expect(requests[0].body).toEqual({ text: "--help" });
  });

  it("lists the messages of a child, as a table or as JSON", async () => {
    reply = { status: 200, body: [message] };
    const table = await runMi(["child", "messages", "a1"]);
    expect(table.stdout).toMatch(/ID\s+STATUS\s+CREATED\s+DELIVERED/);
    expect(table.stdout).toMatch(/m1\s+queued\s+2026-01-01T00:00:00.000Z\s+-/);
    expect(requests[0]).toMatchObject({ method: "GET", url: "/api/orchestrator/children/a1/messages" });
    const json = await runMi(["child", "messages", "a1", "--json"]);
    expect(JSON.parse(json.stdout)).toEqual([message]);
  });

  it.each([
    ["send without a text", ["child", "send", "a1"]],
    ["send with a blank text", ["child", "send", "a1", " "]],
    ["send with two texts", ["child", "send", "a1", "x", "y"]],
    ["messages without an id", ["child", "messages"]],
  ])("is a usage error and sends nothing: %s", async (_name, args) => {
    expect((await runMi(args)).code).toBe(2);
    expect(requests).toHaveLength(0);
  });
});

describe("mi child list", () => {
  const children = [
    { id: "a1", label: "MI-17", locationPath: "/r", branch: "MI-17-x", tag: { label: "MI-17", link: "https://e.com" }, createdAt: "t", session: "present", state: "stalled", needSince: "2026-01-01T00:10:00.000Z", stalled: true, deliveredAt: null },
    { id: "b2", label: "other", locationPath: "/r", branch: null, tag: null, createdAt: "t", session: "absent", state: "delivered", needSince: null, stalled: false, deliveredAt: "2026-01-01T00:20:00.000Z" },
  ];

  it("prints aligned columns with a dash for a missing branch or tag", async () => {
    reply = { status: 200, body: children };
    const result = await runMi(["child", "list"]);
    expect(requests[0]).toMatchObject({ method: "GET", url: "/api/orchestrator/children", authorization: `Bearer ${TOKEN}` });
    const lines: string[] = result.stdout.trim().split("\n");
    expect(lines[0].split(/\s+/)).toEqual(["ID", "LABEL", "BRANCH", "PROVIDER", "STATE", "AGENT", "STALLED", "DELIVERED", "SESSION", "TAG", "DETAIL"]);
    expect(lines[1].split(/\s+/)).toEqual(["a1", "MI-17", "MI-17-x", "-", "stalled", "-", "yes", "-", "present", "MI-17", "-"]);
    expect(lines[2].split(/\s+/)).toEqual(["b2", "other", "-", "-", "delivered", "-", "-", "2026-01-01T00:20:00.000Z", "absent", "-", "-"]);
  });

  it("prints the raw array with --json", async () => {
    reply = { status: 200, body: children };
    expect(JSON.parse((await runMi(["child", "list", "--json"])).stdout)).toEqual(children);
  });

  it("says there are no children", async () => {
    reply = { status: 200, body: [] };
    expect((await runMi(["child", "list"])).stdout.trim()).toBe("no children");
  });
});

describe("mi child close", () => {
  it("closes without a result when none is given", async () => {
    reply = { status: 200, body: { id: "a1", closed: true } };
    const result = await runMi(["child", "close", "a1"]);
    expect(requests[0]).toMatchObject({ method: "POST", url: "/api/orchestrator/children/a1/close", authorization: `Bearer ${TOKEN}` });
    expect(requests[0].body).toEqual({});
    expect(result.stdout.trim()).toBe("closed a1");
    expect(result.code).toBe(0);
  });

  it("sends the status, text and link as the result", async () => {
    reply = { status: 200, body: { id: "a1", closed: true } };
    await runMi(["child", "close", "a1", "--status", "completed", "--text", "merged and green", "--link", "https://example.com/pr/1"]);
    expect(requests[0].body).toEqual({ result: { status: "completed", text: "merged and green", link: "https://example.com/pr/1" } });
  });

  it("reports a kept worktree on stderr and still succeeds", async () => {
    reply = { status: 200, body: { id: "a1", closed: true, warning: "worktree has uncommitted changes" } };
    const result = await runMi(["child", "close", "a1"]);
    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe("closed a1");
    expect(result.stderr).toContain("kept worktree: worktree has uncommitted changes");
  });

  it("keeps the warning inside the object with --json", async () => {
    const answer = { id: "a1", closed: true, warning: "kept" };
    reply = { status: 200, body: answer };
    const result = await runMi(["child", "close", "a1", "--json"]);
    expect(JSON.parse(result.stdout)).toEqual(answer);
  });

  it("says the child was already closed, with the recorded result when there is one", async () => {
    reply = { status: 200, body: { id: "a1", closed: true, alreadyClosed: true } };
    const bare = await runMi(["child", "close", "a1"]);
    expect([bare.code, bare.stdout.trim()]).toEqual([0, "already closed a1"]);
    const answer = { id: "a1", closed: true, alreadyClosed: true, result: { status: "completed", text: "merged" } };
    reply = { status: 200, body: answer };
    expect((await runMi(["child", "close", "a1"])).stdout.trim()).toBe("already closed a1 (completed: merged)");
    expect(JSON.parse((await runMi(["child", "close", "a1", "--json"])).stdout)).toEqual(answer);
  });

  it("shows the server text of a 409 and an unknown child as not found", async () => {
    reply = { status: 409, body: { error: "Could not confirm the session stopped." } };
    expect((await runMi(["child", "close", "a1"])).stderr.trim()).toBe("mi: conflict: Could not confirm the session stopped.");
    reply = { status: 404, body: { error: "Child not found." } };
    const missing = await runMi(["child", "close", "zz"]);
    expect(missing.code).toBe(1);
    expect(missing.stderr.trim()).toBe("mi: not found: Child not found.");
  });
});

describe("mi child detach", () => {
  it("detaches the child", async () => {
    reply = { status: 200, body: { id: "a1", detached: true } };
    const result = await runMi(["child", "detach", "a1"]);
    expect(requests[0]).toMatchObject({ method: "POST", url: "/api/orchestrator/children/a1/detach", authorization: `Bearer ${TOKEN}` });
    expect(result.stdout.trim()).toBe("detached a1");
    expect(JSON.parse((await runMi(["child", "detach", "a1", "--json"])).stdout)).toEqual({ id: "a1", detached: true });
  });

  it("encodes the id in the path", async () => {
    reply = { status: 200, body: { id: "a/b", detached: true } };
    await runMi(["child", "detach", "a/b"]);
    expect(requests[0].url).toBe("/api/orchestrator/children/a%2Fb/detach");
  });
});

describe("mi transport and authorization errors", () => {
  it("says a 401 is not authorized", async () => {
    reply = { status: 401, body: { error: "Invalid orchestrator token." } };
    const result = await runMi(["child", "list"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("mi: not authorized");
    expect(result.stderr).toContain("Invalid orchestrator token.");
  });

  it("says a 403 only works from this machine", async () => {
    reply = { status: 403, body: { error: "Orchestrator routes are local only." } };
    const result = await runMi(["child", "list"]);
    expect(result.stderr).toContain("mi: not authorized from this address");
  });

  it("falls back to the status line and body when the error is not JSON", async () => {
    reply = { status: 502, body: "Bad gateway from a proxy" };
    const result = await runMi(["child", "list"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("HTTP 502");
    expect(result.stderr).toContain("Bad gateway from a proxy");
  });

  it("says it cannot reach MI when nothing listens", async () => {
    const result = await runMi(["child", "list"], { MI_URL: "http://127.0.0.1:1/api" });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("cannot reach MI at http://127.0.0.1:1/api");
  });

  it("tells the agent a timed out close may still complete", async () => {
    reply = { hang: true, status: 200 };
    const result = await runMi(["child", "close", "a1"], { MI_TIMEOUT_MS: "300" });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("may still complete");
  });

  it("tells the agent a timed out detach may have completed", async () => {
    reply = { hang: true, status: 200 };
    const result = await runMi(["child", "detach", "a1"], { MI_TIMEOUT_MS: "300" });
    expect(result.stderr).toContain("may have completed");
  });

  it("uses MI_CONDUCTOR_TOKEN when there is no MI_TOKEN, which wins when both are set", async () => {
    reply = { status: 200, body: [] };
    const narrower: string = "n".repeat(64);
    await runMi(["child", "list"], { MI_TOKEN: undefined, MI_CONDUCTOR_TOKEN: narrower });
    await runMi(["child", "list"], { MI_CONDUCTOR_TOKEN: narrower });
    expect(requests.map((request) => request.authorization)).toEqual([`Bearer ${narrower}`, `Bearer ${TOKEN}`]);
  });

  // This Mac may or may not have MI on the default port: either answer proves the URL was used.
  it("defaults to the local API when MI_URL is not set", async () => {
    const result = await runMi(["child", "list"], { MI_URL: undefined });
    expect(result.stderr).not.toContain("not set");
    expect(result.stderr).toMatch(/cannot reach MI at http:\/\/127\.0\.0\.1:3001\/api|not authorized/);
  });

  describe("conductor token", () => {
    const withPassword = { MI_PASSWORD: "pw", MI_TOKEN: undefined };

    it("creates one by name after a password login and prints only the token", async () => {
      reply = { status: 201, body: { name: "drvr", token: "c".repeat(64) } };
      const result = await runMi(["conductor", "token", "create", "drvr"], withPassword);
      expect(result.code).toBe(0);
      expect(result.stdout).toBe(`${"c".repeat(64)}\n`);
      expect(requests[0]).toMatchObject({ method: "POST", url: "/api/auth/login", body: { password: "pw" } });
      expect(requests[1]).toMatchObject({ method: "POST", url: "/api/conductor-tokens", cookie: "ccdash_auth=abc", body: { name: "drvr" } });
    });

    it("lists the entries", async () => {
      reply = { status: 200, body: [{ name: "drvr", createdAt: "2026-12-15T10:00:00.000Z" }] };
      const result = await runMi(["conductor", "token", "list"], withPassword);
      expect(result.stdout).toContain("drvr");
      expect(result.stdout).toContain("2026-12-15T10:00:00.000Z");
      expect(requests[1]).toMatchObject({ method: "GET", url: "/api/conductor-tokens" });
    });

    it("revokes by name and fails when there is none", async () => {
      reply = { status: 200, body: { revoked: true } };
      expect((await runMi(["conductor", "token", "revoke", "drvr"], withPassword)).stdout.trim()).toBe("revoked");
      expect(requests[1]).toMatchObject({ method: "DELETE", url: "/api/conductor-tokens/drvr" });
      reply = { status: 404, body: { error: "Conductor token not found." } };
      expect((await runMi(["conductor", "token", "revoke", "drvr"], withPassword)).code).toBe(1);
    });

    it("skips the login without MI_PASSWORD, for a dashboard with no password", async () => {
      reply = { status: 200, body: [] };
      const result = await runMi(["conductor", "token", "list"], { MI_PASSWORD: undefined, MI_TOKEN: undefined });
      expect(result.code).toBe(0);
      expect(requests.map((entry) => entry.url)).toEqual(["/api/conductor-tokens"]);
    });

    it("never sends the MI_TOKEN of the terminal it runs in", async () => {
      reply = { status: 200, body: [] };
      await runMi(["conductor", "token", "list"], { MI_PASSWORD: "pw" });
      expect(requests.map((entry) => entry.authorization)).toEqual([undefined, undefined]);
    });

    it("needs a name for create and revoke", async () => {
      for (const verb of ["create", "revoke"]) {
        const result = await runMi(["conductor", "token", verb], withPassword);
        expect(result.code).toBe(2);
        expect(result.stderr).toContain("exactly one name");
      }
      expect(requests).toHaveLength(0);
    });
  });

  it("names the missing token and points at the guide", async () => {
    const result = await runMi(["child", "list"], { MI_URL: undefined, MI_TOKEN: undefined, MI_GUIDE: "/docs/orchestrator-guide.md" });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("MI_TOKEN");
    expect(result.stderr).toContain("MI_CONDUCTOR_TOKEN");
    expect(result.stderr).toContain("/docs/orchestrator-guide.md");
    expect(requests).toHaveLength(0);
  });

  it("never prints the token", async () => {
    reply = { status: 401, body: { error: "nope" } };
    const result = await runMi(["child", "create", "--repo", "/r"]);
    expect(result.stdout + result.stderr).not.toContain(TOKEN);
  });
});

describe("mi location add", () => {
  it("posts the resolved path with the token and prints one line", async () => {
    reply = { status: 200, body: { location: "/repos/app", added: true } };
    const result = await runMi(["location", "add", " some/dir "]);
    expect(result.code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ method: "POST", url: "/api/orchestrator/locations", authorization: `Bearer ${TOKEN}` });
    expect(requests[0].body).toEqual({ path: path.resolve("some/dir") });
    expect(result.stdout).toBe("added /repos/app\n");
  });

  it("leaves ~ for the server to expand and says when the location was already there", async () => {
    reply = { status: 200, body: { location: "/home/me/app", added: false } };
    const result = await runMi(["location", "add", " ~/app "]);
    expect(requests[0].body).toEqual({ path: "~/app" });
    expect(result.stdout).toBe("already configured /home/me/app\n");
  });

  it("prints only the answer with --json", async () => {
    reply = { status: 200, body: { location: "/repos/app", added: true } };
    const result = await runMi(["location", "add", "/repos/app", "--json"]);
    expect(JSON.parse(result.stdout)).toEqual({ location: "/repos/app", added: true });
  });

  it.each([
    [400, "Folder does not exist: /nope", "mi: Folder does not exist: /nope"],
    [401, "Invalid orchestrator token.", "mi: not authorized"],
  ])("exits 1 when the server answers %i", async (status, error, expected) => {
    reply = { status, body: { error } };
    const result = await runMi(["location", "add", "/nope"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(expected);
    expect(result.stdout).toBe("");
  });

  it("is listed in --help", async () => {
    expect((await runMi(["--help"])).stdout).toContain("mi location add");
  });
});

describe("mi argument validation", () => {
  it.each([
    ["location with no subcommand", ["location"]],
    ["an unknown location subcommand", ["location", "remove", "/r"]],
    ["location add without a path", ["location", "add"]],
    ["location add with a blank path", ["location", "add", "  "]],
    ["location add with two paths", ["location", "add", "/a", "/b"]],
    ["location add with a child flag", ["location", "add", "/a", "--repo", "/b"]],
    ["no arguments", []],
    ["an unknown group", ["parent", "list"]],
    ["an unknown subcommand", ["child", "explode"]],
    ["an unknown flag", ["child", "list", "--nope"]],
    ["create without --repo", ["child", "create", "--branch", "x"]],
    ["--link without --label", ["child", "create", "--repo", "/r", "--link", "https://e.com"]],
    ["a link that is not http", ["child", "create", "--repo", "/r", "--label", "x", "--link", "ftp://e.com"]],
    ["--base without --branch", ["child", "create", "--repo", "/r", "--base", "dev"]],
    ["--name with --branch", ["child", "create", "--repo", "/r", "--name", "n", "--branch", "b"]],
    ["a blank --name", ["child", "create", "--repo", "/r", "--name", "  "]],
    ["a blank --label", ["child", "create", "--repo", "/r", "--label", " "]],
    ["a blank --branch", ["child", "create", "--repo", "/r", "--branch", ""]],
    ["a blank --message", ["child", "create", "--repo", "/r", "--message", ""]],
    ["close without an id", ["child", "close"]],
    ["detach without an id", ["child", "detach"]],
    ["an extra positional", ["child", "close", "a1", "a2"]],
    ["a positional on list", ["child", "list", "a1"]],
    ["a bad status", ["child", "close", "a1", "--status", "done", "--text", "x"]],
    ["--status without --text", ["child", "close", "a1", "--status", "completed"]],
    ["--text without --status", ["child", "close", "a1", "--text", "x"]],
    ["--link without a result", ["child", "close", "a1", "--link", "https://e.com"]],
    ["an empty --text", ["child", "close", "a1", "--status", "failed", "--text", ""]],
    ["a --text over 500 characters", ["child", "close", "a1", "--status", "failed", "--text", "x".repeat(501)]],
    ["a close link that is not http", ["child", "close", "a1", "--status", "failed", "--text", "x", "--link", "file:///x"]],
  ])("exits 2 without contacting the server for %s", async (_name, args) => {
    const result = await runMi(args as string[]);
    expect(result.code).toBe(2);
    expect(result.stderr).toMatch(/^mi: /);
    expect(requests).toHaveLength(0);
  });

  it("accepts a --text of exactly 500 characters", async () => {
    reply = { status: 200, body: { id: "a1", closed: true } };
    const result = await runMi(["child", "close", "a1", "--status", "failed", "--text", "x".repeat(500)]);
    expect(result.code).toBe(0);
  });

  it("prints usage and the guide path for --help, even with no credentials", async () => {
    const result = await runMi(["--help"], { MI_URL: undefined, MI_TOKEN: undefined, MI_GUIDE: "/docs/orchestrator-guide.md" });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("mi child create");
    expect(result.stdout).toContain("--base");
    expect(result.stdout).toContain("main");
    expect(result.stdout).toContain("/docs/orchestrator-guide.md");
    expect(requests).toHaveLength(0);
  });
});

describe("mi conductor report", () => {
  const report = { name: "drvr", orchestrator: { name: "Atlas", computer: "Laptop", sameComputer: true }, children: {} };
  const conductor = "c".repeat(64);

  it("sends stdin as it is, with the conductor token first", async () => {
    reply = { status: 200, body: { receivedAt: "2026-12-24T12:00:00.000Z" } };
    const result = await runMi(["conductor", "report"], { MI_CONDUCTOR_TOKEN: conductor }, JSON.stringify(report));
    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe("reported");
    expect(requests).toEqual([expect.objectContaining({ method: "PUT", url: "/api/orchestrator/report", authorization: `Bearer ${conductor}`, body: report })]);
  });

  it("sends nothing when stdin is not JSON, and prints the reason of a refusal", async () => {
    const broken = await runMi(["conductor", "report"], {}, "{nope");
    expect(broken.code).toBe(2);
    expect(requests).toHaveLength(0);
    reply = { status: 400, body: { error: "Unknown state." } };
    const refused = await runMi(["conductor", "report"], {}, JSON.stringify(report));
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("Unknown state.");
  });
});

describe("mi runtime requirements", () => {
  it("imports only node built-ins", async () => {
    const source: string = await fs.readFile(miScript, "utf8");
    const specifiers: string[] = [...source.matchAll(/(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g)].map((match) => match[1]);
    expect(specifiers.length).toBeGreaterThan(0);
    for (const specifier of specifiers) expect(specifier.startsWith("node:")).toBe(true);
    expect(source).not.toMatch(/require\(/);
  });
});
