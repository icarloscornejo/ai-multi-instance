import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "../api";
import {
  RESULT_LABELS,
  filterRecords,
  formatUsage,
  repoName,
  repoOptions,
  resultKind,
  scopeRecords,
  type DateFilter,
  type HistoryRecord,
  type ResultKind,
} from "../history";
import type { Instance } from "../types";
import { errorTextClassName, inputClassName, statusTone } from "../ui";
import { Modal } from "./Modal";
import { Button } from "./primitives";

const REQUEST_TIMEOUT_MS = 10_000;
// The server's own default (server/src/history.ts), shown when no orchestrator says otherwise.
const DEFAULT_RETENTION_DAYS = 30;
const noticeClassName = "rounded-[13px] border border-line bg-surface p-[14px] text-[12px] text-txt-secondary";
const filterClassName = `${inputClassName} !w-auto max-w-full max-[768px]:min-h-[42px]`;
const formatTime = (iso: string): string => new Date(iso).toLocaleString("en-US");
const formatClock = (iso: string): string => new Date(iso).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const message = (error: unknown): string => (error instanceof Error ? error.message : "Something went wrong.");
const recordKey = (record: HistoryRecord): string => record.tag?.label ?? record.label;

const ignoreGone = (failure: unknown): void => {
  // Already gone (deleted from another device, or expired): that is what was asked.
  if (!(failure instanceof ApiError && failure.status === 404)) throw failure;
};

