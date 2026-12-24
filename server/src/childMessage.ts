import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { isAgentReady } from "./agentReadiness";
import { readRawScreen } from "./agentScreen";
import { parseAgentStateFile, probePaneAgent, readAgentStateFile, resolveAgentStates, type ChildState } from "./agentState";
import { codexTurnStartedAt, readCodexSnapshot } from "./codexState";
import { isInputReady, type ScreenProvider } from "./dialogScreen";
import { isConductorParent, withConductorParents } from "./orchestrator";
import { isRestartInProgress } from "./sessionRestart";
import { withSessionLock } from "./sessionLock";
import { loadState } from "./store";
import { capturePane, getOriginalPaneId, hasUnsubmittedPaste, isPaneInMode, lastClientInput, lastPasteAt, pasteToSession, submitPaste } from "./tmux";
import type { InstanceRecord } from "./types";

// Messages an orchestrator queues for a child, pasted one at a time when its agent is idle. They
// live in their own file so they survive a restart. The text is on disk only until it is pasted.
// "delivered" means Claude reported the prompt: a paste left without Enter stays queued and gets
// Enter alone, and an Enter that no prompt follows ends as unsubmitted.
const POLL_INTERVAL_MS = 1000;
const CONFIRM_MS = 30_000;
const CODEX_ENTER_RETRY_MS = 3000;
// A paste that fires no hook (a slash command) would otherwise hold the queue until it expires.
const SETTLE_FALLBACK_MS = 30_000;
const DEFAULT_EXPIRY_HOURS = 24;
const FINISHED_RETENTION_MS = 7 * 24 * 3_600_000;
const MAX_QUEUED_PER_CHILD = 50;
// A client that typed this recently may still be typing into the input.
const MIN_CLIENT_IDLE_SECONDS = 2;

// "unsubmitted": pasted, and Claude never reported the prompt.
export type ChildMessageStatus = "queued" | "delivered" | "dropped" | "expired" | "unsubmitted";

export interface ChildMessageView {
  id: string;
  status: ChildMessageStatus;
  createdAt: string;
  deliveredAt: string | null;
}

// What submitPaste needs to tell whether the input still holds only this paste.
interface Pasted {
  atMs: number;
  clientInput: number | null;
}

// Ids can be reused after a delete, so both ends are told apart by their creation time.
interface ChildMessageRecord extends ChildMessageView {
  childId: string;
  childCreatedAt: string;
  parentId: string;
  parentCreatedAt: string;
  expiresAt: string;
  finishedAt: string | null;
  text?: string;
  // Pasted and not yet confirmed: still in the input, unless enteredAt says Enter went in.
  pasted?: Pasted;
  enteredAt?: number;
}

type Parent = Pick<InstanceRecord, "id" | "createdAt">;

export class ChildQueueFullError extends Error {
  constructor() {
    super(`This child already has ${MAX_QUEUED_PER_CHILD} queued messages, the limit.`);
  }
}

let filePath: string = path.resolve(import.meta.dirname, "../../data/child-messages.json");
let storeTail: Promise<unknown> = Promise.resolve();
// Spares a read per second while the queue is empty. Only changed inside the store chain.
let mayHaveQueued = true;
// What tmux already did and the file does not say yet: such a message is never pasted again.
type Sent = Pasted & { enteredAtMs?: number };
const unsaved = new Map<string, Sent>();
const busyChildren = new Set<string>();
// Messages whose Enter this process may send again. Empty after a restart, when a text left in the
// input can no longer be told from a person's.
const mayPressAgain = new Set<string>();
const reportedFailures = new Set<string>();

const view = ({ id, status, createdAt, deliveredAt }: ChildMessageRecord): ChildMessageView => ({ id, status, createdAt, deliveredAt });

// Only the error's code or name: a message can quote the file or the tmux arguments, which hold text.
function errorLabel(error: unknown): string {
  return (error as NodeJS.ErrnoException).code ?? (error as Error).name;
}

