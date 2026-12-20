import { describe, expect, it, vi } from "vitest";
import { createScriptSender, isWorkInstance, resolveTarget, searchInstances, type ScriptSenderDeps } from "./scriptApi";
import type { InstanceRecord } from "./types";

const instance = (id: string, label: string, extra: Partial<InstanceRecord> = {}): InstanceRecord =>
  ({ id, label, tmuxSession: `ccdash-${id}`, provider: "claude", ...extra }) as InstanceRecord;

describe("resolveTarget", () => {
  const future = instance("aaaa1111", "Future");
  const instances = [future, instance("bbbb2222", "Other"), instance("cccc3333", "other")];

  it("finds one session by id", () => {
    expect(resolveTarget(instances, "aaaa1111")).toEqual({ status: "one", instance: future });
  });

  it("finds one session by name, ignoring case", () => {
    expect(resolveTarget(instances, "future")).toEqual({ status: "one", instance: future });
  });

  it("reports no match", () => {
    expect(resolveTarget(instances, "Missing")).toEqual({ status: "none", matches: [] });
  });

  it("reports every session when the name matches several", () => {
    expect(resolveTarget(instances, "OTHER")).toEqual({ status: "many", matches: [instances[1], instances[2]] });
  });

  it("never matches the work instance, by id or by name", () => {
    const work = instance("dddd4444", "Corp", { configDir: "/Users/someone/.claude-in" });
    expect(isWorkInstance(work)).toBe(true);
    expect(resolveTarget([work], "dddd4444")).toEqual({ status: "none", matches: [] });
    expect(resolveTarget([work], "Corp")).toEqual({ status: "none", matches: [] });
  });
});

