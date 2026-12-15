// The server half of conversationBench.manual.test.ts, in its own process so its memory and PTYs
// can be measured. The real hub, history, transcript readers and terminal bridge; only the identity
// of each instance is given (a synthetic transcript) instead of probed from an agent.
import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import { createAttachBuffer } from "./attachBuffer";
import { createConversationCounters } from "./conversationCounters";
import { conversationFlags } from "./conversationFlags";
import { createConversationHistory, defaultHistoryDeps, type HistoryReply } from "./conversationHistory";
import type { IdentityResolution } from "./conversationIdentity";
import { createReceiptStore } from "./conversationReceipts";
import { createConversationHub, createConversationUpgrade, createLiveRegistry } from "./conversationStream";
import { bridgeTerminal, getLivePtyCount } from "./terminal";
import type { InstanceRecord } from "./types";

export interface BenchInstance {
  record: InstanceRecord;
  profile: string;
  transcript: string;
}

const instances = new Map<string, BenchInstance>(
  (JSON.parse(readFileSync(process.argv[2], "utf8")) as BenchInstance[]).map((each) => [each.record.id, each])
);

const resolve = async (instance: InstanceRecord): Promise<IdentityResolution> => {
  const { profile, transcript } = instances.get(instance.id)!;
  return {
    status: "resolved",
    identity: {
      conversationKey: `k-${instance.id}`,
      instanceId: instance.id,
      paneId: "%0",
      paneJobPid: 1,
      generation: "g",
      provider: "claude",
      profile,
      sessionId: `s-${instance.id}`,
      transcript,
      link: "reported",
    },
  };
};

const counters = createConversationCounters(Date.now, () => {});
const deps = {
  agentState: async () => undefined,
  isReady: () => true,
  counters,
  flags: async () => conversationFlags(undefined),
};
const history = createConversationHistory({ ...defaultHistoryDeps, ...deps, resolve });
const hub = createConversationHub({
  ...deps,
  loadInstance: async (id) => instances.get(id)?.record,
  registry: createLiveRegistry(resolve, async () => null),
  history,
  now: Date.now,
  tickMs: 500,
  receipts: createReceiptStore(),
});
const conversation = createConversationUpgrade(hub, counters);
const terminals = new WebSocketServer({ noServer: true });

let peakRss = 0;
setInterval(() => {
  peakRss = Math.max(peakRss, process.memoryUsage.rss());
}, 100);

const server = http.createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  const send = (status: number, body: unknown): void => {
    response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  };
  if (url.pathname === "/stats") {
    const stats = { rss: process.memoryUsage.rss(), peakRss, ptys: getLivePtyCount(), watchers: hub.watcherCount() };
    peakRss = 0;
    return send(200, stats);
  }
  const instance = instances.get(url.pathname.split("/").pop() ?? "");
  if (instance === undefined) return send(404, {});
  void history
    .read(instance.record, { before: url.searchParams.get("before") ?? undefined })
    .then((reply: HistoryReply) => send(reply.status, reply.body));
});

server.on("upgrade", (request, socket, head) => {
  const [, , channel, id] = new URL(request.url ?? "/", "http://localhost").pathname.split("/");
  if (channel === "conversation") return conversation.handle(request, socket, head, id);
  terminals.handleUpgrade(request, socket, head, (webSocket) => {
    const buffer = createAttachBuffer();
    const hold = (message: Parameters<typeof buffer.add>[0]): void => void buffer.add(message);
    webSocket.on("message", hold);
    void bridgeTerminal(webSocket, instances.get(id)!.record, { cols: 120, rows: 40 }, buffer, () =>
      webSocket.removeListener("message", hold)
    ).catch((error: Error) => webSocket.close(1011, error.message.slice(0, 100)));
  });
});

server.listen(0, "127.0.0.1", () => process.send?.({ port: (server.address() as AddressInfo).port }));
process.on("disconnect", () => process.exit(0));
