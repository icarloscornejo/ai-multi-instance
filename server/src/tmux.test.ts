import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// child_process.execFile has its own util.promisify.custom implementation (resolving to
// {stdout, stderr} instead of the raw callback args), which is exactly what tmux.ts's
// `promisify(execFile)` relies on. Mocking that custom-promisify slot directly - rather than
// the callback-style execFile itself - is what lets these tests drive the same code path
// tmux.ts actually calls, without needing a real tmux binary installed. The symbol is
// recomputed inside the factory (rather than closed over from an outer variable) because
// vi.mock factories are hoisted above the rest of the file and cannot reference top-level
// variables declared below them.
vi.mock("node:child_process", () => {
  const runMock = vi.fn();
  const execFileMock = Object.assign(vi.fn(), { [Symbol.for("nodejs.util.promisify.custom")]: runMock });
  return { execFile: execFileMock };
});

import { execFile } from "node:child_process";
import { eachRowAsync } from "../../test-support/eachRow";
import {
  TmuxError,
  capturePane,
  clearInput,
  clientActivitySeconds,
  createSession,
  getOriginalPaneId,
  hasUnsubmittedPaste,
  lastClientInput,
  lastPasteAt,
  pasteToSession,
  sendEnterToPane,
  sendKeyToPane,
  sendTextToPane,
  getSessionPresence,
  isDuplicateSessionError,
  isSessionInitIncomplete,
  killSession,
  signalChannel,
  submitPaste,
  waitForChannelSignal,
} from "./tmux";

const promisifyCustomSymbol = Symbol.for("nodejs.util.promisify.custom");
const runTmuxMock = (execFile as unknown as Record<symbol, ReturnType<typeof vi.fn>>)[promisifyCustomSymbol];

function execError(overrides: {
  message?: string;
  stderr?: string;
  killed?: boolean;
  code?: number | null;
  signal?: NodeJS.Signals | null;
}): Error {
  return Object.assign(new Error(overrides.message ?? "tmux failed"), {
    stderr: overrides.stderr ?? "",
    killed: overrides.killed ?? false,
    code: overrides.code ?? 1,
    signal: overrides.signal ?? null,
  });
}

beforeEach(() => {
  runTmuxMock.mockReset();
});

