import { describe, expect, it } from "vitest";
import { applyFlagsPatch, canRead, canWrite, conversationFlags } from "./conversationFlags";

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

  it("changes only what a patch names and refuses anything else", () => {
    const current = conversationFlags(undefined);
    const next = applyFlagsPatch(current, { providers: { codex: { read: false } } });
    expect(next).toEqual({ ...current, providers: { ...current.providers, codex: { read: false, write: false } } });
    for (const patch of [undefined, [], { enable: false }, { enabled: "no" }, { providers: { gemini: {} } }, { providers: { claude: { run: true } } }]) {
      expect(applyFlagsPatch(current, patch)).toBeNull();
    }
  });
});
