import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ALERT_AFTER_MS, ALERT_REPEAT_MS, appendBuzonLine, describeHolder, findHolders, nextAlertState, parseDockerPs,
  parseLsof, renderHeldPage, type AlertState, type Exec,
} from "./heldPort.js";

const FREE: AlertState = { firstHeldAt: null, lastAlertAt: null };

describe("holder detection", () => {
  it("parses lsof -Fpc output into pid and command", () => {
    expect(parseLsof("p812\ncOrbStack\np9\ncnode\n")).toEqual([
      { pid: 812, command: "OrbStack" }, { pid: 9, command: "node" },
    ]);
  });

  it("finds the container that publishes the port, and not one that publishes another", () => {
    const output = "other\t0.0.0.0:8080->80/tcp\nintake-triage-console-web-1\t0.0.0.0:5173->5173/tcp, :::5173->5173/tcp\n";
    expect(parseDockerPs(output, 5173)).toBe("intake-triage-console-web-1");
    expect(parseDockerPs(output, 3001)).toBeNull();
  });

  it("names pid, command and container for a docker-published port", () => {
    const exec: Exec = (file) => (file === "lsof" ? "p812\ncOrbStack\n" : "web-1\t0.0.0.0:5173->5173/tcp\n");
    const [holder] = findHolders(5173, exec);
    expect(describeHolder(holder)).toBe("port 5173 is held by pid 812 (OrbStack), container web-1");
  });

  it("returns nothing, and does not ask docker, when no process listens", () => {
    const calls: string[] = [];
    expect(findHolders(5173, (file) => { calls.push(file); return ""; })).toEqual([]);
    expect(calls).toEqual(["lsof"]);
  });

  it("omits the container for a plain process", () => {
    const [holder] = findHolders(3001, (file) => (file === "lsof" ? "p5\ncnode\n" : ""));
    expect(describeHolder(holder)).toBe("port 3001 is held by pid 5 (node)");
  });
});

describe("alert throttling", () => {
  it("stays quiet during the first minute, then alerts once", () => {
    const first = nextAlertState(FREE, true, 0);
    expect(first.alert).toBe(false);
    expect(nextAlertState(first.state, true, ALERT_AFTER_MS - 1).alert).toBe(false);
    const due = nextAlertState(first.state, true, ALERT_AFTER_MS);
    expect(due.alert).toBe(true);
    expect(nextAlertState(due.state, true, ALERT_AFTER_MS + 10_000).alert).toBe(false);
  });

  it("repeats hourly while held", () => {
    const due = nextAlertState({ firstHeldAt: 0, lastAlertAt: null }, true, ALERT_AFTER_MS);
    expect(nextAlertState(due.state, true, ALERT_AFTER_MS + ALERT_REPEAT_MS - 1).alert).toBe(false);
    expect(nextAlertState(due.state, true, ALERT_AFTER_MS + ALERT_REPEAT_MS).alert).toBe(true);
  });

  it("resets when the port is freed", () => {
    expect(nextAlertState({ firstHeldAt: 0, lastAlertAt: 5 }, false, 99).state).toEqual(FREE);
  });
});

describe("messages", () => {
  it("the page states port, holder and container", () => {
    const page = renderHeldPage([{ port: 5173, pid: 812, command: "OrbStack", container: "web-1" }]);
    expect(page).toContain("port 5173 is held by pid 812 (OrbStack), container web-1");
    expect(page).not.toContain("npm run dev");
  });

  it("writes the buzon line, and skips when its folder is missing", () => {
    const folder = mkdtempSync(join(tmpdir(), "buzon-"));
    const file = join(folder, "buzon.log");
    expect(appendBuzonLine(file, "algo", new Date(2026, 11, 17, 9, 5))).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("2026-12-17 09:05 MI ESPERA algo\n");
    expect(appendBuzonLine(join(folder, "nope", "b.log"), "x", new Date())).toBe(false);
  });
});
