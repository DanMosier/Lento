/** Convert: Shift+click ticks every piece between, in To convert, Queue and Review. */
import type { Locator } from "@playwright/test";
import { expect, LIBRARY, openImport, test, useFakeLibrary } from "./fixtures";

const letters = ["a", "b", "c", "d", "e"];
const pieces = (kind: string, extra: object) =>
  letters.map((k) => ({ id: `${kind}_${k}`, title: `${kind} ${k.toUpperCase()}`, composer: "X", files: [{ name: `${kind}_${k}__x.pdf`, kind: "pdf", variant: "x", ...extra }] }));
const LIB = {
  ...LIBRARY,
  pieces: [
    ...pieces("New", {}),
    ...pieces("Failed", { convert_failed: true }),
    ...pieces("Queued", { requested: true }),
    ...pieces("Done", {}).map((p) => ({ ...p, files: [{ ...p.files[0], musicxml: `${p.id}__x.musicxml` }] })),
  ],
};

const boxes = (list: Locator) => list.locator('li input[type="checkbox"]');
const ticks = (list: Locator) => boxes(list).evaluateAll((bs) => bs.map((b) => Number((b as HTMLInputElement).checked)).join(""));

test.beforeEach(async ({ page }) => {
  await useFakeLibrary(page, LIB);
  await openImport(page, "convert");
  await expect(page.locator("#cv-todo li").first()).toBeVisible();
});

test("To convert: Shift+click ticks every PDF between, either way round, and unticks them too", async ({ page }) => {
  const list = page.locator("#cv-todo");
  await boxes(list).nth(3).click();
  await boxes(list).nth(1).click({ modifiers: ["Shift"] });
  expect(await ticks(list)).toBe("01110");
  await expect(page.locator("#cv-go")).toHaveText("Queue 3 for my PC");
  await boxes(list).nth(2).click({ modifiers: ["Shift"] }); // was ticked: unticks from the last one clicked
  expect(await ticks(list)).toBe("00010");
  await expect(page.locator("#cv-go")).toHaveText("Queue 1 for my PC");
});

test("To convert: Shift+click on a title ticks up to it instead of opening the piece", async ({ page }) => {
  const list = page.locator("#cv-todo");
  await boxes(list).nth(0).click();
  await list.locator(".cv-row-info").nth(2).click({ modifiers: ["Shift"] });
  expect(await ticks(list)).toBe("11100");
  await expect(page.locator("#cv-go")).toHaveText("Queue 3 for my PC");
  await expect(page.locator("#lib-detail")).toBeHidden();
});

test("To convert: the range starts from the same piece after a new sort, and Failed keeps its own", async ({ page }) => {
  const list = page.locator("#cv-todo");
  await boxes(list).nth(0).click(); // New A, last once sorted Z-A
  await page.selectOption("#cv-sort", "za");
  await boxes(list).nth(2).click({ modifiers: ["Shift"] });
  expect(await ticks(list)).toBe("00111");
  const failed = page.locator("#cv-failed");
  await boxes(failed).nth(1).click({ modifiers: ["Shift"] }); // nothing ticked here before: just this one
  expect(await ticks(failed)).toBe("01000");
  await boxes(failed).nth(3).click({ modifiers: ["Shift"] });
  await expect(page.locator("#cv-retry")).toHaveText("Try 3 again on my PC");
});

test("Queue: Shift+click on a row ticks every queued piece between", async ({ page }) => {
  await page.click("#cv-tab-queue");
  const list = page.locator("#cv-queue");
  await expect(boxes(list)).toHaveCount(5);
  await list.locator(".cv-pick label").nth(1).click();
  await list.locator(".cv-pick label").nth(4).click({ modifiers: ["Shift"] });
  expect(await ticks(list)).toBe("01111");
  await expect(page.locator("#cv-q-remove")).toHaveText("Remove 4 from queue");
});

test("Review: Shift+click ticks every conversion between, on the box or the row", async ({ page }) => {
  await page.click("#cv-tab-review");
  const list = page.locator("#cv-rv-list");
  await expect(boxes(list)).toHaveCount(5);
  await boxes(list).nth(0).click();
  await boxes(list).nth(2).click({ modifiers: ["Shift"] });
  await expect(page.locator("#cv-rv-count")).toHaveText("3 selected");
  await list.locator("label").nth(4).click({ modifiers: ["Shift"] });
  await expect(page.locator("#cv-rv-count")).toHaveText("5 selected");
  expect(await ticks(list)).toBe("11111");
});
