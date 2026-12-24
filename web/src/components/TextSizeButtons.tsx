// Smaller, percent and bigger, for the size of one scope.
import { MAX_TEXT_SIZE, MIN_TEXT_SIZE, setHostTextSize, stepHostTextSize, type TextSizeScope } from "../hostPrefs";
import { useTextSize } from "../hooks/useHostPrefs";

// What 100% is for a phone's terminal; on desktop it is the session's own fontSize.
export const MOBILE_DEFAULT_FONT_SIZE = 12;

interface TextSizeButtonsProps {
  scope: TextSizeScope;
  // What 100% means for a terminal, in px.
  basePx: number;
  // Shows the percent between the buttons; pressing it returns to 100%.
  percent?: boolean;
  // Replaces the default look of each button.
  className?: string;
}

// The default look is the phone's row under the terminal.
export function TextSizeButtons({
  scope,
  basePx,
  percent = false,
  className = "h-[36px] w-[36px] rounded-[9px] border border-border-strong bg-surface text-[11px] font-normal text-txt-primary hover:bg-soft",
}: TextSizeButtonsProps) {
  const size: number = useTextSize(scope, basePx);
  const button = (direction: 1 | -1) => {
    // Not the native attribute: a disabled button would drop the focus and close the phone keyboard.
    const atLimit: boolean = size === (direction === 1 ? MAX_TEXT_SIZE : MIN_TEXT_SIZE);
    const verb: string = direction === 1 ? "Increase" : "Decrease";
    return (
      <button
        type="button"
        // Keeps focus where it is, so the phone keyboard does not close.
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => stepHostTextSize(scope, basePx, direction)}
        aria-label={`${verb} text size`}
        aria-disabled={atLimit || undefined}
        title={`${verb} text size${scope === "conversation" ? "" : ` (Cmd ${direction === 1 ? "+" : "-"})`}`}
        className={`${className} ${atLimit ? "opacity-40" : ""}`}
      >
        {direction === 1 ? "A+" : "A−"}
      </button>
    );
  };
  return (
    <>
      {button(-1)}
      {percent && (
        <button
          type="button"
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => setHostTextSize(100, scope)}
          aria-label={`${size}%, reset text size`}
          title="Reset text size"
          className={`${className} !w-[46px] tabular-nums`}
        >
          {size}%
        </button>
      )}
      {button(1)}
    </>
  );
}
