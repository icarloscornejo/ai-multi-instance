import { describe, expect, it } from "vitest";
import { ApiError } from "./apiError";
import { projectKeys, queueErrorText, queueStatus } from "./ticketQueueModel";
import type { TicketQueue } from "./types";

const queue = (project: string, extra: Partial<TicketQueue> = {}): TicketQueue => ({
  project,
  generatedAt: "2026-03-02T12:00:00.000Z",
  baseUrl: "https://jira.example",
  ready: [],
  blocked: [],
  sequenced: [],
  ...extra,
});

const MI: TicketQueue = queue("MI", {
  ready: [{ key: "MI-1", summary: "Validate payloads" }],
  blocked: [{ key: "MI-2", summary: "Review migration", blockedBy: ["MI-1", "OPS-9"] }],
  sequenced: [{ key: "MI-3", summary: "Update tests", waitingFor: "MI-1", sharedFiles: ["a/b.ts", "c.ts"] }],
});
const ACT: TicketQueue = queue("ACT", { ready: [{ key: "ACT-1", summary: "Games" }] });
const FAILED = "Could not load the Jira queue for ACT.";

describe("projectKeys", () => {
  it("upper-cases and removes duplicates, keeping the order", () => {
    expect(projectKeys(["mi", "MI", "act"])).toEqual(["MI", "ACT"]);
  });
});

describe("queueStatus", () => {
  it("lists rows in configured project order, then Ready, Blocked, In sequence, with Jira links", () => {
    const { rows, count, note } = queueStatus(["mi", "act"], { ACT, MI }, {}, "");
    expect(rows.map((row) => row.key)).toEqual(["MI-1", "MI-2", "MI-3", "ACT-1"]);
    expect(rows.map((row) => row.state)).toEqual(["Ready", "Blocked", "In sequence", "Ready"]);
    expect(rows.map((row) => row.detail)).toEqual([
      null,
      "Blocked by MI-1, OPS-9",
      "Waiting for MI-1 · shared files: a/b.ts, c.ts",
      null,
    ]);
    expect(rows[0]).toMatchObject({ summary: "Validate payloads", url: "https://jira.example/browse/MI-1" });
    expect([count, note]).toEqual([4, null]);
  });

  it("searches key and summary", () => {
    expect(queueStatus(["MI"], { MI }, {}, "migration").rows.map((row) => row.key)).toEqual(["MI-2"]);
    expect(queueStatus(["MI"], { MI }, {}, "mi-3").count).toBe(1);
    expect(queueStatus(["MI"], { MI }, {}, "zzz")).toMatchObject({ count: 0, note: "No matching tickets" });
  });

  it("says Loading only while a project has neither answer nor error", () => {
    expect(queueStatus(["MI"], {}, {}, "x")).toMatchObject({ count: null, note: "Loading..." });
    expect(queueStatus(["MI", "ACT"], { MI: queue("MI") }, {}, "")).toMatchObject({ note: "Loading..." });
    expect(queueStatus(["ACT"], {}, { ACT: FAILED }, "")).toMatchObject({ count: null, note: null, errors: [FAILED] });
  });

  it("says No tickets only when every project answered empty without errors", () => {
    expect(queueStatus(["MI"], { MI: queue("MI") }, {}, "x")).toMatchObject({ count: 0, note: "No tickets" });
    expect(queueStatus(["MI", "ACT"], { MI: queue("MI") }, { ACT: FAILED }, "").note).toBeNull();
  });

  it("keeps the last rows of a failing project, shows each error once and ignores removed projects", () => {
    const status = queueStatus(["ACT", "OPS"], { ACT, MI }, { ACT: "same", OPS: "same", MI: "old" }, "");
    expect(status.rows.map((row) => row.key)).toEqual(["ACT-1"]);
    expect(status.errors).toEqual(["same"]);
  });
});

describe("queueErrorText", () => {
  it("tells not configured apart from a failed request", () => {
    expect(queueErrorText(new ApiError("jira not configured", 503), "ACT")).toBe("Jira is not configured on this server.");
    expect(queueErrorText(new ApiError("jira request failed", 502), "ACT")).toBe(FAILED);
    expect(queueErrorText(new ApiError("Error 503", 503), "ACT")).toBe(FAILED);
    expect(queueErrorText(new TypeError("offline"), "ACT")).toBe(FAILED);
  });
});
