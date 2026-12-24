import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createReveal } from "./conversationReveal";

let order: string[];
// One row's motion, which says when it starts and when it is completed.
function row(name: string): Animation[] {
  const motion = {
    playState: "paused",
    play() {
      motion.playState = "running";
      order.push(`play ${name}`);
    },
    finish() {
      motion.playState = "finished";
      order.push(`finish ${name}`);
    },
  };
  return [motion as unknown as Animation];
}

beforeEach(() => {
  vi.useFakeTimers();
  order = [];
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("createReveal", () => {
  it("starts the first at once and the next ones 60 ms apart, in order", () => {
    const reveal = createReveal();
    for (const name of ["a", "b", "c"]) reveal.add(row(name));
    expect(order).toEqual(["play a"]);
    vi.advanceTimersByTime(59);
    expect(order).toEqual(["play a"]);
    vi.advanceTimersByTime(1);
    expect(order).toEqual(["play a", "play b"]);
    vi.advanceTimersByTime(60);
    expect(order).toEqual(["play a", "play b", "play c"]);
  });

  it("shows everything, in order, when a sixth has to wait", () => {
    const reveal = createReveal();
    for (const name of ["a", "b", "c", "d", "e", "f"]) reveal.add(row(name));
    expect(order).toEqual(["play a"]);
    reveal.add(row("g"));
    expect(order.slice(1)).toEqual(["a", "b", "c", "d", "e", "f", "g"].map((name) => `finish ${name}`));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("shows everything when a timer comes 500 ms late", () => {
    const reveal = createReveal();
    const now = vi.spyOn(performance, "now").mockReturnValue(0);
    for (const name of ["a", "b", "c"]) reveal.add(row(name));
    now.mockReturnValue(500);
    vi.advanceTimersByTime(60);
    expect(order).toEqual(["play a", "finish a", "finish b", "finish c"]);
  });

  it("completes what plays and what waits, and leaves no timer", () => {
    const reveal = createReveal();
    reveal.add(row("a"));
    reveal.add(row("b"));
    expect(reveal.running()).toBe(true);
    reveal.complete();
    expect(order).toEqual(["play a", "finish a", "finish b"]);
    expect(reveal.running()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
