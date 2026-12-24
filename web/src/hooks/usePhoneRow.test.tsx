import { fakeDocument, type FakeElement } from "../../../test-support/fakeDom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { nextRow, SHOWN, usePhoneRow, type PhoneRow } from "./usePhoneRow";

const run = (moves: number[], top = 500, from: PhoneRow = SHOWN): PhoneRow => moves.reduce((row, moved) => nextRow(row, moved, top), from);

describe("nextRow", () => {
  it("hides only after 8 px down, adding up slow steps", () => {
    expect(run([7]).hidden).toBe(false);
    expect(run([8]).hidden).toBe(true);
    expect(run([3, 3, 3]).hidden).toBe(true);
  });

  it("comes back with 8 px up, and a turn starts the count again", () => {
    const hidden: PhoneRow = run([20]);
    expect(run([-7], 500, hidden).hidden).toBe(true);
    expect(run([-8], 500, hidden).hidden).toBe(false);
    expect(run([-5, 6, -5], 500, hidden).hidden).toBe(true);
    expect(run([5, -6, 5]).hidden).toBe(false);
  });

  it("is shown at the start of the thread, and no movement changes nothing", () => {
    const hidden: PhoneRow = run([20]);
    expect(run([20], 49).hidden).toBe(false);
    expect(run([0], -30, hidden).hidden).toBe(false);
    expect(run([0], 500, hidden).hidden).toBe(true);
  });
});

describe("usePhoneRow", () => {
  async function mount(scope: string | null) {
    const seen: { row?: ReturnType<typeof usePhoneRow> } = {};
    const Probe = ({ of }: { of: string | null }): null => {
      seen.row = usePhoneRow(of);
      return null;
    };
    const box: FakeElement = fakeDocument.body.appendChild(fakeDocument.createElement("div"));
    const root: Root = createRoot(box as unknown as Element);
    const draw = (of: string | null): Promise<void> => act(async () => root.render(createElement(Probe, { of })));
    await draw(scope);
    return {
      hidden: (): boolean => seen.row!.hidden,
      down: (): Promise<void> => act(async () => seen.row!.onRead(20, 500)),
      focus: (target: FakeElement): Promise<void> => act(async () => fakeDocument.fire("focusin", { target })),
      draw,
    };
  }
  const inside = (attribute: string): FakeElement => {
    const parent: FakeElement = fakeDocument.createElement("div");
    parent.setAttribute(attribute, "");
    return parent.appendChild(fakeDocument.createElement("button"));
  };

  it("shows the row when a dialog or the row takes the focus, not for any other focus", async () => {
    const row = await mount("one");
    for (const attribute of ["aria-modal", "data-phone-row"]) {
      await row.down();
      await row.focus(inside("data-other"));
      expect(row.hidden()).toBe(true);
      await row.focus(inside(attribute));
      expect(row.hidden()).toBe(false);
    }
  });

  it("starts shown in another thread, and never hides without one", async () => {
    const row = await mount("one");
    await row.down();
    await row.draw("two");
    expect(row.hidden()).toBe(false);
    await row.draw(null);
    await row.down();
    expect(row.hidden()).toBe(false);
  });
});
