// What /model, /resume, /permissions and /config open inside Conversation: rows that each send one
// line, or the present state, which is changed in Terminal. A change is claimed only once checked.
import { useEffect, useState, type ReactNode } from "react";
import { parseConversationReceipt } from "../../../server/src/conversationContract";
import { panelChoice, type CommandPanel } from "../../../server/src/slashCommands";
import { api } from "../api";
import { newActionId } from "../conversationOutbox";
import type { Refusal } from "../conversationView";
import { Button } from "./primitives";

// The status line can spend 10 s on a usage request before it writes the new model.
const CHECK_LOOKS = 15;
const CHECK_MS = 1000;

const TITLES: Record<string, string> = {
  "/model": "Model",
  "/resume": "Resume a conversation",
  "/permissions": "Permissions",
  "/config": "Settings",
};
const NOTES: Record<string, string> = {
  "/model": "The model picked here is also the default for new sessions, and the next answer reads the whole conversation again.",
  "/resume": "Conversations open somewhere else are not listed.",
  "/permissions": "Change them in Terminal. Managed rules, launch flags and rules allowed for this session are not listed.",
  "/config": "Change them in Terminal. Managed settings, launch flags and .claude.json are not listed.",
};

export async function checkModel(
  line: string,
  load: () => Promise<CommandPanel | undefined>,
  sleep: (ms: number) => Promise<void>,
): Promise<{ done: boolean; text: string }> {
  for (let look = 0; look < CHECK_LOOKS; look += 1) {
    await sleep(CHECK_MS);
    const found = (await load().catch(() => undefined))?.options?.find((option) => option.line === line && option.current);
    if (found) return { done: true, text: `Now using ${found.label}.` };
  }
  return { done: false, text: "MI could not confirm the change. Check the model in Terminal." };
}

// Why the line of a row changed nothing, undefined once it was typed or confirmed.
export function choiceRefusal(answer: unknown): Refusal | undefined {
  const parsed = parseConversationReceipt(answer);
  const state: string | undefined = parsed.ok ? parsed.value.state : undefined;
  if (state === "dispatched" || state === "confirmed") return undefined;
  const code: string | undefined = parsed.ok ? parsed.value.error?.code : undefined;
  const detail: string = (parsed.ok && parsed.value.error?.message) || "Check the terminal before choosing again.";
  const refused: boolean = state === "failed";
  // These two come after typing: the line was sent and nothing changed.
  const undone: boolean = code === "resume-asked" || code === "resume-refused";
  return { refused, detail, title: undone ? "Not resumed" : refused ? "Not sent" : "It may have been sent" };
}

interface ViewProps {
  name: string;
  panel: CommandPanel | undefined;
  // Rows wait while the agent cannot take a line; the state can still be read.
  off: boolean;
  status?: string;
  onChoose: (line: string) => void;
  onOpenTerminal?: () => void;
  onClose: () => void;
}

