import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentStateEntry } from "./agentState";
import {
  _useConductorReportsFileForTests,
  parseConductorReport,
  pruneConductorReports,
  readConductorReports,
  REPORT_FRESH_MS,
  REPORTED_STATES,
  saveConductorReport,
  withConductorReports,
  type ConductorReport,
  type StoredConductorReport,
} from "./conductorReports";
import { loadState } from "./store";
import type { ConductorToken, DashboardState, InstanceRecord } from "./types";

vi.mock("./store", async (importOriginal) => ({ ...(await importOriginal<typeof import("./store")>()), loadState: vi.fn() }));

const CREATED = "2026-01-01T00:00:00.000Z";
const NOW: number = Date.parse("2026-12-24T12:00:00.000Z");
const entry: ConductorToken = { name: "conductor-a", hash: "a".repeat(64), createdAt: CREATED };

function child(id: string, overrides: Partial<InstanceRecord> = {}): InstanceRecord {
  return {
    id,
    label: id,
    locationPath: "/work/repo",
    tmuxSession: `ccdash-${id}`,
    provider: "claude",
    command: "claude",
    model: null,
    effort: null,
    fontSize: 13,
    createdAt: CREATED,
    parentId: "conductor:conductor-a",
    ...overrides,
  };
}

function registry(overrides: Partial<DashboardState> = {}): DashboardState {
  return { schemaVersion: 3, config: { locations: [] }, instances: [child("kid00001")], conductors: [entry], sessionsByKey: {}, ...overrides } as DashboardState;
}

function report(children: ConductorReport["children"] = {}, name = "conductor-a"): ConductorReport {
  return { name, orchestrator: { name: "Atlas", computer: "Laptop", sameComputer: true }, children };
}

const stored = (value: ConductorReport, receivedMs: number = NOW): StoredConductorReport => ({
  conductorCreatedAt: CREATED,
  receivedAt: new Date(receivedMs).toISOString(),
  report: value,
});

describe("parseConductorReport", () => {
  it("accepts every listed state, with and without a text", () => {
    expect(REPORTED_STATES).toHaveLength(14);
    for (const state of REPORTED_STATES) {
      expect(parseConductorReport(report({ kid00001: { state } }))).toEqual(report({ kid00001: { state } }));
    }
    const withText = report({ kid00001: { state: "testing", text: "x".repeat(200) } });
    expect(parseConductorReport(withText)).toEqual(withText);
  });

  const valid = report({ kid00001: { state: "testing" } });
  it.each<[string, unknown, RegExp]>([
    ["not an object", [], /object/],
    ["an unknown key", { ...valid, extra: 1 }, /extra/],
    ["a missing key", { name: "conductor-a", children: {} }, /orchestrator/],
    ["an unknown orchestrator key", { ...valid, orchestrator: { ...valid.orchestrator, pid: 1 } }, /pid/],
    ["a blank orchestrator name", { ...valid, orchestrator: { ...valid.orchestrator, name: " " } }, /name/],
    ["a long computer name", { ...valid, orchestrator: { ...valid.orchestrator, computer: "x".repeat(201) } }, /computer/],
    ["a non boolean sameComputer", { ...valid, orchestrator: { ...valid.orchestrator, sameComputer: "yes" } }, /sameComputer/],
    ["children as a list", { ...valid, children: [] }, /children/],
    ["an unknown child key", { ...valid, children: { kid00001: { state: "testing", colour: "red" } } }, /colour/],
    ["an unknown state", { ...valid, children: { kid00001: { state: "sleeping" } } }, /state/],
    ["a text over 200 characters", { ...valid, children: { kid00001: { state: "testing", text: "x".repeat(201) } } }, /200/],
    ["a text that is not text", { ...valid, children: { kid00001: { state: "testing", text: 1 } } }, /text/],
  ])("refuses %s with the reason", (_what, raw, reason) => {
    expect(parseConductorReport(raw)).toEqual({ error: expect.stringMatching(reason) });
  });
});

