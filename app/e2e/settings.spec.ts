/** Settings: changes are kept and reach the features that use them. */
import { goHome, openScreen, test, expect, useFakeLibrary } from "./fixtures";

test("tuning (A =) set here is used by the Tuner", async ({ page }) => {
  await openScreen(page, "settings");
  await page.fill("#set-a4", "442");
  await page.press("#set-a4", "Enter");
  await page.locator("#set-a4").blur();
  await goHome(page);
  await openScreen(page, "tuner");
  await expect(page.locator("#tuner-a4")).toHaveValue("442");
});

test("settings are still there after reloading the app", async ({ page }) => {
  await openScreen(page, "settings");
  await page.locator("#set-sound").selectOption("synth");
  await page.locator("#set-room").uncheck();
  await page.reload();
  await openScreen(page, "settings");
  await expect(page.locator("#set-sound")).toHaveValue("synth");
  await expect(page.locator("#set-room")).not.toBeChecked();
});

test("headphone delay slider shows its value", async ({ page }) => {
  await openScreen(page, "settings");
  await page.locator("#set-delay").fill("100");
  await expect(page.locator("#set-delay-out")).toContainText("100");
});

test("About shows the version and the problems list", async ({ page }) => {
  await openScreen(page, "settings");
  await expect(page.locator("#set-version")).not.toBeEmpty();
  await expect(page.locator("#set-problems")).toContainText("Nothing so far"); // a fresh device has no problems
  await expect(page.locator("#set-clear-problems")).toBeHidden(); // so there's nothing to clear
});

test("count-in length set here shows beside Practice's Count-in box and stays after reloading", async ({ page }) => {
  await openScreen(page, "settings");
  await page.locator("#set-count-in").selectOption("2");
  await expect(page.locator("#set-count-in-status")).toContainText("2 bars");
  await goHome(page);
  await openScreen(page, "practice");
  await expect(page.locator("#count-in-bars")).toHaveText(" (2 bars)");
  await page.reload();
  await openScreen(page, "settings");
  await expect(page.locator("#set-count-in")).toHaveValue("2");
});

test("fermata and caesura lengths start at 2× and 1 beat, and stay after reloading", async ({ page }) => {
  await openScreen(page, "settings");
  await expect(page.locator("#set-fermata")).toHaveValue("2");
  await expect(page.locator("#set-caesura")).toHaveValue("1");
  await page.locator("#set-fermata").selectOption("3");
  await expect(page.locator("#set-holds-status")).toContainText("held 3× as long");
  await page.locator("#set-caesura").selectOption("0");
  await expect(page.locator("#set-holds-status")).toContainText("no pause");
  await page.reload();
  await openScreen(page, "settings");
  await expect(page.locator("#set-fermata")).toHaveValue("3");
  await expect(page.locator("#set-caesura")).toHaveValue("0");
});

test("Your PC names the PC that runs conversions, and What runs where lists each feature", async ({ page }) => {
  await useFakeLibrary(page);
  await page.evaluate(async () => {
    const { DriveLibrary } = await import(/* @vite-ignore */ "/src/core/library/library.ts");
    (DriveLibrary.prototype as unknown as Record<string, unknown>).pcStatus = async () => ({
      pc: "CELLO-PC", state: "idle", heartbeat: new Date().toISOString(), interval_s: 30, queue: [], current: null, results: [],
    });
  });
  await openScreen(page, "settings");
  await page.locator("#set-pc-check").click();
  await expect(page.locator("#set-pc-name")).toHaveText("CELLO-PC");
  await expect(page.locator("#set-pc-text")).toContainText("is on and watching");
  await page.locator(".where-list summary").click();
  await expect(page.locator("#set-where li", { hasText: /^Import/ })).toContainText("Needs your PC");
  await expect(page.locator("#set-where li", { hasText: "Tuner" })).toContainText("This device");
  // shown again at once next time, before checking
  await page.reload();
  await openScreen(page, "settings");
  await expect(page.locator("#set-pc-name")).toHaveText("CELLO-PC");
});

