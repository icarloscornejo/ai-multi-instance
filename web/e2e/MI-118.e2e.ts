// The send box of Conversation: sending, the Terminal draft conflict, images and commands.
import { expect, test, type Page } from "@playwright/test";
import { FIXED_ISO, mockApi, stubTerminalSocket, THEMES, type Theme } from "./fixtures";

const PNG: Buffer = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
  "base64",
);
const image = (name: string) => ({ name, mimeType: "image/png", buffer: PNG });
const supported = { support: "supported" };

interface Sent {
  text: string;
  images?: string[];
  replaceDraft?: string;
  conversationKey: string;
  actionId: string;
}

interface Mock {
  sends: Sent[];
  uploads: number;
  // Answers to the next sends, then "dispatched".
  replies: object[];
  // Set to keep the uploads waiting.
  hold?: Promise<void>;
}

const panel = (page: Page) => page.getByRole("tabpanel", { name: "Conversation" });
const box = (page: Page) => panel(page).getByRole("textbox", { name: "Message" });
const sendButton = (page: Page) => panel(page).getByRole("button", { name: "Send", exact: true });
const attached = (page: Page) => panel(page).getByRole("list", { name: "Attached images" }).getByRole("listitem");
const commands = (page: Page) => panel(page).getByRole("listbox", { name: "Commands" });
const conflict = (page: Page) => panel(page).getByRole("group", { name: "Terminal draft" });

async function show(page: Page, session: RegExp): Promise<void> {
  const row = page.getByRole("button", { name: session }).first();
  await expect(panel(page).or(row).first()).toBeVisible();
  await row.click();
  await expect(box(page)).toBeVisible();
}

async function open(page: Page, theme: Theme = "light"): Promise<Mock> {
  const mock: Mock = { sends: [], uploads: 0, replies: [] };
  await page.addInitScript((chosen) => {
    localStorage.setItem("ccdash.theme", chosen);
    localStorage.setItem("ccdash.defaultView", "conversation");
  }, theme);
  await page.clock.setFixedTime(FIXED_ISO);
  await mockApi(page, "app");
  await page.route(
    (url) => url.pathname === "/api/instances/agent-states",
    (route) => route.fulfill({ json: { "e2e-1": { state: "idle", updatedAt: FIXED_ISO }, "e2e-2": { state: "idle", updatedAt: FIXED_ISO } } }),
  );
  await page.route("**/api/pasted-images", async (route) => {
    const number: number = (mock.uploads += 1);
    await mock.hold;
    await route.fulfill({ json: { path: `/tmp/pasted/${number}.png` } });
  });
  await page.route(
    (url) => /^\/api\/instances\/[\w-]+\/conversation\//.test(url.pathname),
    (route) => {
      if (route.request().url().endsWith("/requests")) return route.fulfill({ json: [] });
      if (route.request().url().endsWith("/commands")) return route.fulfill({ status: 404, json: {} });
      const body = route.request().postDataJSON() as Sent;
      mock.sends.push(body);
      const reply: object = mock.replies.shift() ?? { state: "dispatched" };
      return route.fulfill({ json: { schemaVersion: 1, type: "receipt", actionId: body.actionId, ...reply } });
    },
  );
  await stubTerminalSocket(page);
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/conversation/"),
    (route) => {
      const instanceId: string = new URL(route.url()).pathname.split("/")[3]!;
      const conversationKey: string = `conv-${instanceId}`;
      route.send(
        JSON.stringify({
          schemaVersion: 1,
          type: "snapshot",
          identity: { conversationKey, instanceId, provider: "claude", sessionId: instanceId, generation: "g1", epoch: "e1" },
          capabilities: {
            read: supported,
            send: { support: "supported", delivery: "guarded-terminal" },
            interrupt: supported,
            approvals: supported,
            questions: supported,
            attachments: supported,
            slashCommands: supported,
            plans: supported,
            subagents: supported,
          },
          status: "idle",
          events: [{ conversationKey, timestamp: FIXED_ISO, source: "transcript", eventId: "m1", kind: "message", role: "assistant", phase: "final", text: "Ready when you are." }],
          before: null,
          after: { conversationKey, epoch: "e1", seq: 0 },
        }),
      );
    },
  );
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  const row = page.getByRole("button", { name: /api-gateway/ }).first();
  await expect(panel(page).or(row).first()).toBeVisible();
  if (!(await panel(page).isVisible())) await row.click();
  await expect(box(page)).toBeVisible();
  return mock;
}

async function pick(page: Page, ...names: string[]): Promise<void> {
  const chooser = page.waitForEvent("filechooser");
  await panel(page).getByRole("button", { name: "Attach" }).click();
  await (await chooser).setFiles(names.map(image));
}