describe("script sender", () => {
  const target = instance("aaaa1111", "Future");

  function make(state: "idle" | "working" | "waiting" | undefined = "idle", sessionExists = true) {
    const calls: string[] = [];
    const deps: ScriptSenderDeps = {
      agentState: vi.fn(async () => (state === undefined ? undefined : { state, updatedAt: "2026-12-20T00:00:00.000Z" })),
      hasSession: vi.fn(async () => sessionExists),
      paneOf: vi.fn(async () => "%7"),
      typeText: vi.fn(async (pane: string, text: string) => void calls.push(`text:${pane}:${text}`)),
      pressKey: vi.fn(async (pane: string, key: "Enter" | "Escape") => void calls.push(`${key}:${pane}`)),
    };
    return { sender: createScriptSender(deps), calls };
  }

  it("types text and then Enter", async () => {
    const { sender, calls } = make();
    const answer = await sender.send(target, { text: "hola", enter: true });
    expect(answer).toEqual({ status: 200, body: { ok: true, action: "send", typed: { chars: 4, enter: true } } });
    expect(calls).toEqual(["text:%7:hola", "Enter:%7"]);
  });

  it("types text without Enter", async () => {
    const { sender, calls } = make();
    const answer = await sender.send(target, { text: "hola", enter: false });
    expect(answer.body).toEqual({ ok: true, action: "send", typed: { chars: 4, enter: false } });
    expect(calls).toEqual(["text:%7:hola"]);
  });

  it("presses Enter alone", async () => {
    const { sender, calls } = make();
    expect((await sender.press(target, "Enter")).body).toEqual({ ok: true, action: "enter" });
    expect(calls).toEqual(["Enter:%7"]);
  });

  it("presses Escape even while the agent is working", async () => {
    const { sender, calls } = make("working");
    expect((await sender.press(target, "Escape")).body).toEqual({ ok: true, action: "escape" });
    expect(calls).toEqual(["Escape:%7"]);
  });

  it.each(["working", "waiting"] as const)("types nothing while the agent is %s and says why", async (state) => {
    const { sender, calls } = make(state);
    const answer = await sender.send(target, { text: "hola", enter: true });
    expect(answer.status).toBe(409);
    expect(answer.body).toMatchObject({ ok: false, error: state === "working" ? "busy" : "needs-terminal" });
    expect(calls).toEqual([]);
  });

  it("refuses Enter alone while the agent waits on a dialog", async () => {
    const { sender, calls } = make("waiting");
    expect((await sender.press(target, "Enter")).body).toMatchObject({ ok: false, error: "needs-terminal" });
    expect(calls).toEqual([]);
  });

  it.each([
    ["missing text", {}],
    ["blank text", { text: "   " }],
    ["a new line", { text: "a\nb" }],
    ["a control character", { text: "a\u0003b" }],
    ["an escape character", { text: "a\u001bb" }],
    ["text ending in a semicolon", { text: "ls;" }],
    ["text over the size limit", { text: "x".repeat(4001) }],
    ["enter that is not a boolean", { text: "hola", enter: "yes" }],
  ])("refuses %s before touching tmux", async (_label, body) => {
    const { sender, calls } = make();
    const answer = await sender.send(target, body);
    expect(answer.status).toBe(400);
    expect(answer.body).toMatchObject({ ok: false, error: "invalid-payload" });
    expect(calls).toEqual([]);
  });

  it("refuses when the tmux session is gone", async () => {
    const { sender, calls } = make("idle", false);
    expect((await sender.send(target, { text: "hola" })).body).toMatchObject({ ok: false, error: "not-ready" });
    expect(calls).toEqual([]);
  });

  it("refuses the work instance even when asked directly", async () => {
    const { sender, calls } = make();
    const work = instance("dddd4444", "Corp", { configDir: "/Users/someone/.claude-in" });
    expect((await sender.send(work, { text: "hola" })).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it("never logs the typed text, even when tmux fails", async () => {
    const { sender } = make();
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const deps = { typeText: vi.fn(async () => { throw new Error("tmux send-keys secret-text"); }) };
    const failing = createScriptSender({
      agentState: async () => ({ state: "idle", updatedAt: "x" }),
      hasSession: async () => true,
      paneOf: async () => "%7",
      pressKey: async () => undefined,
      ...deps,
    });
    const answer = await failing.send(target, { text: "secret-text" });
    expect(answer.body).toMatchObject({ ok: false, error: "internal" });
    expect(JSON.stringify([answer, logged.mock.calls])).not.toContain("secret-text");
    logged.mockRestore();
    void sender;
  });
});

describe("searchInstances", () => {
  const names = ["Future MacBook M4", "Futuro", "Billing", "Café Admin"];
  const list = names.map((name, index) => instance(`id00000${index}`, name));
  const found = (query: string): string[] => searchInstances(list, query).map((item) => item.label);

  it("returns everything for an empty search", () => {
    expect(found("  ")).toEqual(names);
  });

  it("matches by containment, ignoring case and accents", () => {
    expect(found("CAFE")).toEqual(["Café Admin"]);
    expect(found("bill")).toEqual(["Billing"]);
  });

  it("matches when every word of the search is in the name, in any order", () => {
    expect(found("Future M4")).toEqual(["Future MacBook M4"]);
    expect(found("m4 future")).toEqual(["Future MacBook M4"]);
  });

  it("matches a close spelling and puts the best match first", () => {
    expect(found("Futur")).toEqual(["Futuro", "Future MacBook M4"]);
    expect(found("Biling")).toEqual(["Billing"]);
  });

  it("leaves out names that are not close", () => {
    expect(found("zzzzzz")).toEqual([]);
  });
});

describe("send without the safe checks (raw)", () => {
  it("types while the agent is working or waiting, and still refuses a bad text", async () => {
    const calls: string[] = [];
    const sender = createScriptSender({
      agentState: async () => ({ state: "working", updatedAt: "x" }),
      hasSession: async () => true,
      paneOf: async () => "%7",
      typeText: async (_pane, text) => void calls.push(`text:${text}`),
      pressKey: async (_pane, key) => void calls.push(key),
    });
    const target = instance("aaaa1111", "Future");
    expect((await sender.send(target, { text: "hola", enter: true })).body).toMatchObject({ error: "busy" });
    expect((await sender.send(target, { text: "hola", enter: true, raw: true })).body).toEqual({
      ok: true,
      action: "send",
      typed: { chars: 4, enter: true },
      raw: true,
    });
    expect(calls).toEqual(["text:hola", "Enter"]);
    expect((await sender.send(target, { text: "a\nb", raw: true })).status).toBe(400);
    expect((await sender.send(instance("d", "Corp", { configDir: "/x/.claude-in" }), { text: "hola", raw: true })).status).toBe(404);
  });
});
