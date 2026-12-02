import { useEffect, useRef, useState } from "react";
import { buildCards, buildColumns, hasStages, STATUS_WORDS, type BoardCard, type BoardFilter } from "../boardModel";
import { useBoardData, useTicketQueue } from "../hooks/useBoardData";
import { formatWaited, type Need } from "../needsYou";
import { queueStatus, type QueueRow } from "../ticketQueueModel";
import type { AgentStatesResponse, Instance, LiveStatus } from "../types";
import { inputClassName, statusTone, type StatusKind } from "../ui";
import { NeedList } from "./NeedsYou";
import { Button, SectionHeader, SegmentedControl } from "./primitives";

export const isStopped = (liveStatus: LiveStatus | null): boolean =>
  liveStatus !== null && !liveStatus.unreachable && !liveStatus.available && liveStatus.reason === "no-agent";

interface BoardProps {
  orchestrator: Instance;
  instances: Instance[];
  entries: AgentStatesResponse;
  needs: Need[];
  // The orchestrator's own, polled by the caller.
  liveStatus: LiveStatus | null;
  onOpen: (instanceId: string) => void;
  onOpenTerminal: () => void;
  onRestart: () => void;
  restarting: boolean;
  // Absent until there is a history view to open.
  onOpenHistory?: () => void;
}

