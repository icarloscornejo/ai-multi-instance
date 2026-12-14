// The composer's images and slash commands: nothing leaves before Send, "/" only fills the draft or
// opens Terminal, and neither shows where the server does not offer it.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { FIXED_ISO, THEMES, VIEWPORTS, mockApi, stubTerminalSocket, type Theme } from "./fixtures";

const off = { support: "unavailable", reason: "why" };
const on = { support: "supported" };
const capabilities = (extras: boolean): object => ({
  ...Object.fromEntries(["interrupt", "approvals", "questions", "plans", "subagents"].map((name) => [name, off])),
  attachments: extras ? on : off,
  slashCommands: extras ? on : off,
  read: on,
  send: { support: "supported", delivery: "guarded-terminal" },
});

// A 1x1 PNG.
const PNG: Buffer = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const SAVED = "0198aaaa-bbbb-4ccc-8ddd-eeeeffff0001.png";

async function open(page: Page, width = 1280, height = 800, theme: Theme = "light", extras = true) {
  await page.setViewportSize({ width, height });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript((stored: string) => {
    localStorage.setItem("ccdash.theme", stored);
    localStorage.setItem("ccdash.defaultView", "conversation");
  }, theme);
  await mockApi(page, "app");
  await stubTerminalSocket(page);
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/conversation/"),
    (socket) => {
      socket.send(
        JSON.stringify({
          schemaVersion: 1,
          type: "snapshot",
          identity: { conversationKey: "k", instanceId: "e2e-1", provider: "claude", sessionId: "s", generation: "g", epoch: "p1" },
          capabilities: capabilities(extras),
          status: "idle",
          events: [],
          before: null,
          after: { conversationKey: "k", epoch: "p1", seq: 0 },
        }),
      );
    },
  );
  const uploads: string[] = [];
  const sends: { actionId: string; text: string; images?: string[] }[] = [];
  await page.route("**/api/pasted-images", (route) => {
    uploads.push(route.request().headers()["content-type"]);
    return route.fulfill({ json: { path: `/data/pasted-images/${SAVED}` } });
  });
  await page.route("**/api/instances/*/conversation/send", (route) => {
    const body = route.request().postDataJSON() as (typeof sends)[number];
    sends.push(body);
    return route.fulfill({ json: { schemaVersion: 1, type: "receipt", actionId: body.actionId, state: "dispatched" } });
  });
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  if (width <= 767) await page.getByText("api-gateway", { exact: true }).first().click();
  return { uploads, sends };
}

const panel = (page: Page): Locator => page.getByRole("tabpanel", { name: "Conversation" });
const box = (page: Page): Locator => panel(page).getByRole("textbox", { name: "Message" });
const list = (page: Page): Locator => panel(page).getByRole("listbox", { name: "Commands" });
const attached = (page: Page): Locator => panel(page).getByRole("list", { name: "Attached images" });
const pick = (page: Page, name: string): Promise<void> =>
  panel(page).getByLabel("Images to attach").setInputFiles({ name, mimeType: "image/png", buffer: PNG });

// The paste event a browser fires for a screenshot on the clipboard.
const pasteImage = (page: Page): Promise<void> =>
  box(page).evaluate((element) => {
    const data = new DataTransfer();
    data.items.add(new File(["x"], "screenshot.png", { type: "image/png" }));
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });

test("images are uploaded and sent only once Send is confirmed", async ({ page }) => {
  const { uploads, sends } = await open(page);
  await pick(page, "chart.png");
  await pasteImage(page);
  await expect(attached(page).getByRole("listitem")).toHaveCount(2);
  await panel(page).getByRole("button", { name: "Remove screenshot.png" }).click();
  await box(page).fill("What is this?");
  await panel(page).getByRole("button", { name: "Send", exact: true }).click();
  expect([uploads, sends]).toEqual([[], []]);

  await panel(page).getByRole("button", { name: "Send now" }).click();
  await expect(panel(page).getByRole("article", { name: "You" })).toContainText("What is this?");
  await expect.poll(() => sends.map(({ text, images }) => ({ text, images }))).toEqual([{ text: "What is this?", images: [SAVED] }]);
  expect(uploads).toEqual(["image/png"]);
  await expect(attached(page)).toBeHidden();
});

test("the command list is driven by the keyboard, fills the draft and runs nothing", async ({ page }) => {
  const { sends } = await open(page);
  await box(page).pressSequentially("/");
  await expect(list(page).getByRole("option", { selected: true })).toContainText("/code-review");
  await box(page).press("ArrowDown");
  await box(page).press("Enter");
  await expect(box(page)).toHaveValue("/security-review");
  await expect(list(page)).toBeHidden();
  await expect(panel(page).getByRole("group", { name: "Confirm sending" })).toBeHidden();

  // Escape closes the list and nothing else.
  await box(page).fill("/co");
  await box(page).press("Escape");
  await expect(list(page)).toBeHidden();
  await expect(box(page)).toBeFocused();

  // While an input method composes, Enter is its own.
  await box(page).fill("/sec");
  await box(page).dispatchEvent("keydown", { key: "Enter", isComposing: true, keyCode: 229 });
  await expect(list(page)).toBeVisible();
  await expect(box(page)).toHaveValue("/sec");
  expect(sends).toEqual([]);
});

test("a command that changes the session opens Terminal and types nothing", async ({ page }) => {
  const { sends } = await open(page);
  await box(page).pressSequentially("/clear");
  await box(page).press("Enter");
  await expect(
    page.getByRole("tablist", { name: "Session views" }).getByRole("tab", { name: "Terminal", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  expect(sends).toEqual([]);
});

test("neither shows where the server does not offer it", async ({ page }) => {
  await open(page, 1280, 800, "light", false);
  await box(page).pressSequentially("/");
  await expect(list(page)).toBeHidden();
  await expect(panel(page).getByRole("button", { name: "Attach" })).toBeHidden();
});

for (const { width, height } of VIEWPORTS) {
  for (const theme of THEMES) {
    test(`images and commands, ${width}x${height} ${theme}`, async ({ page }) => {
      await open(page, width, height, theme);
      await pick(page, "chart.png");
      await box(page).fill("/");
      await expect(list(page)).toBeVisible();
      await expect(page).toHaveScreenshot(`composer-${width}x${height}-${theme}.png`);
    });
  }
}