export function CommandPanelView({ name, panel, off, status, onChoose, onOpenTerminal, onClose }: ViewProps): ReactNode {
  const title: string = TITLES[name] ?? name;
  const readOnly: boolean = name === "/permissions" || name === "/config";
  const groups: string[] = [...new Set((panel?.facts ?? []).map((fact) => fact.group))];
  return (
    <div role="group" aria-label={title} className="flex flex-col gap-[4px] rounded-[15px] border border-line2 bg-panel2 p-[10px] text-[13px]">
      <div className="flex items-center gap-[8px]">
        <strong className="min-w-0 flex-1 text-txt-primary">
          {title}
          {panel?.present !== undefined && <span className="font-normal text-txt-secondary">{` · now ${panel.present}`}</span>}
        </strong>
        {onOpenTerminal && <Button onClick={onOpenTerminal}>Open Terminal</Button>}
        <Button onClick={onClose}>Close</Button>
      </div>
      <div className="max-h-[220px] overflow-auto" tabIndex={0}>
        {panel === undefined && <p className="text-txt-secondary">Loading…</p>}
        {panel?.options?.length === 0 && <p className="text-txt-secondary">Nothing to choose here.</p>}
        {panel?.options?.map((option) => (
          <button
            key={option.line}
            type="button"
            aria-current={option.current ? "true" : undefined}
            disabled={off || option.current}
            onClick={() => onChoose(option.line)}
            className="flex w-full items-center gap-[10px] rounded-md px-[10px] py-[6px] text-left text-txt-primary enabled:cursor-pointer enabled:hover:bg-panel3 pointer-coarse:min-h-[var(--convo-touch,44px)]"
          >
            <span className="min-w-0 flex-1 truncate">{option.label}</span>
            {option.current && <span className="flex-none text-[12px] text-txt-secondary">Now</span>}
          </button>
        ))}
        {readOnly && panel !== undefined && groups.length === 0 && <p className="text-txt-secondary">Nothing set in the files MI can read.</p>}
        {groups.map((group) => (
          <dl key={group} className="px-[10px] py-[4px]">
            <dt className="text-[12px] text-txt-secondary">{group}</dt>
            {panel!.facts!.filter((fact) => fact.group === group).map((fact, index) => (
              <dd key={index} className="flex flex-wrap gap-x-[10px] break-all text-txt-primary">
                <span className="min-w-0 flex-[1_1_180px]">{fact.value === "" ? fact.label : `${fact.label}: ${fact.value}`}</span>
                <span className="text-[12px] text-txt-secondary">{fact.file}</span>
              </dd>
            ))}
          </dl>
        ))}
      </div>
      <p role="status" className="text-txt-primary empty:hidden">{status}</p>
      <p className="text-[12px] text-txt-secondary">{NOTES[name]}</p>
    </div>
  );
}

interface CommandProps {
  instanceId: string;
  conversationKey: string;
  name: string;
  off: boolean;
  onOpenTerminal?: () => void;
  onResult: (refusal: Refusal | undefined) => void;
  onClose: () => void;
}

export function ConversationCommand({ instanceId, conversationKey, name, off, onOpenTerminal, onResult, onClose }: CommandProps): ReactNode {
  const [panel, setPanel] = useState<CommandPanel>();
  const [status, setStatus] = useState<string>();
  const [choosing, setChoosing] = useState(false);
  const load = (): Promise<CommandPanel> => api.getCommandPanel(instanceId, name.slice(1));

  useEffect(() => {
    let gone = false;
    void load()
      .then((answer) => !gone && setPanel(answer))
      .catch(() => !gone && setStatus("MI could not read this. Use the Terminal view."));
    return () => void (gone = true);
  }, [instanceId, name]);

  // Escape closes the panel and nothing behind it; nothing was typed for it.
  useEffect(() => {
    const leave = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.repeat) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", leave, true);
    return () => window.removeEventListener("keydown", leave, true);
  }, [onClose]);

  const choose = async (line: string): Promise<void> => {
    setChoosing(true);
    onResult(undefined);
    setStatus(panelChoice(line)?.kind === "resume" ? "Resuming…" : "Changing…");
    const answer: unknown = await api
      .sendConversationMessage(instanceId, { actionId: newActionId(), conversationKey, text: line })
      .catch(() => undefined);
    const refusal: Refusal | undefined = choiceRefusal(answer);
    if (refusal !== undefined) {
      setStatus(undefined);
      setChoosing(false);
      return onResult(refusal);
    }
    // The tab follows the opened conversation on its own.
    if (panelChoice(line)?.kind === "resume") return onClose();
    const checked = await checkModel(line, load, (ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    setStatus(checked.text);
    setPanel(await load().catch(() => panel));
    setChoosing(false);
  };

  return (
    <CommandPanelView
      name={name}
      panel={panel}
      off={off || choosing}
      status={status}
      onChoose={(line) => void choose(line)}
      onOpenTerminal={onOpenTerminal}
      onClose={onClose}
    />
  );
}
