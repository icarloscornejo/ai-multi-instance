import { onAgentReady } from "./agentReadiness";
import { probePaneAgent, readAgentStateFile, resolveAgentStates } from "./agentState";
import { isRestartInProgress } from "./sessionRestart";
import { withSessionLock } from "./sessionLock";
import { loadState } from "./store";
import { getOriginalPaneId, pasteToSession } from "./tmux";
import type { InstanceRecord } from "./types";

const DELIVERY_DEADLINE_MS = 90_000;
const POLL_INTERVAL_MS = 1000;

function wait(milliseconds: number): Promise<void> {
  // unref: a pending wait must not keep the process alive.
  return new Promise((resolve) => setTimeout(resolve, milliseconds).unref());
}

type Attempt = "pasted" | "wait" | "gone";

// One look and, only when the agent is idle, one paste. The checks and the paste run inside the
// parent's and the child's session locks (the same order a token close takes them), so a close,
// a detach or a restart cannot slip in between "it is idle" and "the text went in".
async function pasteIfIdle(child: InstanceRecord, parentId: string, text: string): Promise<Attempt> {
  const parent: InstanceRecord | undefined = (await loadState()).instances.find((candidate) => candidate.id === parentId);
  if (parent === undefined) return "gone";
  const attempt = (): Promise<Attempt> =>
    withSessionLock(child.tmuxSession, async () => {
      const current: InstanceRecord | undefined = (await loadState()).instances.find((candidate) => candidate.id === child.id);
      if (current === undefined || current.parentId !== parentId) return "gone";
      if (isRestartInProgress(child.tmuxSession)) return "wait";
      const states = await resolveAgentStates([current], {
        readState: readAgentStateFile,
        findAgent: (instance) => probePaneAgent(instance, { bypassCache: true }),
      });
      if (states[child.id]?.state !== "idle") return "wait";
      // The agent's own pane, so a split holding a shell or another agent never gets the text.
      const { submitted } = await pasteToSession(child.tmuxSession, text, await getOriginalPaneId(child.tmuxSession));
      if (!submitted) console.error(`[server] child ${child.id}: initial message pasted but Enter could not be sent`);
      return "pasted";
    });
  return parent.tmuxSession === child.tmuxSession ? attempt() : withSessionLock(parent.tmuxSession, attempt);
}

// Delivers the creator's first message once the agent has booted and sits idle. One deadline
// covers boot and polling; on expiry the message is dropped. Never throws and never logs the text.
export async function deliverInitialMessage(child: InstanceRecord, parentId: string, text: string): Promise<void> {
  const deadline: number = Date.now() + DELIVERY_DEADLINE_MS;
  let stopWaiting: () => void = () => undefined;
  try {
    const booted: boolean = await Promise.race([
      new Promise<boolean>((resolve) => {
        stopWaiting = onAgentReady(child.id, () => resolve(true));
      }),
      wait(DELIVERY_DEADLINE_MS).then(() => false),
    ]);
    stopWaiting();
    while (booted && Date.now() < deadline) {
      const outcome: Attempt = await pasteIfIdle(child, parentId, text);
      if (outcome !== "wait") return;
      await wait(POLL_INTERVAL_MS);
    }
    console.error(`[server] child ${child.id}: initial message not delivered (agent never became idle)`);
  } catch (error) {
    stopWaiting();
    console.error(`[server] child ${child.id}: initial message not delivered (${(error as Error).name})`);
  }
}
