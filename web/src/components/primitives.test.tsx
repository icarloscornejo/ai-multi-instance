import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentEntriesContext, STATES, StatesStaleContext, type StatusKind } from "../agentState";
import { MetricRow, StatusLabel } from "./primitives";
import { eachRow } from "../../../test-support/eachRow";

const stale = (kind: StatusKind): string =>
  renderToStaticMarkup(
    <StatesStaleContext.Provider value={true}>
      <StatusLabel kind={kind} />
    </StatesStaleContext.Provider>
  );

describe("StatusLabel", () => {
  it("renders <row> with its icon, name and tone (every row)", () => eachRow(Object.keys(STATES) as StatusKind[], (kind) => {
    const markup: string = renderToStaticMarkup(<StatusLabel kind={kind} />);
    expect(markup).toContain(STATES[kind].tone);
    expect(markup).toContain(STATES[kind].name.replace("'", "&#x27;"));
    expect(markup).toContain("<svg");
  }));

  it("keeps the name for a screen reader when only the icon shows", () => {
    expect(renderToStaticMarkup(<StatusLabel kind="stopped" iconOnly />)).toContain(`<span class="sr-only">${STATES.stopped.name}</span>`);
    const old: string = renderToStaticMarkup(
      <StatesStaleContext.Provider value={true}>
        <StatusLabel kind="waiting" iconOnly />
      </StatesStaleContext.Provider>,
    );
    expect(old).toContain(`<span class="sr-only">${STATES.waiting.name}</span>`);
    expect(old).toContain('aria-hidden="true">?</span>');
  });

  it("says the reported name of the orchestrator", () => {
    const entry = { state: "idle", updatedAt: "x" } as const;
    const entries = {
      one: { ...entry, reported: { state: "orchestrator_turn", orchestrator: "Atlas" } },
      two: { ...entry, reported: { state: "orchestrator_silent", orchestrator: "Borealis" } },
    } as const;
    const markup: string = renderToStaticMarkup(
      <AgentEntriesContext.Provider value={entries}>
        <StatusLabel kind="orchestrator_turn" instanceId="one" />
        <StatusLabel kind="orchestrator_silent" instanceId="two" />
        <StatusLabel kind="orchestrator_turn" instanceId="missing" />
      </AgentEntriesContext.Provider>,
    );
    expect(markup).toContain("Atlas&#x27;s turn");
    expect(markup).toContain("Borealis not answering");
    expect(markup).toContain("Orchestrator&#x27;s turn");
  });

  it("stops looking current while MI is not connected", () => {
    const markup: string = stale("working");
    expect(markup).toContain("Working?");
    expect(markup).toContain("Last known state: MI is not connected");
    expect(markup).toContain('class="sr-only">, last known state');
    expect(markup).not.toContain("text-status-ok");
  });

  it("leaves a closed result as it is", () => {
    expect(stale("completed")).not.toContain("Completed?");
  });
});

describe("MetricRow", () => {
  it("omits the meter when no fraction is given", () => {
    expect(renderToStaticMarkup(<MetricRow label="Context" value="12k" />)).not.toContain("data-meter");
  });

  it("renders an empty meter for a zero fraction and clamps above one", () => {
    expect(renderToStaticMarkup(<MetricRow label="Context" value="0" meterFraction={0} />)).toContain("width:0%");
    expect(renderToStaticMarkup(<MetricRow label="Context" value="2x" meterFraction={2} />)).toContain("width:100%");
  });
});
