import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  buildCards,
  buildColumns,
  hasStages,
  matchesFilter,
  STEP_LABELS,
  type BoardCard,
  type BoardColumn,
  type BoardFilter,
  type CardStatus,
} from "../boardModel";
import { scopeRecords } from "../history";
import { useBoardData, useTicketQueue } from "../hooks/useBoardData";
import { formatWaited, type Need } from "../needsYou";
import { queueStatus, type QueueRow, type QueueStatus } from "../ticketQueueModel";
import type { AgentStatesResponse, ChildState, Instance, LiveStatus } from "../types";
import { inputClassName, statusTone, type StatusKind } from "../ui";
import { GradientEffect } from "./GradientEffect";
import { NeedList } from "./NeedsYou";
import { Button, SegmentedControl, StatusLabel } from "./primitives";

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
  // The global Needs you view; without it there is no "All sessions" button.
  onOpenNeeds?: () => void;
}

type Layout = "list" | "board";

const ACTIVITY_POLL_MS = 10_000;
const ACTIVITY_SHOWN = 6;
const ACTIVITY_WORDS: Record<string, string> = {
  created: "Session started",
  closed: "Session closed",
  detached: "Detached",
  restarted: "Restarted",
  "cleanup-kept": "Cleanup kept the worktree",
  stalled: "Stalled",
};

interface ActivityEntry {
  at: string;
  type: string;
  sessionId: string;
  label: string;
}

const MUTED = "text-[12px] text-txt-secondary";
const EMPTY =
  "rounded-[13px] border border-dashed border-line2 px-[18px] py-[35px] text-center text-[13px] leading-[1.6] text-txt-secondary";
const VALUE = "text-[11px] text-txt-secondary [overflow-wrap:anywhere]";
const SECTION_HEAD = "mb-[11px] flex items-center justify-between gap-[9px]";
const H3 = "text-[16px] font-[650] tracking-[-.02em] text-txt-bright";
const COUNT = "text-[11px] font-[650] tabular-nums text-txt-secondary";

const clock = (iso: string): string =>
  new Date(iso).toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

// One row shape: a card in the board's columns, a table line in the list, a card again on mobile.
function rowClassName(layout: Layout): string {
  const mobile = "flex w-full flex-wrap items-center gap-[8px] rounded-[13px] border border-line bg-surface text-left";
  return layout === "board"
    ? `${mobile} min-h-[78px] gap-[7px]! p-[11px] md:min-h-[100px] md:flex-col md:flex-nowrap md:items-start md:rounded-[10px] md:p-[11px]`
    : // The right padding holds the issue link, on every desktop row so the list columns stay aligned.
      `${mobile} min-h-[74px] p-[13px] md:pr-[64px]! md:grid md:min-h-[52px] md:grid-cols-[minmax(0,1.7fr)_minmax(70px,.75fr)_minmax(75px,.75fr)_minmax(65px,.55fr)_18px] md:gap-[12px] md:rounded-none md:border-0 md:border-t md:px-[13px] md:py-[9px] md:[:first-child>&]:border-t-0 md:focus-visible:-outline-offset-2!`;
}

function RowMain({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <span className="min-w-0 flex-[1_1_65%] md:flex-none">
      <strong className="block text-[13px] text-txt-bright [overflow-wrap:anywhere]">{title}</strong>
      <small className="mt-[4px] block text-[11px] text-txt-secondary [overflow-wrap:anywhere]">{subtitle}</small>
    </span>
  );
}

