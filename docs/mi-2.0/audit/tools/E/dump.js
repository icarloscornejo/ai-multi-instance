// Serialized into the page: dumps geometry and computed style of every element under a root.
window.__dump = (rootSelector) => {
  const root = typeof rootSelector === "string" ? document.querySelector(rootSelector) : rootSelector;
  if (!root) return { error: "no root " + rootSelector };
  const rr = root.getBoundingClientRect();
  const out = [];
  const els = [root, ...root.querySelectorAll("*")];
  for (const el of els) {
    if (el.closest("svg") && el.tagName.toLowerCase() !== "svg") continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none") continue;
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(" ").trim();
    const cls = (typeof el.className === "string" ? el.className : el.getAttribute("class") || "").split(/\s+/).filter(Boolean).slice(0, 4).join(".");
    out.push({
      tag: el.tagName.toLowerCase(), cls, text: own.slice(0, 50),
      x: Math.round(r.x - rr.x), y: Math.round(r.y - rr.y), w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10,
      fs: cs.fontSize, fw: cs.fontWeight, lh: cs.lineHeight, ls: cs.letterSpacing, tt: cs.textTransform, ff: cs.fontFamily.split(",")[0],
      color: cs.color, bg: cs.backgroundColor, bt: `${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor}`, bb: `${cs.borderBottomWidth} ${cs.borderBottomColor}`, bl: `${cs.borderLeftWidth} ${cs.borderLeftColor}`,
      radius: cs.borderRadius, pad: cs.padding, margin: cs.margin, gap: cs.gap, shadow: cs.boxShadow === "none" ? "" : cs.boxShadow.slice(0, 120),
      minh: cs.minHeight, disp: cs.display, ta: cs.textAlign, op: cs.opacity, anim: cs.animationName,
    });
  }
  return { root: { x: Math.round(rr.x), y: Math.round(rr.y), w: rr.width, h: rr.height }, vw: innerWidth, vh: innerHeight, items: out };
};
