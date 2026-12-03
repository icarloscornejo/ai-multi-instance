import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MetricRow, SectionHeader, StatusLabel } from "./components/primitives";
import {
  btnDanger,
  btnGhost,
  btnOutline,
  btnPrimary,
  btnSecondary,
  errorTextClassName,
  fieldLabelClassName,
  iconBtnClassName,
  inputClassName,
  segmentedButtonClassName,
  segmentedClassName,
} from "./ui";

const css: string = readFileSync(new URL("./index.css", import.meta.url), "utf8");
const classes = (className: string): string[] => className.split(" ");

describe("V4 base controls", () => {
  it("sizes every button like the V4 one", () => {
    for (const button of [btnGhost, btnOutline, btnPrimary, btnSecondary, btnDanger]) {
      expect(classes(button)).toEqual(
        expect.arrayContaining(["min-h-[34px]", "border", "px-[11px]", "py-[8px]", "text-[13px]", "font-normal", "disabled:opacity-55"]),
      );
    }
    expect(classes(btnPrimary)).toContain("border-accent");
    // Cancel and Close are bordered secondary buttons in the V4, whatever name the caller uses.
    expect(btnGhost).toBe(btnSecondary);
    expect(btnOutline).toBe(btnSecondary);
    for (const button of [btnSecondary, btnDanger]) expect(classes(button)).toContain("bg-surface");
  });

  it("sizes the icon button and the segmented control", () => {
    expect(classes(iconBtnClassName)).toEqual(expect.arrayContaining(["min-h-[34px]", "min-w-[34px]", "text-[13px]", "text-txt-primary"]));
    expect(classes(segmentedClassName)).toContain("rounded-[10px]");
    expect(classes(segmentedButtonClassName(false))).toEqual(expect.arrayContaining(["min-h-[29px]", "px-[12px]", "py-[5px]", "font-normal"]));
    expect(classes(segmentedButtonClassName(true))).toContain("font-[650]");
  });

  it("styles fields in the UI font on the panel color", () => {
    expect(classes(inputClassName)).toEqual(expect.arrayContaining(["min-h-[34px]", "text-[13px]", "bg-surface", "text-txt-primary"]));
    expect(classes(inputClassName)).not.toContain("font-mono");
    expect(classes(fieldLabelClassName)).not.toContain("uppercase");
    expect(classes(fieldLabelClassName)).toContain("text-[12px]");
    expect(classes(errorTextClassName)).toContain("text-[13px]");
  });

  it("draws checkboxes at 18px in ink and the taller selects", () => {
    expect(css).toMatch(/input\[type="checkbox"\] \{[^}]*width: 18px;[^}]*height: 18px;[^}]*accent-color: var\(--color-ink\);/);
    expect(css).toMatch(/select \{\s*min-height: 36px;/);
  });

  it("capitalizes the status word and weighs and dots it by kind", () => {
    const waiting: string = renderToStaticMarkup(<StatusLabel kind="waiting" showDot />);
    expect(waiting).toContain(">Waiting<");
    expect(waiting).toContain("font-[750]");
    expect(renderToStaticMarkup(<StatusLabel kind="stopped" />)).toContain("font-[650]");
    expect(renderToStaticMarkup(<StatusLabel kind="working" showDot />)).toContain("bg-current");
    expect(renderToStaticMarkup(<StatusLabel kind="idle" showDot />)).toContain("border-current");
  });

  it("matches the V4 eyebrow, metric and meter", () => {
    expect(renderToStaticMarkup(<SectionHeader>Context</SectionHeader>)).toContain("font-bold uppercase leading-[12px] tracking-[.09em]");
    const metric: string = renderToStaticMarkup(<MetricRow label="Context" value="1k" meterFraction={0.5} />);
    expect(metric).toContain("font-bold");
    expect(metric).not.toContain("font-mono");
    expect(metric).toContain("h-[5px] overflow-hidden rounded-[6px] bg-panel3");
    expect(metric).toContain("h-full rounded-[6px] bg-text2");
  });
});
