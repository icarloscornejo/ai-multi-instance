// Waits until a child of this orchestrator needs attention, prints one line per such child and exits.
// Arguments are child ids to skip. Needs `mi` on PATH, as in an orchestrator's terminal.
import { execFileSync } from "node:child_process";

const POLL_MS = Number(process.env.MI_WATCH_POLL_MS) || 30_000;
const skipped = new Set(process.argv.slice(2));
const QUIET_STATES = ["waiting", "delivered", "stalled", "idle", "unknown", "limited", "error", "ended", "blocked_by_dialog"];
let before = new Map();

for (;;) {
  const children = JSON.parse(execFileSync("mi", ["child", "list", "--json"], { encoding: "utf8" })).filter(
    (child) => !skipped.has(child.id),
  );
  // A state can be stale (a message just sent) or passing (a child booting): it counts the second time.
  const needy = children.filter(
    (child) => child.session === "absent" || (QUIET_STATES.includes(child.state) && before.get(child.id) === child.state),
  );
  if (needy.length > 0 || children.length === 0) {
    console.log(needy.map((child) => `${child.id} ${child.label} ${child.session === "absent" ? "absent" : child.state}`).join("\n") || "no children to watch");
    break;
  }
  before = new Map(children.map((child) => [child.id, child.state]));
  await new Promise((resolve) => setTimeout(resolve, POLL_MS));
}
