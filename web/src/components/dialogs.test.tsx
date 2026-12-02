import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Instance } from "../types";
import { DeleteConfirmModal } from "./DeleteConfirmModal";
import { ResetConfirmModal } from "./ResetConfirmModal";
import { RestartConfirmModal } from "./RestartConfirmModal";

const instance = { id: "a", label: "lead", locationPath: "/tmp/lead" } as Instance;
const noop = (): void => {};

// Modal reads document.activeElement during render.
beforeAll(() => {
  vi.stubGlobal("document", { activeElement: null });
});

const deleteMarkup = (childCount: number, extra: Partial<Instance> = {}): string =>
  renderToStaticMarkup(
    <DeleteConfirmModal instance={{ ...instance, ...extra }} childCount={childCount} onConfirm={async () => ({})} onClose={noop} />,
  );

const BODY_CLASSES: string = '<p class="text-[13px] leading-[normal] text-txt-primary';

describe("dialog shell", () => {
  it("uses the V4 header and side margin", () => {
    const markup: string = deleteMarkup(0);
    expect(markup).toContain("max-w-[calc(100vw-32px)]");
    expect(markup).toContain("min-h-[69px]");
    expect(markup).toContain("leading-[normal]");
  });
});

describe("closing an orchestrator", () => {
  it("asks with two buttons and no footer", () => {
    const markup: string = deleteMarkup(11);
    expect(markup).toContain("Close orchestrator");
    expect(markup).toContain("11 child sessions remain active. Choose how to handle them.");
    expect(markup).toContain("Detach children and close");
    expect(markup).toContain("Cancel children and close");
    expect(markup).not.toContain('type="radio"');
    expect(markup).not.toContain(">Cancel</button>");
    expect(markup).not.toContain("tmux session");
  });

  it("keeps the worktree removal warning", () => {
    expect(deleteMarkup(1, { worktree: {} as Instance["worktree"] })).toContain("git-ignored files");
  });
});

describe("plain confirmations", () => {
  it("keeps Cancel and Delete on a plain delete", () => {
    const markup: string = deleteMarkup(0);
    expect(markup).toContain("Delete instance");
    expect(markup).toContain(">Cancel</button>");
    expect(markup).toContain(">Delete</button>");
    expect(markup).toContain(BODY_CLASSES);
  });

  it("styles the restart and reset body like the V4 and drops the backup note", () => {
    expect(renderToStaticMarkup(<RestartConfirmModal instance={instance} onConfirm={noop} onClose={noop} />)).toContain(BODY_CLASSES);
    const reset: string = renderToStaticMarkup(<ResetConfirmModal localOnlyCommits={[]} onConfirm={async () => {}} onClose={noop} />);
    expect(reset).toContain(BODY_CLASSES);
    expect(reset).toContain("rounded-[13px] border border-border-strong bg-surface");
    expect(reset).not.toContain("pre-reset");
  });
});
