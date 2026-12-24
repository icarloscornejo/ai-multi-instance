import { expect, test, type Locator, type Page, type WebSocketRoute } from "@playwright/test";
import { FIXED_ISO, mockApi, stubTerminalSocket } from "./fixtures";

const KEY = "f".repeat(32);
const supported = { support: "supported" };
const CAPABILITIES = Object.fromEntries(
  ["read", "send", "interrupt", "approvals", "questions", "attachments", "slashCommands", "plans", "subagents"].map((name) => [name, supported]),
);
// Only with this delivery is there a message box to type in.
CAPABILITIES.send = { support: "supported", delivery: "guarded-terminal" } as typeof supported;

let serial = 0;
function event(fields: Record<string, unknown>): Record<string, unknown> {
  serial += 1;
  return { conversationKey: KEY, eventId: `m${serial}`, timestamp: FIXED_ISO, source: "transcript", ...fields };
}
const say = (text: string, extra: object = {}): Record<string, unknown> =>
  event({ kind: "message", role: "assistant", text, phase: "final", ...extra });
const done = (callId: string, summary: string): Record<string, unknown>[] => [
  event({ kind: "tool_call", callId, name: "read", tool: "read", summary }),
  event({ kind: "tool_result", callId, status: "success", output: "output line" }),
];
const many = (size: number, make: (index: number) => Record<string, unknown>): Record<string, unknown>[] =>
  Array.from({ length: size }, (_, index) => make(index + 1));

interface Motion {
  count: number;
  hold: boolean;
}

async function openThread(page: Page, events: Record<string, unknown>[]): Promise<(fields: Record<string, unknown>) => void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript(() => {
    localStorage.setItem("ccdash.defaultView", "conversation");
    const motion: Motion = { count: 0, hold: false };
    Object.assign(window, { motion });
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      motion.count += 1;
      return animate.apply(this, args);
    };
    // Held, a motion stays at its first frame: a click or a key during it is then not a race.
    const play = Animation.prototype.play;
    Animation.prototype.play = function () {
      if (!motion.hold) play.call(this);
    };
  });
  await mockApi(page, "app");
  await stubTerminalSocket(page);

  let socket: WebSocketRoute | undefined;
  let seq = 1;
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/conversation/"),
    (route) => {
      socket = route;
      route.send(
        JSON.stringify({
          schemaVersion: 1,
          type: "snapshot",
          identity: { conversationKey: KEY, instanceId: "e2e-1", provider: "claude", sessionId: "s", generation: "g", epoch: "p1" },
          capabilities: CAPABILITIES,
          status: "running",
          events,
          before: null,
          after: { conversationKey: KEY, epoch: "p1", seq },
        }),
      );
    },
  );
  await page.goto("/");
  await expect(page.getByRole("log", { name: "Messages" }).getByRole("article").first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return (fields) => {
    seq += 1;
    socket?.send(JSON.stringify({ schemaVersion: 1, type: "event", epoch: "p1", seq, event: fields }));
  };
}

const top = (target: Locator): Promise<number> => target.evaluate((node) => node.getBoundingClientRect().top);
const fromEnd = (log: Locator): Promise<number> => log.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight);
const animated = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as { motion: Motion }).motion.count);
const hold = (page: Page, held: boolean): Promise<void> =>
  page.evaluate((value) => void ((window as unknown as { motion: Motion }).motion.hold = value), held);
// Every motion that ends has ended. The spinners go on forever and do not count.
const settled = (page: Page): Promise<void> =>
  expect
    .poll(() => page.evaluate(() => document.getAnimations().filter((each) => each.effect?.getTiming().iterations === 1 && each.playState !== "finished").length))
    .toBe(0);

