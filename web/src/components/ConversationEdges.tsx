// The two edges of Conversation's column. Dragging either one moves both, for the thread and the
// message box. It goes inside a `relative` wrapper as wide as the column, whose parent has 20 px
// of side padding.
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import {
  clampConversationWidth,
  DEFAULT_CONVERSATION_WIDTH,
  MIN_CONVERSATION_WIDTH,
  setHostConversationWidth,
} from "../hostPrefs";
import { useConversationWidth } from "../hooks/useHostPrefs";

// What one press of an arrow adds to the width.
const KEY_STEP_PX = 20;

interface Drag {
  x: number;
  side: 1 | -1;
  start: number;
  width: number;
}

export function ConversationEdges() {
  const saved: number = useConversationWidth();
  const root = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(0);
  const drag = useRef<Drag | null>(null);
  const [dragged, setDragged] = useState<number | null>(null);

  useEffect(() => {
    // Not there in the unit tests' DOM.
    const holder: HTMLElement | null | undefined = root.current?.parentElement?.parentElement;
    if (!holder) return;
    const measure = (): void => {
      // A hidden thread says nothing about the room.
      if (holder.clientWidth > 40) setRoom(holder.clientWidth - 40);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(holder);
    return () => observer.disconnect();
  }, []);

  // Removed mid-drag (the first message arrives, another session), no release is ever seen.
  useEffect(
    () => () => {
      const held: Drag | null = drag.current;
      if (held !== null && held.width !== held.start) setHostConversationWidth(held.width);
    },
    [],
  );

  const free: number = room || saved;
  const shown: number = Math.min(saved, free);
  // Written on the panel itself while dragging: rendering a long thread on each move is slow.
  const paint = (width: number): void => root.current?.closest<HTMLElement>('[role="tabpanel"]')?.style.setProperty("--convo-width", `${width}px`);
  // Saved only when what is on screen changed, so a click does not lose a larger saved width.
  const commit = (width: number, from: number): void => {
    if (width === from) paint(saved);
    else {
      paint(width);
      setHostConversationWidth(width);
    }
  };

  const edge = (side: 1 | -1) => {
    const name: string = side === 1 ? "right" : "left";
    return (
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={`Conversation width, ${name} edge`}
        aria-valuemin={Math.min(MIN_CONVERSATION_WIDTH, free)}
        aria-valuemax={free}
        aria-valuenow={dragged ?? shown}
        aria-valuetext={`${dragged ?? shown} px`}
        tabIndex={0}
        onPointerDown={(event: PointerEvent<HTMLDivElement>) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { x: event.clientX, side, start: shown, width: shown };
        }}
        onPointerMove={(event: PointerEvent<HTMLDivElement>) => {
          const held: Drag | null = drag.current;
          if (held === null) return;
          held.width = clampConversationWidth(held.start + 2 * (event.clientX - held.x) * held.side, free);
          paint(held.width);
          setDragged(held.width);
        }}
        // Both a release and a cancel end here.
        onLostPointerCapture={() => {
          const held: Drag | null = drag.current;
          drag.current = null;
          setDragged(null);
          if (held !== null) commit(held.width, held.start);
        }}
        onDoubleClick={() => commit(DEFAULT_CONVERSATION_WIDTH, saved)}
        onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          const grow: number = (event.key === "ArrowRight" ? 1 : -1) * side;
          commit(clampConversationWidth(shown + grow * KEY_STEP_PX, free), shown);
        }}
        className={`group pointer-events-auto absolute inset-y-0 w-[20px] cursor-ew-resize touch-none select-none outline-none ${side === 1 ? "-right-[20px]" : "-left-[20px]"}`}
      >
        <div
          className={`sticky top-[calc(50%-27px)] mx-auto h-[54px] w-[4px] rounded-full group-hover:bg-accent group-focus-visible:bg-accent group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-status-info ${dragged === null ? "bg-border-strong" : "bg-accent"}`}
        />
      </div>
    );
  };

  return (
    <div ref={root} className="pointer-events-none absolute inset-0">
      {/* Takes no room, and stays at the top of the view wherever the reader is. */}
      {dragged !== null && (
        <div aria-hidden="true" className="sticky top-[10px] z-10 mx-auto w-fit rounded-full bg-accent px-[10px] py-[2px] text-[12px] font-semibold tabular-nums text-on-accent">
          {dragged} px
        </div>
      )}
      {edge(-1)}
      {edge(1)}
    </div>
  );
}