async function load(): Promise<ChildMessageRecord[]> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    const messages: unknown = (parsed as { messages?: unknown } | null)?.messages;
    if (Array.isArray(messages) && messages.every((entry) => typeof entry?.id === "string" && typeof entry?.childId === "string")) {
      return messages as ChildMessageRecord[];
    }
  } catch {
    // moved aside below; the parse error is not logged because it quotes the content
  }
  const aside = `${filePath}.corrupt-${Date.now()}`;
  await fs.rename(filePath, aside);
  console.error(`[server] the child message queue was unreadable and was moved to ${aside}`);
  return [];
}

// Reads, lets `change` edit the records, and writes only when it says it did. One at a time.
function transact<T>(change: (records: ChildMessageRecord[]) => { result: T; save: boolean }): Promise<T> {
  const run: Promise<T> = storeTail.then(async () => {
    const records: ChildMessageRecord[] = await load();
    const now: number = Date.now();
    const kept = records.filter((record) => record.finishedAt === null || now - Date.parse(record.finishedAt) < FINISHED_RETENTION_MS);
    const { result, save } = change(kept);
    if (save) {
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      const temporary = `${filePath}.${process.pid}.tmp`;
      await fs.writeFile(temporary, JSON.stringify({ messages: kept }), { encoding: "utf8", mode: 0o600 });
      await fs.rename(temporary, filePath);
    }
    mayHaveQueued = kept.some((record) => record.status === "queued");
    return result;
  });
  storeTail = run.catch(() => undefined);
  return run;
}

function expiryMs(): number {
  const hours = Number(process.env.MI_CHILD_MESSAGE_EXPIRY_HOURS);
  return (Number.isFinite(hours) && hours > 0 ? hours : DEFAULT_EXPIRY_HOURS) * 3_600_000;
}

// The caller has already checked the text and that the child is the parent's.
export function enqueueChildMessage(child: InstanceRecord, parent: Parent, text: string): Promise<ChildMessageView> {
  return transact((records) => {
    const waiting = records.filter((record) => record.childId === child.id && record.status === "queued");
    if (waiting.length >= MAX_QUEUED_PER_CHILD) throw new ChildQueueFullError();
    const now: number = Date.now();
    const record: ChildMessageRecord = {
      id: randomUUID(),
      childId: child.id,
      childCreatedAt: child.createdAt,
      parentId: parent.id,
      parentCreatedAt: parent.createdAt,
      status: "queued",
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + expiryMs()).toISOString(),
      deliveredAt: null,
      finishedAt: null,
      text,
    };
    records.push(record);
    return { result: view(record), save: true };
  });
}

// Oldest first, never the text.
export function listChildMessages(childId: string, parent: Parent): Promise<ChildMessageView[]> {
  return transact((records) => ({
    result: records
      .filter((record) => record.childId === childId && record.parentId === parent.id && record.parentCreatedAt === parent.createdAt)
      .map(view),
    save: false,
  }));
}

async function update(id: string, change: (record: ChildMessageRecord) => void): Promise<void> {
  await transact((records) => {
    const record = records.find((candidate) => candidate.id === id && candidate.status === "queued");
    if (record === undefined) return { result: undefined, save: false };
    change(record);
    delete record.text;
    return { result: undefined, save: true };
  });
}

function finish(id: string, status: ChildMessageStatus, deliveredAtMs?: number): Promise<void> {
  return update(id, (record) => {
    record.status = status;
    record.finishedAt = new Date().toISOString();
    if (deliveredAtMs !== undefined) record.deliveredAt = new Date(deliveredAtMs).toISOString();
    delete record.pasted;
  });
}

// Writes down what tmux did; until that works, the next pass tries again instead of typing again.
async function saveSent(id: string, sent: Sent): Promise<void> {
  unsaved.set(id, sent);
  const { atMs, clientInput, enteredAtMs } = sent;
  await update(id, (record) => {
    record.pasted = { atMs, clientInput };
    if (enteredAtMs !== undefined) record.enteredAt = enteredAtMs;
  });
  unsaved.delete(id);
}

