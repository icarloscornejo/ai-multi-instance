// Per-host UI preference (this browser only, never synced through the server): each
// device that opens the dashboard keeps its own text sizes and Conversation width.
// HOST_PREF_CHANGE_EVENT keeps everything mounted on the page in step (see useHostPrefs).
export const HOST_PREF_CHANGE_EVENT = "ccdash:hostpref";

// Values the browser refused to save: they still apply until the page is reloaded.
const unsaved = new Map<string, string>();

function readStored(key: string): string | null {
  return unsaved.get(key) ?? (typeof localStorage === "undefined" ? null : localStorage.getItem(key));
}

function save(key: string, value: number): void {
  try {
    localStorage.setItem(key, String(value));
    unsaved.delete(key);
  } catch {
    // Quota or private mode.
    unsaved.set(key, String(value));
  }
  window.dispatchEvent(new Event(HOST_PREF_CHANGE_EVENT));
}

// Text size in percent. The terminal shown in the side panel ("panel") keeps its own.
export type TextSizeScope = "main" | "panel" | "conversation";
const TEXT_SIZE_KEYS: Record<TextSizeScope, string> = {
  main: "ccdash.terminalTextSize",
  panel: "ccdash.panelTerminalTextSize",
  conversation: "ccdash.conversationTextSize",
};
// What was saved before, as a percent of one base and earlier as a px zoom: read only, so an
// older MI still finds them, and turned into a step on every read so nothing has to run once.
const OLD_PERCENT_KEYS: Record<TextSizeScope, string> = {
  main: "ccdash.terminalSize",
  panel: "ccdash.panelTerminalSize",
  conversation: "ccdash.conversationSize",
};
const OLD_PX_KEYS: Partial<Record<TextSizeScope, string>> = { main: "ccdash.fontSize", panel: "ccdash.panelFontSize" };
export const MIN_TEXT_SIZE = 70;
export const MAX_TEXT_SIZE = 120;
// The terminal's px at each step, 70 to 120.
const DESKTOP_PX = [10, 11, 13, 14, 15, 16];
const PHONE_PX = [7.2, 8.4, 9.6, 10.8, 12, 13.2];

function toTextSize(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 100;
  return Math.min(MAX_TEXT_SIZE, Math.max(MIN_TEXT_SIZE, Math.round(value / 10) * 10));
}

export const stepTextSize = (size: number, direction: 1 | -1): number => toTextSize(size + 10 * direction);

export const terminalPx = (size: number, phone: boolean): number => (phone ? PHONE_PX : DESKTOP_PX)[(size - MIN_TEXT_SIZE) / 10]!;

// On a phone each step of Conversation is one smaller than on a desktop.
export const conversationScale = (size: number, phone: boolean): number => (size - (phone ? 10 : 0)) / 100;

// The step whose terminal text is nearest to what an old percent drew (13 px, or 12 on a phone).
function fromOldTerminal(percent: number, phone: boolean): number {
  const drawn: number = (percent * (phone ? 12 : 13)) / 100;
  const distances: number[] = (phone ? PHONE_PX : DESKTOP_PX).map((px) => Math.abs(px - drawn));
  return MIN_TEXT_SIZE + 10 * distances.indexOf(Math.min(...distances));
}

export function getHostTextSize(scope: TextSizeScope, phone: boolean): number {
  const stored: string | null = readStored(TEXT_SIZE_KEYS[scope]);
  if (stored !== null) return toTextSize(Number(stored));
  const percent: string | null = readStored(OLD_PERCENT_KEYS[scope]);
  if (percent !== null) {
    const old: number = toTextSize(Number(percent));
    return scope === "conversation" ? toTextSize(old + (phone ? 10 : 0)) : fromOldTerminal(old, phone);
  }
  const oldKey: string | undefined = OLD_PX_KEYS[scope];
  const oldPx: string | null = oldKey === undefined ? null : readStored(oldKey);
  return oldPx === null ? 100 : fromOldTerminal(toTextSize((Number(oldPx) / (phone ? 12 : 13)) * 100), phone);
}

export function setHostTextSize(size: number, scope: TextSizeScope): void {
  save(TEXT_SIZE_KEYS[scope], size);
}

// One step from what is in use. At a limit nothing changes.
export function stepHostTextSize(scope: TextSizeScope, phone: boolean, direction: 1 | -1): void {
  const size: number = getHostTextSize(scope, phone);
  const next: number = stepTextSize(size, direction);
  if (next !== size) setHostTextSize(next, scope);
}

// Width of Conversation's column and message box on a desktop, in px.
const CONVERSATION_WIDTH_KEY = "ccdash.conversationWidth";
export const DEFAULT_CONVERSATION_WIDTH = 820;
export const MIN_CONVERSATION_WIDTH = 360;

// A width larger than the window is kept: it comes back when there is room.
export function getHostConversationWidth(): number {
  const width = Number(readStored(CONVERSATION_WIDTH_KEY) ?? NaN);
  return Number.isFinite(width) && width >= MIN_CONVERSATION_WIDTH ? width : DEFAULT_CONVERSATION_WIDTH;
}

export function setHostConversationWidth(width: number): void {
  save(CONVERSATION_WIDTH_KEY, width);
}

// `room` is the free space, which wins when it is under the minimum.
export const clampConversationWidth = (width: number, room: number): number =>
  Math.round(Math.min(room, Math.max(MIN_CONVERSATION_WIDTH, width)));

// Desktop rail width (InstanceRail), same per-host-only pattern as text size above: instance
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

// Board is gone: a device that had chosen it drops that choice, whatever it holds.
export function removeBoardChoice(): void {
  localStorage.removeItem("ccdash.boardOrchestrators");
}
