// One conversation stream per instance, opened by the adapter of the provider actually running
// there. Nothing here launches, types into or restarts a pane, and no adapter error leaves it.
import { resolveConversationIdentity, type IdentityResolution, type LiveIdentity } from "./conversationIdentity";
import type { DetectableProvider } from "./paneAgent";
import { withSessionLock } from "./sessionLock";
import type { InstanceRecord } from "./types";

export interface ConversationStream {
  close: () => void | Promise<void>;
}

export interface ConversationAdapter<S extends ConversationStream = ConversationStream> {
  open: (identity: LiveIdentity) => Promise<S>;
}

export type StreamState = "open" | "none" | "unsupported" | "failed";

export interface ConversationStatusReport<S extends ConversationStream = ConversationStream> {
  resolution: IdentityResolution;
  stream: StreamState;
  // The open stream, the same object until the identity changes.
  handle?: S;
}

export function createConversationRegistry<S extends ConversationStream = ConversationStream>(
  adapters: Partial<Record<DetectableProvider, ConversationAdapter<S>>>,
  resolve: (instance: InstanceRecord) => Promise<IdentityResolution> = resolveConversationIdentity
) {
  const open: Map<string, { conversationKey: string; stream: S }> = new Map();

  const logFailure = (action: string, instanceId: string, error: unknown): void =>
    console.error(`[server] conversation ${action} failed for ${instanceId}: ${(error as Error).name}`);

  async function closeNow(instanceId: string): Promise<void> {
    const current = open.get(instanceId);
    if (current === undefined) return;
    open.delete(instanceId);
    try {
      await current.stream.close();
    } catch (error) {
      logFailure("close", instanceId, error);
    }
  }

  async function refreshNow(instance: InstanceRecord): Promise<ConversationStatusReport<S>> {
    let resolution: IdentityResolution;
    try {
      resolution = await resolve(instance);
    } catch (error) {
      logFailure("resolve", instance.id, error);
      resolution = { status: "unknown" };
    }
    const current = open.get(instance.id);
    // A failed probe proves no change.
    if (resolution.status === "unknown") {
      return { resolution, stream: current === undefined ? "none" : "open", handle: current?.stream };
    }

    const identity: LiveIdentity | null = resolution.status === "resolved" ? resolution.identity : null;
    if (current !== undefined) {
      if (identity?.conversationKey === current.conversationKey) return { resolution, stream: "open", handle: current.stream };
      await closeNow(instance.id);
    }
    if (identity === null) return { resolution, stream: "none" };
    const adapter: ConversationAdapter<S> | undefined = adapters[identity.provider];
    if (adapter === undefined) return { resolution, stream: "unsupported" };
    try {
      const stream: S = await adapter.open(identity);
      open.set(instance.id, { conversationKey: identity.conversationKey, stream });
      return { resolution, stream: "open", handle: stream };
    } catch (error) {
      logFailure("open", instance.id, error);
      return { resolution, stream: "failed" };
    }
  }

  // Its own lock key, so a slow adapter never holds up the instance's terminal.
  const refresh = (instance: InstanceRecord): Promise<ConversationStatusReport<S>> =>
    withSessionLock(`conversation:${instance.id}`, () => refreshNow(instance));

  return {
    refresh,
    // Behind the same lock: a refresh already on its way cannot reopen after this.
    close: (instanceId: string): Promise<void> => withSessionLock(`conversation:${instanceId}`, () => closeNow(instanceId)),
    // Whether an action that carries this key may still act: asked of the pane now, not of the cache.
    accepts: async (instance: InstanceRecord, conversationKey: string): Promise<boolean> => {
      const { resolution } = await refresh(instance);
      return resolution.status === "resolved" && resolution.identity.conversationKey === conversationKey;
    },
  };
}
