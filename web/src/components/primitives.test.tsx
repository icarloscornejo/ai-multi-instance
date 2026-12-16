import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { StatusKind } from "../ui";
import { MetricRow, StatusLabel } from "./primitives";
import { eachRow } from "../../../test-support/eachRow";

const TONE_BY_KIND: Record<StatusKind, string> = {
  waiting: "text-status-warn",
  possible: "text-txt-secondary",
  stalled: "text-diff-removed",
  failed: "text-diff-removed",
  stopped: "text-diff-removed",
  completed: "text-diff-added",
  delivered: "text-diff-added",
  working: "text-status-info",
  background: "text-txt-secondary",
  idle: "text-txt-secondary",
  limited: "text-status-warn",
  blocked_by_dialog: "text-status-warn",
  error: "text-diff-removed",
  ended: "text-txt-secondary",
  unknown: "text-txt-secondary",
};

describe("StatusLabel", () => {
  it("renders <row> with its color class and word (every row)", () => eachRow(Object.entries(TONE_BY_KIND), (kind, toneClassName) => {
    const markup: string = renderToStaticMarkup(<StatusLabel kind={kind as StatusKind} />);
    expect(markup).toContain(toneClassName);
    expect(markup).toContain(kind.charAt(0).toUpperCase() + kind.slice(1).replace(/_/g, " "));
  }));

  it("renders the optional dot only when asked", () => {
    expect(renderToStaticMarkup(<StatusLabel kind="waiting" showDot />)).toContain("data-dot");
    expect(renderToStaticMarkup(<StatusLabel kind="waiting" />)).not.toContain("data-dot");
  });
});

describe("MetricRow", () => {
  it("omits the meter when no fraction is given", () => {
    expect(renderToStaticMarkup(<MetricRow label="Context" value="12k" />)).not.toContain("data-meter");
  });

  it("renders an empty meter for a zero fraction and clamps above one", () => {
    expect(renderToStaticMarkup(<MetricRow label="Context" value="0" meterFraction={0} />)).toContain("width:0%");
    expect(renderToStaticMarkup(<MetricRow label="Context" value="150%" meterFraction={1.5} />)).toContain("width:100%");
  });
});