// After Enter: delivered once the agent reports a prompt newer than the paste. No second Enter for
// Claude. Codex draws its input before it takes Enter, so while the text is still there it gets one
// again.
async function confirm(childId: string, id: string, pasted: Pasted, enteredAtMs: number, codex: InstanceRecord | undefined): Promise<void> {
  const promptedAt: number | undefined = await reportedPromptMs(childId, codex !== undefined);
  if (promptedAt !== undefined && promptedAt >= pasted.atMs) await finish(id, "delivered", promptedAt);
  else if (Date.now() - enteredAtMs >= CONFIRM_MS) await finish(id, "unsubmitted");
  else if (codex !== undefined && mayPressAgain.has(id)) {
    // Looked at on every pass: once a client leaves, its keystrokes can no longer be seen.
    if ((await lastClientInput(codex.tmuxSession)) !== pasted.clientInput) mayPressAgain.delete(id);
    else if (Date.now() - enteredAtMs >= CODEX_ENTER_RETRY_MS) {
      // Presses nothing on an empty input or a dialog.
      const result = await withSessionLock(codex.tmuxSession, async () =>
        submitPaste(codex.tmuxSession, await getOriginalPaneId(codex.tmuxSession), pasted, "codex", true)
      );
      if (result === "gone") mayPressAgain.delete(id);
    }
  }
}

// Codex reports no prompt: a turn of its rollout that started after the paste is the proof.
async function reportedPromptMs(childId: string, codex: boolean): Promise<number | undefined> {
  if (codex) {
    const snapshot = await readCodexSnapshot(childId);
    return snapshot === null ? undefined : ((await codexTurnStartedAt(snapshot)) ?? undefined);
  }
  const raw: string | null = await readAgentStateFile(childId);
  return raw === null ? undefined : parseAgentStateFile(raw)?.promptedAt;
}

// Right after a paste the agent can still read as idle: only an idle written since then counts.
function isSettled(updatedAt: string, lastDeliveredMs: number | undefined): boolean {
  return lastDeliveredMs === undefined || Date.parse(updatedAt) > lastDeliveredMs || Date.now() - lastDeliveredMs >= SETTLE_FALLBACK_MS;
}

type Attempt = Sent | "wait" | "gone" | "failed";

// limited too, as with Claude: it lasts until the next turn, so it would hold the message that
// follows the reset. The input must still be empty.
const SCREEN_READY: readonly ChildState[] = ["idle", "stalled", "delivered", "background", "error", "limited"];
const screenProvider = (child: InstanceRecord): ScreenProvider | undefined =>
  child.provider === "codex" || child.provider === "gemini" ? child.provider : undefined;

// One look and, only when the agent is idle, one `act`. The checks and `act` run inside the
// parent's and the child's session locks (the same order a token close takes them), so a close,
// a detach or a restart cannot slip in between "it is idle" and the keys going in.
async function whenIdle(child: InstanceRecord, parent: InstanceRecord, act: (updatedAt: string) => Promise<Attempt>): Promise<Attempt> {
  const attempt = (): Promise<Attempt> =>
    withSessionLock(child.tmuxSession, async (): Promise<Attempt> => {
      const current: InstanceRecord | undefined = (await loadState()).instances.find((candidate) => candidate.id === child.id);
      if (current === undefined || current.parentId !== parent.id) return "gone";
      if (isRestartInProgress(child.tmuxSession)) return "wait";
      const screened: boolean = screenProvider(current) !== undefined;
      const findAgent = (instance: InstanceRecord) => probePaneAgent(instance, { bypassCache: true });
      // A Codex or Gemini child goes in with its parent: only then does it have a childState.
      const states = await resolveAgentStates(
        screened ? [parent, current] : [current],
        screened ? { readState: readAgentStateFile, findAgent, readCodexSnapshot, readRawScreen } : { readState: readAgentStateFile, findAgent }
      );
      const entry = states[child.id];
      // A fresh, ended or blocked one also reads as state "idle", so only its childState counts.
      const ready: boolean = screened ? SCREEN_READY.includes(entry?.childState ?? "unknown") : entry?.state === "idle";
      return entry !== undefined && ready ? act(entry.updatedAt) : "wait";
    });
  // A conductor has no session of its own to lock.
  return isConductorParent(parent) || parent.tmuxSession === child.tmuxSession ? attempt() : withSessionLock(parent.tmuxSession, attempt);
}

