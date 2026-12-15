// Answering a Claude permission request or question from the web (docs/mi-3.0/adr-001-one-execution.md).
// dashboard-permission.sh publishes each request and waits on its own stdout for one decision file,
// so an answer can only ever reach the invocation it names. The decision is built here from the
// request Claude sent, never from the client's payload. Payloads and decisions are never logged.
import { promises as fs } from "node:fs";
import path from "node:path";
import { CONVERSATION_SCHEMA_VERSION } from "./conversationContract";
import type { ConversationReceipt, PendingRequest, RequestQuestion } from "./conversationContract";
import { canAnswer, type ConversationFlags } from "./conversationFlags";
import { claudeCanReceive, claudeVersionOf, defaultHistoryDeps } from "./conversationHistory";
import type { IdentityResolution, LiveIdentity } from "./conversationIdentity";
import { snapshotDirectory } from "./liveStatus";
import { claudeScreen } from "./restartCommand";
import { capturePane } from "./tmux";
import type { InstanceRecord } from "./types";

// An answer this close to the hook's deadline could be written after it stopped reading.
const EXPIRY_MARGIN_MS = 5_000;
// Over this the page cannot show the whole request, so it cannot be allowed from there.
const MAX_DETAIL = 20_000;
const MAX_OTHER = 4_000;
const REQUEST_ID = /^[0-9a-f]{32}$/;
const REQUEST_SUFFIX = ".request.json";
const DECISION_SUFFIX = ".decision.json";
const DIALOG_RULE = /^\s*─{10,}/;
const DIALOG_OPTION = /^\s*❯?\s*1\.\s/;

const ERRORS = {
  "invalid-payload": "That answer could not be read.",
  "instance-not-found": "This session no longer exists.",
  "no-request": "That request is no longer open. Check the terminal.",
  "identity-changed": "The conversation changed. Check the terminal.",
  "already-answered": "That request was already answered.",
  internal: "MI could not check this session. Answer it in the terminal.",
} as const;

type AnswerError = keyof typeof ERRORS;

function receipt(actionId: string, code?: AnswerError): ConversationReceipt {
  return {
    actionId,
    state: code === undefined ? "dispatched" : "failed",
    ...(code && { error: { code, message: ERRORS[code], retryable: false } }),
  };
}

export interface ConversationAnswersDeps {
  flags: () => Promise<ConversationFlags>;
  resolve: (instance: InstanceRecord) => Promise<IdentityResolution>;
  claudeVersion: (identity: LiveIdentity) => Promise<string | null>;
  readScreen: (paneId: string) => Promise<string>;
  directory: () => string;
  isAlive: (pid: number) => boolean;
  now: () => number;
}

const defaultAnswersDeps: ConversationAnswersDeps = {
  flags: () => defaultHistoryDeps.flags(),
  resolve: (instance) => defaultHistoryDeps.resolve(instance),
  claudeVersion: (identity) => claudeVersionOf(identity),
  readScreen: (paneId) => capturePane(paneId, 0),
  directory: () => path.join(snapshotDirectory(), "permissions"),
  isAlive: (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  },
  now: () => Date.now(),
};

interface StoredRequest {
  requestId: string;
  sessionId: string;
  paneJobPid: number;
  hookPid: number;
  createdAt: number;
  expiresAt: number;
  cwd?: unknown;
  toolName: string;
  toolInput: Record<string, unknown>;
  suggestions?: unknown;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Written by a script outside our control: a file that is not exactly this is not a request.
function parseRequest(raw: string): StoredRequest | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObject(parsed)) return null;
  const { requestId, sessionId, paneJobPid, hookPid, createdAt, expiresAt, toolName, toolInput } = parsed;
  const numbers = [paneJobPid, hookPid, createdAt, expiresAt].every(Number.isSafeInteger);
  const valid: boolean =
    typeof requestId === "string" && REQUEST_ID.test(requestId) && typeof sessionId === "string" &&
    typeof toolName === "string" && toolName !== "" && isObject(toolInput) && numbers && (hookPid as number) > 1;
  return valid ? (parsed as unknown as StoredRequest) : null;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

