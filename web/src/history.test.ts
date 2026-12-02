import { describe, expect, it, vi } from "vitest";
import { api } from "./api";
import { dayQuery, filterRecords, formatCost, repoName, repoOptions, resultKind, type HistoryRecord } from "./history";

function record(recordId: string, repo: string, status: "completed" | "failed" | "cancelled" | null): HistoryRecord {
  return {
    recordId,
    id: recordId,
    label: recordId,
    tag: null,
    repo,
    branch: null,
    parentId: null,
    parentName: null,
    parentCreatedAt: null,
    result: status === null ? null : { status, text: "" },
    costUsd: null,
    startedAt: "2026-03-01T10:00:00.000Z",
    endedAt: "2026-03-01T11:00:00.000Z",
  };
}

const RECORDS: HistoryRecord[] = [
  record("a", "/p/shop", "completed"),
  record("b", "/p/api", "failed"),
  record("c", "/p/shop", "cancelled"),
  record("d", "/p/shop", null),
];
const ids = (records: HistoryRecord[]): string[] => records.map((entry) => entry.recordId);

describe("filterRecords", () => {
  it("keeps everything with both filters on all", () => {
    expect(ids(filterRecords(RECORDS, "", ""))).toEqual(["a", "b", "c", "d"]);
  });

  it("filters by repo", () => {
    expect(ids(filterRecords(RECORDS, "/p/shop", ""))).toEqual(["a", "c", "d"]);
  });

  it("filters by each result, closed meaning no result at all", () => {
    expect(ids(filterRecords(RECORDS, "", "completed"))).toEqual(["a"]);
    expect(ids(filterRecords(RECORDS, "", "failed"))).toEqual(["b"]);
    expect(ids(filterRecords(RECORDS, "", "cancelled"))).toEqual(["c"]);
    expect(ids(filterRecords(RECORDS, "", "closed"))).toEqual(["d"]);
  });

  it("combines repo and result", () => {
    expect(ids(filterRecords(RECORDS, "/p/api", "completed"))).toEqual([]);
  });
});

describe("listHistory", () => {
  it("rejects when the body is cut off, instead of resolving with a non list", async () => {
    // 200 headers, then the download dies.
    vi.stubGlobal("fetch", async () => new Response("[{", { status: 200 }));
    await expect(api.listHistory("all")).rejects.toThrow("could not be read");
    vi.unstubAllGlobals();
  });
});

describe("history helpers", () => {
  it("lists each repo once, sorted, and keeps a selected repo that left the range", () => {
    expect(repoOptions(RECORDS, "")).toEqual(["/p/api", "/p/shop"]);
    expect(repoOptions(RECORDS, "/p/gone")).toEqual(["/p/api", "/p/gone", "/p/shop"]);
  });

  it("asks for the server's today, or for everything up to the day before it", () => {
    expect(dayQuery("today", "2026-03-02")).toBe("?from=2026-03-02&to=2026-03-02");
    expect(dayQuery("earlier", "2026-03-02")).toBe("?to=2026-03-01");
    expect(dayQuery("earlier", "2026-01-01")).toBe("?to=2025-12-31");
  });

  it("names the repo by its folder, formats cost and result", () => {
    expect(repoName("/p/shop")).toBe("shop");
    expect(formatCost(1.5)).toBe("$1.50");
    expect(formatCost(null)).toBe("Cost unknown");
    expect(resultKind(RECORDS[3])).toBe("closed");
    expect(resultKind(RECORDS[1])).toBe("failed");
  });
});
