import { useEffect, type RefObject } from "react";

const FOCUSABLE_SELECTOR: string =
  "a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), summary, [tabindex]";

export function visibleFocusables(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) =>
      element.getAttribute("tabindex") !== "-1" &&
      (element.checkVisibility?.({ visibilityProperty: true }) ?? element.getClientRects().length > 0),
  );
}

export const precedes = (first: Node, second: Node): boolean =>
  (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

// Tab cycle of the side panel. It listens on the document because a control that unmounts or
// gets disabled drops focus to the body, out of reach of a listener on the panel itself.
export function useFocusCycle(panelRef: RefObject<HTMLElement | null>, active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const handleKeyDown = (event: KeyboardEvent): void => {
      const panel: HTMLElement | null = panelRef.current;
      if (event.key !== "Tab" || event.defaultPrevented || panel === null) return;
      // A confirm on top owns the cycle; its own trap handles Tab while focus is inside it.
      const dialog: HTMLElement | undefined = Array.from(
        document.querySelectorAll<HTMLElement>("[aria-modal]:not([data-session-panel])"),
      ).at(-1);
      const root: HTMLElement | null = dialog ?? (panel.hasAttribute("data-session-panel") ? panel : null);
      if (root === null) return;
      const current: Element = document.activeElement ?? document.body;
      const inside: boolean = current !== root && root.contains(current);
      // A button disabled while focused (a pending Detach) can keep the focus.
      if (dialog !== undefined && inside && !current.matches(":disabled")) return;
      const focusable: HTMLElement[] = visibleFocusables(root);
      const hasNext: boolean = focusable.some((element) =>
        event.shiftKey ? precedes(element, current) : precedes(current, element),
      );
      if (root.contains(current) && hasNext) return;
      event.preventDefault();
      ((event.shiftKey ? focusable.at(-1) : focusable[0]) ?? root).focus();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [panelRef, active]);
}