function questionsOf({ toolName, toolInput }: StoredRequest): RequestQuestion[] | undefined {
  if (toolName !== "AskUserQuestion") return undefined;
  const list: unknown = toolInput.questions;
  if (!Array.isArray(list) || list.length === 0) return [];
  const questions: RequestQuestion[] = [];
  for (const entry of list) {
    if (!isObject(entry) || typeof entry.question !== "string" || !Array.isArray(entry.options)) return [];
    const options = entry.options.filter(isObject).map((option) => ({
      label: text(option.label),
      ...(typeof option.description === "string" && { description: option.description }),
    }));
    // A choice that cannot be read cannot be made from the page.
    if (options.length === 0 || options.some(({ label }) => label === "")) return [];
    questions.push({ question: entry.question, header: text(entry.header), multiSelect: entry.multiSelect === true, options });
  }
  return questions;
}

// What the terminal dialog must be showing for this request to be the one on screen.
function subjectsOf(request: StoredRequest): string[] {
  const { toolName, toolInput } = request;
  if (toolName === "AskUserQuestion") return (questionsOf(request) ?? []).map(({ question }) => question);
  const file: string = text(toolInput.file_path) || text(toolInput.notebook_path);
  return [text(toolInput.command) || (file && path.basename(file)) || text(toolInput.url) || toolName.split("__").at(-1)!];
}

const compact = (value: string): string => value.replace(/\s+/g, "");

// What the open dialog asks about: below its rule and above its options, whose wording repeats
// commands and paths. Null when no dialog is open.
function dialogOf(screen: string): string | null {
  if (claudeScreen(screen) !== "dialog") return null;
  const lines: string[] = screen.split("\n");
  const option: number = lines.findLastIndex((line) => DIALOG_OPTION.test(line));
  const rule: number = lines.findLastIndex((line, index) => index < option && DIALOG_RULE.test(line));
  return rule === -1 ? null : compact(lines.slice(rule + 1, option).join("\n"));
}

interface Persistent {
  suggestion: unknown;
  effect: string;
}

// Claude's own "don't ask again" options that last for the session. One that writes a settings file
// or switches the permission mode stays in the terminal: MI changes neither.
function persistentOptions({ suggestions }: StoredRequest): Persistent[] {
  if (!Array.isArray(suggestions)) return [];
  return suggestions.flatMap((suggestion: unknown): Persistent[] => {
    if (!isObject(suggestion) || suggestion.destination !== "session") return [];
    const { type, behavior, rules, directories } = suggestion;
    // A rule without content would allow the whole tool.
    const scoped = (rule: unknown): boolean => isObject(rule) && text(rule.toolName) !== "" && text(rule.ruleContent) !== "";
    if (type === "addRules" && behavior === "allow" && Array.isArray(rules) && rules.length > 0 && rules.every(scoped)) {
      const named = rules.map((rule: Record<string, unknown>) => `${text(rule.toolName)}(${text(rule.ruleContent)})`);
      return [{ suggestion, effect: `Always allow for this session: ${named.join(", ")}` }];
    }
    if (type === "addDirectories" && Array.isArray(directories) && directories.length > 0) {
      return [{ suggestion, effect: `Allow access to these folders for this session: ${directories.map(text).join(", ")}` }];
    }
    return [];
  });
}

// Fields of a Bash call that change nothing about what runs.
const PLAIN_BASH_FIELDS: readonly string[] = ["command", "description", "timeout"];

// The bare command only when nothing else matters: a field left out, like one that turns the
// sandbox off, would be allowed without being read.
const detailOf = ({ toolName, toolInput }: StoredRequest): string =>
  toolName === "Bash" && typeof toolInput.command === "string" && Object.keys(toolInput).every((key) => PLAIN_BASH_FIELDS.includes(key))
    ? toolInput.command
    : JSON.stringify(toolInput, null, 2);

