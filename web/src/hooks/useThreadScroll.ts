// Scroll of a conversation thread: follows the end only while the reader is there, keeps what they
// read in place when the content above it changes, and remembers where each instance was left.
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

// How close to the end still counts as reading the end.
const NEAR_END_PX = 80;
// How close to the top asks for older history.
const NEAR_TOP_PX = 200;

// Kept for the life of the page. `generation` tells a position of replaced content apart.
const positions = new Map<string, { generation: number; top: number }>();

export interface ThreadScroll {
  scroller: RefObject<HTMLDivElement>;
  content: RefObject<HTMLDivElement>;
  atEnd: boolean;
  onScroll: () => void;
  toEnd: () => void;
  follow: () => void;
}

export function useThreadScroll(instanceId: string, generation: number, onNearTop: () => void): ThreadScroll {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [saved] = useState(() => {
    const position = positions.get(instanceId);
    return position?.generation === generation ? position : undefined;
  });
  // Decided by scrolling only, so content taller than the margin cannot switch it off.
  const following = useRef<boolean>(saved === undefined);
  const [atEnd, setAtEnd] = useState<boolean>(saved === undefined);
  // The first message on screen and where it was.
  const anchor = useRef<{ node: HTMLElement; top: number; scroll: number } | null>(null);

  const nearEnd = (box: HTMLElement): boolean => box.scrollHeight - box.scrollTop - box.clientHeight <= NEAR_END_PX;

  const remember = (): void => {
    const box = scroller.current;
    if (box === null) return;
    const node = Array.from(content.current?.querySelectorAll<HTMLElement>("[data-item]") ?? []).find(
      (item) => item.offsetTop + item.offsetHeight > box.scrollTop,
    );
    anchor.current = node === undefined ? null : { node, top: node.offsetTop, scroll: box.scrollTop };
  };

  const place = (): void => {
    const box = scroller.current;
    // A hidden thread has nothing to place.
    if (box === null || box.clientHeight === 0) return;
    const held = anchor.current;
    // A row folded into its group is stood for by the group's button.
    const node = held?.node.hidden ? held.node.closest("[data-group]")?.querySelector<HTMLElement>("[data-item]") : held?.node;
    if (following.current) box.scrollTop = box.scrollHeight;
    else if (held && node?.isConnected && node.offsetTop !== held.top) {
      // Content that got too short has already moved scrollTop: count from where the reader was.
      const clamped: boolean = box.scrollTop + box.clientHeight >= box.scrollHeight - 1;
      box.scrollTop = (clamped ? held.scroll : box.scrollTop) + node.offsetTop - held.top;
    }
    remember();
  };

  useLayoutEffect(() => {
    if (saved !== undefined && scroller.current !== null) scroller.current.scrollTop = saved.top;
  }, [saved]);
  useLayoutEffect(place);
  // Growth without a render: expanding a row, a resized window, fonts.
  useEffect(() => {
    const observer = new ResizeObserver(place);
    for (const node of [scroller.current, content.current]) if (node !== null) observer.observe(node);
    return () => observer.disconnect();
    // `place` only reads refs.
  }, []);

  const onScroll = (): void => {
    const box = scroller.current;
    if (box === null) return;
    following.current = nearEnd(box);
    setAtEnd(following.current);
    if (following.current) positions.delete(instanceId);
    else positions.set(instanceId, { generation, top: box.scrollTop });
    remember();
    if (!following.current && box.scrollTop < NEAR_TOP_PX) onNearTop();
  };

  const toEnd = (): void => {
    following.current = true;
    setAtEnd(true);
    positions.delete(instanceId);
    const box = scroller.current;
    if (box === null) return;
    box.scrollTop = box.scrollHeight;
    // The button that called this goes away.
    box.focus();
  };

  // What is added next is scrolled to, and the focus stays where it is.
  const follow = (): void => {
    following.current = true;
    setAtEnd(true);
    positions.delete(instanceId);
  };

  return { scroller, content, atEnd, onScroll, toEnd, follow };
}