// Headless cannot drive the Finder: the drop and the paste carry a DataTransfer made in the page.
async function transfer(page: Page, way: "drop" | "paste", name: string, type = "image/png", text = ""): Promise<void> {
  await box(page).evaluate(
    (element, { way, name, type, text, bytes }) => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(bytes)], name, { type }));
      if (text !== "") data.setData("text/plain", text);
      const init = { bubbles: true, cancelable: true };
      if (way === "paste") element.dispatchEvent(new ClipboardEvent("paste", { ...init, clipboardData: data }));
      else {
        element.dispatchEvent(new DragEvent("dragover", { ...init, dataTransfer: data }));
        element.dispatchEvent(new DragEvent("drop", { ...init, dataTransfer: data }));
      }
    },
    { way, name, type, text, bytes: [...PNG] },
  );
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("writes, attaches and sends it all with one Enter", async ({ page }) => {
    const mock = await open(page);
    await box(page).fill("look at this");
    await pick(page, "one.png");
    await expect(box(page)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(() => mock.sends.length).toBe(1);
    expect(mock.sends[0]).toMatchObject({ text: "look at this", images: ["1.png"] });
    await expect(box(page)).toHaveValue("");
    await expect(attached(page)).toHaveCount(0);
  });

  test("the button sends at once and Shift+Enter adds a line", async ({ page }) => {
    const mock = await open(page);
    await box(page).fill("first");
    await box(page).press("Shift+Enter");
    await expect(box(page)).toHaveValue("first\n");
    await box(page).press("End");
    await box(page).pressSequentially("second");
    await sendButton(page).click();
    await expect.poll(() => mock.sends.map((each) => each.text)).toEqual(["first\nsecond"]);
    await expect(box(page)).toHaveValue("");
  });

  test("nothing is sent while an input method composes", async ({ page }) => {
    const mock = await open(page);
    await box(page).fill("nihon");
    await box(page).evaluate((element) =>
      element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true })),
    );
    await expect(box(page)).toHaveValue("nihon");
    expect(mock.sends).toEqual([]);
  });

  test("an image dropped before writing is attached, also a pasted file copied in Finder", async ({ page }) => {
    await open(page);
    await transfer(page, "drop", "dropped.png");
    await expect(attached(page)).toHaveCount(1);
    await box(page).fill("after");
    await transfer(page, "paste", "copied.png", "image/png", "copied.png");
    await expect(attached(page)).toHaveCount(2);
    await expect(box(page)).toHaveValue("after");
    await expect(box(page)).toBeFocused();
  });

  test("a cancelled picker leaves the keyboard in the box", async ({ page }) => {
    await open(page);
    await panel(page).getByLabel("Images to attach").evaluate((input) => input.dispatchEvent(new Event("cancel", { bubbles: true })));
    await expect(box(page)).toBeFocused();
  });

  test("a sixth and an invalid image are refused and the rest stays; an image goes alone", async ({ page }) => {
    const mock = await open(page);
    await box(page).fill("five of them");
    await pick(page, "a.png", "b.png", "c.png", "d.png", "e.png");
    await pick(page, "f.png");
    await expect(panel(page).getByText("A message can have 5 images at most.")).toBeVisible();
    await panel(page).getByRole("button", { name: "Remove e.png" }).click();
    await transfer(page, "drop", "notes.txt", "text/plain");
    await expect(panel(page).getByText("Only png, jpeg, gif and webp images can be attached.")).toBeVisible();
    await expect(attached(page)).toHaveCount(4);
    await expect(box(page)).toHaveValue("five of them");
    for (const name of ["a.png", "b.png", "c.png"]) await panel(page).getByRole("button", { name: `Remove ${name}` }).click();
    await box(page).fill("");
    await sendButton(page).click();
    await expect.poll(() => mock.sends.length).toBe(1);
    expect(mock.sends[0]).toMatchObject({ text: "", images: ["1.png"] });
  });

  test("an upload that ends in another session stays in its own", async ({ page }) => {
    const mock = await open(page);
    let release = (): void => {};
    mock.hold = new Promise((resolve) => (release = resolve));
    await box(page).fill("from the first");
    await pick(page, "slow.png");
    await box(page).press("Enter");
    await expect.poll(() => mock.uploads).toBe(1);
    await show(page, /web-app/);
    await box(page).fill("the second draft");
    release();
    await expect.poll(() => mock.sends.length).toBe(1);
    expect(mock.sends[0]).toMatchObject({ conversationKey: "conv-e2e-1", text: "from the first" });
    await expect(box(page)).toHaveValue("the second draft");
    await expect(attached(page)).toHaveCount(0);
    await pick(page, "mine.png");
    await show(page, /api-gateway/);
    await expect(box(page)).toHaveValue("");
    await show(page, /web-app/);
    await expect(box(page)).toHaveValue("the second draft");
    await expect(attached(page)).toHaveCount(1);
  });

  test("a draft in Terminal asks before replacing it", async ({ page }) => {
    const mock = await open(page);
    const draft = (revision: string) => ({
      state: "failed",
      error: { code: "terminal-draft", message: "The terminal input holds text that was not sent.", retryable: true },
      draft: { revision },
    });
    mock.replies = [draft("r1"), draft("r2")];
    await box(page).fill("my message");
    await box(page).press("Enter");
    await expect(conflict(page)).toBeVisible();
    await expect(box(page)).toHaveValue("my message");
    await expect(sendButton(page)).toBeDisabled();
    await box(page).press("Enter");
    await expect(conflict(page).getByRole("button", { name: "Cancel" })).toBeFocused();
    expect(mock.sends).toHaveLength(1);
    await box(page).fill("");
    await expect(conflict(page).getByRole("button", { name: "Replace and send" })).toBeDisabled();
    await box(page).fill("my message");
    await conflict(page).getByRole("button", { name: "Replace and send" }).click();
    await expect.poll(() => mock.sends.length).toBe(2);
    expect(mock.sends[1]).toMatchObject({ text: "my message", replaceDraft: "r1" });
    await conflict(page).getByRole("button", { name: "Replace and send" }).click();
    await expect.poll(() => mock.sends.length).toBe(3);
    expect(mock.sends[2]!.replaceDraft).toBe("r2");
    await expect(conflict(page)).toHaveCount(0);

    await expect(panel(page).getByText("Sent, not yet in the transcript")).toBeVisible();
    mock.replies = [draft("r3")];
    await box(page).fill("kept");
    await box(page).press("Enter");
    await conflict(page).getByRole("button", { name: "Cancel" }).click();
    await expect(conflict(page)).toHaveCount(0);
    await expect(box(page)).toHaveValue("kept");
    expect(mock.sends).toHaveLength(4);
  });

  test("a command completes with Tab, Enter or a click, keeps its arguments and runs only when sent", async ({ page }) => {
    const mock = await open(page);
    for (const way of ["Tab", "Enter", "click"]) {
      await box(page).fill("/mod");
      if (way === "click") await commands(page).getByRole("option", { name: /\/model/ }).click();
      else await box(page).press(way);
      await expect(box(page)).toHaveValue("/model ");
      await expect(commands(page)).toHaveCount(0);
      await expect(panel(page)).toBeVisible();
    }
    await box(page).fill("/co fix the rate");
    await box(page).evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(3, 3));
    await box(page).press("ArrowLeft");
    await box(page).press("ArrowRight");
    await commands(page).getByRole("option", { name: /\/code-review/ }).click();
    await expect(box(page)).toHaveValue("/code-review fix the rate");
    expect(mock.sends).toEqual([]);

    await box(page).fill("/code-r");
    await box(page).press("Enter");
    await box(page).press("Enter");
    await expect.poll(() => mock.sends.map((each) => each.text)).toEqual(["/code-review"]);

    await pick(page, "shot.png");
    await box(page).fill("/code-r");
    await box(page).press("Tab");
    await expect(panel(page).getByText("A command takes no images.", { exact: false })).toBeVisible();
    await expect(sendButton(page)).toBeDisabled();
  });
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("Enter adds a line, except on an open command list, and everything is big enough to touch", async ({ page }) => {
    const mock = await open(page);
    await box(page).fill("/mod");
    await box(page).press("Enter");
    await expect(box(page)).toHaveValue("/model ");
    await box(page).fill("line");
    await box(page).press("Enter");
    await expect(box(page)).toHaveValue("line\n");
    expect(mock.sends).toEqual([]);
    await pick(page, "one.png");
    // As drawn, with the zoom: under 16 px iPhone zooms the page on focus.
    expect(await box(page).evaluate((node) => parseFloat(getComputedStyle(node).fontSize) * (node as unknown as { currentCSSZoom: number }).currentCSSZoom)).toBeGreaterThanOrEqual(16);
    for (const name of ["Attach", "Send", "Remove one.png"]) {
      const size = (await panel(page).getByRole("button", { name, exact: true }).boundingBox())!;
      expect(Math.min(size.width, size.height), name).toBeGreaterThanOrEqual(44);
    }
  });
});

