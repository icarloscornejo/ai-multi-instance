// One conversation stream per instance, opened by the adapter of the provider actually running
// there. Nothing here launches, types into or restarts a pane, and no adapter error leaves it.
import { resolveConversationIdentity, type IdentityResolution, type LiveIdentity } from "./conversationIdentity";
import type { DetectableProvider } from "./paneAgent";
import { withSessionLock } from "./sessionLock";
import type { InstanceRecord } from "./types";

export interface ConversationStream {
  close: () => void | Promise<void>;
}

export interface ConversationAdapter {
  open: (identity: LiveIdentity) => Promise<ConversationStream>;
}

export type StreamState = "open" | "none" | "unsupported" | "failed";

export interface ConversationStatusReport {
  resolution: IdentityResolution;
  stream: StreamState;
}

export function createConversationRegistry(
  adapters: Partial<Record<DetectableProvider, ConversationAdapter>>,
  resolve: (instance: InstanceRecord) => Promise<IdentityResolution> = resolveConversationIdentity
) {
  const open: Map<string, { conversationKey: string; stream: ConversationStream }> = new Map();

  const logFailure = (action: string, instanceId: string, error: unknown): void =>
    console.error(`[server] conversation ${action} failed for ${instanceId}: ${(error as Error).name}`);

  async function refreshNow(instance: InstanceRecord): Promise<ConversationStatusReport> {
    let resolution: IdentityResolution;
    try {
      resolution = await resolve(instance);
    } catch (error) {
      logFailure("resolve", instance.id, error);
      resolution = { status: "unknown" };
    }
    const current = open.get(instance.id);
    // A failed probe proves no change.
    if (resolution.status === "unknown") return { resolution, stream: current === undefined ? "none" : "open" };

    const identity: LiveIdentity | null = resolution.status === "resolved" ? resolution.identity : null;
    if (current !== undefined) {
      if (identity?.conversationKey === current.conversationKey) return { resolution, stream: "open" };
      open.delete(instance.id);
      try {
        await current.stream.close();
      } catch (error) {
        logFailure("close", instance.id, error);
      }
    }
    if (identity === null) return { resolution, stream: "none" };
    const adapter: ConversationAdapter | undefined = adapters[identity.provider];
    if (adapter === undefined) return { resolution, stream: "unsupported" };
    try {
      open.set(instance.id, { conversationKey: identity.conversationKey, stream: await adapter.open(identity) });
      return { resolution, stream: "open" };
    } catch (error) {
      logFailure("open", instance.id, error);
      return { resolution, stream: "failed" };
    }
  }

  // Its own lock key, so a slow adapter never holds up the instance's terminal.
  const refresh = (instance: InstanceRecord): Promise<ConversationStatusReport> =>
    withSessionLock(`conversation:${instance.id}`, () => refreshNow(instance));

  return {
    refresh,
    // Whether an action that carries this key may still act: asked of the pane now, not of the cache.
    accepts: async (instance: InstanceRecord, conversationKey: string): Promise<boolean> => {
      const { resolution } = await refresh(instance);
      return resolution.status === "resolved" && resolution.identity.conversationKey === conversationKey;
    },
  };
}
