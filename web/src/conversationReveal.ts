// How new rows of a conversation come in. The page already holds them whole: this is only motion
// over them, so nothing is ever withheld.

const GAP_MS = 60;
const MAX_WAITING = 5;
const LATE_MS = 500;

export interface Reveal {
  // One row's motions: they wait their turn.
  add(motions: Animation[]): void;
  // Everything shown and waiting is completed, in order, now.
  complete(): void;
  running(): boolean;
}

export function createReveal(): Reveal {
  let waiting: { motions: Animation[]; at: number }[] = [];
  let shown: Animation[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let nextAt: number = 0;

  const complete = (): void => {
    clearTimeout(timer);
    timer = undefined;
    for (const motion of [...shown, ...waiting.flatMap((row) => row.motions)]) motion.finish();
    shown = [];
    waiting = [];
  };

  const pump = (): void => {
    if (waiting.length === 0) return;
    const now: number = performance.now();
    if (waiting.length > MAX_WAITING || now - waiting[0].at >= LATE_MS) return complete();
    if (now >= nextAt) {
      const { motions } = waiting.shift()!;
      for (const motion of motions) motion.play();
      shown.push(...motions);
      nextAt = now + GAP_MS;
    }
    if (waiting.length > 0 && timer === undefined)
      timer = setTimeout(() => {
        timer = undefined;
        pump();
      }, nextAt - now);
  };

  return {
    add(motions) {
      shown = shown.filter((motion) => motion.playState !== "finished");
      waiting.push({ motions, at: performance.now() });
      pump();
    },
    complete,
    running: () => waiting.length > 0 || shown.some((motion) => motion.playState !== "finished"),
  };
}

const GROW_MS = 180;
const WORD_MS = 120;
// The longest a text takes to start its last word, which keeps it under a second.
const WORDS_MS = 850;
const WORD_STEP_MS = 32;

// The motions of one row, paused at their first frame.
// shortcut: a partial message replaced by another shows at once; fade it when a provider sends them.
export function motionsOf(node: HTMLElement): Animation[] {
  const words = Array.from(node.querySelectorAll<HTMLElement>("[data-word]"));
  // Only the vertical axis: the icons of the rail sit left of their row.
  const height: number = node.offsetHeight;
  node.style.overflowY = "clip";
  const grow: Animation = node.animate([{ height: "0px" }, { height: `${height}px` }], {
    duration: GROW_MS,
    easing: "ease-out",
    fill: "backwards",
  });
  grow.onfinish = () => {
    node.style.overflowY = "";
  };
  const step: number = Math.min(WORD_STEP_MS, WORDS_MS / words.length);
  const rest: Animation[] =
    words.length > 0
      ? words.map((word, index) => word.animate([{ opacity: 0 }, { opacity: 1 }], { duration: WORD_MS, delay: index * step, fill: "backwards" }))
      : [
          node.animate(
            [
              { opacity: 0, transform: "translateY(4px)" },
              { opacity: 1, transform: "none" },
            ],
            { duration: GROW_MS, fill: "backwards" },
          ),
        ];
  const motions: Animation[] = [grow, ...rest];
  for (const motion of motions) motion.pause();
  return motions;
}
