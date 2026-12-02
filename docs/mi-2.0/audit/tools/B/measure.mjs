// Shared by the V4 runner and the app spec: measures elements by selector inside the page.
// A spec is "css" or "css|exact text" (first visible element whose own trimmed text matches).
export async function measure(page, specs) {
  return page.evaluate((specList) => {
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
    };
    const find = (spec) => {
      const [css, text] = spec.split("|");
      const candidates = [...document.querySelectorAll(css)].filter(visible);
      if (text === undefined) return candidates[0];
      return candidates.find((element) => (element.innerText || element.textContent || "").trim().replace(/\s+/g, " ") === text);
    };
    const out = {};
    for (const [name, spec] of Object.entries(specList)) {
      const element = find(spec);
      if (!element) {
        out[name] = null;
        continue;
      }
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      out[name] = {
        x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height),
        fs: style.fontSize, fw: style.fontWeight, lh: style.lineHeight, ls: style.letterSpacing, tt: style.textTransform,
        ff: style.fontFamily.split(",")[0].replace(/"/g, ""),
        color: style.color, bg: style.backgroundColor,
        bt: `${style.borderTopWidth} ${style.borderTopColor}`, bb: `${style.borderBottomWidth} ${style.borderBottomColor}`,
        bl: `${style.borderLeftWidth} ${style.borderLeftColor}`,
        radius: style.borderRadius, pad: style.padding, gap: style.gap, shadow: style.boxShadow === "none" ? "none" : "yes",
        text: (element.innerText || element.textContent || "").trim().replace(/\s+/g, " ").slice(0, 90),
      };
    }
    return out;
  }, specs);
}