function cardTime(card: BoardCard): string {
  if (card.at === null) return "";
  return card.instanceId === null
    ? new Date(card.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : formatWaited(card.at, Date.now());
}

function Card({ card, onOpen }: { card: BoardCard; onOpen: (instanceId: string) => void }) {
  // Completed and Closed are neutral or green; Failed red. "no status" stays neutral.
  const tone: string = statusTone(card.word.toLowerCase() as StatusKind);
  const body = (
    <>
      <strong className="break-words text-[13px] text-txt-bright">{card.title}</strong>
      <span className="break-all text-[11px] text-txt-secondary">{card.repo}</span>
      <span className="flex flex-wrap items-center gap-x-[9px] text-[11px]">
        <span className={`font-semibold ${tone === "text-txt-dim" ? "text-txt-secondary" : tone}`}>{card.word}</span>
        <span className="font-mono text-txt-secondary">{cardTime(card)}</span>
        {card.cost !== null && <span className="font-mono text-txt-secondary">{card.cost}</span>}
      </span>
    </>
  );
  const className = "flex w-full flex-col items-start gap-[6px] rounded-md border border-line bg-surface p-[11px] text-left";
  const instanceId: string | null = card.instanceId;
  return instanceId === null ? (
    <div data-board-card="" className={className}>
      {body}
    </div>
  ) : (
    <button type="button" data-board-card="" className={`${className} hover:bg-raised`} onClick={() => onOpen(instanceId)}>
      {body}
    </button>
  );
}

// Read only: the row is a link to Jira and there is nothing else to do with it here.
function JiraQueueRow({ row }: { row: QueueRow }) {
  return (
    <a
      href={row.url}
      target="_blank"
      rel="noopener noreferrer"
      className="flex flex-col items-start gap-[6px] rounded-md border border-line bg-surface p-[11px] hover:bg-raised"
    >
      <strong className="break-all text-[13px] text-txt-bright">{row.key}</strong>
      <span className="break-words text-[12px] text-txt-secondary">{row.summary}</span>
      <span className="text-[11px] font-semibold text-txt-secondary">{row.state}</span>
      {row.detail !== null && <span className="text-[11px] text-txt-secondary [overflow-wrap:anywhere]">{row.detail}</span>}
    </a>
  );
}

export function Board({ orchestrator, instances, entries, needs, liveStatus, onOpen, onOpenTerminal, onRestart, restarting, onOpenHistory }: BoardProps) {
  const children: Instance[] = instances.filter((instance) => instance.parentId === orchestrator.id);
  const data = useBoardData(children.map((child) => child.id));
  const [search, setSearch] = useState<string>("");
  const [status, setStatus] = useState<BoardFilter["status"]>("all");
  const [layout, setLayout] = useState<"list" | "board">("board");
  const [group, setGroup] = useState<BoardFilter["group"]>("status");
  const headingRef = useRef<HTMLHeadingElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // Takes the keyboard away from the terminal this view covers, and "/" reaches the search.
  useEffect(() => {
    headingRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as Element | null;
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
      if (target?.closest?.("input,textarea,select,[contenteditable]") || document.querySelector("[aria-modal]")) return;
      event.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const cards: BoardCard[] = buildCards({ orchestrator, instances, entries, ...data });
  const childNeeds: Need[] = needs
    .filter((need) => need.instance.parentId === orchestrator.id)
    // The parent's name is the board's own title.
    .map((need) => ({ ...need, parent: undefined }));
  const staged: boolean = hasStages(cards);
  const jiraProjects: string[] = orchestrator.orchestrator?.config.jiraProjects ?? [];
  const jira = useTicketQueue(jiraProjects);
  // The status filter is about sessions, so only the search narrows the queue.
  const queue = queueStatus(jiraProjects, jira.queues, jira.errors, search);
  const columns = buildColumns(cards, {
    search,
    status,
    group: staged ? group : "status",
    hasJira: jiraProjects.length > 0,
  });
  const counts: string = [
    `${children.length} active`,
    `${cards.filter((card) => card.status === "working").length} working`,
    `${childNeeds.length} need you`,
    data.historyFailed ? "closed today unknown" : `${cards.filter((card) => card.status === "completed").length} closed today`,
  ].join(" · ");

  return (
    <section aria-label="Board" className="h-full overflow-y-auto bg-app p-[20px_16px]">
      <div className="flex flex-col gap-[14px]">
        <div className="flex items-start gap-[12px]">
          <div className="min-w-0 flex-1">
            <h2 ref={headingRef} tabIndex={-1} className="break-words text-[22px] font-bold text-txt-bright outline-none!">
              {orchestrator.label}
            </h2>
            <p className="text-[13px] text-txt-secondary">{counts}</p>
          </div>
          {onOpenHistory !== undefined && <Button onClick={onOpenHistory}>History</Button>}
        </div>

        {isStopped(liveStatus) && (
          <div role="status" className="flex flex-wrap items-center gap-[12px] rounded-md border border-diff-removed bg-surface p-[14px]">
            <div className="min-w-[200px] flex-1">
              <strong className="text-[13px] text-diff-removed">Orchestrator stopped</strong>
              <p className="text-[12px] text-txt-secondary">{children.length} child sessions keep running.</p>
            </div>
            <Button variant="primary" onClick={onRestart} disabled={restarting}>
              {restarting ? "Restarting..." : "Restart"}
            </Button>
            <Button onClick={onOpenTerminal}>Open terminal</Button>
          </div>
        )}

        {childNeeds.length > 0 && (
          <section aria-label="Needs your attention" className="flex flex-col gap-[8px]">
            <SectionHeader>Needs your attention</SectionHeader>
            <NeedList needs={childNeeds} onOpen={onOpen} />
          </section>
        )}

        <div className="flex flex-wrap items-center gap-[8px]">
          <input
            ref={searchRef}
            type="search"
            aria-label="Search sessions"
            placeholder="Search sessions ( / )"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className={`${inputClassName} min-w-[180px] flex-1`}
          />
          <select
            aria-label="Status"
            value={status}
            onChange={(event) => setStatus(event.target.value as BoardFilter["status"])}
            className={`${inputClassName} !w-auto`}
          >
            <option value="all">All</option>
            {Object.entries(STATUS_WORDS).map(([value, word]) => (
              <option key={value} value={value}>
                {word.charAt(0).toUpperCase() + word.slice(1)}
              </option>
            ))}
          </select>
          <SegmentedControl
            label="Layout"
            options={[{ value: "list", label: "List" }, { value: "board", label: "Board" }]}
            value={layout}
            onChange={setLayout}
          />
          {staged && (
            <SegmentedControl
              label="Group by"
              options={[{ value: "status", label: "Status" }, { value: "stages", label: "Stages" }]}
              value={group}
              onChange={setGroup}
            />
          )}
        </div>
        {data.historyFailed && <p className="text-[12px] text-status-warn">Could not load the sessions closed today.</p>}

        <div className={layout === "board" ? "flex flex-col gap-[10px] md:flex-row md:overflow-x-auto" : "flex flex-col gap-[14px]"}>
          {columns.map((column) => (
            <section
              key={column.title}
              aria-label={column.title}
              className={`flex flex-col gap-[6px] ${layout === "board" ? "md:min-w-[155px] md:flex-1 md:basis-0" : ""}`}
            >
              <SectionHeader>
                {column.title}
                {column.queue ? queue.count !== null && ` · ${queue.count}` : ` · ${column.cards.length}`}
              </SectionHeader>
              {column.queue ? (
                <>
                  {queue.errors.map((error) => (
                    <p key={error} role="status" className="break-words text-[12px] text-status-warn">
                      {error}
                    </p>
                  ))}
                  {queue.rows.map((row) => (
                    <JiraQueueRow key={row.url} row={row} />
                  ))}
                  {queue.note !== null && <p className="text-[12px] text-txt-secondary">{queue.note}</p>}
                </>
              ) : (
                <>
                  {column.cards.map((card) => (
                    <Card key={card.key} card={card} onOpen={onOpen} />
                  ))}
                  {column.cards.length === 0 && <p className="text-[12px] text-txt-secondary">No sessions</p>}
                </>
              )}
            </section>
          ))}
        </div>
      </div>
    </section>
  );
}
