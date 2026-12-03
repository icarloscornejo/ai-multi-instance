import { describe, expect, it } from "vitest";
import { formatCountdown, statusTone } from "./ui";

describe("statusTone", () => {
  it("colors only waiting, stalled, failed, stopped and completed", () => {
    expect(statusTone("waiting")).toBe("text-status-warn");
    expect(statusTone("stalled")).toBe("text-diff-removed");
    expect(statusTone("failed")).toBe("text-diff-removed");
    expect(statusTone("stopped")).toBe("text-diff-removed");
    expect(statusTone("completed")).toBe("text-diff-added");
  });

  it("colors working and delivered, and keeps background and idle neutral", () => {
    expect(statusTone("working")).toBe("text-status-info");
    expect(statusTone("delivered")).toBe("text-diff-added");
    expect(statusTone("background")).toBe("text-txt-secondary");
    expect(statusTone("idle")).toBe("text-txt-secondary");
  });
});

describe("formatCountdown", () => {
  it("formats whole minutes", () => {
    expect(formatCountdown(300_000)).toBe("5:00");
  });

  it("formats minutes and seconds", () => {
    expect(formatCountdown(61_000)).toBe("1:01");
  });

  it("pads single-digit seconds", () => {
    expect(formatCountdown(999)).toBe("0:01");
  });

  it("clamps zero and negative values to 0:00", () => {
    expect(formatCountdown(0)).toBe("0:00");
    expect(formatCountdown(-5000)).toBe("0:00");
  });
});
