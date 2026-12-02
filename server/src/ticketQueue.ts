import { promises as fs } from "node:fs";
import path from "node:path";
import type { Request, Response as ExpressResponse } from "express";

// Reads the open tickets of one Jira project and sorts them into what an instance may start now
// (ready), what waits on an open blocker (blocked) and what waits on a ticket that touches the same
// files (sequenced). The guarantee is per answer: ready tickets never overlap each other nor the
// tickets this query sees in progress. Jira search can lag a moment, so a caller must start a
// ticket (move it out of "to do") before asking again.

export interface JiraConfig {
  baseUrl: string;
  email: string;
  token: string;
}

export interface TicketBlocker {
  key: string;
  // Status category key of the blocking issue, null when Jira did not say.
  category: string | null;
}

export interface QueueTicket {
  key: string;
  summary: string;
  category: string;
  files: string[];
  blockers: TicketBlocker[];
}

export interface QueueLists {
  ready: { key: string; summary: string }[];
  blocked: { key: string; summary: string; blockedBy: string[] }[];
  sequenced: { key: string; summary: string; waitingFor: string; sharedFiles: string[] }[];
}

export interface QueueResponse extends QueueLists {
  project: string;
  generatedAt: string;
  // The https origin of the Jira site, for links to its issues. Never carries credentials.
  baseUrl: string;
}

export interface JiraClient {
  fetch: typeof fetch;
  config: JiraConfig;
  signal: AbortSignal;
}

// Messages here never carry the url, the token or a file path: the route answers fixed strings,
// and these only matter in tests and logs.
export class JiraConfigError extends Error {
  override name = "JiraConfigError";
}
export class JiraRequestError extends Error {
  override name = "JiraRequestError";
}

const PROJECT_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,49}$/;
const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]*-\d+$/;
const PAGE_SIZE = 100;
const PAGE_CAP = 10;
const LOOKUP_CHUNK_SIZE = 50;
const REQUEST_TIMEOUT_MS = 20_000;
const IN_PROGRESS = "indeterminate";
const DONE = "done";
const CONFIG_PATH: string = path.resolve(import.meta.dirname, "../../.doer/config.json");

const FILE_PATTERN =
  /(?:[\w.@-]+\/)+[\w.@-]+\.[A-Za-z0-9]+|\b[\w@-][\w.@-]*\.(?:ts|tsx|js|mjs|json|md|sh|css|html|yml|yaml)\b/g;
const URL_PATTERN = /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi;

export function isProjectKey(candidate: string): boolean {
  return PROJECT_KEY_PATTERN.test(candidate);
}

// Numeric on the number after the dash: MI-2 comes before MI-10.
function compareKeys(left: string, right: string): number {
  const leftCut: number = left.lastIndexOf("-");
  const rightCut: number = right.lastIndexOf("-");
  const prefixOrder: number = left.slice(0, leftCut).localeCompare(right.slice(0, rightCut));
  return prefixOrder !== 0 ? prefixOrder : Number(left.slice(leftCut + 1)) - Number(right.slice(rightCut + 1));
}

// ponytail: only dir/file.ext and a short list of bare extensions count as files, so extensionless
// names like Caddyfile are missed; widen the pattern if tickets start naming them.
export function extractFiles(text: string): string[] {
  const found: Set<string> = new Set();
  for (const match of text.replace(URL_PATTERN, " ").matchAll(FILE_PATTERN)) {
    found.add(match[0].replace(/^(\.\/)+/, ""));
  }
  return [...found];
}

export function buildQueue(tickets: QueueTicket[], resolvedCategories: Map<string, string> = new Map()): QueueLists {
  const ordered: QueueTicket[] = [...tickets].sort((left, right) => compareKeys(left.key, right.key));
  const lists: QueueLists = { ready: [], blocked: [], sequenced: [] };
  const holderOfFile: Map<string, string> = new Map();
  // Tickets arrive in ascending order, so among in-progress tickets the first claim is the lowest key.
  const hold = (files: string[], key: string): void => {
    for (const file of files) if (!holderOfFile.has(file)) holderOfFile.set(file, key);
  };

  const unblocked: QueueTicket[] = [];
  for (const entry of ordered) {
    // A blocker is open unless it is known to be Done: an unknown status fails closed.
    const openBlockers: string[] = entry.blockers
      .filter((blocker) => (blocker.category ?? resolvedCategories.get(blocker.key) ?? null) !== DONE)
      .map((blocker) => blocker.key);
    if (openBlockers.length > 0) lists.blocked.push({ key: entry.key, summary: entry.summary, blockedBy: openBlockers });
    if (entry.category === IN_PROGRESS) hold(entry.files, entry.key);
    else if (openBlockers.length === 0) unblocked.push(entry);
  }

  for (const entry of unblocked) {
    const sharedByHolder: Map<string, string[]> = new Map();
    for (const file of entry.files) {
      const holder: string | undefined = holderOfFile.get(file);
      if (holder !== undefined) sharedByHolder.set(holder, [...(sharedByHolder.get(holder) ?? []), file]);
    }
    if (sharedByHolder.size === 0) {
      lists.ready.push({ key: entry.key, summary: entry.summary });
      hold(entry.files, entry.key);
      continue;
    }
    const waitingFor: string = [...sharedByHolder.keys()].sort(compareKeys)[0];
    lists.sequenced.push({ key: entry.key, summary: entry.summary, waitingFor, sharedFiles: sharedByHolder.get(waitingFor) ?? [] });
  }
  return lists;
}

