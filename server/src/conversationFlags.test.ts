import { describe, expect, it } from "vitest";
import { applyFlagsPatch, canAnswer, canRead, canWrite, conversationFlags } from "./conversationFlags";

describe("conversation flags", () => {
  it("reads by default and never writes by default", () => {
    const flags = conversationFlags(undefined);
    for (const provider of ["claude", "codex", "cursor"]) {
      expect(canRead(flags, provider)).toBe(true);
      expect(canWrite(flags, provider)).toBe(false);
    }
    expect(canWrite(flags, "custom")).toBe(false);
  });

  it("fails closed on a stored value that is not a boolean", () => {
    expect(conversationFlags({ enabled: "false" }).enabled).toBe(false);
    expect(canRead(conversationFlags({ providers: { codex: { read: 0 } } }), "codex")).toBe(false);
    expect(conversationFlags("off").enabled).toBe(false);
    expect(conversationFlags({ providers: false }).enabled).toBe(false);
  });

  it("turns everything off with the master flag, whatever a provider says", () => {
    const flags = conversationFlags({ enabled: false, providers: { claude: { read: true, write: true } } });
    expect(canRead(flags, "claude")).toBe(false);
    expect(canRead(flags, "custom")).toBe(false);
    expect(canWrite(flags, "claude")).toBe(false);
  });

  it("answers requests only for Claude, only while it is read, and only once turned on", () => {
    const on = { providers: { claude: { answer: true }, codex: { answer: true } } };
    expect(canAnswer(conversationFlags(undefined), "claude")).toBe(false);
    expect(canAnswer(conversationFlags(on), "claude")).toBe(true);
    expect(canAnswer(conversationFlags(on), "codex")).toBe(false);
    expect(canAnswer(conversationFlags({ providers: { claude: { answer: true, read: false } } }), "claude")).toBe(false);
    expect(canAnswer(conversationFlags({ providers: { claude: { answer: "true" } } }), "claude")).toBe(false);
    // What is stored survives a reload.
    expect(conversationFlags(conversationFlags(on)).providers.claude.answer).toBe(true);
    expect(applyFlagsPatch(conversationFlags(undefined), { providers: { claude: { answer: true } } })?.providers.claude.answer).toBe(true);
  });

  it("changes only what a patch names and refuses anything else", () => {
    const current = conversationFlags(undefined);
    const next = applyFlagsPatch(current, { providers: { codex: { read: false } } });
    expect(next).toEqual({ ...current, providers: { ...current.providers, codex: { read: false, write: false, answer: false } } });
    for (const patch of [undefined, [], { enable: false }, { enabled: "no" }, { providers: { gemini: {} } }, { providers: { claude: { run: true } } }]) {
      expect(applyFlagsPatch(current, patch)).toBeNull();
    }
  });
});
