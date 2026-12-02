import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { KEY_BAR_CATALOG, type KeyBarPref } from "../keyBar";
import { SetupScreen } from "./SetupScreen";

const noop = (): void => undefined;
const keyBarPrefs: KeyBarPref[] = KEY_BAR_CATALOG.slice(0, 3).map((entry) => ({ id: entry.id, enabled: true }));

function render(props: Partial<Parameters<typeof SetupScreen>[0]> = {}): string {
  return renderToStaticMarkup(
    <SetupScreen
      initialLocations={["/repo/one", "/repo/two"]}
      initialEnabledProviders={["claude"]}
      onConfigured={noop}
      onClose={noop}
      showKeyBarPicker
      keyBarPrefs={keyBarPrefs}
      onKeyBarPrefsChange={noop}
      {...props}
    />,
  );
}

beforeEach(() => {
  vi.stubGlobal("window", { location: { hostname: "ai.local" }, isSecureContext: true });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: noop });
});

describe("Setup and Settings against the V4", () => {
  it("reorders with arrow buttons, disabled at both ends, with no drag handle", () => {
    const markup: string = render();
    expect(markup).not.toContain("⋮⋮");
    expect(markup).toMatch(/disabled=""[^>]*aria-label="Move location up"/);
    expect(markup).toContain('aria-label="Move location down"');
    expect(markup).toContain('aria-label="Move Escape up"');
    expect(markup).not.toContain("Esc (Escape)");
  });

  it("lets the last agent be unchecked and explains an empty list at the end", () => {
    expect(render()).not.toMatch(/type="checkbox" disabled=""/);
    expect(render({ initialEnabledProviders: [] })).toContain("At least one agent must remain enabled.</p></div>");
  });

  it("reports a location error once, without restyling its input", () => {
    const markup: string = render({ initialLocations: ["/repo/one", "/repo/one"] });
    expect(markup).toContain("/repo/one: Already added, remove one of the duplicates");
    expect(markup).not.toContain("bg-diff-removed-dim\" value");
    expect(markup).not.toContain("to save");
    expect(markup).not.toContain("⚠");
  });

  it("uses the V4 texts and section order, without autofocus", () => {
    const markup: string = render();
    expect(markup).toContain("Folders where terminals open. Multiple instances can share a location.");
    expect(markup).toContain("Available on the local desktop host.");
    expect(markup).not.toContain("autofocus");
    const order: number[] = [">Agents</h2>", ">Helper keys</h2>", ">Notifications</h2>"].map((heading) => markup.indexOf(heading));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order[0]).toBeGreaterThan(-1);
  });
});