// The issue link sits beside the card, never inside it: clicking the card opens the task.
function CardShell({ link, name, layout, children }: { link: string | null; name: string; layout: Layout; children: ReactNode }) {
  const place =
    layout === "board"
      ? `md:top-auto md:bottom-[5px] md:right-[5px] md:translate-y-0 md:min-h-[28px] ${link === null ? "" : "md:[&~*]:pb-[36px]!"}`
      : "md:min-h-[32px]";
  return (
    <div className="relative">
      {link !== null && (
        <a
          href={link}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Open the issue of ${name}`}
          className={`max-md:[&~*]:pr-[64px]! absolute right-[8px] top-1/2 z-10 inline-flex min-h-[44px] min-w-[48px] -translate-y-1/2 items-center justify-center rounded-[8px] text-[11px] font-[650] text-txt-secondary underline hover:bg-raised hover:text-txt-bright ${place}`}
        >
          {link.includes("/browse/") ? "Jira" : "Link"}
        </a>
      )}
      {children}
    </div>
  );
}

// Always a full line of its own: under the title on a board column, last everywhere else.
function StageBar({ step, status, layout }: { step: number; status: CardStatus; layout: Layout }) {
  const current: string = status === "waiting" ? "bg-amber" : status === "stalled" ? "bg-red" : "bg-ink";
  return (
    <span
      role="img"
      aria-label={step === STEP_LABELS.length ? "All 5 stages done" : `Stage ${step + 1} of 5: ${STEP_LABELS[step]}`}
      className={`@container block w-full ${layout === "board" ? "max-md:order-last" : "order-last md:col-span-full"}`}
    >
      {/* Columns as wide as their label and the type scaled to the card: five equal ones clip "Commit". */}
      <span className="grid grid-cols-[repeat(5,auto)] gap-[2px] text-[length:min(10px,6.6cqw)]">
        {STEP_LABELS.map((label, index) => {
          const state: "done" | "current" | "pending" = index < step ? "done" : index === step ? "current" : "pending";
          return (
            <span key={label} aria-hidden="true" data-step={state} className="flex flex-col gap-[4px]">
              <i className={`h-[3px] rounded-[2px] ${state === "done" ? "bg-text3" : state === "current" ? current : "bg-line2"}`} />
              <span className={state === "current" ? "font-bold text-txt-primary" : "text-txt-secondary"}>{label}</span>
            </span>
          );
        })}
      </span>
    </span>
  );
}

function Row({ card, layout, onClick }: { card: BoardCard; layout: Layout; onClick?: () => void }) {
  const body = (
    <>
      <RowMain title={card.title} subtitle={card.subtitle} />
      {card.step !== null && <StageBar step={card.step} status={card.status} layout={layout} />}
      <span className="flex md:min-w-0">
        <StatusLabel kind={card.word.toLowerCase() as StatusKind} showDot />
      </span>
      <span className={`${VALUE} hidden ${layout === "list" ? "md:block" : ""}`}>{card.detail}</span>
      <span className={VALUE}>
        {card.cost ?? "-"}
        <small className="mt-[4px] block text-[11px]">
          {card.instanceId === null ? clock(card.at) : formatWaited(card.at, Date.now())}
        </small>
      </span>
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        className={`ml-auto h-[17px] w-[17px] shrink-0 md:ml-0 ${layout === "board" ? "hidden" : card.link === null ? "" : "max-md:hidden"}`}
      >
        <path d="m9 6 6 6-6 6" />
      </svg>
    </>
  );
  return (
    <CardShell link={card.link} name={card.title} layout={layout}>
      {onClick === undefined ? (
        <div data-board-card="" className={rowClassName(layout)}>
          {body}
        </div>
      ) : (
        <button type="button" data-board-card="" className={`${rowClassName(layout)} hover:bg-raised`} onClick={onClick}>
          {body}
        </button>
      )}
    </CardShell>
  );
}

// A queued task has no session yet, so the card opens its detail in place.
function QueueTask({ row, layout }: { row: QueueRow; layout: Layout }) {
  const [open, setOpen] = useState<boolean>(false);
  return (
    <CardShell link={row.url} name={row.key} layout={layout}>
      <button
        type="button"
        data-queue-row=""
        aria-expanded={open}
        title={row.detail ?? undefined}
        className={`${rowClassName(layout)} hover:bg-raised`}
        onClick={() => setOpen(!open)}
      >
        <RowMain title={row.key} subtitle={row.summary} />
        <span className={VALUE}>{row.state}</span>
        {open && <span className={`${VALUE} w-full md:col-span-full`}>{row.detail ?? "No session yet."}</span>}
      </button>
    </CardShell>
  );
}

function Group({
  title,
  status,
  count,
  layout,
  children,
}: {
  title: string;
  status?: ChildState;
  count: number | null;
  layout: Layout;
  children: ReactNode;
}) {
  const panel =
    layout === "board"
      ? "md:min-h-[52px] md:gap-[6px] md:rounded-[13px] md:bg-panel3 md:p-[5px]"
      : "md:gap-0 md:overflow-hidden md:rounded-[13px] md:border md:border-line md:bg-surface";
  return (
    <section aria-label={title} className="min-w-0">
      <div className="mb-[8px] flex items-center gap-[8px] px-[2px]">
        <h3 className={`flex items-center gap-[6px] text-[12px] font-[650] ${status === undefined ? "text-txt-bright" : statusTone(status)}`}>
          {status !== undefined && (
            <span aria-hidden="true" className={`h-[6px] w-[6px] rounded-full ${status === "idle" ? "border border-current" : "bg-current"}`} />
          )}
          {title}
        </h3>
        {count !== null && <span className={COUNT}>{count}</span>}
      </div>
      <div className={`flex flex-col gap-[7px] ${panel}`}>{children}</div>
    </section>
  );
}

function QueueErrors({ errors }: { errors: string[] }) {
  return errors.map((error) => (
    <p key={error} role="status" className="break-words p-[8px] text-[12px] text-status-warn">
      {error}
    </p>
  ));
}

// Every child's events, newest first. A failed request keeps the last list.
export function useActivity(): ActivityEntry[] {
  const [activity, setActivity] = useState<ActivityEntry[]>([]);
  useEffect(() => {
    const cleanup = new AbortController();
    const load = (): void => {
      if (document.hidden) return;
      fetch("/api/activity", { signal: cleanup.signal })
        .then((response) => (response.ok ? response.json() : null))
        .then((body: unknown) => {
          if (Array.isArray(body)) setActivity(body as ActivityEntry[]);
        })
        // The other polls already surface an unreachable server or a lost session.
        .catch(() => undefined);
    };
    load();
    const intervalId: number = window.setInterval(load, ACTIVITY_POLL_MS);
    return () => {
      cleanup.abort();
      window.clearInterval(intervalId);
    };
  }, []);
  return activity;
}

export function Board({ orchestrator, instances, entries, needs, liveStatus, onOpen, onRestart, restarting, onOpenHistory, onOpenNeeds }: BoardProps) {
  const children: Instance[] = instances.filter((instance) => instance.parentId === orchestrator.id);
  const data = useBoardData(children.map((child) => child.id));
  const activity = useActivity();
  const [search, setSearch] = useState<string>("");
  const [repo, setRepo] = useState<string>("All");
  const [layout, setLayout] = useState<Layout>("board");
  const [group, setGroup] = useState<BoardFilter["group"]>("status");
  const [queueShown, setQueueShown] = useState<boolean>(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // Takes the keyboard away from the terminal this view covers.
  useEffect(() => {
    headingRef.current?.focus();
  }, [queueShown]);

  // "/" reaches the search.
  useEffect(() => {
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
  const childNeeds: Need[] = needs.filter((need) => need.instance.parentId === orchestrator.id);
  const staged: boolean = hasStages(cards);
  const jiraProjects: string[] = orchestrator.orchestrator?.config.jiraProjects ?? [];
  const jira = useTicketQueue(jiraProjects);
  // The repository filter is about sessions, so only the search narrows the queue.
  const queue: QueueStatus = queueStatus(jiraProjects, jira.queues, jira.errors, search);
  const columns: BoardColumn[] = buildColumns(cards, {
    search,
    repo,
    group: staged ? group : "status",
    hasJira: jiraProjects.length > 0,
  });
  const repos: string[] = [...new Set(cards.map((card) => card.repo))];
  const activeShown: number = cards.filter((card) => card.instanceId !== null && matchesFilter(card, { search, repo })).length;
  const closedToday: number = cards.filter((card) => card.instanceId === null).length;
  const stopped: boolean = isStopped(liveStatus);

  // Entries carry no parent, so keep the ones of this board's open and just closed sessions.
  const names = new Map<string, string>([
    ...scopeRecords(data.history, orchestrator).map((record): [string, string] => [record.id, record.tag?.label ?? record.label]),
    ...children.map((child): [string, string] => [child.id, child.tag?.label ?? child.label]),
  ]);
  const events: ActivityEntry[] = activity
    .filter((entry) => names.has(entry.sessionId))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, ACTIVITY_SHOWN);

  const headline = (eyebrow: string, title: string, description: string, actions: ReactNode) => (
    <div className="flex flex-wrap items-end gap-[12px] max-md:items-start">
      <div className="mr-auto min-w-0 max-w-full">
        <p className="text-[10px] font-bold uppercase tracking-[.09em] text-txt-secondary">{eyebrow}</p>
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="mt-[7px] break-words text-[29px] font-[650] leading-[1.15] tracking-[-.045em] text-txt-bright outline-none! max-md:text-[26px]"
        >
          {title}
        </h2>
        <p className={`${MUTED} mt-[7px]`}>{description}</p>
      </div>
      {actions}
    </div>
  );

  const shell = (content: ReactNode) => (
    <section aria-label="Board" className="h-full overflow-y-auto bg-app text-[13px] leading-[normal] text-txt-primary">
      <div className="mx-auto flex max-w-[1450px] flex-col gap-[25px] p-[28px_28px_36px] max-[1150px]:p-[24px_22px] max-md:gap-[22px] max-md:p-[19px_14px_28px]">
        {content}
      </div>
    </section>
  );

  if (queueShown) {
    return shell(
      <>
        {headline(
          "Orchestration / Queue",
          "Queue",
          `${jiraProjects.join(", ")} · Read-only · Manage priority and blockers at the source.`,
          <Button onClick={() => setQueueShown(false)}>Back to board</Button>,
        )}
        <QueueErrors errors={queue.errors} />
        {(["Ready", "Blocked", "In sequence"] as const).map((state) => {
          // The search belongs to the board; this view always shows the whole queue.
          const rows: QueueRow[] = queueStatus(jiraProjects, jira.queues, jira.errors, "").rows.filter((row) => row.state === state);
          return (
            <section key={state} aria-label={state}>
              <div className={SECTION_HEAD}>
                <h3 className={H3}>{state}</h3>
                <span className={COUNT}>{rows.length}</span>
              </div>
              <div className="flex flex-col gap-[7px] md:gap-0 md:overflow-hidden md:rounded-[13px] md:border md:border-line md:bg-surface">
                {rows.map((row) => (
                  <QueueTask key={row.url} row={row} layout="list" />
                ))}
                {rows.length === 0 && <div className={EMPTY}>No tasks</div>}
              </div>
            </section>
          );
        })}
      </>,
    );
  }

  return shell(
    <>
      {/* The header band of a gradient theme; two plain wrappers otherwise. */}
      <div className="gradient-surface gradient-frame rounded-lg">
        <GradientEffect />
        <div className="gradient-card">
          {headline(
            "Orchestration / Overview",
            orchestrator.label,
            `${children.length} active child sessions · ${stopped ? "Stopped" : "Live monitoring"}`,
            <>
              {onOpenHistory !== undefined && <Button onClick={onOpenHistory}>History</Button>}
              {jiraProjects.length > 0 && <Button onClick={() => setQueueShown(true)}>Queue</Button>}
            </>,
          )}
        </div>
      </div>

      {stopped && (
        <div
          role="status"
          className="flex items-center gap-[12px] rounded-[10px] border border-l-[3px] border-line2 border-l-diff-removed bg-surface p-[14px] max-md:flex-wrap max-md:items-start"
        >
          <div className="min-w-0 flex-1">
            <strong className="text-[13px] text-diff-removed">Orchestrator stopped</strong>
            <p className={`${MUTED} mt-[5px] leading-[1.5]`}>
              {children.length} child sessions remain active. You can interact with them directly.
            </p>
          </div>
          <Button variant="primary" onClick={onRestart} disabled={restarting}>
            {restarting ? "Restarting..." : "Restart"}
          </Button>
        </div>
      )}

      <section aria-label="Needs your attention">
        <div className={SECTION_HEAD}>
          <h3 className={H3}>
            Needs your attention <span className={COUNT}>{childNeeds.length}</span>
          </h3>
          {onOpenNeeds !== undefined && (
            <Button className="border-transparent! bg-transparent!" onClick={onOpenNeeds}>
              All sessions →
            </Button>
          )}
        </div>
        {childNeeds.length > 0 ? (
          <NeedList needs={childNeeds} onOpen={onOpen} />
        ) : (
          <div className={EMPTY}>You’re all caught up. No sessions need attention.</div>
        )}
      </section>

      <div className="flex flex-wrap items-center gap-[18px] border-y border-line py-[12px] text-[13px] max-md:gap-[12px]">
        {[
          { label: "Active", value: children.length },
          { label: "Working", value: cards.filter((card) => card.status === "working").length },
          { label: "Needs you", value: childNeeds.length, tone: childNeeds.length > 0 ? "text-status-warn" : "" },
          { label: "Closed today", value: data.historyFailed ? "?" : closedToday },
        ].map(({ label, value, tone = "" }) => (
          <span key={label}>
            <b className={`mr-[5px] text-[18px] font-[650] tracking-[-.03em] tabular-nums max-md:text-[16px] ${tone}`}>{value}</b>
            {label}
          </span>
        ))}
      </div>

      <section aria-label="Sessions">
        <div className={SECTION_HEAD}>
          <h3 className={H3}>Sessions</h3>
          <span className={MUTED}>{activeShown} active shown</span>
        </div>
        <div className="mb-[12px] flex flex-wrap items-center gap-[8px]">
          <input
            ref={searchRef}
            type="search"
            aria-label="Search sessions"
            placeholder="Search sessions…  /"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className={`${inputClassName} min-w-[100px] max-w-[260px] flex-1 max-md:max-w-none max-md:basis-full [&::-webkit-search-cancel-button]:appearance-none`}
          />
          <select aria-label="Repository" value={repo} onChange={(event) => setRepo(event.target.value)} className={`${inputClassName} !w-auto`}>
            <option>All</option>
            {repos.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
          <select
            aria-label="Group sessions"
            value={staged ? group : "status"}
            onChange={(event) => setGroup(event.target.value as BoardFilter["group"])}
            className={`${inputClassName} !w-auto`}
          >
            <option value="status">Status</option>
            {staged && <option value="stages">Stages</option>}
          </select>
          <div className="max-md:hidden">
            <SegmentedControl
              label="Layout"
              options={[{ value: "list", label: "List" }, { value: "board", label: "Board" }]}
              value={layout}
              onChange={setLayout}
            />
          </div>
        </div>
        {data.historyFailed && <p className="mb-[12px] text-[12px] text-status-warn">Could not load the sessions closed today.</p>}

        <div
          className={`flex flex-col gap-[16px] ${layout === "board" ? "p-[2px_2px_10px] md:grid md:grid-cols-[repeat(auto-fit,minmax(150px,1fr))] md:items-start md:gap-[10px] md:overflow-x-auto" : ""}`}
        >
          {columns.map((column) => (
            <Group key={column.title} title={column.title} status={column.status} layout={layout} count={column.queue ? queue.count : column.cards.length}>
              {column.queue ? (
                <>
                  <QueueErrors errors={queue.errors} />
                  {queue.rows.map((row) => (
                    <QueueTask key={row.url} row={row} layout={layout} />
                  ))}
                  {queue.note !== null && <div className={EMPTY}>{queue.note}</div>}
                </>
              ) : (
                <>
                  {column.cards.map((card) => {
                    const instanceId: string | null = card.instanceId;
                    return (
                      <Row
                        key={card.key}
                        card={card}
                        layout={layout}
                        // A closed session only has its record, which lives in History.
                        onClick={instanceId === null ? onOpenHistory : () => onOpen(instanceId)}
                      />
                    );
                  })}
                  {column.cards.length === 0 && <p className={`${MUTED} p-[14px]`}>No sessions</p>}
                </>
              )}
            </Group>
          ))}
        </div>
      </section>

      <section aria-label="Activity">
        <div className={SECTION_HEAD}>
          <h3 className={H3}>Activity</h3>
        </div>
        {events.length === 0 ? (
          <p className={MUTED}>No recent events.</p>
        ) : (
          <ul>
            {events.map((event) => (
              <li
                key={`${event.at} ${event.sessionId} ${event.type}`}
                className="grid grid-cols-[48px_minmax(0,1fr)] gap-[12px] border-t border-line py-[10px] text-[13px] leading-[1.45]"
              >
                <span className="font-mono text-[11px] text-txt-secondary">{clock(event.at)}</span>
                <span className="[overflow-wrap:anywhere]">
                  <strong className="text-txt-bright">{names.get(event.sessionId)}</strong> · {ACTIVITY_WORDS[event.type] ?? event.type}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>,
  );
}
