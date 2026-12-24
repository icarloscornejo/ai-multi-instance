// Scroll of a conversation thread: follows the end only while the reader is there, keeps what they
// read in place when the content above it changes, and remembers where each instance was left. It
// also starts the motion of new rows, which only a reader at the end sees.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createReveal, motionsOf, type Reveal } from "../conversationReveal";

// Closer than this to the end still counts as reading the end.
const NEAR_END_PX = 35;
// How close to the top asks for older history.
const NEAR_TOP_PX = 200;
// How long after a release a click may still come.
const CLICK_WAIT_MS = 300;

// Where in the text the reader is, to find it again after a reflow: `part` of the way into the
// element at the top edge. `width` and `shown` are the content's width in its own px and on screen,
// `path` the child index at each step down to that element.
interface Reading {
  part: number;
  width: number;
  shown: number | undefined;
  path: number[];
}

// A live message splits its text into spans that are gone when the thread is drawn again.
const TEXT_BLOCKS = new Set(["P", "H3", "LI"]);

// Kept for the life of the page. `generation` tells a position of replaced content apart.
const positions = new Map<string, { generation: number; top: number; reading?: Reading }>();

interface Press {
  // Something was growing when it began, before the press completed it.
  wasRunning: boolean;
  // The row pressed on and where it was on screen: it stays there until the click.
  row?: HTMLElement;
  at: number;
  timer?: ReturnType<typeof setTimeout>;
}

export interface ThreadScroll {
  scroller: RefObject<HTMLDivElement>;
  content: RefObject<HTMLDivElement>;
  atEnd: boolean;
  onScroll: () => void;
  toEnd: () => void;
  follow: () => void;
  // A row is on the page for the first time under `id`; `fresh` when a live change drew it.
  enter: (id: string, node: HTMLElement, fresh: boolean) => void;
}

