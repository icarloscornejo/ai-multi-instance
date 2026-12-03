export type Theme = "dark" | "light";
// A palette is a gradient theme built on one of the two base modes.
export type Palette = "moon-haze" | "snow-country";
export type ThemePreference = Theme | Palette | "system";
export type MonoFont = "jetbrains" | "system";

export const THEME_LABELS: Record<Exclude<ThemePreference, "system">, string> = {
  light: "Light",
  dark: "Dark",
  "moon-haze": "Moon haze",
  "snow-country": "Snow country",
};
const PALETTES: Record<Palette, { base: Theme; chrome: string }> = {
  "moon-haze": { base: "dark", chrome: "#232836" },
  "snow-country": { base: "light", chrome: "#e8ebee" },
};

const STORAGE_KEY = "ccdash.theme";
const MONO_STORAGE_KEY = "ccdash.monoFont";
const SYSTEM_QUERY = "(prefers-color-scheme: light)";

function resolveSystemTheme(): Theme {
  return window.matchMedia(SYSTEM_QUERY).matches ? "light" : "dark";
}

// Existing "dark"/"light" values in localStorage stay valid; "system" is additive
export function getInitialThemePreference(): ThemePreference {
  const storedPreference: string | null = localStorage.getItem(STORAGE_KEY);
  if (storedPreference === "system" || (storedPreference !== null && Object.hasOwn(THEME_LABELS, storedPreference))) {
    return storedPreference as ThemePreference;
  }
  return "light";
}

function isPalette(preference: ThemePreference): preference is Palette {
  return Object.hasOwn(PALETTES, preference);
}

export function baseTheme(preference: ThemePreference): Theme {
  if (preference === "system") return resolveSystemTheme();
  return isPalette(preference) ? PALETTES[preference].base : preference;
}

export function getInitialTheme(): Theme {
  return baseTheme(getInitialThemePreference());
}

// The rail button: system leaves for the opposite of what it shows, the rest cycle in order.
export function nextThemePreference(preference: ThemePreference): Exclude<ThemePreference, "system"> {
  if (preference === "system") return resolveSystemTheme() === "dark" ? "light" : "dark";
  const order = Object.keys(THEME_LABELS) as Exclude<ThemePreference, "system">[];
  return order[(order.indexOf(preference) + 1) % order.length];
}

export function getMonoFont(): MonoFont {
  return localStorage.getItem(MONO_STORAGE_KEY) === "system" ? "system" : "jetbrains";
}

export function setMonoFont(font: MonoFont): void {
  if (font === "system") document.documentElement.setAttribute("data-mono", font);
  else document.documentElement.removeAttribute("data-mono");
  localStorage.setItem(MONO_STORAGE_KEY, font);
}

function syncThemeColorMeta(theme: Theme): void {
  const themeColorMeta: HTMLMetaElement | null = document.querySelector('meta[name="theme-color"]');
  if (themeColorMeta === null) {
    return;
  }
  // Hex values mirror --color-app in index.css for light/dark (kept as literal hex since
  // this meta tag is read by the browser chrome/status bar, not by CSS)
  themeColorMeta.content = theme === "light" ? "#f5f5f7" : "#0b0b0c";
}

export function applyTheme(theme: Theme): void {
  document.documentElement.classList.toggle("light", theme === "light");
  syncThemeColorMeta(theme);
}

export function persistThemePreference(preference: ThemePreference): void {
  localStorage.setItem(STORAGE_KEY, preference);
}

// Applies the resolved theme immediately and, for "system", keeps it in sync as the OS
// preference changes; returns a cleanup function to remove the listener. onThemeChange
// (optional) is called with each resolved theme, so callers can mirror it into React state.
export function applyThemePreference(preference: ThemePreference, onThemeChange?: (theme: Theme) => void): () => void {
  const apply = (theme: Theme): void => {
    applyTheme(theme);
    onThemeChange?.(theme);
  };
  if (isPalette(preference)) {
    document.documentElement.setAttribute("data-palette", preference);
    apply(PALETTES[preference].base);
    const themeColorMeta: HTMLMetaElement | null = document.querySelector('meta[name="theme-color"]');
    if (themeColorMeta !== null) themeColorMeta.content = PALETTES[preference].chrome;
    return () => undefined;
  }
  document.documentElement.removeAttribute("data-palette");
  if (preference !== "system") {
    apply(preference);
    return () => undefined;
  }
  apply(resolveSystemTheme());
  const mediaQueryList: MediaQueryList = window.matchMedia(SYSTEM_QUERY);
  const handleChange = (): void => apply(resolveSystemTheme());
  mediaQueryList.addEventListener("change", handleChange);
  return () => mediaQueryList.removeEventListener("change", handleChange);
}