function viewOf(request: StoredRequest, conversationKey: string, folder: string): PendingRequest {
  const questions: RequestQuestion[] | undefined = questionsOf(request);
  const base = {
    requestId: request.requestId,
    conversationKey,
    toolName: request.toolName,
    cwd: text(request.cwd) || folder,
    expiresAt: new Date(request.expiresAt * 1000).toISOString(),
  };
  if (questions !== undefined) return { ...base, kind: "question", detail: "", allowable: false, always: [], questions };
  const detail: string = detailOf(request);
  const allowable: boolean = detail.length <= MAX_DETAIL;
  return {
    ...base,
    kind: "permission",
    detail: detail.slice(0, MAX_DETAIL),
    allowable,
    always: allowable ? persistentOptions(request).map(({ effect }, index) => ({ index, effect })) : [],
  };
}

// The answers as Claude reads them, keyed by question, or null when they break a question's rules.
function answersOf(questions: RequestQuestion[], answers: unknown): Record<string, string> | null {
  if (!Array.isArray(answers) || answers.length !== questions.length || questions.length === 0) return null;
  const result: [string, string][] = [];
  for (const [index, { question, multiSelect, options }] of questions.entries()) {
    const { selected, other = "" } = (isObject(answers[index]) ? answers[index] : {}) as Record<string, unknown>;
    if (!Array.isArray(selected) || typeof other !== "string" || other.length > MAX_OTHER) return null;
    const labels = new Set(options.map(({ label }) => label));
    if (new Set(selected).size !== selected.length || !selected.every((label) => labels.has(label))) return null;
    const given: string[] = [...(selected as string[]), ...(other.trim() === "" ? [] : [other.trim()])];
    if (given.length === 0 || (!multiSelect && given.length > 1)) return null;
    result.push([question, given.join(", ")]);
  }
  return Object.fromEntries(result);
}

// What the hook prints for this choice, or null for a choice this request does not offer.
function decisionOf(request: StoredRequest, choice: unknown): object | null {
  if (!isObject(choice)) return null;
  // Only what the request offers matters here, not where it says it is.
  const view: PendingRequest = viewOf(request, "", "");
  if (view.kind === "question") {
    const answers = choice.type === "answers" ? answersOf(view.questions ?? [], choice.answers) : null;
    return answers && { behavior: "allow", updatedInput: { ...request.toolInput, answers } };
  }
  if (choice.type === "deny") return { behavior: "deny", message: "Denied from MI." };
  if (!view.allowable) return null;
  if (choice.type === "allow") return { behavior: "allow" };
  if (choice.type !== "always" || choice.confirmed !== true || typeof choice.index !== "number") return null;
  const option: Persistent | undefined = persistentOptions(request)[choice.index];
  return option === undefined ? null : { behavior: "allow", updatedPermissions: [option.suggestion] };
}

