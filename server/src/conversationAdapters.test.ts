import { afterEach, describe, expect, it, vi } from "vitest";
import { createConversationRegistry, type ConversationAdapter } from "./conversationAdapters";
import type { IdentityResolution, LiveIdentity } from "./conversationIdentity";
import type { InstanceRecord } from "./types";

afterEach(() => vi.restoreAllMocks());

function instance(id: string, provider: InstanceRecord["provider"] = "claude"): InstanceRecord {
  return { id, label: id, locationPath: "/tmp/x", tmuxSession: `ccdash-${id}`, provider, command: "", model: null, effort: null, fontSize: 13, createdAt: "" };
}

function resolved(conversationKey: string, provider: LiveIdentity["provider"] = "claude"): IdentityResolution {
  return {
    status: "resolved",
    identity: {
      conversationKey,
      instanceId: "aaaaaaaa",
      paneId: "%1",
      paneJobPid: 200,
      generation: "g",
      provider,
      profile: "/p",
      sessionId: "session-1",
      transcript: null,
      link: "reported",
    },
  };
}

function fakeAdapter() {
  const opened: string[] = [];
  const closed: string[] = [];
  const adapter: ConversationAdapter = {
    open: async (identity) => {
      opened.push(identity.conversationKey);
      return { close: () => void closed.push(identity.conversationKey) };
    },
  };
  return { adapter, opened, closed };
}

function setup(initial: IdentityResolution) {
  const world = { current: initial };
  const claude = fakeAdapter();
  const codex = fakeAdapter();
  const registry = createConversationRegistry({ claude: claude.adapter, codex: codex.adapter }, async () => world.current);
  return { world, claude, codex, registry };
}

const one: InstanceRecord = instance("aaaaaaaa");

describe("a changed identity invalidates the stream and its actions", () => {
  it("keeps the stream of an unchanged identity", async () => {
    const { registry, claude } = setup(resolved("k1"));
    await registry.refresh(one);
    expect((await registry.refresh(one)).stream).toBe("open");
    expect(claude.opened).toEqual(["k1"]);
  });

  it("closes the old stream and rejects its key", async () => {
    const { registry, claude, world } = setup(resolved("k1"));
    await registry.refresh(one);
    expect(await registry.accepts(one, "k1")).toBe(true);
    world.current = resolved("k2");
    expect(await registry.accepts(one, "k1")).toBe(false);
    expect(claude.closed).toEqual(["k1"]);
    expect(claude.opened).toEqual(["k1", "k2"]);
  });

  it.each<IdentityResolution>([{ status: "no-agent" }, { status: "unresolved", provider: "claude", reason: "no-report" }])(
    "closes it on %o",
    async (next) => {
      const { registry, claude, world } = setup(resolved("k1"));
      await registry.refresh(one);
      world.current = next;
      expect((await registry.refresh(one)).stream).toBe("none");
      expect(claude.closed).toEqual(["k1"]);
    }
  );

  it("keeps the stream on unknown but rejects actions", async () => {
    const { registry, claude, world } = setup(resolved("k1"));
    await registry.refresh(one);
    world.current = { status: "unknown" };
    expect((await registry.refresh(one)).stream).toBe("open");
    expect(await registry.accepts(one, "k1")).toBe(false);
    expect(claude.closed).toEqual([]);
  });

  it("hands out the open stream and closes it when the instance is released", async () => {
    const { registry, claude } = setup(resolved("k1"));
    const first = await registry.refresh(one);
    expect((await registry.refresh(one)).handle).toBe(first.handle);
    await registry.close(one.id);
    expect(claude.closed).toEqual(["k1"]);
    expect((await registry.refresh(one)).handle).not.toBe(first.handle);
  });

  it("opens one stream for concurrent refreshes", async () => {
    const { registry, claude } = setup(resolved("k1"));
    await Promise.all([registry.refresh(one), registry.refresh(one)]);
    expect(claude.opened).toEqual(["k1"]);
  });
});

describe("the adapter follows the verified identity", () => {
  it("ignores InstanceRecord.provider", async () => {
    const { registry, claude, codex } = setup(resolved("k1", "codex"));
    await registry.refresh(instance("aaaaaaaa", "claude"));
    expect(codex.opened).toEqual(["k1"]);
    expect(claude.opened).toEqual([]);
  });

  it.each<IdentityResolution>([
    { status: "no-agent" },
    { status: "unknown" },
    { status: "unresolved", provider: "claude", reason: "ambiguous" },
  ])("opens nothing for a custom instance on %o", async (resolution) => {
    const { registry, claude, codex } = setup(resolution);
    expect((await registry.refresh(instance("aaaaaaaa", "custom"))).stream).toBe("none");
    expect([...claude.opened, ...codex.opened]).toEqual([]);
  });

  it("reports a provider with no adapter as unsupported", async () => {
    const { registry } = setup(resolved("k1", "cursor"));
    expect((await registry.refresh(one)).stream).toBe("unsupported");
  });
});

describe("an adapter error stays in its instance", () => {
  it("contains a failing open and retries it", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let attempts = 0;
    const flaky: ConversationAdapter = {
      open: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("secret content");
        return { close: () => undefined };
      },
    };
    const healthy = fakeAdapter();
    const registry = createConversationRegistry({ claude: flaky, codex: healthy.adapter }, async (target) =>
      target.id === "aaaaaaaa" ? resolved("k1") : resolved("k2", "codex")
    );
    expect((await registry.refresh(one)).stream).toBe("failed");
    expect((await registry.refresh(instance("bbbbbbbb"))).stream).toBe("open");
    expect((await registry.refresh(one)).stream).toBe("open");
    expect(log.mock.calls.join(" ")).not.toContain("secret content");
  });

  it("contains a failing close", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    let current: IdentityResolution = resolved("k1");
    const registry = createConversationRegistry(
      {
        claude: {
          open: async () => ({
            close: () => {
              throw new Error("boom");
            },
          }),
        },
      },
      async () => current
    );
    await registry.refresh(one);
    current = resolved("k2");
    expect((await registry.refresh(one)).stream).toBe("open");
  });

  it("treats a failing resolver as unknown", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const registry = createConversationRegistry({}, async () => {
      throw new Error("boom");
    });
    expect(await registry.refresh(one)).toEqual({ resolution: { status: "unknown" }, stream: "none" });
  });
});