test("Your PC waits for Google Drive before calling a quiet PC off; Check now looks twice, and Restart PC watcher asks the PC", async ({ page }) => {
  await useFakeLibrary(page);
  await page.evaluate(async () => {
    const { DriveLibrary } = await import(/* @vite-ignore */ "/src/core/library/library.ts");
    const w = window as unknown as { __reads: number; __restarts: number };
    w.__reads = 0;
    w.__restarts = 0;
    const P = DriveLibrary.prototype as unknown as Record<string, unknown>;
    P.pcStatus = async () => {
      w.__reads++;
      // the copy on Drive is 22 minutes old: Google Drive on the PC hasn't uploaded the newer ones yet
      return { pc: "CELLO-PC", state: "idle", heartbeat: new Date(Date.now() - 22 * 60_000).toISOString(), interval_s: 30, beat_s: 10, queue: [], current: null, results: [] };
    };
    P.askPcRestart = async () => {
      w.__restarts++;
    };
  });
  await openScreen(page, "settings");
  const before = await page.evaluate(() => (window as unknown as { __reads: number }).__reads);
  await page.locator("#set-pc-check").click();
  await expect(page.locator("#set-pc-check")).toHaveText("Checking…");
  await expect(page.locator("#set-pc")).toHaveAttribute("data-state", "late");
  await expect(page.locator("#set-pc-text")).toContainText("Haven't heard from CELLO-PC for 22 min");
  await expect(page.locator("#set-pc-beat")).toContainText("Waiting for Google Drive");
  await expect(page.locator("#set-pc-check")).toHaveText("Check now", { timeout: 8000 });
  expect(await page.evaluate(() => (window as unknown as { __reads: number }).__reads) - before).toBeGreaterThanOrEqual(2); // looked once more
  await page.locator("#set-pc-restart").click();
  await expect(page.locator("#set-pc-asked")).toContainText("Asked.");
  expect(await page.evaluate(() => (window as unknown as { __restarts: number }).__restarts)).toBe(1);
  await page.locator(".pc-help summary").click();
  await expect(page.locator(".pc-help")).toContainText("Lento library watcher.vbs");
  if (process.env.SHOT_DIR) await page.locator("#set-pc-head").evaluate((el) => el.scrollIntoView());
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/settings-late-${test.info().project.name}.png` });
});

test("Your PC shows the last lines of the watcher's log in a small box, with a link to the whole file in Drive", async ({ page }) => {
  await useFakeLibrary(page);
  await page.evaluate(() => {
    const rows = Array.from({ length: 260 }, (_, i) => `2026-12-02 06:${String(Math.floor(i / 10)).padStart(2, "0")}:00  checked score ${i}: fine`);
    rows.push("2026-12-02 06:59:30  lookup: couldn't reach IMSLP", "2026-12-02 06:59:40  done: 2 converted, 0 failed");
    (window as unknown as { __watchLog: unknown }).__watchLog = { text: rows.join("\n") + "\n", link: "https://drive.google.com/file/d/LOG/view", modifiedTime: new Date().toISOString(), cut: false };
  });
  await openScreen(page, "settings");
  await page.locator("#set-pc-check").click();
  const log = page.locator("#set-log");
  await expect(log.locator("li:not(.day)")).toHaveCount(200);
  await expect(log.locator("li").last()).toContainText("06:59:40done: 2 converted, 0 failed");
  await expect(log.locator("li.problem")).toHaveText(["06:59:30lookup: couldn't reach IMSLP"]);
  await expect(page.locator("#set-log-open")).toHaveAttribute("href", "https://drive.google.com/file/d/LOG/view");
  await expect(page.locator("#set-log-when")).toContainText("last written just now");
  // a small box scrolled to the newest line, not the whole screen
  const box = await log.boundingBox();
  expect(box!.height).toBeLessThan(220);
  expect(await log.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(4);
});

test("Your PC shows a live 'Ready, waiting for work' heartbeat, under its name and at the bottom of the log, counting up", async ({ page }) => {
  await useFakeLibrary(page);
  await page.evaluate(async () => {
    const { DriveLibrary } = await import(/* @vite-ignore */ "/src/core/library/library.ts");
    const w = window as unknown as { __beat: string; __watchLog: unknown };
    w.__beat = new Date(Date.now() - 3000).toISOString();
    (DriveLibrary.prototype as unknown as Record<string, unknown>).pcStatus = async () => ({
      pc: "CELLO-PC", state: "idle", heartbeat: w.__beat, interval_s: 30, beat_s: 10, queue: [], current: null, results: [],
    });
    w.__watchLog = { text: "2026-12-13 19:20:00  library changed: library.json rebuilt (412 pieces)\n2026-12-13 19:20:01  Ready, waiting for work (looking every 30 s)\n", modifiedTime: new Date().toISOString(), cut: false };
  });
  await openScreen(page, "settings");
  await page.locator("#set-pc-check").click();
  const beat = page.locator("#set-pc-beat");
  await expect(beat).toHaveText(/^Ready, waiting for work · last check \d+ s ago$/);
  const live = page.locator("#set-log li.live");
  await expect(live).toHaveText(/^Ready, waiting for work · last check \d+ s ago$/);
  await expect(page.locator("#set-log li").last()).toHaveClass(/live/);
  const first = Number(/(\d+) s ago/.exec((await beat.textContent())!)![1]);
  await expect.poll(async () => Number(/(\d+) s ago/.exec((await beat.textContent())!)![1]), { timeout: 4000 }).toBeGreaterThan(first);
  // a stopped watcher has no live line
  await page.evaluate(async () => {
    const { DriveLibrary } = await import(/* @vite-ignore */ "/src/core/library/library.ts");
    (DriveLibrary.prototype as unknown as Record<string, unknown>).pcStatus = async () => ({
      pc: "CELLO-PC", state: "stopped", heartbeat: new Date().toISOString(), interval_s: 30, queue: [], current: null, results: [],
    });
  });
  await page.locator("#set-pc-check").click();
  await expect(beat).toBeHidden();
  await expect(live).toHaveCount(0);
});

test("Your PC says when there's no watcher log yet", async ({ page }) => {
  await useFakeLibrary(page);
  await openScreen(page, "settings");
  await page.locator("#set-log-refresh").click();
  await expect(page.locator("#set-log")).toContainText("No log yet");
  await expect(page.locator("#set-log-open")).toBeHidden();
});


test("PDF conversion engines: reorder, turn on trying the next engine, and it's saved for the PC", async ({ page }) => {
  await useFakeLibrary(page);
  await page.evaluate(async () => {
    const { DriveLibrary } = await import(/* @vite-ignore */ "/src/core/library/library.ts");
    const P = DriveLibrary.prototype as unknown as Record<string, unknown>;
    const w = window as unknown as { __engFile?: unknown };
    P.writeRootJson = async (name: string, content: unknown) => {
      if (name === "lento-convert.json") w.__engFile = content;
    };
    P.pcStatus = async () => ({
      pc: "CELLO-PC", state: "idle", heartbeat: new Date().toISOString(), interval_s: 30, queue: [], current: null, results: [],
      engines: { homr: true, legato: true, audiveris: false },
    });
  });
  await openScreen(page, "settings");
  const rows = page.locator("#set-eng-list li");
  await expect(rows).toHaveCount(4);
  await expect(rows.first()).toContainText("homr");
  // Flat costs money, so it arrives turned off
  await expect(page.locator('#set-eng-list li[data-engine="flat"] input')).not.toBeChecked();
  await expect(page.locator("#set-eng-status")).toContainText("converts every PDF with homr");
  // the PC says Audiveris isn't installed
  await page.locator("#set-pc-check").click();
  await expect(page.locator('#set-eng-list li[data-engine="audiveris"]')).toContainText("Not installed on your PC");
  // Legato-2 first, then homr; Audiveris off
  await page.getByRole("button", { name: "Move Legato-2 up" }).click();
  await expect(rows.first()).toContainText("Legato-2");
  await expect(page.getByRole("button", { name: "Move Legato-2 down" })).toBeFocused(); // keyboard stays on the row
  await page.locator('#set-eng-list li[data-engine="audiveris"] input').uncheck();
  await page.locator("#set-eng-fallback").selectOption("unreliable");
  await expect(page.locator("#set-eng-status")).toContainText("tries Legato-2 first");
  await expect(page.locator("#set-eng-status")).toContainText("Saved");
  expect(await page.evaluate(() => (window as unknown as { __engFile: { engines: string[]; fallback: string } }).__engFile)).toMatchObject({
    engines: ["legato", "homr"],
    fallback: "unreliable",
  });
  // the last engine in use can't be turned off
  await page.locator('#set-eng-list li[data-engine="homr"] input').uncheck();
  await expect(page.locator('#set-eng-list li[data-engine="legato"] input')).toBeDisabled();
  // kept after reloading
  await page.reload();
  await openScreen(page, "settings");
  await expect(rows.first()).toContainText("Legato-2");
  await expect(page.locator("#set-eng-fallback")).toHaveValue("unreliable");
});

test("Flat token goes to the library folder for the PC, never kept on the device", async ({ page }) => {
  await useFakeLibrary(page);
  await page.evaluate(async () => {
    const { DriveLibrary } = await import(/* @vite-ignore */ "/src/core/library/library.ts");
    const P = DriveLibrary.prototype as unknown as Record<string, unknown>;
    const w = window as unknown as { __secrets?: unknown };
    P.writeRootJson = async (name: string, content: unknown) => {
      if (name === "lento-secrets.json") w.__secrets = content;
    };
  });
  await openScreen(page, "settings");
  await page.locator("#set-flat summary").click();
  await page.locator("#set-flat-save").click();
  await expect(page.locator("#set-flat-status")).toContainText("Paste the token first");
  await page.locator("#set-flat-token").fill("tok-123");
  await page.locator("#set-flat-save").click();
  await expect(page.locator("#set-flat-status")).toContainText("Saved");
  await expect(page.locator("#set-flat-token")).toHaveValue("");
  expect(await page.evaluate(() => (window as unknown as { __secrets: { flat_token: string } }).__secrets.flat_token)).toBe("tok-123");
  const stored = await page.evaluate(() => JSON.stringify(localStorage));
  expect(stored).not.toContain("tok-123");
});

test("Start fresh asks twice, then sends the PC one request to clear verdicts and locks", async ({ page }) => {
  await useFakeLibrary(page);
  await page.evaluate(async () => {
    const { DriveLibrary } = await import(/* @vite-ignore */ "/src/core/library/library.ts");
    const P = DriveLibrary.prototype as unknown as Record<string, unknown>;
    const w = window as unknown as { __reqs: { name: string; body: Record<string, unknown> }[] };
    w.__reqs = [];
    P.sendRequest = async (name: string, body: Record<string, unknown>) => {
      w.__reqs.push({ name, body });
    };
  });
  await openScreen(page, "settings");
  await page.locator("#set-fresh").click();
  await expect(page.locator("#set-fresh")).toContainText("Yes, clear");
  await page.locator("#set-fresh-cancel").click();
  await expect(page.locator("#set-fresh")).toContainText("Start fresh");
  expect(await page.evaluate(() => (window as unknown as { __reqs: unknown[] }).__reqs.length)).toBe(0);
  await page.locator("#set-fresh").click();
  // Lento's own conversions (one homr score in the test library) go too, unless unticked
  await expect(page.locator("#set-fresh")).toHaveText("Yes, clear everything and delete 1 MusicXML");
  await expect(page.locator("#set-fresh-xml-text")).toContainText("the 1 MusicXML file Lento converted");
  await page.locator("#set-fresh").click();
  await expect(page.locator("#set-fresh-status")).not.toBeEmpty();
  const reqs = await page.evaluate(() => (window as unknown as { __reqs: { name: string; body: Record<string, unknown> }[] }).__reqs);
  expect(reqs).toHaveLength(1);
  expect(reqs[0].name).toMatch(/^reset__.+\.json$/);
  expect(reqs[0].body).toMatchObject({ step: "start-fresh", verdicts: true, locks: true, musicxml: true });
  // unticked: only approvals and locks
  await page.locator("#set-fresh-xml").uncheck();
  await page.locator("#set-fresh").click();
  await expect(page.locator("#set-fresh")).toHaveText("Yes, clear all approvals and locks");
  await page.locator("#set-fresh").click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __reqs: unknown[] }).__reqs.length)).toBe(2);
  const second = await page.evaluate(() => (window as unknown as { __reqs: { body: Record<string, unknown> }[] }).__reqs[1].body);
  expect(second).toMatchObject({ musicxml: false });
});

test("Readable names: the plan is one tap, renaming and undoing ask twice", async ({ page }) => {
  await useFakeLibrary(page);
  await page.evaluate(async () => {
    const { DriveLibrary } = await import(/* @vite-ignore */ "/src/core/library/library.ts");
    const P = DriveLibrary.prototype as unknown as Record<string, unknown>;
    const w = window as unknown as { __reqs: { name: string; body: Record<string, unknown> }[] };
    w.__reqs = [];
    P.sendRequest = async (name: string, body: Record<string, unknown>) => {
      w.__reqs.push({ name, body });
    };
  });
  await openScreen(page, "settings");
  const reqs = () => page.evaluate(() => (window as unknown as { __reqs: { name: string; body: Record<string, unknown> }[] }).__reqs);
  await page.locator("#set-rn-plan").click();
  await expect(page.locator("#set-rn-status")).toContainText("Nothing is renamed");
  expect((await reqs())[0]).toMatchObject({ name: expect.stringMatching(/^rename__\d+\.json$/), body: { step: "plan" } });
  await page.locator("#set-rn-apply").click();
  await expect(page.locator("#set-rn-apply")).toHaveText("Yes, rename every piece");
  await page.locator("#set-rn-cancel").click();
  await expect(page.locator("#set-rn-apply")).toHaveText("Rename now…");
  expect(await reqs()).toHaveLength(1);
  await page.locator("#set-rn-apply").click();
  await page.locator("#set-rn-apply").click();
  await expect.poll(async () => (await reqs()).length).toBe(2);
  expect((await reqs())[1].body).toMatchObject({ step: "apply" });
  await page.locator("#set-rn-undo").click();
  await expect(page.locator("#set-rn-undo")).toHaveText("Yes, put the old names back");
  await page.locator("#set-rn-undo").click();
  await expect.poll(async () => (await reqs()).length).toBe(3);
  expect((await reqs())[2].body).toMatchObject({ step: "undo" });
});

test("PDF conversion engines say what homr has learned from your corrections", async ({ page }, info) => {
  await useFakeLibrary(page);
  await page.evaluate(async () => {
    const { DriveLibrary } = await import(/* @vite-ignore */ "/src/core/library/library.ts");
    (DriveLibrary.prototype as unknown as Record<string, unknown>).pcStatus = async () => ({
      pc: "CELLO-PC", state: "idle", heartbeat: new Date().toISOString(), interval_s: 30, queue: [], current: null, results: [],
      homr_learning: {
        scores: 14, per_100_bars: 2.4, staves: 120, worth_from: 300,
        top: [{ label: "wrong clef", count: 6 }, { label: "note in the wrong octave", count: 5 }, { label: "a barline where there is none (often a dashed line)", count: 3 }],
        fixes_on: ["clef:cello:C3>C4", "merge_bars"],
      },
    });
  });
  await openScreen(page, "settings");
  await expect(page.locator("#set-learn")).toBeHidden();
  await page.locator("#set-pc-check").click();
  const learn = page.locator("#set-learn");
  await expect(learn).toBeVisible();
  await expect(learn).toContainText("From 14 homr readings you corrected or approved");
  await expect(learn).toContainText("cello tenor clefs read as alto");
  if (process.env.LENTO_SHOTS) {
    await learn.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.LENTO_SHOTS}/settings-learned-${info.project.name}.png` });
  }
});