// "all" clears the whole history, or only one orchestrator's; a record deletes only itself.
function ConfirmDelete({ target, parent, onDeleted, onClose }: { target: HistoryRecord | "all"; parent?: Instance; onDeleted: () => void; onClose: () => void }) {
  const [deleting, setDeleting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const cancelRef = useRef<HTMLSpanElement>(null);
  // The focused button was disabled while deleting: bring focus back inside the dialog's trap.
  useEffect(() => {
    if (error !== null) cancelRef.current?.querySelector("button")?.focus();
  }, [error]);

  const confirm = async (): Promise<void> => {
    setDeleting(true);
    setError(null);
    try {
      if (target !== "all") {
        await api.deleteHistoryRecord(target.recordId).catch(ignoreGone);
      } else if (parent === undefined) {
        await api.clearHistory();
      } else {
        // ponytail: one request per record; a scoped DELETE on the server if a history ever gets long.
        for (const record of scopeRecords(await api.listHistory("all"), parent)) {
          await api.deleteHistoryRecord(record.recordId).catch(ignoreGone);
        }
      }
      onDeleted();
    } catch (failure) {
      setDeleting(false);
      setError(message(failure));
    }
  };

  return (
    <Modal
      title={target === "all" ? "Clear history" : "Delete record"}
      onClose={onClose}
      dismissable={!deleting}
      footer={
        <>
          <span ref={cancelRef} className="contents">
            <Button variant="ghost" onClick={onClose} disabled={deleting}>
              Cancel
            </Button>
          </span>
          <Button variant="danger" onClick={() => void confirm()} disabled={deleting}>
            {target === "all" ? "Delete all" : "Delete"}
          </Button>
        </>
      }
    >
      <p className="text-[12.5px] leading-[1.5] text-txt-body">
        {target === "all" ? (
          `Every history record${parent === undefined ? "" : ` of ${parent.label}`} will be deleted, including those hidden by the filters.`
        ) : (
          <>
            The history record of <strong className="text-txt-bright">{recordKey(target)}</strong> will be deleted.
          </>
        )}{" "}
        Live sessions are not touched.
      </p>
      {error !== null && <div className={errorTextClassName}>{error}</div>}
    </Modal>
  );
}

function ResultStatus({ kind }: { kind: ResultKind }) {
  const strong: boolean = kind === "completed" || kind === "failed";
  return (
    <span
      className={`inline-flex items-center gap-[6px] whitespace-nowrap text-[11px] leading-[normal] ${strong ? `font-[750] ${statusTone(kind as "completed" | "failed")}` : "font-[650] text-txt-secondary"}`}
    >
      <span aria-hidden="true" className="h-[6px] w-[6px] rounded-full bg-current" />
      {RESULT_LABELS[kind]}
    </span>
  );
}

function Row({ record, onOpen }: { record: HistoryRecord; onOpen: () => void }) {
  const repo: string = repoName(record.repo);
  return (
    <li className="group">
      <button
        type="button"
        onClick={onOpen}
        className="grid min-h-[52px] w-full grid-cols-[minmax(0,1.7fr)_minmax(70px,.75fr)_minmax(75px,.75fr)_minmax(65px,.55fr)_18px] items-center gap-[12px] border-t border-line bg-surface group-first:border-t-0 max-[768px]:border max-[768px]:group-first:border-t px-[13px] py-[9px] text-left leading-[normal] hover:bg-raised max-[768px]:min-h-[74px] max-[768px]:grid-cols-[minmax(0,1fr)_auto] max-[768px]:gap-[8px] max-[768px]:rounded-[13px] max-[768px]:p-[13px]"
      >
        <span className="min-w-0 [overflow-wrap:anywhere]">
          <strong className="block text-[13px] text-txt-bright">{recordKey(record)}</strong>
          <span className="mt-[4px] block text-[11px] text-txt-secondary" title={record.repo}>
            {record.tag === null ? repo : `${record.label} · ${repo}`}
          </span>
        </span>
        <span className="flex max-[768px]:justify-self-end">
          <ResultStatus kind={resultKind(record)} />
        </span>
        <span className="text-[11px] text-txt-secondary [overflow-wrap:anywhere] max-[768px]:hidden">{record.result?.text || "Closed"}</span>
        <span className="text-[11px] text-txt-secondary [overflow-wrap:anywhere]">
          {formatUsage(record) ?? "-"}
          <span className="mt-[4px] block">{formatClock(record.endedAt)}</span>
        </span>
        <span className="max-[768px]:justify-self-end">
          <svg aria-hidden="true" viewBox="0 0 24 24" className="h-[17px] w-[17px] fill-none stroke-current stroke-[1.65] [stroke-linecap:round] [stroke-linejoin:round]">
            <path d="m9 6 6 6-6 6" />
          </svg>
        </span>
      </button>
    </li>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-[8px] text-[12px]">
      <span className="text-txt-secondary">{label}</span>
      <strong className="min-w-0 text-right text-txt-bright [overflow-wrap:anywhere]">{value}</strong>
    </div>
  );
}

// Everything the history keeps about one closed session. Nothing here can change it, only delete it.
function RecordModal({ record, onDelete, onClose }: { record: HistoryRecord; onDelete: () => void; onClose: () => void }) {
  const link: string | undefined = record.result?.link;
  const issue: string | undefined = record.tag?.link;
  return (
    <Modal title={recordKey(record)} onClose={onClose}>
     <div className="contents leading-[normal]">
      <div className="flex items-center gap-[10px]">
        <ResultStatus kind={resultKind(record)} />
        <span className="text-[12px] text-txt-secondary">Read-only record</span>
      </div>
      <p className="text-[13px] text-txt-primary [overflow-wrap:anywhere]">{record.label}</p>
      {record.result !== null && record.result.text !== "" && (
        <p className="text-[13px] text-txt-primary [overflow-wrap:anywhere]">{record.result.text}</p>
      )}
      {/* The link comes from the agent: anything but a web address stays unclickable. */}
      {link !== undefined && /^https?:\/\//i.test(link) && (
        <p className="text-[13px]">
          <a href={link} target="_blank" rel="noopener noreferrer" className="underline underline-offset-[3px]">
            Result link
          </a>
        </p>
      )}
      {issue !== undefined && /^https?:\/\//i.test(issue) && (
        <p className="text-[13px]">
          <a href={issue} target="_blank" rel="noopener noreferrer" className="underline underline-offset-[3px]">
            Issue link
          </a>
        </p>
      )}
      <Metric label="Orchestrator" value={record.parentName ?? "Standalone"} />
      <Metric label="Repository" value={repoName(record.repo)} />
      <Metric label="Branch" value={record.branch ?? "-"} />
      <Metric label="Started" value={formatTime(record.startedAt)} />
      <Metric label="Ended" value={formatTime(record.endedAt)} />
      <Metric label="Usage" value={formatUsage(record) ?? "-"} />
      <div className="text-[10px] font-bold uppercase tracking-[.09em] text-txt-secondary">Last events</div>
      {(record.lastEvents ?? []).map((event, index) => (
        <p key={index} className="text-[13px] text-txt-primary">
          {formatClock(event.at)} · {event.type.charAt(0).toUpperCase() + event.type.slice(1)}
        </p>
      ))}
      <span className="text-[12px] text-txt-secondary">Terminal output is not retained.</span>
      <Button variant="danger" onClick={onDelete} className="shrink-0">
        Delete record
      </Button>
     </div>
    </Modal>
  );
}

