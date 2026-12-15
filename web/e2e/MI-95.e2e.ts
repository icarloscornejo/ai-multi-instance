// Regression gate for the Conversation view: its main states at every size, and the terminal
// contracts a browser owns (paste, IME, resize, scrollback, OSC 52, phone keys).
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { FIXED_ISO, THEMES, VIEWPORTS, isMobileWidth, mockApi, stubTerminalSocket, type Theme } from "./fixtures";

const supported = Object.fromEntries(
  ["read", "send", "interrupt", "approvals", "questions", "attachments", "slashCommands", "plans", "subagents"].map((name) => [name, { support: "supported" }]),
);
const off = { support: "unavailable", reason: "No agent is running in this session. Start it in the Terminal view." };

const event = (eventId: string, fields: object): object => ({ conversationKey: "k", eventId, timestamp: FIXED_ISO, source: "transcript", ...fields });
const THREAD: object[] = [
  event("u1", { kind: "message", role: "user", text: "Add a ready check to the server.\nKeep the health route as it is.", phase: "final" }),
  event("p1", {
    kind: "plan",
    itemId: "plan",
    items: [
      { text: "Read the routes", state: "completed" },
      { text: "Add the ready route", state: "in_progress" },
      { text: "Run the tests", state: "pending" },
    ],
  }),
  event("s1", { kind: "subagent", agentId: "a1", label: "Explore the routes", status: "completed" }),
  event("c1", { kind: "tool_call", callId: "c1", tool: "command", name: "Bash", summary: "npm test" }),
  event("r1", { kind: "tool_result", callId: "c1", status: "error", output: "ready returns 404", exitCode: 1 }),
  event("m1", { kind: "message", role: "assistant", text: "The test fails because the route is missing:\n\n```ts\nrouter.get(\"/ready\", ready);\n```", phase: "final" }),
];

const STATES = {
  thread: { capabilities: supported, events: THREAD, shows: "The test fails because the route is missing" },
  unavailable: { capabilities: { ...supported, read: off, send: off }, events: [], shows: "No agent is running in this session." },
} as const;

async function prepare(page: Page, width: number, height: number, theme: Theme): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.addInitScript((stored: string) => localStorage.setItem("ccdash.theme", stored), theme);
  await mockApi(page, "app");
}

async function openInstance(page: Page, width: number): Promise<void> {
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  if (isMobileWidth(width)) await page.getByText("api-gateway", { exact: true }).first().click();
}

for (const [name, state] of Object.entries(STATES)) {
  for (const { width, height } of VIEWPORTS) {
    for (const theme of THEMES) {
      test(`Conversation ${name} at ${width}x${height}, ${theme}`, async ({ page }) => {
        // Not for the terminal tests: xterm's smooth scroll never moves under a frozen Date.now.
        await page.clock.setFixedTime(FIXED_ISO);
        await prepare(page, width, height, theme);
        await stubTerminalSocket(page);
        await page.routeWebSocket(
          (url) => url.pathname.startsWith("/ws/conversation/"),
          (socket) =>
            socket.send(
              JSON.stringify({
                schemaVersion: 1,
                type: "snapshot",
                identity: { conversationKey: "k", instanceId: "e2e-1", provider: "claude", sessionId: "s", generation: "g", epoch: "p1" },
                capabilities: state.capabilities,
                status: "idle",
                events: state.events,
                before: null,
                after: { conversationKey: "k", epoch: "p1", seq: state.events.length },
              }),
            ),
        );
        await openInstance(page, width);
        await page.getByRole("tablist", { name: "Session views" }).getByRole("tab", { name: "Conversation" }).click();
        const panel = page.getByRole("tabpanel", { name: "Conversation" });
        await expect(panel).toContainText(state.shows);
        const axe = await new AxeBuilder({ page }).include('[role="tabpanel"]').include('[role="tablist"]').analyze();
        expect(axe.violations).toEqual([]);
        await expect(page).toHaveScreenshot(`${name}-${width}x${height}-${theme}.png`);
      });
    }
  }
}

interface Terminal {
  // Keystrokes and resizes the page sent to the pane.
  typed: string[];
  sizes: Array<{ cols: number; rows: number }>;
  print: (data: string) => void;
}