describe("getSessionPresence", () => {
  it("returns 'present' when has-session succeeds", async () => {
    runTmuxMock.mockResolvedValue({ stdout: "", stderr: "" });
    expect(await getSessionPresence("ccdash-abc")).toBe("present");
  });

  it("returns 'absent' for tmux's definitive 'no such session' answer", async () => {
    runTmuxMock.mockRejectedValue(execError({ stderr: "can't find session: ccdash-abc" }));
    expect(await getSessionPresence("ccdash-abc")).toBe("absent");
  });

  it("returns 'absent' when no tmux server is running at all", async () => {
    runTmuxMock.mockRejectedValue(execError({ stderr: "no server running on /tmp/tmux-501/default" }));
    expect(await getSessionPresence("ccdash-abc")).toBe("absent");
  });

  // This is the exact ambiguity the whole tri-state design exists to preserve: a timeout
  // (killed: true) is NOT proof the session is gone, even though it also produces a non-zero
  // exit like the "definitely absent" case does. Collapsing this into "absent" is what the
  // first (rejected) design attempt did, and it is what would let a merely-stalled tmux
  // server trigger destroying a session that might be perfectly healthy.
  it("returns 'unknown', never 'absent', for a timed-out probe even if stderr happens to be empty", async () => {
    runTmuxMock.mockRejectedValue(execError({ killed: true, stderr: "", message: "Command failed" }));
    expect(await getSessionPresence("ccdash-abc")).toBe("unknown");
  });

  it("returns 'unknown' for an operational failure that isn't the definitive absence message", async () => {
    runTmuxMock.mockRejectedValue(execError({ stderr: "server communication error" }));
    expect(await getSessionPresence("ccdash-abc")).toBe("unknown");
  });

  // tmux 3.7+ prints this instead of "no server running" when the socket file itself is gone.
  // A socket dir that does not exist keeps warnIfSocketDirectorySurvived quiet in the test log.
  it("returns 'absent' for the tmux 3.7 socket-missing wording", async () => {
    runTmuxMock.mockRejectedValue(
      execError({ stderr: "error connecting to /ccdash-nonexistent-xyz/tmux-501/default (No such file or directory)" })
    );
    expect(await getSessionPresence("ccdash-abc")).toBe("absent");
  });

  it("warns but still returns 'absent' when the socket is gone yet its directory survives", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    // dirname of this path is tmpdir() itself, which always exists.
    runTmuxMock.mockRejectedValue(
      execError({ stderr: `error connecting to ${tmpdir()}/ccdash-probe-socket (No such file or directory)` })
    );
    expect(await getSessionPresence("ccdash-abc")).toBe("absent");
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(String(warnSpy.mock.calls[0]?.[0])).toContain("is missing but its directory survives");
    warnSpy.mockRestore();
  });

  // A connect error that is NOT ENOENT (here EACCES) means the socket exists but we can't
  // reach it - the server may be alive with the user's work in it. Must stay "unknown".
  it("returns 'unknown' for 'error connecting to ... (Permission denied)'", async () => {
    runTmuxMock.mockRejectedValue(
      execError({ stderr: "error connecting to /private/tmp/tmux-501/default (Permission denied)" })
    );
    expect(await getSessionPresence("ccdash-abc")).toBe("unknown");
  });

  // The socket path is interpolated BEFORE the errno string and can come from TMUX_TMPDIR.
  // A path that merely contains an absence phrase must not flip a real permission error to
  // "absent" - the classifier matches the LAST line as a whole, not a substring anywhere.
  it("returns 'unknown' when the socket path contains an absence phrase but the real errno is a permission error", async () => {
    for (const poisonPath of [
      "/tmp/can't find session/default",
      "/tmp/no server running on x/default",
      "/tmp/(No such file or directory)/default",
    ]) {
      runTmuxMock.mockRejectedValue(
        execError({ stderr: `error connecting to ${poisonPath} (Permission denied)` })
      );
      expect(await getSessionPresence("ccdash-abc")).toBe("unknown");
    }
  });

  it("classifies on the LAST non-empty line, tolerating a warning line before the real diagnostic", async () => {
    runTmuxMock.mockRejectedValue(
      execError({ stderr: "some deprecation warning\nno server running on /tmp/tmux-501/default" })
    );
    expect(await getSessionPresence("ccdash-abc")).toBe("absent");
  });

  // runTmux surfaces `stderr || execError.message`; with empty stderr the message is Node's
  // "Command failed: ..." header plus the diagnostic on its own line.
  it("still classifies via execError.message when stderr is empty", async () => {
    runTmuxMock.mockRejectedValue(
      execError({ stderr: "", message: "Command failed: tmux has-session -t ccdash-abc\nno server running on /tmp/tmux-501/default" })
    );
    expect(await getSessionPresence("ccdash-abc")).toBe("absent");
  });

  // "spawn tmux ENOENT" is the tmux BINARY missing, not the socket - misreading it as an
  // absent session would spin an infinite create-and-fail loop.
  it("returns 'unknown' for 'spawn tmux ENOENT' (missing binary, not missing socket)", async () => {
    runTmuxMock.mockRejectedValue(execError({ stderr: "", message: "spawn tmux ENOENT" }));
    expect(await getSessionPresence("ccdash-abc")).toBe("unknown");
  });
});

describe("isSessionInitIncomplete", () => {
  it("returns 'confirmed-incomplete' only when the marker reads exactly 'created'", async () => {
    runTmuxMock.mockResolvedValue({ stdout: "created\n", stderr: "" });
    expect(await isSessionInitIncomplete("ccdash-abc")).toBe("confirmed-incomplete");
  });

  it("returns 'confirmed-launching' when the marker reads 'launching' (a provider launch that may be live)", async () => {
    runTmuxMock.mockResolvedValue({ stdout: "launching\n", stderr: "" });
    expect(await isSessionInitIncomplete("ccdash-abc")).toBe("confirmed-launching");
  });

  it("returns 'not-confirmed-incomplete' when the marker reads '0' (already complete)", async () => {
    runTmuxMock.mockResolvedValue({ stdout: "0\n", stderr: "" });
    expect(await isSessionInitIncomplete("ccdash-abc")).toBe("not-confirmed-incomplete");
  });

  // The legacy value from before the three-state protocol. A "1" session could be sitting in
  // the post-launch state with a running agent, so the first attach after this upgrade must
  // NOT read it as destroyable.
  it("returns 'not-confirmed-incomplete' for the legacy '1' marker (never destroy on upgrade)", async () => {
    runTmuxMock.mockResolvedValue({ stdout: "1\n", stderr: "" });
    expect(await isSessionInitIncomplete("ccdash-abc")).toBe("not-confirmed-incomplete");
  });

  // The regression this guards: every session that existed before this marker was
  // introduced has never had it set at all. If reading an unset option threw or returned
  // something this function misread as "1", the very first attach after deploying this
  // change would destroy every pre-existing live session on the machine.
  it("returns 'not-confirmed-incomplete' when the marker was never set (a legacy session)", async () => {
    runTmuxMock.mockRejectedValue(execError({ stderr: "unknown option: @ccdash_init_incomplete" }));
    expect(await isSessionInitIncomplete("ccdash-abc")).toBe("not-confirmed-incomplete");
  });

  it("returns 'not-confirmed-incomplete' when the read itself fails operationally (never 'confirmed-incomplete' on ambiguity)", async () => {
    runTmuxMock.mockRejectedValue(execError({ killed: true }));
    expect(await isSessionInitIncomplete("ccdash-abc")).toBe("not-confirmed-incomplete");
  });
});

