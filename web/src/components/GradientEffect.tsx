import { useEffect, useRef } from "react";

const RAMP: string = " .:-=+*#%@";
// Luma of the five Snow country stops (index.css --gradient-snow-country), top to bottom.
const STOP_LUMA: readonly number[] = [218, 204, 161, 96, 42];
const CELL_WIDTH: number = 8;
const CELL_HEIGHT: number = 11;

export function asciiGlyph(lightness: number): string {
  return RAMP[Math.round(Math.min(1, Math.max(0, lightness)) * (RAMP.length - 1))];
}

function lightnessAt(position: number): number {
  const scaled: number = position * (STOP_LUMA.length - 1);
  const index: number = Math.min(STOP_LUMA.length - 2, Math.floor(scaled));
  const luma: number = STOP_LUMA[index] + (STOP_LUMA[index + 1] - STOP_LUMA[index]) * (scaled - index);
  return (luma - STOP_LUMA[STOP_LUMA.length - 1]) / (STOP_LUMA[0] - STOP_LUMA[STOP_LUMA.length - 1]);
}

function draw(canvas: HTMLCanvasElement, width: number, height: number): void {
  const context: CanvasRenderingContext2D | null = canvas.getContext("2d");
  if (context === null) return;
  const ratio: number = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  context.scale(ratio, ratio);
  // A system font on purpose: no webfont load to wait for, so one draw is enough.
  context.font = "10px ui-monospace, Menlo, monospace";
  context.textBaseline = "top";
  context.fillStyle = "rgba(255, 255, 255, 0.55)";
  for (let y = 0; y < height; y += CELL_HEIGHT) {
    const lightness: number = lightnessAt(y / height);
    for (let x = 0; x < width; x += CELL_WIDTH) {
      // Deterministic noise, so neighbouring glyphs mix as in the reference and never change.
      const hash: number = Math.abs(Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1;
      const noise: number = (hash - 0.5) * 0.2;
      context.fillText(asciiGlyph(lightness + noise), x, y);
    }
  }
}

// Snow country's ascii layer: static, redrawn only when its box changes size. CSS hides it in
// every other theme, which reports 0x0, so switching back draws again.
export function GradientEffect() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    let drawnSize: string = "";
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      const size: string = width === 0 || height === 0 ? "" : `${width}x${height}`;
      if (size !== "" && size !== drawnSize) draw(canvas, width, height);
      drawnSize = size;
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  return <canvas ref={canvasRef} aria-hidden="true" className="gradient-effect" />;
}