async function paste(child: InstanceRecord, text: string, updatedAt: string, lastDeliveredMs: number | undefined): Promise<Attempt> {
  // Anyone's paste, not only the queue's: a send from the web leaves the same stale idle.
  const lastPastedMs: number = Math.max(lastDeliveredMs ?? 0, lastPasteAt(child.tmuxSession) ?? 0);
  if (!isSettled(updatedAt, lastPastedMs || undefined)) return "wait";
  // A text MI left without Enter would be sent along with this one.
  if (await hasUnsubmittedPaste(child.tmuxSession, screenProvider(child))) return "wait";
  // The agent's own pane, so a split holding a shell or another agent never gets the text.
  const pane: string = await getOriginalPaneId(child.tmuxSession);
  // There, Enter goes to tmux or to every pane, and would still count as sent.
  if (await isPaneInMode(pane)) return "wait";
  // An onboarding or trust dialog would swallow the text, or be answered by it.
  if (!isInputReady(await capturePane(pane, 0, true), screenProvider(child))) return "wait";
  const clientInput: number | null = await lastClientInput(child.tmuxSession);
  if (clientInput !== null && Math.floor(Date.now() / 1000) - clientInput < MIN_CLIENT_IDLE_SECONDS) return "wait";
  const untouched = async (): Promise<boolean> =>
    !(await isPaneInMode(pane)) && (await lastClientInput(child.tmuxSession)) === clientInput;
  let submitted: boolean;
  try {
    ({ submitted } = await pasteToSession(child.tmuxSession, text, pane, untouched));
  } catch (error) {
    // tmux may have pasted before failing, so a retry could send the text twice.
    console.error(`[server] child ${child.id}: message dropped, the paste failed (${errorLabel(error)})`);
    return "failed";
  }
  const now: number = Date.now();
  if (!submitted) console.error(`[server] child ${child.id}: message pasted but Enter was not sent`);
  // Read after the paste: submitPaste takes anything newer for someone else's.
  return { atMs: lastPasteAt(child.tmuxSession) ?? now, clientInput, ...(submitted && { enteredAtMs: now }) };
}

async function enterOnly(child: InstanceRecord, pasted: Pasted): Promise<Attempt> {
  const provider = screenProvider(child);
  const result = await submitPaste(child.tmuxSession, await getOriginalPaneId(child.tmuxSession), pasted, ...(provider === undefined ? [] : [provider] as const));
  return result === "submitted" ? { ...pasted, enteredAtMs: Date.now() } : result;
}

