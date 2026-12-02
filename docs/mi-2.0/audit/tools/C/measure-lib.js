// Injected into both pages: measures an element (box, type, color, spacing, icons).
window.__m = function (el, label) {
  if (!el) return { label, missing: true };
  const r = el.getBoundingClientRect(), s = getComputedStyle(el);
  const svg = el.querySelector(':scope svg') || (el.tagName === 'svg' ? el : null);
  const sr = svg ? svg.getBoundingClientRect() : null;
  return {
    label, tag: el.tagName.toLowerCase(),
    x: Math.round(r.x * 10) / 10, y: Math.round(r.y * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10,
    fs: s.fontSize, fw: s.fontWeight, lh: s.lineHeight, ls: s.letterSpacing, ff: s.fontFamily.split(',')[0],
    color: s.color, bg: s.backgroundColor, bd: `${s.borderTopWidth} ${s.borderTopStyle} ${s.borderTopColor}`,
    bdl: `${s.borderLeftWidth} ${s.borderLeftColor}`, bdr: `${s.borderRightWidth} ${s.borderRightColor}`, bdb: `${s.borderBottomWidth} ${s.borderBottomColor}`,
    radius: s.borderTopLeftRadius, pad: s.padding, gap: s.gap, shadow: s.boxShadow === 'none' ? 'none' : s.boxShadow.slice(0, 60),
    tt: s.textTransform, text: (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60),
    icon: sr ? `${Math.round(sr.width)}x${Math.round(sr.height)}` : 'none',
  };
};
window.__byText = function (sel, text, root = document) {
  return [...root.querySelectorAll(sel)].find((e) => (e.innerText || e.textContent || '').trim().replace(/\s+/g, ' ').startsWith(text)) || null;
};
