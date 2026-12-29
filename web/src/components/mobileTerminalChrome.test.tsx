import { elements, fakeDocument, type FakeElement } from "../../../test-support/fakeDom";
import { act, createElement, createRef, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STATES } from "../agentState";
import type { OnRead } from "../hooks/usePhoneRow";
import type { Instance } from "../types";
import { MobileTerminalChrome, PhoneMenu } from "./MobileTerminalChrome";

vi.mock("../api", () => ({
  api: {
    getInstanceGit: () => Promise.resolve({}),
    getInstanceLiveStatus: () => Promise.resolve({ available: false, reason: "no-agent" }),
  },
}));

const INSTANCE: Instance = {
  id: "one",
  label: "harbor-api",
  locationPath: "/tmp/harbor",
  tmuxSession: "harbor",
  provider: "claude",
  command: "claude",
  model: null,
  effort: null,
  fontSize: 13,
  createdAt: "2026-03-02T12:00:00.000Z",
};

const chrome = (over: Partial<ComponentProps<typeof MobileTerminalChrome>> = {}): ComponentProps<typeof MobileTerminalChrome> => ({
  instance: INSTANCE,
  instances: [INSTANCE],
  tabs: createElement("nav", { "data-tabs": "" }),
  conversation: true,
  over: true,
  rowScope: "one",
  readRef: createRef<OnRead | null>(),
  onBack: () => {},
  agentState: "idle",
  restartPending: false,
  onRestartRequest: () => {},
  onCloseRequest: () => {},
  needCount: 3,
  onNeedsClick: () => {},
  onSettingsClick: () => {},
  onSwitch: () => {},
  ...over,
});

const menu = (over: Partial<ComponentProps<typeof PhoneMenu>> = {}): string =>
  renderToStaticMarkup(<PhoneMenu {...chrome()} onClose={() => {}} {...over} />);

let stored: Map<string, string>;
beforeEach(() => {
  stored = new Map();
  vi.stubGlobal("localStorage", { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) });
});
afterEach(() => vi.unstubAllGlobals());

describe("the phone's row", () => {
  it("is 49 px with Back, the name, the tabs and the menu, over the conversation", () => {
    const html: string = renderToStaticMarkup(<MobileTerminalChrome {...chrome()} />);
    expect(html).toContain("h-[49px]");
    expect(html).toContain("-mb-[49px]");
    const order: number[] = ['aria-label="Back"', "harbor-api", "data-tabs", 'aria-label="Menu"'].map((part) => html.indexOf(part));
    expect(order.every((at, index) => at > (order[index - 1] ?? -1))).toBe(true);
    expect(renderToStaticMarkup(<MobileTerminalChrome {...chrome({ over: false })} />)).not.toContain("-mb-[49px]");
  });

  it("hides and shows without drawing its parent again, and keeps its buttons while hidden", async () => {
    let parentDraws = 0;
    const readRef = createRef<OnRead | null>();
    const Parent = () => {
      parentDraws += 1;
      return createElement(MobileTerminalChrome, chrome({ readRef }));
    };
    const box: FakeElement = fakeDocument.body.appendChild(fakeDocument.createElement("div"));
    const root: Root = createRoot(box as unknown as Element);
    await act(async () => root.render(createElement(Parent)));
    const header = (): FakeElement => elements(box).find((each) => each.tagName === "HEADER")!;
    const buttons = (): number => elements(header()).filter((each) => each.tagName === "BUTTON").length;
    await act(async () => readRef.current!(20, 500));
    expect(header().getAttribute("class")).toContain("-translate-y-full");
    expect(buttons()).toBe(3);
    expect(box.textContent).toContain(STATES.stopped.name);
    await act(async () => readRef.current!(-20, 500));
    expect(header().getAttribute("class")).not.toContain("-translate-y-full");
    expect(parentDraws).toBe(1);
    await act(async () => root.unmount());
  });
});

describe("the phone's menu", () => {
  it("lists its rows in order, with the count and a row for each text with its own size", () => {
    stored.set("ccdash.terminalSize", "80");
    stored.set("ccdash.conversationSize", "110");
    const html: string = menu();
    const order: number[] = [
      "Terminal text",
      "80%, reset terminal text size",
      "Conversation text",
      "110%, reset conversation text size",
      "Needs you, 3 sessions",
      "Switch session",
      "Settings",
      "Restart",
      "Close session",
    ].map((part) => html.indexOf(part));
    expect(order.every((at, index) => at > (order[index - 1] ?? -1))).toBe(true);
    expect(html).toContain("Decrease terminal text size");
    expect(html).toContain("Decrease conversation text size");
    expect(menu({ instance: { ...INSTANCE, parentId: "boss" } })).toContain("Cancel session");
  });

  it("has only the terminal's row without a Conversation", () => {
    const html: string = menu({ conversation: false });
    expect(html).toContain("Terminal text");
    expect(html).not.toMatch(/conversation text/i);
  });

  it("turns Restart off with its reason", () => {
    expect(menu({ restartPending: true })).toMatch(/disabled="" title="[^"]+"[^>]*>(?:<svg.*?<\/svg>)?Restart/s);
  });

  it("counts an old px zoom of the terminal from the phone's 12 px", () => {
    stored.set("ccdash.fontSize", "14");
    expect(menu()).toContain("120%, reset terminal text size");
  });
});