// Everything due for one child: settle old messages, then at most one paste or Enter.
// Must start right after `records` was read, with no I/O in between, or a pass that just finished
// could leave this one with a stale snapshot.
async function serveChild(records: ChildMessageRecord[], instances: InstanceRecord[]): Promise<void> {
  const mine = records.filter((record) => record.status === "queued");
  let head: ChildMessageRecord | undefined;
  for (const record of mine) {
    const sent: Sent | undefined = unsaved.get(record.id);
    const parent = instances.find((candidate) => candidate.id === record.parentId && candidate.createdAt === record.parentCreatedAt);
    const child = instances.find((candidate) => candidate.id === record.childId && candidate.createdAt === record.childCreatedAt);
    if (sent !== undefined) {
      // At least once: a crash before this save repeats the message after the restart.
      await saveSent(record.id, sent);
      // `records` predates this save, so the next pass is the one that knows when the last paste was.
      return;
    } else if (Date.now() >= Date.parse(record.expiresAt)) {
      await finish(record.id, record.pasted ? "unsubmitted" : "expired");
    } else if (parent === undefined || child === undefined || child.parentId !== parent.id) {
      await finish(record.id, record.pasted ? "unsubmitted" : "dropped");
    } else {
      head = record;
      break;
    }
  }
  if (head === undefined || (head.text === undefined && head.pasted === undefined) || !isAgentReady(head.childId)) return;
  const { pasted, text, enteredAt } = head;
  // Ahead of the idle gate: the child is normally working by now.
  const codexChild: InstanceRecord | undefined = instances.find((candidate) => candidate.id === head.childId && candidate.provider === "codex");
  if (pasted !== undefined && enteredAt !== undefined) return confirm(head.childId, head.id, pasted, enteredAt, codexChild);

  const deliveredTimes: number[] = records
    .filter((record) => record.childCreatedAt === head.childCreatedAt && record.deliveredAt !== null)
    .map((record) => Date.parse(record.deliveredAt as string));
  const lastDeliveredMs: number | undefined = deliveredTimes.length === 0 ? undefined : Math.max(...deliveredTimes);
  // A cheap look first: the locked one costs a tmux and a ps call, and a child can work for hours.
  // Codex has no such file.
  const screened: boolean = instances.some((candidate) => candidate.id === head.childId && screenProvider(candidate) !== undefined);
  if (!screened) {
    const raw: string | null = await readAgentStateFile(head.childId);
    const published = raw === null ? null : parseAgentStateFile(raw);
    // A retry has nothing to settle: its paste started no turn.
    if (published?.state !== "idle" || (pasted === undefined && !isSettled(published.updatedAt, lastDeliveredMs))) return;
  }

  const child = instances.find((candidate) => candidate.id === head.childId) as InstanceRecord;
  const parent = instances.find((candidate) => candidate.id === head.parentId) as InstanceRecord;
  const outcome: Attempt = await whenIdle(child, parent, (updatedAt) =>
    pasted === undefined ? paste(child, text as string, updatedAt, lastDeliveredMs) : enterOnly(child, pasted)
  );
  if (outcome === "wait") return;
  if (outcome === "gone" || outcome === "failed") await finish(head.id, pasted === undefined ? "dropped" : "unsubmitted");
  else {
    if (outcome.enteredAtMs !== undefined) mayPressAgain.add(head.id);
    await saveSent(head.id, outcome);
    // The prompt is often reported already.
    if (outcome.enteredAtMs !== undefined) await confirm(head.childId, head.id, outcome, outcome.enteredAtMs, codexChild);
  }
}

// One pass over the queue. Children are served side by side, so one that waits on a session lock
// holds up nobody else, and a child still being served is skipped. Never throws.
export async function deliverQueuedMessages(): Promise<void> {
  if (!mayHaveQueued) return;
  try {
    const records: ChildMessageRecord[] = await transact((all) => ({ result: all, save: false }));
    // The stand-ins of conductors are parents too: without them every message would be dropped.
    const instances: InstanceRecord[] = withConductorParents(await loadState());
    const childIds = new Set(records.filter((record) => record.status === "queued").map((record) => record.childId));
    await Promise.all(
      [...childIds].map(async (childId) => {
        if (busyChildren.has(childId)) return;
        busyChildren.add(childId);
        try {
          await serveChild(records.filter((record) => record.childId === childId), instances);
          reportedFailures.delete(childId);
        } catch (error) {
          // Retried on the next pass; logged once so a lasting fault does not fill the log.
          if (!reportedFailures.has(childId)) console.error(`[server] child ${childId}: message delivery failed (${errorLabel(error)})`);
          reportedFailures.add(childId);
        } finally {
          busyChildren.delete(childId);
        }
      })
    );
  } catch (error) {
    console.error(`[server] could not read the child message queue (${errorLabel(error)})`);
  }
}

// Called once at server start, which is what resumes the queue after a restart.
export function startChildMessageDelivery(): void {
  // unref: a pending message must not keep the process alive.
  setInterval(() => void deliverQueuedMessages(), POLL_INTERVAL_MS).unref();
}

export function _useChildMessageFileForTests(testFilePath: string): void {
  filePath = testFilePath;
}

export function _resetChildMessageDeliveryForTests(): void {
  storeTail = Promise.resolve();
  mayHaveQueued = true;
  unsaved.clear();
  busyChildren.clear();
  mayPressAgain.clear();
  reportedFailures.clear();
}
