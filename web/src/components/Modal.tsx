import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { IconButton } from "./primitives";

// Tracks nested modals/sheets so Escape closes only the topmost one instead of the whole stack
const openModalCloseHandlers: (() => void)[] = [];

// Stable no-op so a non-dismissable Modal still occupies the Escape stack (keeping a modal
// underneath it from catching Escape) without doing anything when Escape is pressed.
const NOOP = (): void => {};

const FOCUSABLE_SELECTOR: string =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Update opened as an overlay leaves the terminal mounted and connected behind it (see
// App.tsx/TerminalView.tsx comments on why it can't unmount). xterm listens for keydown on its
// own textarea regardless of the modal's z-index, so without this a keystroke meant for the
// modal would still execute in the covered terminal. Moving DOM focus into the modal and
// trapping Tab there is what actually stops that, not the overlay's z-index (which only blocks
// pointer/touch, already covered by the opaque full-screen backdrop). Shared by Modal and
// BottomSheet so every overlay in the app gets this for free.
export function useFocusTrap(containerRef: RefObject<HTMLElement | null>): void {
  // Read during render: React's autoFocus runs before effects, so by the time the effect runs
  // focus may already be inside the dialog and the real opener is gone from activeElement.
  const renderOpenerRef = useRef<HTMLElement | null>(document.activeElement as HTMLElement | null);
  useEffect(() => {
    const container = containerRef.current;
    if (container === null) {
      return;
    }
    const activeAtMount = document.activeElement as HTMLElement | null;
    const focusStartedInside: boolean = activeAtMount !== null && container.contains(activeAtMount);
    // Outside the dialog it is read here, not at render: a sheet that closed in the same update
    // has refocused its own opener by now, while its removed item was still active at render.
    const previouslyFocused: HTMLElement | null = focusStartedInside ? renderOpenerRef.current : activeAtMount;
    if (!focusStartedInside) {
      previouslyFocused?.blur();
      // V4 opens a dialog on its close button, even when header actions come before it. A sheet
      // has none and starts on its first control.
      const initial: HTMLElement | null =
        container.querySelector<HTMLElement>("[data-modal-close]") ??
        container.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      (initial ?? container).focus();
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Tab") {
        return;
      }
      const focusable = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    container.addEventListener("keydown", handleKeyDown);

    return () => {
      container.removeEventListener("keydown", handleKeyDown);
      // Deliberately re-focus rather than relying on the terminal's own visibility effect:
      // that effect only fires when `visible` transitions, not when an overlay closes on top
      // of an already-visible terminal.
      if (previouslyFocused !== null && document.contains(previouslyFocused)) {
        previouslyFocused.focus();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

// Shared by Modal and BottomSheet so a sheet opened on top of a modal (or vice versa)
// still closes in the right order on Escape
export function useModalEscapeStack(onClose: () => void): void {
  // One stack entry per mounted modal, in mount order. Re-registering when onClose changes
  // identity would move a parent (Update) above the modal it renders (Reset) on any re-render.
  const latestOnCloseRef = useRef<() => void>(onClose);
  // Layout effect, not a render write, and declared before the registering effect so it runs first.
  useLayoutEffect(() => {
    latestOnCloseRef.current = onClose;
  });

  useEffect(() => {
    const entry = (): void => latestOnCloseRef.current();
    openModalCloseHandlers.push(entry);
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && openModalCloseHandlers[openModalCloseHandlers.length - 1] === entry) {
        entry();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      const index: number = openModalCloseHandlers.lastIndexOf(entry);
      if (index !== -1) {
        openModalCloseHandlers.splice(index, 1);
      }
    };
  }, []);
}

interface ModalProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  widthClassName?: string;
  // Extra controls next to the title (e.g. UpdateScreen's "check again" icon button), rendered
  // right-aligned in the header row instead of forcing callers to duplicate the dialog shell
  // just to add one.
  headerActions?: ReactNode;
  // When false, Escape and a backdrop click do NOT close the modal. NewInstanceModal sets
  // this while a launch is streaming so the progress log the user asked for is not dismissed
  // mid-flight. The server-side work does not depend on the modal staying open; this is
  // purely so the trace stays visible.
  dismissable?: boolean;
  // Action row pinned under the scrolling body, like V4's modal foot.
  footer?: ReactNode;
}

export function Modal({
  title,
  onClose,
  children,
  widthClassName = "w-[540px]",
  headerActions,
  dismissable = true,
  footer,
}: ModalProps) {
  useModalEscapeStack(dismissable ? onClose : NOOP);
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef);

  return (
    <div
      // A dialog opened from inside another one dims for both, so the backdrops never stack.
      data-modal-overlay=""
      className="fixed inset-0 z-50 flex items-center justify-center bg-overlay has-[[data-modal-overlay]]:bg-transparent"
      onMouseDown={(event) => {
        if (dismissable && event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className={`flex ${widthClassName} max-w-[calc(100vw-32px)] max-h-[90dvh] flex-col overflow-hidden rounded-[16px] border border-border-strong bg-surface shadow-modal outline-none`}
      >
        {/* The min height keeps the V4 header when a dialog cannot be dismissed and has no button. */}
        <div className="flex min-h-[69px] items-center gap-[12px] border-b border-border px-[20px] py-[17px]">
          <h2 className="flex-1 text-[16px] font-[650] leading-[normal] tracking-[-.02em] text-txt-bright">{title}</h2>
          {headerActions}
          {dismissable && (
            <IconButton
              label="Close dialog"
              data-modal-close=""
              onClick={onClose}
              className="!border-transparent !bg-transparent"
            >
              ✕
            </IconButton>
          )}
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-[14px] overflow-y-auto p-[20px]">{children}</div>
        {footer !== undefined && (
          <div className="flex justify-end gap-[8px] border-t border-border px-[20px] py-[14px]">{footer}</div>
        )}
      </div>
    </div>
  );
}