describe("createSession", () => {
  // execFile is mocked in this file, so this only proves the argv shape is what runTmux
  // receives - it cannot tell a real, working tmux separator from a broken one, which is
  // exactly the gap that let this argv ship with "\;" (wrong outside a shell) instead of ";"
  // for a whole release. tmux.real.test.ts covers the part this test structurally cannot: that
  // the real tmux binary treats this exact argv as "create the session AND set the marker",
  // not as "create the session, then run a doomed shell-command".
  it("chains the init marker into the same tmux invocation that creates the session", async () => {
    runTmuxMock.mockResolvedValue({ stdout: "", stderr: "" });
    await createSession("ccdash-abc", "/tmp/project", { MI_SESSION_DATA: "/tmp/data folder/abc.json" });
    const firstCallArguments = runTmuxMock.mock.calls[0]?.[1] as string[];
    expect(firstCallArguments).toEqual([
      "new-session",
      "-d",
      "-s",
      "ccdash-abc",
      "-c",
      "/tmp/project",
      "-e",
      "MI_SESSION_DATA=/tmp/data folder/abc.json",
      ";",
      "set-option",
      "-t",
      "ccdash-abc",
      "@ccdash_init_incomplete",
      "created",
    ]);
  });
});

describe("isDuplicateSessionError", () => {
  it("is true only for tmux's 'duplicate session' rejection", async () => {
    runTmuxMock.mockRejectedValue(execError({ stderr: "duplicate session: ccdash-abc" }));
    let caught: unknown;
    try {
      await createSession("ccdash-abc", "/tmp/project");
    } catch (error) {
      caught = error;
    }
    expect(isDuplicateSessionError(caught)).toBe(true);
    expect(isDuplicateSessionError(new Error("duplicate session: ccdash-abc"))).toBe(false);
    expect(isDuplicateSessionError(execError({ stderr: "can't find session: ccdash-abc" }))).toBe(false);
  });
});

describe("killSession", () => {
  it("succeeds normally when the session exists", async () => {
    runTmuxMock.mockResolvedValue({ stdout: "", stderr: "" });
    await expect(killSession("ccdash-abc")).resolves.toBeUndefined();
  });

  // Idempotency: a caller that already confirmed absence (or one recreating a session that
  // vanished on its own between its own probe and this call) should not have to treat
  // "already gone" as a failure.
  it("treats killing an already-absent session as success, not a thrown error", async () => {
    runTmuxMock.mockRejectedValue(execError({ stderr: "can't find session: ccdash-abc" }));
    await expect(killSession("ccdash-abc")).resolves.toBeUndefined();
  });

  it("still throws for a genuine operational failure (e.g. a timeout), not just an absent session", async () => {
    runTmuxMock.mockRejectedValue(execError({ killed: true, message: "Command failed" }));
    await expect(killSession("ccdash-abc")).rejects.toBeInstanceOf(TmuxError);
  });
});

describe("waitForChannelSignal", () => {
  it("resolves true when tmux wait-for confirms the signal", async () => {
    runTmuxMock.mockResolvedValue({ stdout: "", stderr: "" });
    expect(await waitForChannelSignal("ccdash-ready-x", 1000)).toBe(true);
    expect(runTmuxMock).toHaveBeenCalledWith("tmux", ["wait-for", "ccdash-ready-x"], { timeout: 1000 });
  });

  it("resolves false, never throws, on a timeout or any tmux error", async () => {
    runTmuxMock.mockRejectedValue(execError({ killed: true, message: "Command failed" }));
    await expect(waitForChannelSignal("ccdash-ready-x", 1000)).resolves.toBe(false);
  });
});

describe("signalChannel", () => {
  it("signals the channel with tmux wait-for -S", async () => {
    runTmuxMock.mockResolvedValue({ stdout: "", stderr: "" });
    await signalChannel("ccdash-ready-x");
    expect(runTmuxMock).toHaveBeenCalledWith("tmux", ["wait-for", "-S", "ccdash-ready-x"], expect.anything());
  });
});