// The closed sessions, newest first as the server sends them. With `parent`, only that orchestrator's.
export function HistoryView({ onClose, parent }: { onClose: () => void; parent?: Instance }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [date, setDate] = useState<DateFilter>("all");
  const [repo, setRepo] = useState<string>("");
  const [result, setResult] = useState<ResultKind | "">("");
  // null while loading.
  const [records, setRecords] = useState<HistoryRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadCount, setReloadCount] = useState<number>(0);
  const [opened, setOpened] = useState<HistoryRecord | null>(null);
  const [target, setTarget] = useState<HistoryRecord | "all" | null>(null);
  const focusPending = useRef<boolean>(false);

  const reload = useCallback((): void => setReloadCount((count) => count + 1), []);

  useEffect(() => {
    setRecords(null);
    setError(null);
    // A newer date filter aborts this one, so a slow answer can never replace it.
    const controller = new AbortController();
    const timeout: number = window.setTimeout(() => controller.abort(new Error("The history took too long to load.")), REQUEST_TIMEOUT_MS);
    let stale: boolean = false;
    api
      .listHistory(date, controller.signal)
      .then((fetched) => {
        if (!stale) setRecords(fetched);
      })
      .catch((failure: unknown) => {
        if (!stale) setError(message(failure));
      })
      .finally(() => window.clearTimeout(timeout));
    return () => {
      stale = true;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [date, reloadCount]);

  // Takes the keyboard away from the terminal this view covers.
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  // After a delete the button that opened the dialog is gone or disabled: once the reload has
  // settled, focus comes back here so Escape keeps working.
  useEffect(() => {
    if (!focusPending.current || target !== null || (records === null && error === null)) return;
    focusPending.current = false;
    headingRef.current?.focus();
  }, [target, records, error]);

  const deleted = (): void => {
    focusPending.current = true;
    setTarget(null);
    setRecords(null);
    reload();
  };

  const scoped: HistoryRecord[] = scopeRecords(records ?? [], parent);
  const shown: HistoryRecord[] = filterRecords(scoped, repo, result);
  const clearDisabled: boolean = records === null || (scoped.length === 0 && date === "all");
  const retentionDays: number = parent?.orchestrator?.config.historyRetentionDays ?? DEFAULT_RETENTION_DAYS;

  return (
    <>
      <section
        aria-label="History"
        // On the view itself, so Escape in a dialog (a sibling) never closes it.
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
        }}
        className="h-full overflow-y-auto bg-app"
      >
        <div className="mx-auto flex max-w-[1450px] flex-col gap-[25px] px-[28px] pb-[36px] pt-[28px] text-[13px] leading-[normal] max-[1151px]:px-[22px] max-[1151px]:py-[24px] max-[768px]:gap-[22px] max-[768px]:px-[14px] max-[768px]:pb-[28px] max-[768px]:pt-[19px]">
          <div className="flex flex-wrap items-end gap-[14px] max-[768px]:items-start">
            <div>
              <div className="text-[10px] font-bold uppercase tracking-[.09em] text-txt-secondary">Orchestration / Archive</div>
              <h2
                ref={headingRef}
                tabIndex={-1}
                className="mt-[7px] text-[29px] font-[650] leading-[1.15] tracking-[-.045em] text-txt-bright outline-none max-[768px]:text-[26px]"
              >
                History
              </h2>
              <p className="mt-[7px] text-[12px] text-txt-secondary">
                {parent?.label ?? "All orchestrators"} · Read-only session records · {retentionDays} days
              </p>
            </div>
            <span className="flex-1" />
            <Button onClick={onClose}>
              {parent === undefined ? "Workspace" : "Back to session"}
            </Button>
            <Button variant="danger" onClick={() => setTarget("all")} disabled={clearDisabled}>
              Clear history
            </Button>
          </div>

          {/* The V4 toolbar: Date, Result, Repository. */}
          <div className="mb-[12px] flex flex-wrap items-center gap-[8px]">
            <select aria-label="Date" value={date} onChange={(event) => setDate(event.target.value as DateFilter)} className={filterClassName}>
              <option value="all">All</option>
              <option value="today">Today</option>
              <option value="earlier">Earlier</option>
            </select>
            <select aria-label="Result" value={result} onChange={(event) => setResult(event.target.value as ResultKind | "")} className={filterClassName}>
              <option value="">All</option>
              {Object.entries(RESULT_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <select aria-label="Repository" value={repo} onChange={(event) => setRepo(event.target.value)} className={filterClassName}>
              <option value="">All</option>
              {repoOptions(scoped, repo).map((path) => (
                <option key={path} value={path} title={path}>
                  {repoName(path)}
                </option>
              ))}
            </select>
          </div>

          {error !== null ? (
            <div role="alert" className={`flex flex-col items-center gap-[10px] ${noticeClassName}`}>
              <span>{error}</span>
              <Button onClick={reload}>Retry</Button>
            </div>
          ) : records === null ? (
            <p className={noticeClassName}>Loading history...</p>
          ) : (
            <div>
              <div className="mb-[8px] flex items-center gap-[8px] px-[2px]">
                <h3 className="text-[12px] font-[650] text-txt-bright">Records</h3>
                <span className="text-[11px] font-[650] tabular-nums text-txt-secondary">{shown.length}</span>
              </div>
              <div className="overflow-hidden rounded-[13px] border border-line bg-surface max-[768px]:border-0 max-[768px]:bg-transparent">
                {shown.length === 0 ? (
                  <p className="p-[14px] text-[12px] text-txt-secondary">No sessions</p>
                ) : (
                  <ul className="flex flex-col max-[768px]:gap-[7px]">
                    {shown.map((record) => (
                      <Row key={record.recordId} record={record} onOpen={() => setOpened(record)} />
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </div>
      </section>
      {opened !== null && (
        <RecordModal
          record={opened}
          onClose={() => setOpened(null)}
          onDelete={() => {
            setOpened(null);
            setTarget(opened);
          }}
        />
      )}
      {target !== null && <ConfirmDelete target={target} parent={parent} onDeleted={deleted} onClose={() => setTarget(null)} />}
    </>
  );
}