async function openTerminal(page: Page, width = 1440, height = 900): Promise<Terminal> {
  await prepare(page, width, height, "dark");
  // Without WebGL xterm draws DOM rows, which a test can read.
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) {
      return kind === "webgl2" ? null : (original as (...args: unknown[]) => unknown).call(this, kind, ...rest);
    } as typeof original;
  });
  let shown: WebSocketRoute | undefined;
  const terminal: Terminal = { typed: [], sizes: [], print: (data) => shown?.send(data) };
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/terminal/"),
    (socket) => {
      const visible: boolean = socket.url().includes("/e2e-1");
      if (visible) shown = socket;
      socket.onMessage((raw) => {
        const message = JSON.parse(String(raw)) as { type: string; data?: string; cols?: number; rows?: number };
        if (message.type === "ping") socket.send(Buffer.alloc(0));
        if (!visible) return;
        if (message.type === "input") terminal.typed.push(message.data ?? "");
        if (message.type === "resize") terminal.sizes.push({ cols: message.cols ?? 0, rows: message.rows ?? 0 });
      });
      socket.send("$ ready\r\n");
    },
  );
  await openInstance(page, width);
  await expect(page.locator(".xterm-rows").filter({ visible: true })).toContainText("$ ready");
  return terminal;
}

const rows = (page: Page) => page.locator(".xterm-rows").filter({ visible: true });
const focusTerminal = (page: Page) => page.locator(".xterm").filter({ visible: true }).click();

test("pasted text reaches the pane once, bracketed when the app asks for it", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const terminal = await openTerminal(page);
  terminal.print("\x1b[?2004h> ");
  await expect(rows(page)).toContainText(">");
  await page.evaluate(() => navigator.clipboard.writeText("first line\nsecond line"));
  await focusTerminal(page);
  await page.keyboard.press("Meta+V");
  await expect.poll(() => terminal.typed.join("")).toBe("\x1b[200~first line\rsecond line\x1b[201~");
});

test("text composed with an IME is sent once, when it is committed", async ({ page }) => {
  const terminal = await openTerminal(page);
  await focusTerminal(page);
  const ime = await page.context().newCDPSession(page);
  await ime.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });
  await ime.send("Input.imeSetComposition", { text: "にほ", selectionStart: 2, selectionEnd: 2 });
  expect(terminal.typed).toEqual([]);
  await ime.send("Input.insertText", { text: "日本" });
  await expect.poll(() => terminal.typed).toEqual(["日本"]);
  // The next key arrives after anything the composition still had to send.
  await page.keyboard.press("x");
  await expect.poll(() => terminal.typed).toEqual(["日本", "x"]);
});

test("a smaller window sends the pane its new size", async ({ page }) => {
  const terminal = await openTerminal(page);
  await expect.poll(() => terminal.sizes.length).toBeGreaterThan(0);
  const before = terminal.sizes.at(-1)!;
  await page.setViewportSize({ width: 1024, height: 600 });
  await expect.poll(() => terminal.sizes.at(-1)!.cols).toBeLessThan(before.cols);
  expect(terminal.sizes.at(-1)!.rows).toBeLessThan(before.rows);
});

test("the wheel scrolls back to output that left the screen", async ({ page }) => {
  const terminal = await openTerminal(page);
  terminal.print(Array.from({ length: 300 }, (_, index) => `output line ${index + 1}`).join("\r\n"));
  await expect(rows(page)).toContainText("output line 300");
  await expect(rows(page)).not.toContainText("output line 100");
  await page.locator(".xterm").filter({ visible: true }).hover();
  // One wheel step per poll until the line is back.
  await expect
    .poll(async () => {
      await page.mouse.wheel(0, -1500);
      return rows(page).innerText();
    })
    .toContain("output line 100");
  expect(terminal.typed).toEqual([]);
});

test("a copy made by the agent (OSC 52) lands on this browser's clipboard", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const terminal = await openTerminal(page);
  await focusTerminal(page);
  terminal.print(`\x1b]52;c;${Buffer.from("copied by the agent").toString("base64")}\x07`);
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("copied by the agent");
});

test("the phone key bar types each helper key into the pane", async ({ page }) => {
  const terminal = await openTerminal(page, 390, 844);
  const bar = page.getByTitle("Escape").locator("..");
  for (const key of ["Esc", "Tab", "⇧Tab", "^C", "↑", "↓", "Enter"]) await bar.getByRole("button", { name: key, exact: true }).click();
  await expect.poll(() => terminal.typed).toEqual(["\x1b", "\t", "\x1b[Z", "\x03", "\x1b[A", "\x1b[B", "\r"]);
});
