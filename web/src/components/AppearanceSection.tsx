import { useState } from "react";
import { getHostDefaultView, setHostDefaultView, type PreferredView } from "../hostPrefs";
import { THEME_LABELS, getMonoFont, setMonoFont, type MonoFont, type ThemePreference } from "../theme";

const FONT_LABELS: Record<MonoFont, string> = { jetbrains: "JetBrains Mono", system: "System mono" };
const VIEW_LABELS: Record<PreferredView, string> = { terminal: "Terminal", conversation: "Conversation" };

interface ChoiceGroupProps<Value extends string> {
  legend: string;
  labels: Record<Value, string>;
  selected: string;
  onSelect: (value: Value) => void;
  panelClassName: string;
}

function ChoiceGroup<Value extends string>({ legend, labels, selected, onSelect, panelClassName }: ChoiceGroupProps<Value>) {
  return (
    <fieldset className="min-w-0">
      <legend className="mb-[6px] text-[13px] font-[650] text-txt-bright">{legend}</legend>
      <div className={panelClassName}>
        {(Object.keys(labels) as Value[]).map((value) => (
          <label key={value} className="flex items-center justify-between gap-[8px] text-[13px] text-txt-primary">
            {labels[value]}
            <input
              type="radio"
              name={legend}
              className="h-[18px] w-[18px] shrink-0 accent-ink"
              checked={selected === value}
              onChange={() => onSelect(value)}
            />
          </label>
        ))}
      </div>
    </fieldset>
  );
}

interface AppearanceSectionProps {
  themePreference: ThemePreference;
  onThemeChange: (preference: ThemePreference) => void;
  panelClassName: string;
}

// Applied at once and saved per device: Cancel does not revert it.
export function AppearanceSection({ themePreference, onThemeChange, panelClassName }: AppearanceSectionProps) {
  const [font, setFont] = useState<MonoFont>(getMonoFont);
  const [defaultView, setDefaultView] = useState<PreferredView>(getHostDefaultView);

  return (
    <section className="flex flex-col gap-[10px]">
      <h2 className="text-[16px] font-[650] tracking-[-.02em] text-txt-bright">Appearance</h2>
      <p className="text-[12px] leading-[1.5] text-txt-secondary">
        Applies at once, per device. The mono font is for interface text such as times, tokens and branches.
      </p>
      <ChoiceGroup legend="Theme" labels={THEME_LABELS} selected={themePreference} onSelect={onThemeChange} panelClassName={panelClassName} />
      <ChoiceGroup
        legend="Mono font"
        labels={FONT_LABELS}
        selected={font}
        onSelect={(value) => {
          setFont(value);
          setMonoFont(value);
        }}
        panelClassName={panelClassName}
      />
      <ChoiceGroup
        legend="Default session view"
        labels={VIEW_LABELS}
        selected={defaultView}
        onSelect={(value) => {
          setDefaultView(value);
          setHostDefaultView(value);
        }}
        panelClassName={panelClassName}
      />
      <p className="text-[12px] leading-[1.5] text-txt-secondary">
        For sessions where you have not picked a view yet. Phones always show the terminal.
      </p>
    </section>
  );
}