test("Flat out of credits: flagged under the engines, and Try Flat again tells the PC", async ({ page }, info) => {
  if (process.env.LENTO_DARK) await page.emulateMedia({ colorScheme: "dark" });
  await useFakeLibrary(page);
  await page.evaluate(async () => {
    const { DriveLibrary } = await import(/* @vite-ignore */ "/src/core/library/library.ts");
    const P = DriveLibrary.prototype as unknown as Record<string, unknown>;
    const w = window as unknown as { __sent?: string[] };
    P.sendRequest = async (name: string) => void (w.__sent = [...(w.__sent ?? []), name]);
    P.pcStatus = async () => ({
      pc: "CELLO-PC", state: "idle", heartbeat: new Date().toISOString(), interval_s: 30, queue: [], current: null, results: [],
      engines: { homr: true, legato: true, audiveris: false, flat: true },
      flat: { out_of_credits: true, since: new Date(Date.now() - 3600_000).toISOString(), pdf: "dvorak_silent_woods__imslp.pdf", message: "Flat is out of credits", credits: 0, checked: new Date().toISOString() },
    });
  });
  await openScreen(page, "settings");
  await expect(page.locator("#set-flat-flag")).toBeHidden();
  await page.locator("#set-pc-check").click();
  const flag = page.locator("#set-flat-flag");
  await expect(flag).toBeVisible();
  await expect(flag).toContainText("Flat ran out of credits on");
  await expect(flag).toContainText("dvorak_silent_woods__imslp");
  await expect(flag).toContainText("Flat said 0 credits left");
  await expect(page.locator('#set-eng-list li[data-engine="flat"]')).toContainText("Out of credits: skipped");
  if (process.env.LENTO_SHOTS) {
    await page.locator('#set-eng-list li[data-engine="flat"]').evaluate((el) => el.scrollIntoView({ block: "start" }));
    await page.screenshot({ path: `${process.env.LENTO_SHOTS}/settings-flat-out-${info.project.name}${process.env.LENTO_DARK ? "-dark" : ""}.png` });
  }
  // ✕ closes the box; the note by Flat in the list stays
  await page.locator("#set-flat-x").click();
  await expect(flag).toBeHidden();
  await expect(page.locator('#set-eng-list li[data-engine="flat"]')).toContainText("Out of credits: skipped");
  await page.evaluate(() => localStorage.removeItem("lento.flat.closed"));
  await page.locator("#set-pc-check").click();
  await expect(flag).toBeVisible();
  await page.locator("#set-flat-retry").click();
  await expect(flag).toBeHidden();
  await expect(page.locator("#set-flat-status")).toContainText("Asked your PC to use Flat again");
  const sent = await page.evaluate(() => (window as unknown as { __sent?: string[] }).__sent ?? []);
  expect(sent.length).toBe(1);
  expect(sent[0]).toMatch(/^flat_retry__\d+\.json$/);
});

