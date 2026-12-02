import { describe, expect, it } from "vitest";
import type { UpdateStatus } from "./types";
import { deriveUpdateState } from "./updateState";

const IDLE_STATUS: UpdateStatus = {
  startedAtCommit: "aaaaaaa",
  currentCommit: "aaaaaaa",
  remoteCommit: "aaaaaaa",
  currentSubject: "Current commit",
  remoteSubject: "Current commit",
  changelog: [],
  updateAvailable: false,
  pendingRestart: false,
  restartKind: "none",
  blockedReason: null,
  lastCheckAt: null,
  lastError: null,
  currentVersion: "2.0.1",
  remoteVersion: "2.0.1",
  requiredUpdate: false,
  diverged: false,
  localOnlyCommits: [],
  resetLosesWork: false,
  publishedCommit: "aaaaaaa",
  frontendPublishPending: false,
  frontendPublishError: null,
};

const withStatus = (overrides: Partial<UpdateStatus>): UpdateStatus => ({ ...IDLE_STATUS, ...overrides });

describe("deriveUpdateState", () => {
  it("given a check in flight then it is checking, ahead of everything else", () => {
    expect(deriveUpdateState("checking", "boom", withStatus({ diverged: true }))).toBe("checking");
  });

  it("given an apply in flight then it is applying", () => {
    expect(deriveUpdateState("applying", null, withStatus({ updateAvailable: true }))).toBe("applying");
  });

  it("given any request error then it is offline, whatever the last status says", () => {
    expect(deriveUpdateState("idle", "Could not apply the update.", withStatus({ updateAvailable: true }))).toBe(
      "offline",
    );
    expect(deriveUpdateState("idle", "Local changes", withStatus({ blockedReason: "x" }))).toBe("offline");
  });

  it("given no status while idle then it is offline", () => {
    expect(deriveUpdateState("idle", null, null)).toBe("offline");
  });

  it("given a diverged history then it is diverged even with a block reason", () => {
    expect(deriveUpdateState("idle", null, withStatus({ diverged: true, blockedReason: "r", resetLosesWork: true }))).toBe(
      "diverged",
    );
  });

  it("given a diverged history without a block reason then it is still diverged", () => {
    expect(deriveUpdateState("idle", null, withStatus({ diverged: true, resetLosesWork: false }))).toBe("diverged");
  });

  it("given a block reason with an update available then it is blocked", () => {
    expect(deriveUpdateState("idle", null, withStatus({ updateAvailable: true, blockedReason: "dirty" }))).toBe("blocked");
  });

  it("given a pending restart with an update available then it is restart", () => {
    expect(deriveUpdateState("idle", null, withStatus({ pendingRestart: true, updateAvailable: true }))).toBe("restart");
  });

  it("given only an available update then it is available", () => {
    expect(deriveUpdateState("idle", null, withStatus({ updateAvailable: true }))).toBe("available");
  });

  it("given nothing to do then it is current", () => {
    expect(deriveUpdateState("idle", null, IDLE_STATUS)).toBe("current");
  });
});
