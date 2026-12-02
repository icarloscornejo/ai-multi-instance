// Injected into both pages: window.__m(el) returns the computed box and type of one element.
window.__m = (el) => {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const s = getComputedStyle(el);
  const svgs = [...el.querySelectorAll("svg")].map((svg) => {
    const b = svg.getBoundingClientRect();
    return `${Math.round(b.width)}x${Math.round(b.height)}`;
  });
  const side = (p) => `${s[`border${p}Width`]} ${s[`border${p}Style`]} ${s[`border${p}Color`]}`;
  return {
    text: (el.innerText || el.value || el.placeholder || "").replace(/\s+/g, " ").trim().slice(0, 70),
    tag: el.tagName.toLowerCase(),
    x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10,
    font: `${s.fontSize}/${s.lineHeight} w${s.fontWeight} ls${s.letterSpacing} ${s.fontFamily.split(",")[0]}${s.textTransform !== "none" ? " " + s.textTransform : ""}`,
    color: s.color, bg: s.backgroundColor,
    border: [side("Top"), side("Right"), side("Bottom"), side("Left")].join(" | "),
    radius: s.borderRadius, pad: s.padding, margin: s.margin, gap: s.gap,
    display: s.display, grid: s.gridTemplateColumns !== "none" ? s.gridTemplateColumns : undefined,
    shadow: s.boxShadow !== "none" ? s.boxShadow : undefined,
    svgs: svgs.length ? svgs.join(",") : undefined,
    placeholder: el.placeholder || undefined,
  };
};
// Measures every element of a list of [name, element] pairs, all matches when many is set.
window.__mm = (pairs) => {
  const out = {};
  for (const [name, found] of pairs) {
    if (Array.isArray(found)) found.slice(0, 6).forEach((el, i) => (out[`${name}[${i}]`] = window.__m(el)));
    else out[name] = window.__m(found);
  }
  return out;
};