export function useThreadScroll(
  instanceId: string,
  generation: number,
  onNearTop: () => void,
  // The person's own movement, 0 for ours and past either end, and where it left the thread.
  onRead?: (moved: number, top: number) => void,
): ThreadScroll {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [saved] = useState(() => {
    const position = positions.get(instanceId);
    return position?.generation === generation ? position : undefined;
  });
  // Decided by scrolling only, so content taller than the margin cannot switch it off.
  const following = useRef<boolean>(saved === undefined);
  const [atEnd, setAtEnd] = useState<boolean>(saved === undefined);
  // The last scrollTop seen, ours or the person's.
  const last = useRef<number>(0);
  // A scroll up while something grew: only going down, Latest or a send undoes it.
  const stopped = useRef<boolean>(false);
  const press = useRef<Press | null>(null);
  // The rows on screen and where they were.
  const anchors = useRef<{ node: HTMLElement; top: number }[]>([]);
  const anchorScroll = useRef<number>(0);
  const reading = useRef<(Reading & { node: HTMLElement }) | null>(null);
  const [reveal] = useState<Reveal>(createReveal);
  // A row animates once: a regrouping or an older page can build it again.
  const entered = useRef(new Set<string>());

  const nearEnd = (box: HTMLElement): boolean => box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_END_PX;

  const onScreen = (node: HTMLElement, box: HTMLElement): number => node.getBoundingClientRect().top - box.getBoundingClientRect().top;
  const placeOf = (node: HTMLElement, box: HTMLElement): number => onScreen(node, box) + box.scrollTop;

  const write = (box: HTMLElement, top: number): void => {
    box.scrollTop = top;
    last.current = box.scrollTop;
  };

  const readAt = (box: HTMLElement): (Reading & { node: HTMLElement }) | null => {
    let node: HTMLElement | null = content.current;
    if (node === null) return null;
    const edge: number = box.getBoundingClientRect().top;
    const path: number[] = [];
    while (!TEXT_BLOCKS.has(node.tagName)) {
      const children = Array.from(node.children) as HTMLElement[];
      const index: number = children.findIndex((child) => {
        const rect = child.getBoundingClientRect();
        return rect.bottom > edge && rect.top < edge + 40;
      });
      if (index < 0) break;
      path.push(index);
      node = children[index]!;
    }
    const rect = node.getBoundingClientRect();
    return {
      node,
      path,
      part: rect.height > 0 ? (edge - rect.top) / rect.height : 0,
      width: content.current!.offsetWidth,
      shown: content.current!.getBoundingClientRect().width,
    };
  };

  const placeReading = (box: HTMLElement, node: HTMLElement, part: number): void => {
    const rect = node.getBoundingClientRect();
    if (rect.height > 0) write(box, box.scrollTop + onScreen(node, box) + part * rect.height);
  };

  const remember = (): void => {
    const box = scroller.current;
    if (box === null) return;
    anchors.current = Array.from(content.current?.querySelectorAll<HTMLElement>("[data-item]") ?? []).flatMap((node) => {
      const top: number = placeOf(node, box);
      return top + node.getBoundingClientRect().height > box.scrollTop && top < box.scrollTop + box.clientHeight ? [{ node, top }] : [];
    });
    anchorScroll.current = box.scrollTop;
    reading.current = readAt(box);
  };

  // A row of a block or a group closed since is stood for by what stayed on screen.
  const standIn = (node: HTMLElement): HTMLElement | undefined =>
    node.closest<HTMLElement>("[data-agent]:not([open])") ??
    (node.hidden ? node.closest("[data-group]")?.querySelectorAll<HTMLElement>("[data-item]")[0] : node);

  // The text wraps differently since the reading position was taken.
  const reflowed = (): boolean => reading.current?.node.isConnected === true && content.current?.offsetWidth !== reading.current.width;

  const place = (): void => {
    const box = scroller.current;
    // A hidden thread has nothing to place.
    if (box === null || box.clientHeight === 0) return;
    const pressed = press.current;
    if (pressed?.row?.isConnected) {
      const moved: number = onScreen(pressed.row, box) - pressed.at;
      if (moved !== 0) write(box, box.scrollTop + moved);
    } else if (following.current) {
      // Nothing is being read: a later scroll up must not be measured against an old width.
      reading.current = null;
      write(box, box.scrollHeight);
      return;
    } else if (reflowed()) {
      // Another text size or column width: the rows' tops alone would let their text move.
      placeReading(box, reading.current!.node, reading.current!.part);
    } else {
      for (const held of anchors.current) {
        const node = standIn(held.node);
        if (!node?.isConnected) continue;
        const top: number = placeOf(node, box);
        if (top !== held.top) {
          // Content that got too short has already moved scrollTop: count from where the reader was.
          const clamped: boolean = box.scrollTop + box.clientHeight >= box.scrollHeight - 1;
          write(box, (clamped ? anchorScroll.current : box.scrollTop) + top - held.top);
        }
        break;
      }
    }
    remember();
  };

  const endPress = (): void => {
    clearTimeout(press.current?.timer);
    press.current = null;
  };

  useLayoutEffect(() => {
    const box = scroller.current;
    if (saved === undefined || box === null) return;
    write(box, saved.top);
    // Left at another size or width, the same scrollTop is another passage.
    const was: Reading | undefined = saved.reading;
    const now = content.current;
    if (was === undefined || now === null || (now.offsetWidth === was.width && now.getBoundingClientRect().width === was.shown)) return;
    let node: HTMLElement | undefined = now;
    for (const index of was.path) node = node?.children[index] as HTMLElement | undefined;
    if (node !== undefined) placeReading(box, node, was.part);
  }, [saved]);
  useLayoutEffect(place);
  // Growth without a render: expanding a row, a resized window, fonts, a row coming in.
  useEffect(() => {
    const observer = new ResizeObserver(place);
    for (const node of [scroller.current, content.current]) if (node !== null) observer.observe(node);
    return () => observer.disconnect();
    // `place` only reads refs.
  }, []);

  // A press or a key completes what is coming in, and is never taken from whoever it was for.
  useEffect(() => {
    const release = (): void => {
      endPress();
      place();
    };
    const releaseIn = (ms: number): void => {
      if (press.current === null) return;
      clearTimeout(press.current.timer);
      press.current.timer = setTimeout(release, ms);
    };
    const onPress = (event: Event): void => {
      const wasRunning: boolean = reveal.running();
      endPress();
      const box = scroller.current;
      const target = event.target as HTMLElement;
      // A gap holds rows of its own, so it says nothing about what is being read.
      const inRow: boolean = box !== null && (content.current?.contains(target) ?? false) && target.querySelectorAll("[data-item]").length === 0;
      press.current = { wasRunning, row: inRow ? target : undefined, at: inRow ? onScreen(target, box!) : 0 };
      if (inRow) remember();
      reveal.complete();
      if (inRow) place();
    };
    const complete = (): void => reveal.complete();
    // Placed now, not at the resize: a scroll key moves from where the thread is when it acts.
    const onKey = (): void => {
      reveal.complete();
      place();
    };
    const onClick = (): void => releaseIn(0);
    const onUp = (): void => releaseIn(CLICK_WAIT_MS);
    // An inner scrollbar gives no pointerup.
    const onMove = (event: Event): void => {
      if ((event as PointerEvent).buttons === 0 && press.current?.timer === undefined) releaseIn(CLICK_WAIT_MS);
    };
    const listeners: [string, (event: Event) => void][] = [
      ["pointerdown", onPress],
      ["keydown", onKey],
      ["visibilitychange", complete],
      ["click", onClick],
      ["pointerup", onUp],
      ["pointercancel", onUp],
      ["pointermove", onMove],
    ];
    for (const [type, listener] of listeners) document.addEventListener(type, listener, true);
    return () => {
      for (const [type, listener] of listeners) document.removeEventListener(type, listener, true);
      endPress();
      reveal.complete();
    };
    // All of them only read refs.
  }, []);

  const onScroll = (): void => {
    const box = scroller.current;
    if (box === null) return;
    const at: number = box.scrollTop;
    let moved = 0;
    // Our own scroll decides nothing: read against a height that grew since, it would.
    if (Math.abs(at - last.current) > 1) {
      const end: number = box.scrollHeight - box.clientHeight;
      const within = (top: number): number => Math.min(Math.max(top, 0), end);
      moved = within(at) - within(last.current);
      // Exactly at the end, it is the content that got shorter.
      const away: boolean = box.scrollHeight - at - box.clientHeight > 1;
      if (at < last.current && away && (reveal.running() || press.current?.wasRunning === true)) stopped.current = true;
      else if (at > last.current) stopped.current = false;
      following.current = nearEnd(box) && !stopped.current;
      last.current = at;
      // A drag is never pulled back.
      endPress();
    }
    // Also for ours: content that shrank can leave the thread at its start.
    onRead?.(moved, at);
    setAtEnd(following.current);
    // While dragging, the scroll we wrote arrives when the text has wrapped again but before
    // the resize notice: taking the position then would lose the passage.
    if (Math.abs(box.scrollTop - last.current) <= 1 && reflowed()) place();
    else remember();
    if (following.current) positions.delete(instanceId);
    else positions.set(instanceId, { generation, top: box.scrollTop, reading: reading.current ?? undefined });
    if (!following.current && at < NEAR_TOP_PX) onNearTop();
  };

  // What is added next is scrolled to, and the focus stays where it is.
  const follow = (): void => {
    following.current = true;
    stopped.current = false;
    setAtEnd(true);
    positions.delete(instanceId);
  };

  const toEnd = (): void => {
    follow();
    const box = scroller.current;
    if (box === null) return;
    write(box, box.scrollHeight);
    // The button that called this goes away.
    box.focus();
  };

  const enter = useCallback(
    (id: string, node: HTMLElement, fresh: boolean): void => {
      if (entered.current.has(id)) return;
      entered.current.add(id);
      if (!fresh || !following.current || document.visibilityState !== "visible") return;
      if (node.hidden || node.closest("details:not([open])") !== null) return;
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      reveal.add(motionsOf(node));
    },
    [reveal],
  );

  return { scroller, content, atEnd, onScroll, toEnd, follow, enter };
}
