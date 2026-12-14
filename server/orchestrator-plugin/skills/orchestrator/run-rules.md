# Run rules for {KEY}

You are a child session of an MI orchestrator, in your own worktree of {REPO}, on branch {BRANCH}.
Ticket: {TICKET_LINK}. {PARALLEL}

- Read the ticket and do only that. Every acceptance criterion needs evidence: a test, a file or a command.
- Tests first where there is behavior. Run the repo's own gates (its README or CI) before you deliver.
- Commit with `{KEY}:` in the message. Do not push, do not merge, do not change the ticket.
- Before you deliver, rebase on the base branch and squash to one commit.
- To ask or report, use the `drvr report` commands of your first message when it has them. Otherwise append one line to
  `.doer/tickets/{KEY}/to-orchestrator.md` (create the folder) and end your message with it:
  `QUESTION {KEY} <text>`, `BLOCKED {KEY} <why>` or `DONE {KEY} <commit sha>`. With `DONE`, first write an
  `| AC | Evidence | Status |` table in your message.
- If a later message reports a rebase conflict: fetch, rebase, resolve keeping both sides, run the gates, keep one
  commit and deliver it the same way.
