import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "../api";
import {
  RESULT_LABELS,
  filterRecords,
  formatCost,
  repoName,
  repoOptions,
  resultKind,
  type DateFilter,
  type HistoryRecord,
  type ResultKind,
} from "../history";
import { errorTextClassName, inputClassName, statusTone } from "../ui";
import { Modal } from "./Modal";
import { Button } from "./primitives";

const REQUEST_TIMEOUT_MS = 10_000;
const noticeClassName = "rounded-lg border border-line bg-surface p-[20px] text-center text-[13px] text-txt-secondary";
const formatTime = (iso: string): string => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const message = (error: unknown): string => (error instanceof Error ? error.message : "Something went wrong.");

// "all" clears the whole history; a record deletes only itself.
function ConfirmDelete({ target, onDeleted, onClose }: { target: HistoryRecord | "all"; onDeleted: () => void; onClose: () => void }) {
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
      await (target === "all" ? api.clearHistory() : api.deleteHistoryRecord(target.recordId));
      onDeleted();
    } catch (failure) {
      // Already gone (deleted from another device, or expired): that is what was asked.
      if (target !== "all" && failure instanceof ApiError && failure.status === 404) {
        onDeleted();
        return;
      }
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
          "Every history record will be deleted, including those hidden by the filters."
        ) : (
          <>
            The history record of <strong className="text-txt-bright">{target.tag?.label ?? target.label}</strong> will be deleted.
          </>
        )}{" "}
        Live sessions are not touched.
      </p>
      {error !== null && <div className={errorTextClassName}>{error}</div>}
    </Modal>
  );
}

function Row({ record, onDelete }: { record: HistoryRecord; onDelete: () => void }) {
  const kind: ResultKind = resultKind(record);
  return (
    <li className="flex flex-col gap-[10px] p-[12px_13px] sm:flex-row sm:items-center">
      <div className="flex min-w-0 flex-1 flex-col gap-[4px] break-words text-[12px] text-txt-secondary">
        <div className="flex flex-wrap items-baseline gap-[9px] text-[13px]">
          <strong className="text-txt-bright">{record.tag?.label ?? record.label}</strong>
          {record.tag !== null && <span>{record.label}</span>}
          <span className={`text-[11px] font-semibold ${kind === "completed" || kind === "failed" ? statusTone(kind) : ""}`}>
            {RESULT_LABELS[kind]}
          </span>
        </div>
        <div className="flex flex-wrap gap-x-[12px]">
          <span title={record.repo}>{repoName(record.repo)}</span>
          {record.branch !== null && <span className="font-mono">{record.branch}</span>}
          {record.parentName !== null && <span>Parent: {record.parentName}</span>}
          <span className="font-mono">{formatCost(record.costUsd)}</span>
        </div>
        <div>
          {formatTime(record.startedAt)} to {formatTime(record.endedAt)}
        </div>
        {record.result !== null && record.result.text !== "" && <p className="text-txt-body">{record.result.text}</p>}
      </div>
      <Button variant="ghost" onClick={onDelete} className="self-end sm:self-center">
        Delete
      </Button>
    </li>
  );
}

// The closed sessions, newest first as the server sends them.
export function HistoryView({ onClose }: { onClose: () => void }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [date, setDate] = useState<DateFilter>("all");
  const [repo, setRepo] = useState<string>("");
  const [result, setResult] = useState<ResultKind | "">("");
  // null while loading.
  const [records, setRecords] = useState<HistoryRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadCount, setReloadCount] = useState<number>(0);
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

  const dated: boolean = date !== "all";
  const shown: HistoryRecord[] = filterRecords(records ?? [], repo, result);
  const clearDisabled: boolean = records === null || (records.length === 0 && !dated);

  return (
    <>
      <section
        aria-label="History"
        // On the view itself, so Escape in the dialog (a sibling) never closes it.
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
        }}
        className="h-full overflow-y-auto bg-app p-[20px_16px]"
      >
        <div className="mx-auto flex max-w-[860px] flex-col gap-[14px]">
          <div className="flex flex-wrap items-center gap-[12px]">
            <div className="min-w-0 flex-1">
              <h2 ref={headingRef} tabIndex={-1} className="text-[22px] font-bold tracking-[-.02em] text-txt-bright outline-none">
                History
              </h2>
              <p className="text-[13px] text-txt-secondary">Read-only records of closed sessions.</p>
            </div>
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
            <Button variant="danger" onClick={() => setTarget("all")} disabled={clearDisabled}>
              Clear history
            </Button>
          </div>

          {/* The V4 toolbar: Date, Result, Repository. */}
          <div className="grid grid-cols-3 gap-[10px]">
            <select aria-label="Date" value={date} onChange={(event) => setDate(event.target.value as DateFilter)} className={inputClassName}>
              <option value="all">All</option>
              <option value="today">Today</option>
              <option value="earlier">Earlier</option>
            </select>
            <select aria-label="Result" value={result} onChange={(event) => setResult(event.target.value as ResultKind | "")} className={inputClassName}>
              <option value="">All</option>
              {Object.entries(RESULT_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <select aria-label="Repository" value={repo} onChange={(event) => setRepo(event.target.value)} className={inputClassName}>
              <option value="">All</option>
              {repoOptions(records ?? [], repo).map((path) => (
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
          ) : shown.length === 0 ? (
            <p className={noticeClassName}>{records.length === 0 && !dated ? "No closed sessions yet." : "No records match these filters."}</p>
          ) : (
            <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface">
              {shown.map((record) => (
                <Row key={record.recordId} record={record} onDelete={() => setTarget(record)} />
              ))}
            </ul>
          )}
        </div>
      </section>
      {target !== null && <ConfirmDelete target={target} onDeleted={deleted} onClose={() => setTarget(null)} />}
    </>
  );
}