type JsonObject = Record<string, unknown>;

function asObject(value: unknown): JsonObject | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as JsonObject) : null;
}

// Jira v2 gives a string, but a project can return rich text (ADF): collect its text nodes so a
// path split across adjacent nodes stays whole and block or break nodes end the line.
function descriptionText(raw: unknown): string {
  if (typeof raw === "string") return raw;
  const node: JsonObject | null = asObject(raw);
  if (node === null) return "";
  if (node.type === "text") return typeof node.text === "string" ? node.text : "";
  if (node.type === "hardBreak") return "\n";
  const children: string = Array.isArray(node.content) ? node.content.map(descriptionText).join("") : "";
  return `${children}\n`;
}

function categoryOf(statusHolder: JsonObject | null): string | null {
  const key: unknown = asObject(asObject(statusHolder?.status)?.statusCategory)?.key;
  return typeof key === "string" ? key : null;
}

function parseIssue(raw: unknown): QueueTicket {
  const issue: JsonObject | null = asObject(raw);
  const fields: JsonObject | null = asObject(issue?.fields);
  if (issue === null || fields === null || typeof issue.key !== "string") throw new JiraRequestError("malformed issue");
  const summary: string = typeof fields.summary === "string" ? fields.summary : "";
  const links: unknown[] = Array.isArray(fields.issuelinks) ? fields.issuelinks : [];
  const blockers: TicketBlocker[] = [];
  for (const rawLink of links) {
    const link: JsonObject | null = asObject(rawLink);
    const blocking: JsonObject | null = asObject(link?.inwardIssue);
    // On issue X, a Blocks link that carries inwardIssue Y reads "X is blocked by Y".
    if (asObject(link?.type)?.name === "Blocks" && typeof blocking?.key === "string") {
      blockers.push({ key: blocking.key, category: categoryOf(asObject(blocking.fields)) });
    }
  }
  return {
    key: issue.key,
    summary,
    category: categoryOf(fields) ?? "new",
    files: extractFiles(`${summary}\n${descriptionText(fields.description)}`),
    blockers,
  };
}

async function searchAll(client: JiraClient, jql: string, fields: string): Promise<unknown[]> {
  const issues: unknown[] = [];
  let pageToken: string | null = null;
  for (let page = 0; page < PAGE_CAP; page += 1) {
    const query: URLSearchParams = new URLSearchParams({ jql, fields, maxResults: String(PAGE_SIZE) });
    if (pageToken !== null) query.set("nextPageToken", pageToken);
    const response: Response = await client.fetch(`${client.config.baseUrl}/rest/api/2/search/jql?${query.toString()}`, {
      headers: {
        Authorization: `Basic ${Buffer.from(`${client.config.email}:${client.config.token}`).toString("base64")}`,
        Accept: "application/json",
      },
      // A redirect would carry the Authorization header to another origin.
      redirect: "error",
      signal: client.signal,
    });
    if (!response.ok) throw new JiraRequestError(`jira answered ${response.status}`);
    const body: JsonObject | null = asObject(await response.json());
    if (body === null || !Array.isArray(body.issues)) throw new JiraRequestError("malformed search answer");
    issues.push(...body.issues);
    const nextToken: unknown = body.nextPageToken;
    if (body.isLast === true || typeof nextToken !== "string") {
      // Stopping on a missing cursor while Jira says more exist would hide in-progress tickets.
      if (body.isLast === false) throw new JiraRequestError("incomplete search answer");
      return issues;
    }
    pageToken = nextToken;
  }
  // A partial list could offer a ticket that overlaps one on the missing page.
  throw new JiraRequestError("too many pages");
}

export async function fetchOpenTickets(client: JiraClient, project: string): Promise<QueueTicket[]> {
  if (!isProjectKey(project)) throw new JiraRequestError("invalid project");
  const issues: unknown[] = await searchAll(client, `project = "${project}" AND statusCategory != Done`, "summary,description,status,issuelinks");
  return issues.map(parseIssue);
}