const SCREENS = [
  { size: "desktop", use: { viewport: { width: 1440, height: 900 } } },
  { size: "phone", use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
];

for (const { size, use } of SCREENS) {
  for (const theme of THEMES) {
    test.describe(`${size} ${theme}`, () => {
      test.use(use);

      test("looks as designed empty, with images, listing commands and in conflict", async ({ page }) => {
        const mock = await open(page, theme);
        await expect(panel(page)).toHaveScreenshot(`empty-${size}-${theme}.png`);
        await box(page).fill("Compare these two screens");
        await pick(page, "before.png", "after.png");
        await expect(panel(page)).toHaveScreenshot(`attached-${size}-${theme}.png`);
        for (const name of ["before.png", "after.png"]) await panel(page).getByRole("button", { name: `Remove ${name}` }).click();
        await box(page).fill("/co");
        await expect(panel(page)).toHaveScreenshot(`commands-${size}-${theme}.png`);
        mock.replies = [
          { state: "failed", error: { code: "terminal-draft", message: "The terminal input holds text that was not sent.", retryable: true }, draft: { revision: "r1" } },
        ];
        await box(page).fill("Ship it");
        await sendButton(page).click();
        await expect(conflict(page)).toBeVisible();
        await expect(panel(page)).toHaveScreenshot(`conflict-${size}-${theme}.png`);
      });
    });
  }
}