test("Batch import data asks your PC to look pieces up, shows progress, and what it found is taken piece by piece", async ({ page }) => {
  test.setTimeout(40_000);
  await useFakeLibrary(page);
  await page.evaluate(async () => {
    const { DriveLibrary } = await import(/* @vite-ignore */ "/src/core/library/library.ts");
    const P = DriveLibrary.prototype as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
    const w = window as unknown as { __batch: unknown; __batchProgress: unknown; __sent: { name: string; body: Record<string, unknown> }[] };
    w.__sent = [];
    w.__batchProgress = { state: "running", asked: "2026-12-15T06:00:00+00:00", total: 3, done: 2, left: 1, found: 2, new: 1 };
    w.__batch = {
      state: "running",
      asked: "2026-12-15T06:00:00+00:00",
      results: {
        bach_suite: { at: "x", source: "IMSLP", page: "Cello Suite No.1", sure: true, found: { title: "Cello Suite No.1, BWV 1007", composer: "Bach", year: "1720" } },
        elgar_salut: { at: "x", source: "IMSLP", sure: true, found: { composer: "Elgar" } }, // nothing new
      },
    };
    const rootJson = P.readRootJson;
    const reqJson = P.readRequestsJson;
    const send = P.sendRequest;
    P.readRootJson = async function (this: unknown, name: unknown) {
      return name === "details-batch.json" ? w.__batch : rootJson.call(this, name);
    };
    P.readRequestsJson = async function (this: unknown, name: unknown) {
      return name === "_details_batch.json" ? w.__batchProgress : reqJson.call(this, name);
    };
    P.sendRequest = async function (this: unknown, name: unknown, body: unknown) {
      w.__sent.push({ name: name as string, body: body as Record<string, unknown> });
      return send.call(this, name, body);
    };
  });
  await openScreen(page, "settings");
  const sent = () => page.evaluate(() => (window as unknown as { __sent: { name: string; body: Record<string, unknown> }[] }).__sent);
  await expect(page.locator("#set-bd-status")).toContainText("2 of 3 pieces");
  await expect(page.locator("#set-bd-bar")).toBeVisible();
  await expect(page.locator("#set-bd-stop")).toBeVisible();

  // review: only the piece with something new; Open shows what was found beside each box, with Use all
  await page.locator("#set-bd-review").click();
  const rows = page.locator("#set-bd-list .bd-row");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Bach Suite");
  await rows.first().getByRole("button", { name: "Open" }).click();
  const edit = rows.first().locator(".lib-edit");
  await expect(edit.locator("label", { has: page.locator('[data-field="title"]') })).toContainText("Found: Cello Suite No.1, BWV 1007");
  expect((await sent()).length).toBe(0); // nothing asked of the PC by reviewing
  await edit.getByRole("button", { name: "Use all" }).click();
  await expect(edit.locator('[data-field="title"]')).toHaveValue("Cello Suite No.1, BWV 1007");
  await expect(edit.locator('[data-field="year"]')).toHaveValue("1720");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await sent()).length).toBe(1);
  const [lock] = await sent();
  expect(lock.name).toMatch(/^details__/);
  expect(lock.body).toMatchObject({ step: "lock", pieces: { bach_suite: { title: "Cello Suite No.1, BWV 1007", year: "1720" } } });
  await page.evaluate((id) => {
    (window as unknown as { __detailsAnswers?: unknown }).__detailsAnswers = { recent: [{ id, ok: true, step: "lock", problems: [] }] };
  }, lock.body.id as string);
  await expect(rows).toHaveCount(0, { timeout: 15_000 }); // saved: taken off the list
  await expect(page.locator("#set-bd-list")).toContainText("Nothing left to review");

  // starting a new batch drops the last one's results, so it asks twice
  await page.locator("#set-bd-which").selectOption("all");
  await page.locator("#set-bd-start").click();
  await expect(page.locator("#set-bd-start")).toHaveText("Yes, start over");
  expect((await sent()).length).toBe(1);
  await page.locator("#set-bd-start").click();
  await expect.poll(async () => (await sent()).length).toBe(2);
  const start = (await sent())[1];
  expect(start.name).toMatch(/^details_batch__/);
  expect(start.body).toMatchObject({ step: "start", which: "all" });
  await expect(page.locator("#set-bd-status")).toContainText("Nothing changes in your library");
});