test("keeps the reading position while events arrive, and no motion gets in the way", async ({ page }) => {
  const send = await openThread(page, [
    event({ kind: "message", role: "user", text: "Look at the routes.", phase: "final" }),
    say(Array.from({ length: 30 }, (_, index) => `Paragraph ${index + 1} of the answer.`).join("\n\n")),
    ...done("first", "src/first.ts"),
    event({ kind: "subagent", agentId: "s1", status: "running", label: "Routes" }),
    ...many(30, (index) => say(`Inner note ${index}.`, { agentId: "s1" })),
    ...many(10, (index) => say(`Later note ${index}.`)),
  ]);
  const log: Locator = page.getByRole("log", { name: "Messages" });
  const opened: Locator = log.locator("details").filter({ hasText: "src/first.ts" }).last();
  // Twice, if it was open on its own: what stays open has to be the person's choice.
  if ((await opened.getAttribute("open")) !== null) await opened.locator("summary").click();
  await expect(opened).not.toHaveAttribute("open");
  await opened.locator("summary").click();
  await expect(opened).toHaveAttribute("open", "");
  const agent: Locator = log.locator("details[data-agent]");
  await agent.locator("summary").first().click();
  const read: Locator = agent.getByText("Inner note 10.", { exact: true });
  await read.evaluate((node) => node.scrollIntoView({ block: "start" }));
  await expect(page.getByRole("button", { name: "Latest" })).toBeVisible();
  const composer: Locator = page.getByRole("textbox", { name: "Message" });
  await composer.focus();
  const place: number = await top(read);

  for (let index = 1; index <= 200; index += 1) {
    send(index % 4 === 0 ? say(`Burst inside ${index}.`, { agentId: "s1" }) : say(`Burst note ${index}.`));
  }
  await composer.pressSequentially("typed meanwhile");
  await expect(log.getByText("Burst note 199.", { exact: true })).toBeAttached();
  await expect(log.getByText("Burst inside 200.", { exact: true })).toBeAttached();
  expect(Math.abs((await top(read)) - place)).toBeLessThanOrEqual(1);
  await expect(opened).toHaveAttribute("open", "");
  await expect(agent).toHaveAttribute("open", "");
  await expect(composer).toHaveValue("typed meanwhile");
  await expect(composer).toBeFocused();
  await expect(page.getByRole("button", { name: "Latest" })).toBeVisible();
  expect(await animated(page)).toBe(0);

  // Something above gets taller, as a late image would.
  await opened.evaluate((node) => void ((node as HTMLElement).style.paddingBottom = "120px"));
  await expect.poll(async () => Math.abs((await top(read)) - place)).toBeLessThanOrEqual(1);

  await page.getByRole("button", { name: "Latest" }).click();
  await expect.poll(() => fromEnd(log)).toBeLessThanOrEqual(1);
  const picked: string = await log.getByText("Burst note 199.", { exact: true }).evaluate((node) => {
    getSelection()?.selectAllChildren(node);
    return String(getSelection());
  });
  await log.evaluate((node) => {
    const seen = { insertions: 0, changes: 0 };
    let added: Node | undefined;
    new MutationObserver((records) => {
      for (const record of records) {
        if (added?.contains(record.target) && record.type !== "attributes") seen.changes += 1;
        for (const child of record.addedNodes) {
          if (!child.textContent?.includes("The final answer arrives whole.")) continue;
          added = child;
          seen.insertions += 1;
        }
      }
    }).observe(node, { subtree: true, childList: true, characterData: true });
    Object.assign(window, { seen });
  });
  send(say("The final answer arrives whole."));
  await expect(log.getByText("The final answer arrives whole.")).toBeVisible();
  await settled(page);
  expect(await animated(page)).toBeGreaterThan(0);
  expect(await page.evaluate(() => (window as unknown as { seen: object }).seen)).toEqual({ insertions: 1, changes: 0 });
  expect(await page.evaluate(() => String(getSelection()))).toBe(picked);
  await expect.poll(() => fromEnd(log)).toBeLessThanOrEqual(1);

  // A key completes a tall growth without switching the following off.
  await hold(page, true);
  send(say(Array.from({ length: 30 }, (_, index) => `Tall line ${index + 1}.`).join("\n\n")));
  await expect(log.getByText("Tall line 30.")).toBeAttached();
  await composer.press("!");
  await expect(composer).toHaveValue("typed meanwhile!");
  await expect.poll(() => fromEnd(log)).toBeLessThanOrEqual(1);
  await expect(page.getByRole("button", { name: "Latest" })).toBeHidden();

  // A click below a row that is still growing lands on what was pressed.
  await hold(page, false);
  for (const each of done("last", "src/last.ts")) send(each);
  const last: Locator = log.locator("details").filter({ hasText: "src/last.ts" }).last();
  await expect(last).toBeAttached();
  await settled(page);
  await expect.poll(() => fromEnd(log)).toBeLessThanOrEqual(1);
  const wasOpen: boolean = (await last.getAttribute("open")) !== null;
  await hold(page, true);
  send(say("Grows inside the block, above what is pressed.", { agentId: "s1" }));
  await expect(agent.getByText("Grows inside the block, above what is pressed.")).toBeAttached();
  await last.locator("summary").click();
  await expect.poll(async () => (await last.getAttribute("open")) !== null).toBe(!wasOpen);
  await expect.poll(() => fromEnd(log)).toBeLessThanOrEqual(1);
});
