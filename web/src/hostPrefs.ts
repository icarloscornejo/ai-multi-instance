// Per-host UI preference (this browser only, never synced through the server): each
// device that opens the dashboard (desktop, phone via ai.local/LAN/tunnel) keeps its own
// terminal zoom, shared by every instance/chat open on that device. Theme already works
// this way via theme.ts's own localStorage key; this mirrors that pattern for font size.
// FONT_SIZE_CHANGE_EVENT is what keeps every already-mounted TerminalView on the same
// page in sync when one of them changes the zoom.
// The terminal shown in the side panel keeps its own zoom ("panel"), apart from the main views.
export type ZoomScope = "main" | "panel";
const FONT_SIZE_STORAGE_KEYS: Record<ZoomScope, string> = {
  main: "ccdash.fontSize",
  panel: "ccdash.panelFontSize",
};
export const FONT_SIZE_CHANGE_EVENT = "ccdash:fontsize";
export interface FontSizeChange {
  fontSize: number;
  scope: ZoomScope;
}

export function getHostFontSize(fallback: number, scope: ZoomScope = "main"): number {
  const stored: string | null = localStorage.getItem(FONT_SIZE_STORAGE_KEYS[scope]);
  const parsed: number = stored !== null ? Number(stored) : NaN;
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function setHostFontSize(fontSize: number, scope: ZoomScope = "main"): void {
  // Dispatch before persisting: every TerminalView applies the zoom only in reaction to
  // this event (see TerminalView.tsx), so a localStorage write failure (quota, private
  // mode) must not also block the zoom from applying.
  window.dispatchEvent(new CustomEvent<FontSizeChange>(FONT_SIZE_CHANGE_EVENT, { detail: { fontSize, scope } }));
  localStorage.setItem(FONT_SIZE_STORAGE_KEYS[scope], String(fontSize));
}

// Desktop rail width (InstanceRail), same per-host-only pattern as font size above: instance
// labels vary a lot in length, so the default width is just a starting point.
const RAIL_WIDTH_STORAGE_KEY = "ccdash.railWidth";

export function getHostRailWidth(fallback: number): number {
  const stored: string | null = localStorage.getItem(RAIL_WIDTH_STORAGE_KEY);
  const parsed: number = stored !== null ? Number(stored) : NaN;
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function setHostRailWidth(width: number): void {
  localStorage.setItem(RAIL_WIDTH_STORAGE_KEY, String(width));
}

// Whether the desktop inspector is docked. null means the person never chose. Only the wide
// layout reads and writes it: the narrow overlay is never persisted.
const INSPECTOR_VISIBLE_STORAGE_KEY = "ccdash.inspectorVisible";

export function getHostInspectorVisible(): boolean | null {
  const stored: string | null = localStorage.getItem(INSPECTOR_VISIBLE_STORAGE_KEY);
  return stored === "1" ? true : stored === "0" ? false : null;
}

export function setHostInspectorVisible(visible: boolean): void {
  localStorage.setItem(INSPECTOR_VISIBLE_STORAGE_KEY, visible ? "1" : "0");
}

// Which view a session opens with: its own choice, else this device's default.
export type PreferredView = "terminal" | "conversation";
const DEFAULT_VIEW_STORAGE_KEY = "ccdash.defaultView";
const INSTANCE_VIEWS_STORAGE_KEY = "ccdash.instanceViews";

export function getHostDefaultView(): PreferredView {
  return localStorage.getItem(DEFAULT_VIEW_STORAGE_KEY) === "conversation" ? "conversation" : "terminal";
}

export function setHostDefaultView(view: PreferredView): void {
  localStorage.setItem(DEFAULT_VIEW_STORAGE_KEY, view);
}

function getHostInstanceViews(): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(INSTANCE_VIEWS_STORAGE_KEY) ?? "{}");
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch (error) {
    if (error instanceof SyntaxError) return {};
    throw error;
  }
}

export function setHostInstanceView(instanceId: string, view: PreferredView): void {
  localStorage.setItem(INSTANCE_VIEWS_STORAGE_KEY, JSON.stringify({ ...getHostInstanceViews(), [instanceId]: view }));
}

// A shell or custom command has no conversation: it shows the terminal and nothing stored changes.
export function preferredView(instanceId: string, provider: string): PreferredView {
  if (provider === "custom") return "terminal";
  const chosen: unknown = getHostInstanceViews()[instanceId];
  return chosen === "terminal" || chosen === "conversation" ? chosen : getHostDefaultView();
}

// Orchestrator groups the person collapsed in the rail. Anything unexpected reads as none.
const COLLAPSED_ORCHESTRATORS_STORAGE_KEY = "ccdash.collapsedOrchestrators";

export function getHostCollapsedOrchestrators(): string[] {
  return readIdList(COLLAPSED_ORCHESTRATORS_STORAGE_KEY);
}

function readIdList(storageKey: string): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    return Array.isArray(parsed) && parsed.every((id) => typeof id === "string") ? parsed : [];
  } catch (error) {
    if (error instanceof SyntaxError) return [];
    throw error;
  }
}

export function setHostCollapsedOrchestrators(instanceIds: string[]): void {
  localStorage.setItem(COLLAPSED_ORCHESTRATORS_STORAGE_KEY, JSON.stringify(instanceIds));
}

// Orchestrators this device shows as Board instead of Terminal.
const BOARD_ORCHESTRATORS_STORAGE_KEY = "ccdash.boardOrchestrators";

export function getHostBoardOrchestrators(): string[] {
  return readIdList(BOARD_ORCHESTRATORS_STORAGE_KEY);
}

export function setHostBoardOrchestrators(instanceIds: string[]): void {
  localStorage.setItem(BOARD_ORCHESTRATORS_STORAGE_KEY, JSON.stringify(instanceIds));
}
