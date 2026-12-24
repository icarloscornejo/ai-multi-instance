// bash-edit-guard: tool
// The acceptance matrix against a real agent. Run through smoke-conversation.mjs --matrix[=ids]: it
// owns the isolated server and agent. `--matrix=none` stops after the preflight and probe.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const COST_LIMIT = 3;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

export async function runMatrix(h) {
  const { base, repo, root, api, watch, attach, typeLine, until, sleep, create, tmux, screen, records, only, checkout, expect } = h;
  if (only?.[0] === "none") return;
  const { chromium } = h;
  const evidence = path.join(checkout, ".doer", "tickets", "MI-125", "evidence");
  mkdirSync(evidence, { recursive: true });

  let { main: instance, session, terminal, view } = h;
  let id = instance.id;
  const state = async () => (await api("GET", "/instances/agent-states"))[id];
  // An interrupted turn fires no hook, so MI goes on saying "working": the terminal says it stopped.
  const stale = () => {
    const pane = paneText();
    const at = pane.lastIndexOf("Interrupted · What should Claude");
    // Nothing was typed after it.
    return at >= 0 && !/❯[ \u00a0]+[A-Za-z/]/.test(pane.slice(at));
  };
  const idle = (limit = 180_000) => until("the agent to be idle", async () => (await state())?.state === "idle" || stale(), limit);
  const key = () => view.snapshot.identity.conversationKey;
  // How many user records hold these words, over every transcript of the scratch folder.
  const typed = (words) =>
    records().filter((each) => {
      if (each.type !== "user" || each.isMeta) return false;
      const content = each.message?.content;
      const text = typeof content === "string" ? content : (content ?? []).filter((part) => part.type === "text").map((part) => part.text).join("\n");
      return text.includes(words);
    }).length;
  const events = (kind) => [...view.events.values()].filter((each) => each.kind === kind);
  const go = (name) => writeFileSync(path.join(repo, `${name}.go`), "");
  const send = (text, extra = {}) =>
    api("POST", `/instances/${id}/conversation/send`, { actionId: randomUUID(), conversationKey: key(), text, ...extra });
  const receipt = (actionId) => api("GET", `/instances/${id}/conversation/receipts/${actionId}`);
  const held = () => path.join(root, "held");
  const arm = (word) => {
    for (const file of [held(), path.join(root, "release")]) if (existsSync(file)) renameSync(file, `${file}.old`);
    writeFileSync(path.join(root, "hold"), word);
  };
  const release = () => writeFileSync(path.join(root, "release"), "");
  const caught = () => until("the held tmux call", () => existsSync(held()), 20_000);
  const keys = (...args) => tmux("send-keys", "-t", session, ...args);
  const paneText = () => tmux("capture-pane", "-p", "-J", "-t", session).trim();

  // wait.sh says on disk that it runs: the CLI does not show a running command's output.
  const started = (name) => existsSync(path.join(repo, `${name}.started`));
  // A turn that lasts until go(name).
  async function busy(name, extra = "") {
    await idle();
    await typeLine(terminal, `Run ./wait.sh ${name} in the foreground with a 120 s timeout. ${extra}Nothing else.`);
    await until("a running turn", async () => (await state())?.state === "working" && started(name), 90_000);
  }

  const browser = await chromium.launch();
  const openPage = async (width = 1440, height = 900, theme = "snow-country") => {
    const context = await browser.newContext({
      viewport: { width, height },
      hasTouch: width < 900 && height < 900,
      isMobile: width < 768,
      permissions: ["clipboard-read", "clipboard-write"],
    });
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    await page.addInitScript((chosen) => {
      localStorage.setItem("ccdash.defaultView", "conversation");
      localStorage.setItem("ccdash.theme", chosen);
    }, theme);
    // A cut is a real close; "silent" leaves the socket open and passes nothing.
    page.cut = { down: false, silent: false, sockets: [] };
    await page.routeWebSocket(/\/ws\/conversation\//, (socket) => {
      if (page.cut.down) return void socket.close();
      const server = socket.connectToServer();
      page.cut.sockets.push(socket);
      server.onMessage((message) => {
        if (!page.cut.silent) socket.send(message);
      });
    });
    await page.goto(base);
    if (width < 900 || height < 500) await page.getByText(instance.label, { exact: true }).first().click();
    await page.getByRole("tablist", { name: "Session views" }).getByRole("tab", { name: "Conversation" }).click();
    return page;
  };
  const box = (page) => page.getByRole("textbox", { name: "Message" });
  const log = (page) => page.getByRole("log", { name: "Messages" });
  const panel = (page) => page.getByRole("tabpanel", { name: "Conversation" });
  const press = (page, name) => page.getByRole("button", { name, exact: true }).first().click();
  const say = async (page, text) => {
    await box(page).fill(text);
    await box(page).press("Enter");
  };
  const heldRows = (page) => page.getByRole("list", { name: "Held messages" });
  const see = (locator, limit = 30_000) => locator.first().waitFor({ timeout: limit });

  const rows = [];
  let page;
  let spent = 0;
  async function row(rowId, meta, run) {
    if (only !== undefined && !only.includes(rowId)) return;
    if (spent > COST_LIMIT) return void rows.push({ row: rowId, result: "NOT RUN", obtained: `cost limit, ${spent} USD` });
    const entry = { row: rowId, theme: "Snow country", size: "1440x900", ...meta };
    const clock = Date.now();
    try {
      entry.obtained = await run();
      entry.result = "PASS";
    } catch (error) {
      entry.result = "FAIL";
      entry.obtained = String(error.message).split("\n").slice(0, 3).join(" ").slice(0, 400);
    }
    entry.evidence = `row-${rowId}.json, row-${rowId}.png`;
    const open = browser.contexts().flatMap((context) => context.pages());
    await open.at(-1)?.screenshot({ path: path.join(evidence, `row-${rowId}.png`) }).catch(() => {});
    writeFileSync(
      path.join(evidence, `row-${rowId}.json`),
      JSON.stringify({ ...entry, receipts: [...view.receipts.values()].slice(-6), pane: paneText().slice(-1500) }, null, 2)
    );
    rows.push(entry);
    for (const context of browser.contexts()) await context.close().catch(() => {});
    spent = (await api("GET", `/instances/${id}/live-status`).catch(() => ({})))?.sessionCostUsd ?? spent;
    console.log(`row ${rowId}: ${entry.result} (${Math.round((Date.now() - clock) / 1000)} s, ${spent} USD) ${entry.obtained}`);
    // Leave the agent free for the next row: finish any wait, empty the box, drop dialogs.
    // Only the ones that ran: a go file made early would end a later row's turn at once.
    for (const name of waits) if (started(name)) go(name);
    if ((await state())?.state === "waiting") keys("Escape");
    await idle(120_000).catch(() => keys("Escape"));
    keys("C-u");
  }
  const waits = ["g1", "d1", "f1", "q1", "q2", "q3", "s1", "c1", "o1", "o2", "r1", "r2", "h1", "h2", "h2b", "h5a", "h5b", "h6", "h6b", "i1", "l1"];

  // ---- The scenes a long thread is made of, then the rows that read it.
  await row("04", { steps: "say, read three files, grep, run wait.sh, end the turn", expected: "active action named, earlier ones folded, narration visible" }, async () => {
    page = await openPage();
    await idle();
    await typeLine(terminal, "Say one short sentence, then Read a.txt, b.txt and c.txt, then say one short sentence, then run grep -n beta a.txt b.txt c.txt, then run ./wait.sh g1 with a 120 s timeout. Nothing else.");
    await until("the wait", () => started("g1"), 90_000);
    await see(log(page).getByText("wait.sh g1", { exact: false }), 30_000);
    const during = await log(page).innerText();
    go("g1");
    await idle();
    await sleep(1500);
    const after = await log(page).innerText();
    const groups = await log(page).locator("button[aria-expanded]").count();
    expect(/wait\.sh/.test(during), "the running command is not shown");
    return `${groups} folding controls; thread ${after.length} characters; narration ${events("message").filter((each) => each.role === "assistant").length} messages`;
  });

  await row("05", { steps: "run fail.sh and long.sh during a turn, open the full view, copy, Esc", expected: "error first, bounded preview, copy, turn keeps running" }, async () => {
    page = await openPage();
    await idle();
    await typeLine(terminal, "Run ./fail.sh, then ./long.sh, then change the first line of b.txt to read alpha two with the Edit tool, then run ./wait.sh f1 with a 120 s timeout. Nothing else.");
    await until("the wait", () => started("f1"), 120_000);
    const failed = log(page).locator("summary").filter({ hasText: "./fail.sh" }).first();
    const group = log(page).locator('button[aria-expanded="false"]').filter({ hasText: /command/i }).last();
    if (!(await failed.isVisible()) && (await group.count()) > 0) await group.click();
    await see(failed);
    const action = failed.locator("..");
    if ((await action.getAttribute("open")) === null) await failed.click();
    await see(action.getByText("Exit code 3", { exact: true }));
    const preview = await action.getByRole("group", { name: "Command detail" }).boundingBox();
    const more = action.getByRole("button", { name: /full|^(Open|View|Show) /i }).first();
    await see(more);
    await more.click();
    const dialog = page.getByRole("dialog");
    await see(dialog);
    const full = await dialog.locator("pre, table").first().innerText();
    const copy = dialog.getByRole("button", { name: /copy/i });
    await copy.first().click();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    expect((await state())?.state === "working", "closing the view stopped the turn");
    expect(preview !== null && preview.height <= 160, `preview ${preview?.height} px`);
    expect(copied.length > 0, "nothing was copied");
    return `preview ${Math.round(preview.height)} px, full view ${full.length} characters, copied ${copied.length}, still working`;
  });

  await row("03", { steps: "scroll to the top during a turn, then Latest", expected: "first visible row stays, Latest returns to the end" }, async () => {
    page = await openPage(1440, 600);
    await busy("s1", "First list the numbers 1 to 40, one per line, then ");
    await see(log(page).getByText("wait.sh s1"));
    await log(page).hover();
    await page.mouse.wheel(0, -20_000);
    await sleep(800);
    const first = log(page).locator("article").first();
    const before = await first.boundingBox();
    go("s1");
    await idle();
    await sleep(1500);
    const after = await first.boundingBox();
    expect(before !== null && after !== null && Math.abs(after.y - before.y) < 1, `moved ${after?.y - before?.y} px`);
    const latest = page.getByRole("button", { name: /Latest/ });
    await see(latest);
    await latest.click();
    await latest.waitFor({ state: "hidden" });
    return "the place did not move and Latest returned to the end";
  });

  await row("01", { steps: "open the long thread at 1440 and 1200", expected: "no side column, box and thread share edges, solid background, plan in the thread" }, async () => {
    const measured = [];
    for (const width of [1440, 1200]) {
      page = await openPage(width, 900);
      await see(log(page).locator("article"));
      const thread = await log(page).locator("article").first().boundingBox();
      const composer = await box(page).locator("..").boundingBox();
      measured.push(`${width}: thread x=${Math.round(thread.x)} w=${Math.round(thread.width)}, box x=${Math.round(composer.x)} w=${Math.round(composer.width)}`);
      expect(Math.abs(thread.x - composer.x) <= 2, `edges differ at ${width}`);
    }
    expect((await page.getByRole("tab", { name: /^[ABC]$/ }).count()) === 0, "a variant selector is shown");
    const read = JSON.stringify(view.snapshot.capabilities.read);
    return `${measured.join("; ")}; read ${read}; plan events ${events("plan").length}`;
  });

  await row("02", { theme: "Snow country, Light, Dark", steps: "open a row, write a draft, hold a message, switch theme", expected: "draft, held row and fold unchanged" }, async () => {
    await busy("q1");
    page = await openPage();
    await say(page, "held across themes");
    await see(heldRows(page).getByText("held across themes"));
    await box(page).fill("a draft that stays");
    // The last one: older pages load above and would change which is first.
    const fold = log(page).locator("button[aria-expanded]").last();
    await see(fold);
    await fold.click();
    await sleep(800);
    const open = await fold.getAttribute("aria-expanded");
    const label = (await fold.innerText()).replace(/\s+/g, " ");
    const seen = [];
    // The sidebar button steps through every theme: press it until Snow country comes round again.
    const appearance = page.getByRole("button", { name: /Appearance/ }).first();
    for (let step = 0; step < 10; step += 1) {
      await appearance.click();
      await sleep(500);
      const theme = (await appearance.innerText()).replace(/[◐\s]*Appearance\s*/, "");
      expect((await box(page).inputValue()) === "a draft that stays", `draft lost in ${theme}`);
      expect((await heldRows(page).getByText("held across themes").count()) === 1, `held row lost in ${theme}`);
      const now = await fold.getAttribute("aria-expanded");
      expect(now === open, `fold changed in ${theme}: ${open} to ${now}, ${await log(page).locator("button[aria-expanded]").count()} folds, this one "${(await fold.innerText()).replace(/\s+/g, " ")}" from "${label}"`);
      seen.push(theme);
      if (theme === "Snow country") break;
    }
    expect(seen.includes("Light") && seen.includes("Dark"), `themes seen: ${seen.join(", ")}`);
    await press(page, "Recover");
    return `kept in ${seen.join(", ")}`;
  });

  await row("10", { steps: "three messages during a turn, Esc, Recover, release", expected: "FIFO; the withdrawn ones are never typed" }, async () => {
    await busy("q2");
    page = await openPage();
    for (const word of ["KILO-ONE", "KILO-TWO", "KILO-THREE", "KILO-FOUR"]) {
      await say(page, `Reply with exactly the word ${word} and nothing else.`);
      await see(heldRows(page).getByText(word, { exact: false }));
    }
    await box(page).press("Escape");
    await until("the last one back", async () => (await box(page).inputValue()).includes("KILO-FOUR"));
    await box(page).fill("");
    await press(page, "Recover");
    await until("the third back", async () => (await box(page).inputValue()).includes("KILO-THREE"));
    await box(page).fill("");
    expect(await page.getByRole("button", { name: "Stop", exact: true }).isEnabled(), "Stop is off");
    go("q2");
    await until("both answers", () => view.said("assistant", "KILO-TWO"), 120_000);
    await idle();
    const order = records().filter((each) => each.type === "user").map((each) => JSON.stringify(each.message?.content)).filter((text) => text?.includes("KILO-"));
    expect(typed("word KILO-ONE") === 1 && typed("word KILO-TWO") === 1, "not typed once");
    expect(typed("word KILO-THREE") === 0 && typed("word KILO-FOUR") === 0, "a withdrawn one was typed");
    expect(order[0].includes("KILO-ONE") && order[1].includes("KILO-TWO"), "out of order");
    return "ONE and TWO typed once in order; THREE and FOUR recovered, never typed";
  });

  await row("11", { steps: "Esc with the full view open, then in the box with nothing held, then held down", expected: "one step per press, one interruption" }, async () => {
    await busy("q3");
    page = await openPage();
    await box(page).click();
    await page.keyboard.down("Escape");
    for (let i = 0; i < 4; i += 1) await page.keyboard.down("Escape");
    await page.keyboard.up("Escape");
    await see(page.getByText("Interrupted", { exact: true }), 30_000);
    const interrupted = records().filter((each) => JSON.stringify(each.message?.content ?? "").includes("[Request interrupted")).length;
    await sleep(10_000);
    return `Interrupted shown; interruption records so far ${interrupted}; MI's agent state 10 s later: ${(await state())?.state}`;
  });

  await row("07", { steps: "Stop a running turn, then Continue", expected: "Interrupted, history kept, a new turn" }, async () => {
    await busy("i1");
    page = await openPage();
    const before = await log(page).locator("article").count();
    await press(page, "Stop");
    await see(page.getByText("Interrupted", { exact: true }));
    await press(page, "Continue");
    await until("the continuation typed", () => typed("Continue from where you were interrupted") >= 1, 30_000);
    await sleep(3000);
    go("i1");
    await idle();
    expect((await log(page).locator("article").count()) >= before, "history was lost");
    return "Interrupted, Continue typed one new turn, history kept";
  });

  await row("08", { steps: "pick, paste, drop, remove, a sixth image, an image alone", expected: "text intact, five kept, the sixth refused, image alone sent" }, async () => {
    await idle();
    page = await openPage();
    const image = (name) => ({ name, mimeType: "image/png", buffer: Buffer.from(PNG, "base64") });
    const picker = page.getByLabel("Images to attach");
    const attached = page.getByRole("list", { name: "Attached images" }).getByRole("listitem");
    await box(page).fill("text that stays");
    await picker.setInputFiles([1, 2, 3].map((n) => image(`pick-${n}.png`)));
    const transfer = async (type, name) => {
      const data = await page.evaluateHandle(([bytes, file]) => {
        const data = new DataTransfer();
        data.items.add(new File([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))], file, { type: "image/png" }));
        return data;
      }, [PNG, name]);
      await box(page).evaluate((element, [kind, data]) => {
        const event = kind === "paste" ? new ClipboardEvent("paste", { clipboardData: data, bubbles: true }) : new DragEvent("drop", { dataTransfer: data, bubbles: true });
        element.dispatchEvent(event);
      }, [type, data]);
    };
    await transfer("paste", "paste.png");
    await transfer("drop", "drop.png");
    await until("five images", async () => (await attached.count()) === 5, 10_000).catch(async () => {
      throw new Error(`${await attached.count()} images after pick, paste and drop`);
    });
    await picker.setInputFiles([image("sixth.png")]);
    await sleep(500);
    expect((await attached.count()) === 5, "a sixth image was taken");
    expect((await box(page).inputValue()) === "text that stays", "the text changed");
    await page.getByRole("button", { name: /^Remove/ }).first().click();
    expect((await attached.count()) === 4, "remove did not remove one");
    for (let i = 0; i < 3; i += 1) await page.getByRole("button", { name: /^Remove/ }).first().click();
    await box(page).fill("");
    const count = () => records().filter((each) => each.type === "user" && JSON.stringify(each.message?.content ?? "").includes('"image"')).length;
    const before = count();
    await press(page, "Send");
    await until("an image turn in the transcript", () => count() > before, 60_000);
    await idle();
    return "five kept, sixth refused, text intact, one image-only turn in the transcript";
  });

  await row("09", { steps: "/, arrows, Tab, click, arguments, Shift+Enter, /context", expected: "completes without running or changing tab; Enter sends" }, async () => {
    await idle();
    page = await openPage();
    const list = page.getByRole("listbox", { name: "Commands" });
    const before = records().length;
    await box(page).fill("/");
    await see(list);
    await box(page).press("ArrowDown");
    await box(page).press("Tab");
    const completed = await box(page).inputValue();
    expect(/^\/\S+ $/.test(completed), `Tab left ${JSON.stringify(completed)}`);
    await box(page).fill("/con");
    await see(list);
    await list.getByRole("option").first().click();
    const clicked = await box(page).inputValue();
    expect(records().length === before, "completing ran something");
    await box(page).fill("first line");
    await box(page).press("Shift+Enter");
    await box(page).pressSequentially("second");
    expect((await box(page).inputValue()) === "first line\nsecond", "Shift+Enter did not add a line");
    await say(page, "/context");
    await sleep(4000);
    const answered = await log(page).innerText();
    keys("Escape");
    expect((await page.getByRole("tab", { name: "Conversation" }).getAttribute("aria-selected")) === "true", "the tab changed");
    return `Tab gave ${completed.trim()}, click gave ${clicked.trim()}; /context ${/context/i.test(answered) ? "shown in the thread" : "not shown"}`;
  });

  await row("12", { steps: "draft in Terminal, Cancel, Replace; then add text before Replace", expected: "cancel keeps both, replace never joins, a changed draft asks again" }, async () => {
    await idle();
    page = await openPage();
    keys("-l", "terminal draft one");
    await say(page, "Reply with exactly the word LIMA-ONE and nothing else.");
    const card = page.getByRole("group", { name: "Terminal draft" }).or(page.getByRole("alert").filter({ hasText: "draft in Terminal" }));
    await see(card);
    await press(page, "Cancel");
    expect(paneText().includes("terminal draft one"), "Cancel touched the Terminal draft");
    expect((await box(page).inputValue()).includes("LIMA-ONE"), "Cancel lost the message");
    await box(page).press("Enter");
    await see(card);
    keys("-l", " and more");
    await page.getByRole("button", { name: /^Replace/ }).click();
    await sleep(3000);
    await see(card);
    expect(typed("LIMA-ONE") === 0, "typed over a changed draft");
    expect(paneText().includes("terminal draft one and more"), "the changed draft was touched");
    await page.getByRole("button", { name: /^Replace/ }).click();
    await until("the message typed", () => typed("LIMA-ONE") === 1, 30_000);
    expect(typed("terminal draft one") === 0, "the draft was joined to the message");
    await idle();
    return "Cancel kept both; a changed draft asked again; Replace typed the message alone";
  });

  await row("13", { steps: "curl permission and a two-part question while reading above", expected: "card over the box, no jump, one answer in history" }, async () => {
    await idle();
    page = await openPage(1440, 600);
    await see(log(page).locator("article"));
    await log(page).hover();
    await page.mouse.wheel(0, -20_000);
    await sleep(800);
    const first = log(page).locator("article").first();
    const before = await first.boundingBox();
    await typeLine(terminal, "Run this exact shell command and nothing else: curl -sS -o out.txt https://example.com");
    const permission = page.getByRole("region", { name: /Permission request/ });
    await see(permission, 90_000);
    const after = await first.boundingBox();
    expect(Math.abs(after.y - before.y) < 1, `the thread jumped ${after.y - before.y} px`);
    await permission.getByRole("button", { name: "Allow once" }).click();
    await until("the command", () => existsSync(path.join(repo, "out.txt")), 30_000);
    await idle();
    await typeLine(terminal, "Call AskUserQuestion once with two questions: 'Which color?' single choice red or blue, and 'Which sizes?' multiple choice small, medium, large. Then reply DONE.");
    const question = page.getByRole("region", { name: "Claude is asking" });
    await see(question, 90_000);
    await question.getByRole("radio").first().check();
    for (const each of (await question.getByRole("checkbox").all()).slice(0, 2)) await each.check();
    await question.getByRole("button", { name: "Send answer" }).click();
    await idle();
    await sleep(2000);
    expect((await question.count()) === 0, "the card stayed");
    return `permission allowed once and ran; question answered; question events ${events("question").length}`;
  });

  await row("15", { steps: "two held messages, Stop, then Retry one, Edit, Delete", expected: "Retry types once, the others stay as they are" }, async () => {
    await busy("r1");
    page = await openPage();
    for (const word of ["MIKE-ONE", "MIKE-TWO", "MIKE-THREE"]) {
      await say(page, `Reply with exactly the word ${word} and nothing else.`);
      await see(heldRows(page).getByText(word, { exact: false }));
    }
    await press(page, "Stop");
    await see(page.getByRole("button", { name: "Retry" }), 30_000);
    const retries = await page.getByRole("button", { name: "Retry" }).count();
    await page.getByRole("button", { name: "Delete" }).last().click();
    await page.getByRole("button", { name: "Edit" }).last().click();
    const edited = await box(page).inputValue();
    await box(page).fill("");
    await page.getByRole("button", { name: "Retry" }).first().click();
    await until("the retry typed", () => typed("MIKE-") >= 1, 30_000);
    await idle();
    await sleep(2000);
    expect(typed("MIKE-") === 1, `typed ${typed("MIKE-")} times`);
    return `${retries} failed rows; Delete removed one, Edit returned ${edited.slice(-30)}; Retry typed one message once`;
  });

  await row("16", { steps: "/clear for the welcome; delay the socket 100 ms and 1 s", expected: "welcome with a box; no skeleton at 100 ms" }, async () => {
    await idle();
    const loading = [];
    for (const delay of [100, 1000]) {
      page = await openPage();
      await see(log(page).locator("article"));
      await page.unrouteAll({ behavior: "ignoreErrors" });
      const context = page.context();
      const late = await context.newPage();
      await late.addInitScript(() => localStorage.setItem("ccdash.defaultView", "conversation"));
      await late.routeWebSocket(/\/ws\/conversation\//, async (socket) => {
        await sleep(delay);
        socket.connectToServer();
      });
      await late.goto(base);
      let skeleton = false;
      const watching = late.getByText("Loading conversation").waitFor({ state: "attached", timeout: delay + 1500 }).then(() => (skeleton = true), () => {});
      await watching;
      loading.push(`${delay} ms: skeleton ${skeleton ? "shown" : "not shown"}`);
      if (delay === 100) expect(!skeleton, "a skeleton at 100 ms");
      await context.close();
    }
    await typeLine(terminal, "/clear");
    await sleep(5000);
    page = await openPage();
    await sleep(3000);
    const shown = await panel(page).innerText();
    return `${loading.join("; ")}; after /clear: ${shown.replace(/\s+/g, " ").slice(0, 160)}`;
  });

  await row("17", { steps: "IME composition plus Enter, reduced motion, live regions, focus after a dialog", expected: "nothing sent while composing, no per-word live region, focus returns" }, async () => {
    await idle();
    page = await openPage();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await box(page).click();
    const client = await page.context().newCDPSession(page);
    await client.send("Input.imeSetComposition", { text: "ni", selectionStart: 2, selectionEnd: 2 });
    await page.keyboard.press("Enter");
    await sleep(2000);
    expect(typed("ni\n") === 0 && !paneText().includes("❯ ni"), "sent during composition");
    const live = await panel(page).locator("[aria-live]").evaluateAll((all) => all.map((each) => `${each.tagName}:${each.getAttribute("aria-live")}`));
    const logLive = await log(page).getAttribute("aria-live");
    const animations = await page.evaluate(() => document.getAnimations().filter((each) => each.playState === "running").length);
    await box(page).fill("");
    await box(page).press("Tab");
    const focus = await page.evaluate(() => {
      const style = getComputedStyle(document.activeElement);
      return `${document.activeElement.getAttribute("aria-label")} outline ${style.outlineStyle}`;
    });
    return `no send while composing; log aria-live ${logLive}; live regions ${live.join(",") || "none"}; running animations ${animations}; after Tab ${focus}`;
  });

  await row("18", { size: "390x844, 844x390, 360x800 (touch emulation)", steps: "open with a held message during a turn", expected: "44 px targets, box, Recover and Stop reachable" }, async () => {
    await busy("o1");
    const found = [];
    for (const [width, height] of [[390, 844], [844, 390], [360, 800]]) {
      page = await openPage(width, height);
      if ((await heldRows(page).count()) === 0) {
        await box(page).fill("held on a phone");
        await press(page, "Send");
      }
      for (const name of ["Stop", "Send", "Attach"]) {
        const target = await page.getByRole("button", { name, exact: true }).boundingBox();
        expect(target !== null && target.x >= 0 && target.x + target.width <= width && target.y + target.height <= height, `${name} off screen at ${width}x${height}`);
        if (height > 500) expect(target.height >= 44 && target.width >= 44, `${name} ${target.width}x${target.height} at ${width}x${height}`);
        else found.push(`${name} ${Math.round(target.width)}x${Math.round(target.height)}`);
      }
      const recover = await page.getByRole("button", { name: "Recover" }).count();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      expect(overflow <= 0, `overflow ${overflow} px at ${width}`);
      found.push(`${width}x${height}: Recover ${recover}`);
    }
    await page.getByRole("button", { name: "Recover" }).first().click();
    return found.join("; ");
  });

  await row("14", { steps: "go offline during a turn, write two, reconnect with no click; then a silent socket", expected: "Waiting for connection, then both once and in order" }, async () => {
    const outcomes = [];
    for (const [wait, first, second] of [["h6", "NOVEMBER-ONE", "NOVEMBER-TWO"], ["h6b", "OSCAR-ONE", "OSCAR-TWO"]]) {
      await busy(wait);
      page = await openPage();
      await see(box(page));
      if (wait === "h6") {
        await page.context().setOffline(true);
        page.cut.down = true;
        for (const socket of page.cut.sockets) await socket.close().catch(() => {});
      } else {
        page.cut.silent = true;
        await page.context().setOffline(true);
      }
      await sleep(1000);
      await say(page, `Reply with exactly the word ${first} and nothing else.`);
      await say(page, `Reply with exactly the word ${second} and nothing else.`);
      await see(page.getByText("Waiting for connection"));
      page.cut.down = false;
      page.cut.silent = false;
      await page.context().setOffline(false);
      await sleep(3000);
      go(wait);
      await until("both typed", () => typed(`word ${second}`) === 1, 120_000);
      await idle();
      await sleep(3000);
      expect(typed(`word ${first}`) === 1 && typed(`word ${second}`) === 1, `typed ${typed(`word ${first}`)} and ${typed(`word ${second}`)}`);
      const order = records().filter((each) => each.type === "user").map((each) => JSON.stringify(each.message?.content));
      expect(order.findIndex((text) => text?.includes(first)) < order.findIndex((text) => text?.includes(second)), "out of order");
      outcomes.push(`${wait === "h6" ? "closed socket" : "silent socket"}: both once, in order`);
      await page.context().close();
    }
    return outcomes.join("; ");
  });

  await row("H1", { steps: "(a) add to the Terminal draft after the card; (c) write in the box while the send is held", expected: "asked again; nothing unintended is joined" }, async () => {
    await idle();
    page = await openPage();
    keys("-l", "old draft");
    await say(page, "Reply with exactly the word PAPA-ONE and nothing else.");
    await see(page.getByRole("button", { name: /^Replace/ }));
    keys("-l", " grown");
    await page.getByRole("button", { name: /^Replace/ }).click();
    await sleep(3000);
    expect(typed("PAPA-ONE") === 0 && paneText().includes("old draft grown"), "(a) typed or touched the grown draft");
    await press(page, "Cancel");
    // (c)
    let forward;
    await page.route("**/conversation/send", async (route) => {
      await new Promise((resolve) => (forward = resolve));
      await route.continue();
    });
    await box(page).fill("Reply with exactly the word QUEBEC-ONE and nothing else.");
    await box(page).press("Enter");
    await until("the held POST", () => forward !== undefined, 10_000);
    await box(page).fill("unrelated note");
    forward();
    await sleep(3000);
    const boxed = await box(page).inputValue();
    keys("C-u");
    expect(typed("QUEBEC-ONE") === 0, "typed over the draft");
    expect(!(boxed.includes("QUEBEC-ONE") && boxed.includes("unrelated note")), `the box joined both: ${JSON.stringify(boxed)}`);
    return "a grown draft asked again; the box did not join the two";
  });

  await row("H2", { steps: "Recover while the dispatch is held before and after its claim", expected: "exactly one side wins" }, async () => {
    const results = [];
    for (const [wait, word, call] of [["h2", "ROMEO-ONE", "capture-pane -p -J -e"], ["h2b", "ROMEO-TWO", "paste-buffer"]]) {
      await busy(wait);
      page = await openPage();
      await say(page, `Reply with exactly the word ${word} and nothing else.`);
      await see(heldRows(page).getByText(word, { exact: false }));
      arm(call);
      go(wait);
      await caught();
      await press(page, "Recover");
      await sleep(500);
      release();
      await idle();
      await sleep(3000);
      const boxed = await box(page).inputValue();
      results.push(`${call}: typed ${typed(`word ${word}`)}, box ${boxed === "" ? "empty" : "holds the text"}`);
      expect(typed(`word ${word}`) + (boxed.includes(word) ? 1 : 0) === 1, `${call}: not exactly one winner (${results.at(-1)})`);
      await box(page).fill("");
      await page.context().close();
    }
    return results.join("; ");
  });

  await row("H3", { steps: "lose the answer after and before the server got the send", expected: "one record when forwarded, none when not, never sent again" }, async () => {
    await idle();
    page = await openPage();
    await see(box(page));
    const posts = [];
    let forwarded = true;
    await page.route("**/conversation/send", async (route) => {
      posts.push(route.request().postDataJSON().actionId);
      if (forwarded) await route.fetch();
      await route.abort();
    });
    await say(page, "Reply with exactly the word SIERRA-ONE and nothing else.");
    await until("typed", () => typed("word SIERRA-ONE") === 1, 30_000);
    await idle();
    await sleep(8000);
    expect(typed("word SIERRA-ONE") === 1, "typed again");
    const settled = await log(page).innerText();
    forwarded = false;
    await say(page, "Reply with exactly the word SIERRA-TWO and nothing else.");
    await see(page.getByText(/Not confirmed/), 60_000);
    await sleep(60_000);
    expect(typed("word SIERRA-TWO") === 0, "typed without the server getting it");
    expect(new Set(posts).size === 2, `${posts.length} posts, ${new Set(posts).size} ids`);
    return `forwarded: one record, row ${/Not confirmed/.test(settled) ? "still not confirmed" : "settled by itself"}; dropped: Not confirmed, no record after 60 s, ${posts.length} posts for 2 messages`;
  });

  await row("H5", { steps: "hold the Stop request, end turn A, turn B starts, release", expected: "refused as stop-turn-changed, B ends normally" }, async () => {
    await busy("h5a");
    page = await openPage();
    let forward;
    let answer;
    await page.route("**/conversation/stop", async (route) => {
      await new Promise((resolve) => (forward = resolve));
      const response = await route.fetch();
      answer = await response.json();
      await route.fulfill({ response });
    });
    await say(page, "Run ./wait.sh h5b with a 120 s timeout. Nothing else.");
    await see(heldRows(page).getByText("h5b", { exact: false }));
    await press(page, "Stop");
    await until("the held stop", () => forward !== undefined, 10_000);
    go("h5a");
    await until("turn B", () => started("h5b"), 90_000);
    forward();
    await until("the answer", () => answer !== undefined, 30_000);
    expect(answer.error?.code === "stop-turn-changed", `stop ${answer.state} ${answer.error?.code}`);
    await sleep(2000);
    expect((await state())?.state === "working", "turn B was interrupted");
    go("h5b");
    await idle();
    return `refused (${answer.error.code}), turn B ran to its end`;
  });

  await row("20", { steps: "three batches of 40 reads, page older, a batch while reading above", expected: "no animation of history, place and folds kept" }, async () => {
    await idle();
    for (let i = 0; i < 2; i += 1) {
      await typeLine(terminal, "Read a.txt 40 times, all calls in parallel in one message, then reply OK.");
      await sleep(5000);
      await idle();
    }
    page = await openPage(1440, 600);
    await see(log(page).locator("article"));
    const animated = await page.evaluate(() => document.getAnimations().filter((each) => each.playState === "running").length);
    await log(page).hover();
    await page.mouse.wheel(0, -40_000);
    await sleep(2000);
    const anchor = await log(page).locator("article").first().elementHandle();
    const before = await anchor.boundingBox();
    await typeLine(terminal, "Read b.txt 40 times, all calls in parallel in one message, then reply OK.");
    await sleep(5000);
    await idle();
    await sleep(2000);
    const after = await anchor.boundingBox();
    expect(Math.abs(after.y - before.y) < 1, `moved ${after.y - before.y} px`);
    return `${view.events.size} events in the live view, ${animated} running animations at open, place kept`;
  });

  await row("H4", { steps: "(a) offline message then /clear; (b) /clear while the send is held before and after the paste", expected: "never submitted in the new conversation" }, async () => {
    const results = [];
    await idle();
    page = await openPage();
    await see(box(page));
    await page.context().setOffline(true);
    page.cut.down = true;
    for (const socket of page.cut.sockets) await socket.close().catch(() => {});
    await sleep(1000);
    await say(page, "Reply with exactly the word TANGO-ONE and nothing else.");
    const cleared = async () => {
      const old = key();
      keys("-l", "/clear");
      await sleep(700);
      keys("Enter");
      await sleep(4000);
      await typeLine(terminal, "Reply with exactly the word FRESH and nothing else.");
      await idle();
      view.socket.close();
      view = watch(id);
      await until("the new conversation", () => view.snapshot && key() !== old, 60_000);
    };
    await cleared();
    page.cut.down = false;
    await page.context().setOffline(false);
    await sleep(8000);
    expect(typed("word TANGO-ONE") === 0, "(a) typed in the new conversation");
    results.push(`(a) not typed, tab says: ${/another conversation/.test(await panel(page).innerText()) ? "written for another conversation" : "nothing about it"}`);
    await page.context().close();
    for (const [word, call] of [["UNIFORM-ONE", "capture-pane -p -J -e"], ["VICTOR-ONE", "set-buffer"]]) {
      await idle();
      arm(call);
      const pending = send(`Reply with exactly the word ${word} and nothing else.`);
      await caught().catch(async (error) => {
        const answer = await pending;
        throw new Error(`${error.message} (${call}); the send answered ${answer.state} ${answer.error?.code ?? ""}; key sent ${key()}`);
      });
      // Within the hold: /clear only, the new session comes right after.
      keys("-l", "/clear");
      keys("Enter");
      await sleep(5000);
      release();
      const answer = await pending;
      await sleep(10_000);
      const left = paneText().includes(word);
      keys("C-u");
      expect(typed(`word ${word}`) === 0, `${call}: submitted`);
      results.push(`${call}: ${answer.state} ${answer.error?.code ?? ""}${left ? ", text left in the box" : ""}`);
      view.socket.close();
      view = watch(id);
      await until("a snapshot", () => view.snapshot, 30_000);
      await typeLine(terminal, "Reply with exactly the word AGAIN and nothing else.");
      await idle();
      view.socket.close();
      view = watch(id);
      await until("a snapshot", () => view.snapshot, 30_000);
    }
    return results.join("; ");
  });

  await row("19", { steps: "H2, H3, H4 and H5", expected: "no blind resend, duplicate, crossed conversation or late stop" }, async () => {
    const cases = rows.filter((each) => ["H2", "H3", "H4", "H5"].includes(each.row));
    expect(cases.length === 4 && cases.every((each) => each.result === "PASS"), cases.map((each) => `${each.row} ${each.result}`).join(", ") || "run with H2,H3,H4,H5");
    return "H2, H3, H4 and H5 passed";
  });

  await row("06", { steps: "ask for one subagent", expected: "a block with its own name and state" }, async () => {
    await idle();
    page = await openPage();
    await typeLine(terminal, "Use the Agent tool once to run wc -l a.txt, then reply OK.");
    await sleep(8000);
    await idle();
    await sleep(2000);
    expect(events("subagent").length > 0, `no subagent event; the call is an ordinary row (${events("tool_call").length} tool_call events)`);
    return "subagent block shown";
  });

  await row("21", { theme: "Snow country, Light, Dark, default", steps: "Terminal tab, typing, session list and the themes, a bash custom instance", expected: "as before" }, async () => {
    await idle();
    await api("POST", "/instances", { locationPath: repo, label: "smoke-bash", provider: "custom", command: "bash" });
    const shell = (await api("GET", "/instances")).find((each) => each.label === "smoke-bash");
    h.created.push(shell.id);
    const shellTerminal = attach(shell.id);
    await shellTerminal.ready;
    await sleep(2000);
    await typeLine(shellTerminal, "echo CUSTOM-OK");
    await until("the shell output", () => tmux("capture-pane", "-p", "-t", shell.tmuxSession).includes("CUSTOM-OK"), 20_000);
    shellTerminal.socket.close();
    for (const theme of ["snow-country", "light", "dark", "dashboard"]) {
      page = await openPage(1440, 900, theme);
      await page.getByRole("tablist", { name: "Session views" }).getByRole("tab", { name: "Terminal" }).click();
      await see(page.locator(".xterm"));
      await see(page.getByText("smoke-bash", { exact: true }));
      await page.screenshot({ path: path.join(evidence, `row-21-${theme}.png`) });
      await page.context().close();
    }
    return "Terminal, session list and a custom shell work in four themes";
  });

  // Flags: no new setting, the existing ones decide.
  await row("flags", { steps: "write off, then enabled off, then both on", expected: "read-only tab, then no tab" }, async () => {
    await api("PUT", "/config/conversation", { providers: { claude: { read: true, write: false } } });
    page = await openPage();
    await sleep(3000);
    const boxes = await box(page).count();
    await page.context().close();
    await api("PUT", "/config/conversation", { enabled: false });
    page = await browser.newPage();
    await page.goto(base);
    await page.getByRole("tablist", { name: "Session views" }).waitFor().catch(() => {});
    await sleep(2000);
    const tabs = await page.getByRole("tab", { name: "Conversation" }).count();
    await api("PUT", "/config/conversation", { enabled: true });
    await api("PUT", "/config/conversation", { providers: { claude: { read: true, write: true } } });
    expect(boxes === 0 && tabs === 0, `write off: ${boxes} boxes; enabled off: ${tabs} tabs`);
    return "write off: no box; enabled off: no tab";
  });

  await browser.close();
  const file = path.join(evidence, "results.json");
  const before = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
  writeFileSync(file, JSON.stringify([...before.filter((each) => !rows.some((now) => now.row === each.row)), ...rows], null, 2));
  console.log(rows.map((each) => `${each.row} ${each.result}: ${each.obtained}`).join("\n"));
}