// Blockers the open-only search hides (Done, or another project) can arrive from the link without a
// status category. One lookup answers them; keys Jira does not return, or a refused lookup, leave
// those keys without a category and so still blocking.
export async function fetchBlockerStatuses(client: JiraClient, keys: string[]): Promise<Map<string, string>> {
  const unique: string[] = [...new Set(keys.filter((key) => ISSUE_KEY_PATTERN.test(key)))];
  const statuses: Map<string, string> = new Map();
  for (let start = 0; start < unique.length; start += LOOKUP_CHUNK_SIZE) {
    const quoted: string = unique
      .slice(start, start + LOOKUP_CHUNK_SIZE)
      .map((key) => `"${key}"`)
      .join(",");
    try {
      for (const raw of await searchAll(client, `key in (${quoted})`, "status")) {
        const issue: JsonObject | null = asObject(raw);
        const category: string | null = categoryOf(asObject(issue?.fields));
        if (typeof issue?.key === "string" && category !== null) statuses.set(issue.key, category);
      }
    } catch (error) {
      // Timeouts and network failures still fail the whole queue; a Jira answer (a 400 for a key it
      // cannot see, but also a 401 or 5xx) leaves the keys blocking, so say so instead of hiding it.
      if (!(error instanceof JiraRequestError)) throw error;
      console.error(`ticket-queue: blocker lookup failed (${error.message})`);
    }
  }
  return statuses;
}

export async function loadQueue(deps: { fetch: typeof fetch; config: JiraConfig }, project: string): Promise<QueueResponse> {
  const client: JiraClient = { ...deps, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) };
  const tickets: QueueTicket[] = await fetchOpenTickets(client, project);
  const known: Map<string, string> = new Map(tickets.map((entry) => [entry.key, entry.category]));
  const unresolved: string[] = tickets.flatMap((entry) => entry.blockers.filter((blocker) => blocker.category === null && !known.has(blocker.key)).map((blocker) => blocker.key));
  const resolved: Map<string, string> = new Map([...known, ...(await fetchBlockerStatuses(client, unresolved))]);
  return { project, generatedAt: new Date().toISOString(), baseUrl: deps.config.baseUrl, ...buildQueue(tickets, resolved) };
}

// The name must mention JIRA so a writable config cannot point the Basic auth at any other secret
// in the environment; the GitHub and dashboard secrets are refused outright.
function isValidTokenEnvName(name: string): boolean {
  return /^[A-Z0-9_]*JIRA[A-Z0-9_]*$/.test(name) && name !== "DASHBOARD_PASSWORD" && !/^(GITHUB_|GH_)/.test(name);
}

export async function loadJiraConfig(env: NodeJS.ProcessEnv, configPath: string = CONFIG_PATH): Promise<JiraConfig> {
  let parsed: JsonObject | null;
  try {
    parsed = asObject(JSON.parse(await fs.readFile(configPath, "utf8")));
  } catch {
    throw new JiraConfigError("jira config unreadable");
  }
  const { jira_base_url: rawUrl, jira_auth_email: email, jira_token_env: tokenName } = parsed ?? {};
  if (typeof rawUrl !== "string" || typeof email !== "string" || email === "" || typeof tokenName !== "string") {
    throw new JiraConfigError("jira config incomplete");
  }
  let baseUrl: URL;
  try {
    baseUrl = new URL(rawUrl);
  } catch {
    throw new JiraConfigError("jira base url invalid");
  }
  if (baseUrl.protocol !== "https:" || baseUrl.username !== "" || baseUrl.password !== "") {
    throw new JiraConfigError("jira base url must be plain https");
  }
  if (!isValidTokenEnvName(tokenName)) throw new JiraConfigError("jira token variable name refused");
  const token: string = (env[tokenName] ?? "").trim();
  if (token === "") throw new JiraConfigError("jira token not set");
  return { baseUrl: baseUrl.origin, email, token };
}

export function loadQueueFromEnvironment(project: string): Promise<QueueResponse> {
  return loadJiraConfig(process.env).then((config) => loadQueue({ fetch: globalThis.fetch, config }, project));
}

// Answers fixed strings only: an error from fetch or the config can carry the url, a header or a
// path, and the app-wide error handler would echo its message to the caller.
export function ticketQueueHandler(load: (project: string) => Promise<QueueResponse>): (request: Request, response: ExpressResponse) => Promise<void> {
  return async (request, response) => {
    const project: unknown = request.query.project;
    if (typeof project !== "string" || !isProjectKey(project)) {
      response.status(400).json({ error: "invalid project" });
      return;
    }
    try {
      response.json(await load(project));
    } catch (error) {
      console.error(`ticket-queue: ${error instanceof Error ? error.name : "unknown error"}`);
      if (error instanceof JiraConfigError) response.status(503).json({ error: "jira not configured" });
      else response.status(502).json({ error: "jira request failed" });
    }
  };
}
