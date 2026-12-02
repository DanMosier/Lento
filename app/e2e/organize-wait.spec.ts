/** Library > To file, when the app is waiting on the PC: the answer it waits for, and giving up on it. */
import { expect, test } from "./fixtures";
import { openScreen, ORGANIZE_PLAN, useFakeLibrary } from "./fixtures";

test.describe("a request the app waits on", () => {
  const wait = (page: import("@playwright/test").Page, minAgo: number, result: object) =>
    page.addInitScript(
      ([sent, res]) => {
        localStorage.setItem("lento.library.organizePending", JSON.stringify({ id: "old-1", step: "plan", sent }));
        (window as unknown as { __orgResult: unknown }).__orgResult = res;
      },
      [Date.now() - minAgo * 60_000, result] as const,
    );
  const reopen = async (page: import("@playwright/test").Page) => {
    await page.addInitScript((plan) => ((window as unknown as { __orgPlan: string }).__orgPlan = plan), ORGANIZE_PLAN);
    await useFakeLibrary(page);
    await openScreen(page, "library");
    await page.click("#lib-org-open");
    await expect(page.locator("#lib-org")).toBeVisible();
  };

  test("is found among the PC's recent answers", async ({ page }) => {
    await wait(page, 3, { at: new Date().toISOString(), last: { id: "new-2", step: "apply", ok: true, message: "filed 3 files" },
      recent: [{ id: "old-1", step: "plan", ok: true, message: "looked for new files: 5 in the plan" }, { id: "new-2", step: "apply", ok: true }] });
    await reopen(page);
    await expect(page.locator("#lib-org-status")).toContainText("Your PC: Looked for new files");
    await expect(page.locator("#lib-org-replan")).toBeEnabled();
  });

  test("stops once the PC took it and has answered later ones since", async ({ page }) => {
    // an older watcher kept only the latest answer: the phone waited for ever (1410 min)
    await wait(page, 1410, { at: new Date().toISOString(), last: { id: "new-2", step: "apply", ok: true, message: "filed 536 files" } });
    await reopen(page);
    await expect(page.locator("#lib-org-status")).toContainText("Your PC has done what you sent");
    await expect(page.locator("#lib-org-apply")).toBeEnabled();
  });

  test("can be given up on after a while", async ({ page }) => {
    await wait(page, 15, { at: new Date(Date.now() - 3600_000).toISOString(), last: { id: "older", step: "save", ok: true } });
    await reopen(page);
    await expect(page.locator("#lib-org-status")).toContainText("Waiting for your PC to look for new files (15 min so far)");
    await expect(page.locator("#lib-org-apply")).toBeDisabled();
    await page.click("#lib-org-unstick");
    await expect(page.locator("#lib-org-status")).toContainText("Stopped waiting");
    await expect(page.locator("#lib-org-unstick")).toBeHidden();
    await expect(page.locator("#lib-org-apply")).toBeEnabled();
  });
});
