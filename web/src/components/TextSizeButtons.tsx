// Smaller, percent and bigger, for the size of one scope.
import { MAX_TEXT_SIZE, MIN_TEXT_SIZE, setHostTextSize, stepHostTextSize, type TextSizeScope } from "../hostPrefs";
import { useTextSize } from "../hooks/useHostPrefs";

// What 100% is for a phone's terminal; on desktop it is the session's own fontSize.
export const MOBILE_DEFAULT_FONT_SIZE = 12;

// The side panel's terminal ("panel") keeps the plain name: the bar may be on screen beside it.
const TEXT_NAMES: Record<TextSizeScope, string> = { main: "Terminal text", conversation: "Conversation text", panel: "Text" };

interface TextSizeButtonsProps {
  scope: TextSizeScope;
  // What 100% means for a terminal, in px.
  basePx: number;
  // Shows the percent between the buttons; pressing it returns to 100%.
  percent?: boolean;
  // Shows the name of the text before the buttons, with this look.
  labelClassName?: string;
  // Replaces the default look of each button.
  className?: string;
}

// The default look is the phone's row under the terminal.
export function TextSizeButtons({
  scope,
  basePx,
  percent = false,
  labelClassName,
  className = "h-[36px] w-[36px] rounded-[9px] border border-border-strong bg-surface text-[11px] font-normal text-txt-primary hover:bg-soft",
}: TextSizeButtonsProps) {
  const size: number = useTextSize(scope, basePx);
  const sizeName: string = `${TEXT_NAMES[scope].toLowerCase()} size`;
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
        aria-label={`${verb} ${sizeName}`}
        aria-disabled={atLimit || undefined}
        title={`${verb} ${sizeName}${scope === "conversation" ? "" : ` (Cmd ${direction === 1 ? "+" : "-"})`}`}
        className={`${className} ${atLimit ? "opacity-40" : ""}`}
      >
        {direction === 1 ? "A+" : "A−"}
      </button>
    );
  };
  return (
    <>
      {labelClassName !== undefined && <span className={labelClassName}>{TEXT_NAMES[scope]}</span>}
      {button(-1)}
      {percent && (
        <button
          type="button"
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => setHostTextSize(100, scope)}
          aria-label={`${size}%, reset ${sizeName}`}
          title={`Reset ${sizeName}`}
          className={`${className} !w-[46px] tabular-nums`}
        >
          {size}%
        </button>
      )}
      {button(1)}
    </>
  );
}