test("Your PC shows each of the four lanes, and the log can show one lane's lines", async ({ page }) => {
  await useFakeLibrary(page);
  await page.evaluate(async () => {
    const { DriveLibrary } = await import(/* @vite-ignore */ "/src/core/library/library.ts");
    const now = Date.now();
    const at = (min: number) => new Date(now - min * 60_000).toISOString();
    const lane = (over: object) => ({ state: "idle", running: true, heartbeat: at(0), progress_at: at(0), ...over });
    (DriveLibrary.prototype as unknown as Record<string, unknown>).pcStatus = async () => ({
      pc: "CELLO-PC", state: "converting", mode: "lanes", heartbeat: at(0), interval_s: 30, beat_s: 10, current: "bach__suite.pdf",
      current_files: ["bach__suite.pdf"], queue: ["faure__elegie.pdf"], results: [], since: at(6), progress_at: at(0),
      batch: { total: 3, done: 1, started: at(20) }, page: { pdf: "bach__suite.pdf", page: 4, pages: 9 },
      job: { name: "scan_check", started: at(0.3) }, background: { scan_check: 12, pdfs: 0 },
      waiting: { counts: { convert: 2, original: 3 }, convert: ["faure__elegie"], at: at(0) },
      lanes: {
        convert: lane({ state: "converting", current_files: ["bach__suite.pdf"], since: at(6), batch: { total: 3, done: 1, started: at(20) }, page: { pdf: "bach__suite.pdf", page: 4, pages: 9 }, folder: "bach_suite" }),
        import: lane({ state: "organizing", current: "filing new PDFs from inbox", since: at(0.2) }),
        edit: lane({ state: "deleting", current: "moving and deleting pieces", since: at(1), progress: { done: 2, total: 3 } }),
        housekeeping: lane({ job: { name: "scan_check", started: at(0.3) } }),
      },
    });
    const rows = [
      "2026-12-18 05:32:37  starting the watcher in four lanes (Conversions, Importing, Editing data, Housekeeping)",
      "2026-12-18 05:32:37  [Conversions] 2 PDF(s) queued",
      "2026-12-18 05:32:40  [Conversions] page 4/9: bach__suite.pdf",
      "2026-12-18 05:32:41  [Editing data] originals delete-piece: moved popper_requiem/* (1 file) to Deleted (recoverable)",
      "2026-12-18 05:32:42  [Importing] inbox: filed pieces/unknown_the-swan/unknown_the-swan__score.pdf",
      "2026-12-18 05:32:43  [Housekeeping] scan check: graded 3 PDF(s) before conversion, 1 poor, 12 to go",
    ];
    (window as unknown as { __watchLog: unknown }).__watchLog = { text: rows.join("\n") + "\n", link: "https://drive.google.com/file/d/LOG/view", modifiedTime: new Date().toISOString(), cut: false };
  });
  await openScreen(page, "settings");
  await page.locator("#set-pc-check").click();
  const lanes = page.locator("#set-pc-lanes li");
  await expect(lanes).toHaveCount(4);
  await expect(lanes.nth(0)).toContainText("Conversions:Converting bach · suite (page 4 of 9)");
  await expect(lanes.nth(1)).toContainText("Importing:Filing new PDFs from inbox");
  await expect(lanes.nth(2)).toContainText("Editing data:Moving and deleting pieces: 2 of 3");
  await expect(lanes.nth(3)).toContainText("Housekeeping:Grading scans");
  const log = page.locator("#set-log");
  await expect(log.locator("li:not(.day) .lane")).toHaveCount(5);
  await page.locator("#set-log-lane").selectOption("Editing data");
  await expect(log.locator("li:not(.day):not(.live)")).toHaveCount(2); // the launcher's own line, and the lane's
  await expect(log.locator("li:not(.live)").last()).toContainText("moved popper_requiem");
  await page.locator("#set-log-lane").selectOption("");
  if (process.env.SHOT_DIR) {
    await page.locator("#set-pc-head").evaluate((el) => el.scrollIntoView());
    await page.screenshot({ path: `${process.env.SHOT_DIR}/lanes-${test.info().project.name}.png` });
    await page.locator(".pc-log").evaluate((el) => el.scrollIntoView());
    await page.screenshot({ path: `${process.env.SHOT_DIR}/lanes-log-${test.info().project.name}.png` });
  }
});