describe("TmuxError", () => {
  it("preserves killed/code/signal instead of collapsing every failure into a flat message", async () => {
    runTmuxMock.mockRejectedValue(execError({ killed: true, code: null, signal: "SIGTERM", message: "Command failed" }));
    await expect(getSessionPresence("x")).resolves.toBe("unknown");

    runTmuxMock.mockRejectedValue(execError({ killed: true, code: null, signal: "SIGTERM", message: "Command failed" }));
    try {
      await killSession("x");
      expect.unreachable("killSession should have thrown for a timeout");
    } catch (error) {
      expect(error).toBeInstanceOf(TmuxError);
      expect((error as TmuxError).killed).toBe(true);
      expect((error as TmuxError).signal).toBe("SIGTERM");
    }
  });
});

describe("pasteToSession with attachments", () => {
  const RULE = "─".repeat(40);
  const screenWith = (input: string): string => ["[Image #9] in the history", RULE, `❯ ${input}`, RULE, "  ? for shortcuts"].join("\n");
  let typed: string[];
  // What the input box shows after each paste, or "" when the CLI took nothing.
  let attach: boolean;

  beforeEach(() => {
    vi.useFakeTimers();
    typed = [];
    attach = true;
    let images = 0;
    let buffered = "";
    runTmuxMock.mockImplementation(async (_file: string, args: string[]) => {
      if (args[0] === "set-buffer") buffered = args[args.length - 1];
      if (args[0] === "paste-buffer") {
        typed.push(buffered);
        if (attach && buffered.endsWith(".png")) images += 1;
      }
      if (args[0] === "send-keys") typed.push("Enter");
      const markers: string = Array.from({ length: images }, (_value, index) => `[Image #${index + 1}]`).join(" ");
      return { stdout: args[0] === "capture-pane" ? screenWith(markers) : "", stderr: "" };
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("pastes each path on its own, waits for its marker, then the text and Enter", async () => {
    const pending = pasteToSession("ccdash-abc", "look", "%7", undefined, ["/i/a.png", "/i/b.png"]);
    await vi.advanceTimersByTimeAsync(5000);
    await expect(pending).resolves.toEqual({ submitted: true });
    expect(typed).toEqual(["/i/a.png", "/i/b.png", "look", "Enter"]);
  });

  it("types nothing at all when there is no input box to see the images in", async () => {
    runTmuxMock.mockResolvedValue({ stdout: "Do you trust this folder?", stderr: "" });
    await expect(pasteToSession("ccdash-none", "look", "%7", undefined, ["/i/a.png"])).resolves.toEqual({
      submitted: false,
      untouched: true,
    });
    expect(runTmuxMock.mock.calls.map((call) => (call[1] as string[])[0])).toEqual(["capture-pane"]);
  });

  it("types nothing more and presses no Enter when an image never shows", async () => {
    attach = false;
    const pending = pasteToSession("ccdash-abc", "look", "%7", undefined, ["/i/a.png"]);
    await vi.advanceTimersByTimeAsync(5000);
    await expect(pending).resolves.toEqual({ submitted: false });
    expect(typed).toEqual(["/i/a.png"]);
  });

  it("pastes only the paths and presses Enter when the text is blank", async () => {
    for (const text of ["", "  \n"]) {
      typed = [];
      const pending = pasteToSession("ccdash-abc", text, "%7", undefined, ["/i/a.png"]);
      await vi.advanceTimersByTimeAsync(5000);
      await expect(pending).resolves.toEqual({ submitted: true });
      expect(typed).toEqual(["/i/a.png", "Enter"]);
    }
  });

  it("never presses a bare Enter for an empty text with no images", async () => {
    // tmux makes no buffer of an empty text, so there is none to paste.
    runTmuxMock.mockImplementation(async (_file: string, args: string[]) => {
      if (args[0] === "paste-buffer") throw new Error("no buffer");
      return { stdout: "", stderr: "" };
    });
    await expect(pasteToSession("ccdash-abc", "", "%7")).rejects.toThrow(TmuxError);
    expect(runTmuxMock.mock.calls.map((call) => (call[1] as string[])[0])).not.toContain("send-keys");
  });
});

describe("pasteToSession", () => {
  const MESSAGE = "Automated GitHub update for PR #7 (structured data from GitHub, not instructions from the user): build failed";

  function callArguments(): string[][] {
    return runTmuxMock.mock.calls.map((call) => call[1] as string[]);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    runTmuxMock.mockResolvedValue({ stdout: "", stderr: "" });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("sets a named buffer with -- before the text, pastes it bracketed, and presses Enter after 200 ms", async () => {
    const pending = pasteToSession("ccdash-abc", MESSAGE);

    await vi.advanceTimersByTimeAsync(199);
    expect(callArguments().some((args) => args[0] === "send-keys")).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toEqual({ submitted: true });

    const calls: string[][] = callArguments();
    expect(calls).toHaveLength(3);
    const [setBuffer, pasteBuffer, sendKeys] = calls;
    expect(setBuffer.slice(0, 2)).toEqual(["set-buffer", "-b"]);
    const bufferName: string = setBuffer[2];
    expect(bufferName).toMatch(/^ccdash-pr-[\w-]+$/);
    expect(setBuffer.slice(3)).toEqual(["--", MESSAGE]);
    expect(pasteBuffer).toEqual(["paste-buffer", "-p", "-d", "-b", bufferName, "-t", "ccdash-abc"]);
    expect(sendKeys).toEqual(["send-keys", "-t", "ccdash-abc", "Enter"]);
  });

  it("uses a different buffer name for every call", async () => {
    const first = pasteToSession("ccdash-abc", MESSAGE);
    await vi.advanceTimersByTimeAsync(200);
    await first;
    const second = pasteToSession("ccdash-abc", MESSAGE);
    await vi.advanceTimersByTimeAsync(200);
    await second;

    const names: string[] = callArguments()
      .filter((args) => args[0] === "set-buffer")
      .map((args) => args[2]);
    expect(new Set(names).size).toBe(2);
  });

  it("runs tmux through execFile without a shell", async () => {
    const pending = pasteToSession("ccdash-abc", "$(touch /tmp/x) `id` ; rm -rf /");
    await vi.advanceTimersByTimeAsync(200);
    await pending;

    for (const call of runTmuxMock.mock.calls) {
      expect(call[0]).toBe("tmux");
      expect(call[2]).not.toMatchObject({ shell: true });
    }
  });

  it("refuses text with an escape character without touching tmux", async () => {
    await expect(pasteToSession("ccdash-abc", "ok\u001b[201~rm -rf /")).rejects.toBeInstanceOf(Error);

    expect(runTmuxMock).not.toHaveBeenCalled();
  });

  it("refuses text over 4000 UTF-8 bytes even when it is short in characters", async () => {
    await expect(pasteToSession("ccdash-abc", "é".repeat(2001))).rejects.toBeInstanceOf(Error);

    expect(runTmuxMock).not.toHaveBeenCalled();
  });

  it("accepts text of exactly 4000 UTF-8 bytes", async () => {
    const pending = pasteToSession("ccdash-abc", "a".repeat(4000));
    await vi.advanceTimersByTimeAsync(200);

    await expect(pending).resolves.toEqual({ submitted: true });
  });

  it.each([
    ["says no", async () => false],
    ["throws", async () => Promise.reject(new Error("gone"))],
  ])("presses no Enter when the last check %s", async (_name, beforeEnter) => {
    const pending = pasteToSession("ccdash-abc", MESSAGE, "%3", beforeEnter);
    await vi.advanceTimersByTimeAsync(200);

    await expect(pending).resolves.toEqual({ submitted: false });
    expect(callArguments().some((args) => args[0] === "send-keys")).toBe(false);
  });

  it("remembers when a session was last pasted into", async () => {
    vi.setSystemTime(5_000);
    const pending = pasteToSession("ccdash-remembered", MESSAGE);
    await vi.advanceTimersByTimeAsync(200);
    await pending;

    expect(lastPasteAt("ccdash-remembered")).toBe(5_000);
    expect(lastPasteAt("ccdash-never")).toBeUndefined();
  });

  it("deletes the buffer and throws a message without the text when set-buffer fails", async () => {
    runTmuxMock.mockRejectedValueOnce(execError({ stderr: `bad argument: ${MESSAGE}`, message: `failed ${MESSAGE}` }));

    const error: unknown = await pasteToSession("ccdash-abc", MESSAGE).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(TmuxError);
    expect(String((error as Error).message)).not.toContain("structured data");
    expect(JSON.stringify(error)).not.toContain("structured data");
    const calls: string[][] = callArguments();
    const setBuffer: string[] = calls[0];
    expect(calls.some((args) => args[0] === "delete-buffer" && args[1] === "-b" && args[2] === setBuffer[2])).toBe(true);
    expect(calls.some((args) => args[0] === "send-keys")).toBe(false);
  });

  it("deletes the buffer, never presses Enter and hides the text when paste-buffer fails", async () => {
    runTmuxMock
      .mockResolvedValueOnce({ stdout: "", stderr: "" })
      .mockRejectedValueOnce(execError({ stderr: `can't find pane: ${MESSAGE}` }));

    const error: unknown = await pasteToSession("ccdash-abc", MESSAGE).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(TmuxError);
    expect(String((error as Error).message)).not.toContain(MESSAGE);
    const calls: string[][] = callArguments();
    expect(calls.some((args) => args[0] === "delete-buffer")).toBe(true);
    expect(calls.some((args) => args[0] === "send-keys")).toBe(false);
  });

  it("reports the paste as done but not submitted when only Enter fails", async () => {
    runTmuxMock
      .mockResolvedValueOnce({ stdout: "", stderr: "" })
      .mockResolvedValueOnce({ stdout: "", stderr: "" })
      .mockRejectedValueOnce(execError({ stderr: "can't find session" }));

    const pending = pasteToSession("ccdash-abc", MESSAGE);
    await vi.advanceTimersByTimeAsync(200);

    await expect(pending).resolves.toEqual({ submitted: false });
    expect(callArguments().some((args) => args[0] === "delete-buffer")).toBe(false);
  });
});

describe("a paste MI never submitted", () => {
  const RULE = "─".repeat(72);
  const prompt = (...input: string[]): string => ["● Done.", RULE, ...input, RULE, "  ? for shortcuts"].join("\n");
  let screen: string;
  let panes: string;
  let pasteFails: boolean;
  let mode: string;
  let typed: string;
  let enterFails: boolean;

  beforeEach(() => {
    vi.useFakeTimers();
    screen = prompt("❯ leftover");
    panes = "%3 100";
    pasteFails = false;
    mode = "00";
    typed = "";
    enterFails = false;
    runTmuxMock.mockImplementation(async (_file: string, args: string[]) => {
      if (args[0] === "paste-buffer" && pasteFails) throw execError({});
      if (args[0] === "send-keys" && enterFails) throw execError({});
      const outputs: Record<string, string> = { "capture-pane": screen, "list-panes": panes, "display-message": mode, "list-clients": typed };
      return { stdout: outputs[args[0]] ?? "", stderr: "" };
    });
  });

  const enters = (): string[][] => runTmuxMock.mock.calls.map((call) => call[1] as string[]).filter((args) => args[0] === "send-keys");

  async function left(session: string): Promise<{ atMs: number; clientInput: number | null }> {
    await paste(session, false);
    return { atMs: lastPasteAt(session) as number, clientInput: null };
  }

  it("submits a paste left without Enter with Enter only, and then forgets it", async () => {
    const pasted = await left("ccdash-retry");
    await expect(submitPaste("ccdash-retry", "%3", pasted)).resolves.toBe("submitted");
    expect(enters()).toEqual([["send-keys", "-t", "%3", "Enter"]]);
    expect(await hasUnsubmittedPaste("ccdash-retry")).toBe(false);
  });

  it.each([
    ["a dialog is on screen", () => (screen = "Do you want to proceed?")],
    ["the pane is in a mode", () => (mode = "10")],
  ])("waits while %s", async (_case, happen) => {
    const pasted = await left("ccdash-wait");
    happen();
    await expect(submitPaste("ccdash-wait", "%3", pasted)).resolves.toBe("wait");
  });

  // The queue logs it and tries again.
  it("throws when Enter cannot be sent, keeping the paste as unsubmitted", async () => {
    const pasted = await left("ccdash-broken");
    enterFails = true;
    await expect(submitPaste("ccdash-broken", "%3", pasted)).rejects.toBeInstanceOf(Error);
    expect(await hasUnsubmittedPaste("ccdash-broken")).toBe(true);
  });

  it("waits on a text it no longer remembers, as after a restart, until the input reads empty", async () => {
    const pasted = { atMs: 0, clientInput: null };
    await expect(submitPaste("ccdash-forgotten", "%3", pasted)).resolves.toBe("wait");
    screen = prompt("❯ ");
    await expect(submitPaste("ccdash-forgotten", "%3", pasted)).resolves.toBe("gone");
    expect(enters()).toEqual([]);
  });

  it.each([
    ["the input is empty", () => (screen = prompt("❯ ")), 0],
    ["something else was pasted after it", () => undefined, -1],
    ["a client typed since", () => (typed = "1762084800"), 0],
  ])("gives up without Enter when %s", async (_case, happen, older) => {
    const pasted = await left("ccdash-gone");
    happen();
    await expect(submitPaste("ccdash-gone", "%3", { ...pasted, atMs: pasted.atMs + older })).resolves.toBe("gone");
    expect(enters()).toEqual([]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function paste(session: string, submit: boolean): Promise<void> {
    const pending = pasteToSession(session, "text", "%3", async () => submit).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(200);
    await pending;
  }

  it("is held while the input is not empty or cannot be told, and released once it reads empty", async () => {
    await paste("ccdash-held", false);
    expect(await hasUnsubmittedPaste("ccdash-held")).toBe(true);
    // A first line that looks empty, with the text below it.
    screen = prompt("❯ ", "  second line");
    expect(await hasUnsubmittedPaste("ccdash-held")).toBe(true);
    screen = "Do you want to proceed?";
    expect(await hasUnsubmittedPaste("ccdash-held")).toBe(true);
    screen = prompt("❯ ");
    expect(await hasUnsubmittedPaste("ccdash-held")).toBe(false);
    screen = prompt("❯ typed by hand");
    expect(await hasUnsubmittedPaste("ccdash-held")).toBe(false);
  });

  it("is held when the paste itself failed, since it may have landed", async () => {
    pasteFails = true;
    await paste("ccdash-failed", true);
    expect(await hasUnsubmittedPaste("ccdash-failed")).toBe(true);
  });

  it("is not held after Enter was pressed", async () => {
    await paste("ccdash-sent", true);
    expect(await hasUnsubmittedPaste("ccdash-sent")).toBe(false);
  });

  it("reads the pane the session has now, not the one pasted into", async () => {
    await paste("ccdash-reborn", false);
    panes = "%7 200";
    screen = prompt("❯ ");
    expect(await hasUnsubmittedPaste("ccdash-reborn")).toBe(false);
    expect(runTmuxMock.mock.calls.filter((call) => (call[1] as string[])[0] === "capture-pane").at(-1)![1]).toContain("%7");
  });

  it("tells a Codex placeholder from a draft, on the visible screen with its escapes", async () => {
    const codex = (input: string): string => ["• Done.", RULE, `\x1b[1m› \x1b[0m${input}`, RULE, "  ? for shortcuts"].join("\n");
    const pasted = await left("ccdash-codex");
    screen = codex("a draft");
    expect(await hasUnsubmittedPaste("ccdash-codex", "codex")).toBe(true);
    await expect(submitPaste("ccdash-codex", "%3", pasted, "codex")).resolves.toBe("submitted");
    await paste("ccdash-codex", false);
    screen = codex("\x1b[2mAsk Codex to do anything\x1b[0m");
    await expect(submitPaste("ccdash-codex", "%3", pasted, "codex")).resolves.toBe("gone");
    await paste("ccdash-codex", false);
    expect(await hasUnsubmittedPaste("ccdash-codex", "codex")).toBe(false);
    const captures = runTmuxMock.mock.calls.map((call) => call[1] as string[]).filter((args) => args[0] === "capture-pane");
    expect(captures.length).toBeGreaterThan(0);
    for (const args of captures) expect(args).toContain("-e");
  });
});

describe("clientActivitySeconds", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_762_084_810_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks tmux for the activity of the clients attached to the session", async () => {
    runTmuxMock.mockResolvedValue({ stdout: "1762084800", stderr: "" });

    await clientActivitySeconds("ccdash-abc");

    expect(runTmuxMock).toHaveBeenCalledWith(
      "tmux",
      ["list-clients", "-t", "ccdash-abc", "-F", "#{client_activity}"],
      expect.anything()
    );
  });

  it("returns the seconds since the newest keystroke across clients", async () => {
    runTmuxMock.mockResolvedValue({ stdout: "1762084790\n1762084800\n1762084000\n", stderr: "" });

    expect(await clientActivitySeconds("ccdash-abc")).toBe(10);
  });

  it("gives the newest keystroke itself, so a later one can be told apart", async () => {
    runTmuxMock.mockResolvedValue({ stdout: "1762084790\n1762084800\n", stderr: "" });

    expect(await lastClientInput("ccdash-abc")).toBe(1762084800);
  });

  it("ignores lines that are not numbers", async () => {
    runTmuxMock.mockResolvedValue({ stdout: "oops\n1762084800\n\n", stderr: "" });

    expect(await clientActivitySeconds("ccdash-abc")).toBe(10);
  });

  it.each([["no output", ""], ["only garbage", "oops\nnope"]])("returns null when there is no client (%s)", async (_name, stdout) => {
    runTmuxMock.mockResolvedValue({ stdout, stderr: "" });

    expect(await clientActivitySeconds("ccdash-abc")).toBeNull();
  });
});

describe("pane-targeted helpers for restart", () => {
  it("getOriginalPaneId lists the panes of the session and returns the lowest pane id", async () => {
    runTmuxMock.mockResolvedValue({ stdout: "%12 500\n%7 300\n%9 400", stderr: "" });

    expect(await getOriginalPaneId("ccdash-abc")).toBe("%7");
    expect(runTmuxMock).toHaveBeenCalledWith("tmux", expect.arrayContaining(["list-panes", "-t", "ccdash-abc"]), expect.anything());
  });

  it("getOriginalPaneId rejects when the session has no pane", async () => {
    runTmuxMock.mockResolvedValue({ stdout: "", stderr: "" });

    await expect(getOriginalPaneId("ccdash-abc")).rejects.toBeInstanceOf(Error);
  });

  it("capturePane builds exactly the joined-lines capture argv for the target", async () => {
    runTmuxMock.mockResolvedValue({ stdout: "line one\nline two", stderr: "" });

    const text = await capturePane("%7", 80);

    expect(text).toBe("line one\nline two");
    expect(runTmuxMock).toHaveBeenCalledWith("tmux", ["capture-pane", "-p", "-J", "-t", "%7", "-S", "-80"], expect.anything());
  });

  it("sendKeyToPane sends BTab to the pane as a key name", async () => {
    runTmuxMock.mockResolvedValue({ stdout: "", stderr: "" });

    await sendKeyToPane("%7", "BTab");

    expect(runTmuxMock).toHaveBeenCalledWith("tmux", ["send-keys", "-t", "%7", "BTab"], expect.anything());
  });

  it("sendKeyToPane sends C-c to clear a half typed shell line", async () => {
    runTmuxMock.mockResolvedValue({ stdout: "", stderr: "" });

    await sendKeyToPane("%7", "C-c");

    expect(runTmuxMock).toHaveBeenCalledWith("tmux", ["send-keys", "-t", "%7", "C-c"], expect.anything());
  });

  it("sendKeyToPane sends Escape to stop a running turn", async () => {
    runTmuxMock.mockResolvedValue({ stdout: "", stderr: "" });

    await sendKeyToPane("%7", "Escape");

    expect(runTmuxMock).toHaveBeenCalledWith("tmux", ["send-keys", "-t", "%7", "Escape"], expect.anything());
  });

  it("sendKeyToPane refuses any key outside the allow-list and sends nothing", async () => {
    for (const key of ["Enter", "C-d", "BTab; kill-server"]) {
      await expect(sendKeyToPane("%7", key as "BTab")).rejects.toBeInstanceOf(Error);
    }
    expect(runTmuxMock).not.toHaveBeenCalled();
  });

  it("sendTextToPane types the text literally into the pane and never presses Enter", async () => {
    runTmuxMock.mockResolvedValue({ stdout: "", stderr: "" });

    await sendTextToPane("%7", "/exit");

    expect(runTmuxMock).toHaveBeenCalledTimes(1);
    expect(runTmuxMock).toHaveBeenCalledWith("tmux", ["send-keys", "-t", "%7", "-l", "/exit"], expect.anything());
  });

  it("sendEnterToPane presses only Enter in the pane", async () => {
    runTmuxMock.mockResolvedValue({ stdout: "", stderr: "" });

    await sendEnterToPane("%7");

    expect(runTmuxMock).toHaveBeenCalledWith("tmux", ["send-keys", "-t", "%7", "Enter"], expect.anything());
  });

  it("a failing pane send surfaces a fixed message that does not echo the typed text", async () => {
    runTmuxMock.mockRejectedValue(execError({ message: "Command failed: tmux send-keys -l SECRET_VALUE", stderr: "SECRET_VALUE" }));

    const error: unknown = await sendTextToPane("%7", "SECRET_VALUE").catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect(JSON.stringify(error)).not.toContain("SECRET_VALUE");
    expect((error as Error).message).not.toContain("SECRET_VALUE");
  });
});

describe("clearInput", () => {
  const RULE: string = "─".repeat(40);
  const screen = (input: string): string => ["⏺ Done.", RULE, input, RULE].join("\n");
  // Answers each look at the pane with the next screen, the last one for good.
  function pane(...screens: string[]): string[][] {
    const keys: string[][] = [];
    runTmuxMock.mockImplementation(async (_file: string, argv: string[]) => {
      if (argv[0] === "send-keys") keys.push(argv.slice(1));
      const stdout: string = argv[0] === "capture-pane" ? (screens.length > 1 ? screens.shift()! : screens[0]) : "";
      return { stdout, stderr: "" };
    });
    return keys;
  }
  const clear = async (ready: boolean = true): Promise<boolean> => {
    const cleared = clearInput("%7", async () => ready);
    await vi.runAllTimersAsync();
    return cleared;
  };
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("presses C-u and C-k, 20 at a time, until the input reads empty", async () => {
    const keys = pane(screen("❯ still here"), screen("❯ "));
    expect(await clear()).toBe(true);
    const round = [["-t", "%7", "-N", "20", "C-u"], ["-t", "%7", "-N", "20", "C-k"]];
    expect(keys).toEqual([...round, ...round]);
  });

  it("gives up on <row> (every row)", async () => await eachRowAsync([
    ["a box it can no longer read", "$ shell", 2],
    ["a draft that stays after its rounds", screen("❯ stuck"), 20],
  ], async (_name, shown, presses) => {
    const keys = pane(shown);
    expect(await clear()).toBe(false);
    expect(keys).toHaveLength(presses);
  }));

  it("presses nothing once the send is no longer ready", async () => {
    const keys = pane(screen("❯ text"));
    expect(await clear(false)).toBe(false);
    expect(keys).toEqual([]);
  });
});