// False when a decision is already there: the first one stands. link() is atomic and exclusive.
async function writeOnce(file: string, content: string): Promise<boolean> {
  const temporary = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await fs.writeFile(temporary, content, { mode: 0o600 });
  try {
    await fs.link(temporary, file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

export function createConversationAnswers(deps: ConversationAnswersDeps = defaultAnswersDeps) {
  // The requests of this instance that a hook is still waiting on. Those of dead hooks are removed.
  async function waiting(instanceId: string): Promise<{ request: StoredRequest; base: string; answered: boolean }[]> {
    const directory: string = deps.directory();
    const names: string[] = await fs.readdir(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const found: { request: StoredRequest; base: string; answered: boolean }[] = [];
    for (const name of names) {
      if (!name.startsWith(`${instanceId}.`) || !name.endsWith(REQUEST_SUFFIX)) continue;
      const base: string = path.join(directory, name.slice(0, -REQUEST_SUFFIX.length));
      const raw: string | null = await fs.readFile(`${base}${REQUEST_SUFFIX}`, "utf8").catch(() => null);
      const request: StoredRequest | null = raw === null ? null : parseRequest(raw);
      // The id names the decision file, so it has to be the one in the file's own name.
      if (request === null || !base.endsWith(`.${request.requestId}`)) continue;
      if (!deps.isAlive(request.hookPid) || deps.now() >= request.expiresAt * 1000) {
        await Promise.all([REQUEST_SUFFIX, DECISION_SUFFIX].map((suffix) => fs.rm(`${base}${suffix}`, { force: true })));
        continue;
      }
      found.push({ request, base, answered: names.includes(`${path.basename(base)}${DECISION_SUFFIX}`) });
    }
    return found;
  }

  // The one request the terminal is showing, if a hook still waits on it.
  async function live(instance: InstanceRecord) {
    // Before any gate: what dead hooks left behind goes even with answering off.
    const all = await waiting(instance.id);
    const resolution: IdentityResolution = await deps.resolve(instance);
    if (resolution.status !== "resolved") return undefined;
    const { identity } = resolution;
    if (identity.provider !== "claude" || !canAnswer(await deps.flags(), identity.provider)) return undefined;
    if (!claudeCanReceive(await deps.claudeVersion(identity))) return undefined;
    // A hook can outlive an answer typed in the terminal. So only the newest request can be on
    // offer, and only while the dialog names it; two of the same second cannot be told apart.
    const [newest, ...older] = all
      .filter(({ request }) => request.sessionId === identity.sessionId && request.paneJobPid === identity.paneJobPid)
      .sort((first, other) => other.request.createdAt - first.request.createdAt);
    const second = older[0];
    if (newest === undefined || newest.answered || second?.request.createdAt === newest.request.createdAt) return undefined;
    if (deps.now() >= newest.request.expiresAt * 1000 - EXPIRY_MARGIN_MS) return undefined;
    const dialog: string | null = dialogOf(await deps.readScreen(identity.paneId));
    // How much of the dialog a request accounts for. An older one that accounts for as much may
    // be the one on screen: "ls" is also inside the dialog of an earlier "ls -la".
    const shown = (request: StoredRequest): number =>
      Math.max(0, ...subjectsOf(request).map(compact).filter((subject) => dialog?.includes(subject)).map((subject) => subject.length));
    const length: number = shown(newest.request);
    if (length === 0 || older.some(({ request }) => shown(request) >= length)) return undefined;
    return { ...newest, conversationKey: identity.conversationKey };
  }

  return {
    async list(instance: InstanceRecord): Promise<PendingRequest[]> {
      const found = await live(instance);
      return found === undefined ? [] : [viewOf(found.request, found.conversationKey, instance.locationPath)];
    },

    // `instance` is undefined when the route found none. Never throws.
    async answer(instance: InstanceRecord | undefined, body: unknown): Promise<ConversationReceipt & { schemaVersion: number; type: "receipt" }> {
      const reply = (actionId: string, code?: AnswerError) => ({
        schemaVersion: CONVERSATION_SCHEMA_VERSION,
        type: "receipt" as const,
        ...receipt(actionId, code),
      });
      const { requestId, conversationKey, choice } = (isObject(body) ? body : {}) as Record<string, unknown>;
      if (typeof requestId !== "string" || !REQUEST_ID.test(requestId)) return reply("invalid", "invalid-payload");
      if (instance === undefined) return reply(requestId, "instance-not-found");
      try {
        const found = await live(instance);
        if (found === undefined || found.request.requestId !== requestId) return reply(requestId, "no-request");
        if (found.conversationKey !== conversationKey) return reply(requestId, "identity-changed");
        const decision: object | null = decisionOf(found.request, choice);
        if (decision === null) return reply(requestId, "invalid-payload");
        const written: boolean = await writeOnce(`${found.base}${DECISION_SUFFIX}`, JSON.stringify(decision));
        if (!written) return reply(requestId, "already-answered");
        // A hook that read the decision removes both files. A decision left without its request is
        // one the hook quit before reading.
        const exists = (suffix: string): Promise<boolean> => fs.access(`${found.base}${suffix}`).then(() => true, () => false);
        if (!(await exists(REQUEST_SUFFIX)) && (await exists(DECISION_SUFFIX))) {
          await fs.rm(`${found.base}${DECISION_SUFFIX}`, { force: true });
          return reply(requestId, "no-request");
        }
        return reply(requestId);
      } catch (error) {
        console.error(`[server] answer for ${instance.id} failed (${(error as Error).name})`);
        return reply(requestId, "internal");
      }
    },
  };
}

export const conversationAnswers = createConversationAnswers();