describe("withConductorReports", () => {
  const idle: AgentStateEntry = { state: "idle", updatedAt: CREATED, childState: "idle" };
  const overlay = (value: ConductorReport, live: AgentStateEntry = idle, nowMs: number = NOW, state: DashboardState = registry()) =>
    withConductorReports(state, [stored(value)], { kid00001: live }, nowMs);

  it("leaves the answer as it is without a report, a conductor or a conductors key in the registry", () => {
    const states = { kid00001: idle };
    expect(withConductorReports(registry(), [], states, NOW)).toEqual(states);
    expect(withConductorReports(registry({ conductors: undefined }), [stored(report())], states, NOW)).toEqual(states);
  });

  it("lists a free conductor and one with children, with the age, also when the report is old", () => {
    expect(overlay(report(), idle, NOW + 1000).conductors).toEqual([
      { name: "conductor-a", orchestrator: report().orchestrator, children: ["kid00001"], reportAgeMs: 1000 },
    ]);
    const free = registry({ instances: [] });
    expect(withConductorReports(free, [stored(report())], {}, NOW + 3_600_000).conductors).toEqual([
      { name: "conductor-a", orchestrator: report().orchestrator, children: [], reportAgeMs: 3_600_000 },
    ]);
  });

  it("shows the reported state for 5 minutes, then MI's own reading", () => {
    const value = report({ kid00001: { state: "testing", text: "Running checks" } });
    expect(overlay(value, idle, NOW + REPORT_FRESH_MS).kid00001).toEqual({
      ...idle,
      reported: { state: "testing", text: "Running checks", orchestrator: "Atlas" },
    });
    expect(overlay(value, idle, NOW + REPORT_FRESH_MS + 1).kid00001).toEqual(idle);
    expect(overlay(value, idle, NOW - 1).kid00001).toEqual(idle);
  });

  it("keeps MI's reading for a child that is not in the report, or is newer than it under the same id", () => {
    expect(overlay(report({ other001: { state: "testing" } })).kid00001).toEqual(idle);
    const reused = registry({ instances: [child("kid00001", { createdAt: new Date(NOW + 1).toISOString() })] });
    expect(overlay(report({ kid00001: { state: "testing" } }), idle, NOW + 2, reused).kid00001).toEqual(idle);
  });

  it.each<[string, AgentStateEntry]>([
    ["a pending request", { state: "waiting", updatedAt: CREATED, wait: "pending" }],
    ["a request read from the screen only", { state: "waiting", updatedAt: CREATED }],
    ["a dialog", { state: "idle", updatedAt: CREATED, childState: "blocked_by_dialog" }],
  ])("lets %s win over a reported working state only", (_what, live) => {
    expect(overlay(report({ kid00001: { state: "working" } }), live).kid00001).toEqual(live);
    expect(overlay(report({ kid00001: { state: "testing" } }), live).kid00001).toMatchObject({ reported: { state: "testing" } });
  });

  it("lets a reported working state win over an unconfirmed wait", () => {
    const live: AgentStateEntry = { state: "waiting", updatedAt: CREATED, wait: "possible" };
    expect(overlay(report({ kid00001: { state: "working" } }), live).kid00001).toMatchObject({ reported: { state: "working" } });
  });

  it("drops MI's stalled guess unless the reported state needs the person", () => {
    const stalled: AgentStateEntry = { state: "idle", updatedAt: CREATED, childState: "stalled", stalled: true, needSince: CREATED };
    expect(overlay(report({ kid00001: { state: "testing" } }), stalled).kid00001).toEqual({
      state: "idle",
      updatedAt: CREATED,
      childState: "idle",
      reported: { state: "testing", orchestrator: "Atlas" },
    });
    expect(overlay(report({ kid00001: { state: "your_turn" } }), stalled).kid00001).toMatchObject({ childState: "stalled", stalled: true, needSince: CREATED });
  });
});

describe("report storage", () => {
  let folder: string;
  let file: string;
  let state: DashboardState;

  beforeEach(async () => {
    folder = await fs.mkdtemp(path.join(os.tmpdir(), "mi-conductor-reports-"));
    file = path.join(folder, "conductor-reports.json");
    _useConductorReportsFileForTests(file);
    state = registry();
    vi.mocked(loadState).mockImplementation(async () => state);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(folder, { recursive: true, force: true });
  });

  it("survives a restart, one report per conductor", async () => {
    expect(await saveConductorReport(entry, report(), NOW)).toBe(true);
    expect(await saveConductorReport(entry, report({ kid00001: { state: "paused" } }), NOW + 1)).toBe(true);
    _useConductorReportsFileForTests(file);
    expect(await readConductorReports()).toEqual([stored(report({ kid00001: { state: "paused" } }), NOW + 1)]);
  });

  it("reads a corrupt file as no reports, and drops a bad entry alone", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await fs.writeFile(file, "{nope");
    expect(await readConductorReports()).toEqual([]);
    await fs.writeFile(file, JSON.stringify({ reports: [{ report: 1 }, stored(report())] }));
    _useConductorReportsFileForTests(file);
    expect(await readConductorReports()).toEqual([stored(report())]);
  });

  it("keeps the previous report when the write fails", async () => {
    await saveConductorReport(entry, report(), NOW);
    vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("disk full"));
    await expect(saveConductorReport(entry, report({ kid00001: { state: "paused" } }), NOW + 1)).rejects.toThrow("disk full");
    expect(await readConductorReports()).toEqual([stored(report())]);
  });

  it("refuses a revoked entry and drops its report, also the only one after a restart", async () => {
    await saveConductorReport(entry, report(), NOW);
    state = registry({ conductors: [] });
    _useConductorReportsFileForTests(file);
    await pruneConductorReports();
    expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual({ reports: [] });
    expect(await saveConductorReport(entry, report(), NOW)).toBe(false);
    // A new token with the same name starts clean.
    state = registry({ conductors: [{ ...entry, createdAt: "2026-12-01T00:00:00.000Z" }] });
    expect(await saveConductorReport(entry, report(), NOW)).toBe(false);
    expect(await readConductorReports()).toEqual([]);
  });
});

describe("the API doc", () => {
  it("names the command, the route and every state", async () => {
    const doc: string = await fs.readFile(new URL("../../docs/orchestrator-api.md", import.meta.url), "utf8");
    for (const word of ["mi conductor report", "PUT /api/orchestrator/report", ...REPORTED_STATES]) expect(doc).toContain(word);
  });
});
