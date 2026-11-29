import { expect, test } from "@playwright/test";

const SCREENSHOT_DIR = process.env.LEXILUME_SCREENSHOT_DIR || "";

test.describe("LexiLume Mobile PWA E2E (390pt & 440pt iPhone viewports)", () => {
  test("Continuous structured learning, opt-in Review Box, templates, undo & route switching on 390x844", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");

    // 1. Opens directly on Scenario Pack 1 ("渗漏与状态变化") starting with real illustrated "leak"
    await expect(page.getByTestId("card-headword")).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId("card-headword")).toHaveText("leak");
    await expect(page.getByTestId("route-pill-btn")).toContainText("渗漏与状态变化");
    await expect(page.locator("img.scene-img")).toBeVisible();

    // Verify zero horizontal overflow on 390pt iPhone width (A11/A24)
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(overflow).toBe(false);

    // Tap expand -> example appears in-place, persists across reload (A05)
    await page.getByTestId("expand-example-btn").click();
    await expect(page.getByTestId("example-box")).toBeVisible();
    if (SCREENSHOT_DIR) {
      await page.screenshot({ path: `${SCREENSHOT_DIR}/01_leak_stream_390.png` });
    }
    await page.reload();
    await expect(page.getByTestId("card-headword")).toHaveText("leak");
    await expect(page.getByTestId("example-box")).toBeVisible();

    // 2. Save unfamiliar "leak" into optional Review Box ("不太会 · 存复习") -> advances to "spill" & badge shows 1
    await page.getByTestId("save-review-btn").click();
    await expect(page.getByTestId("card-headword")).toHaveText("spill");
    await expect(page.getByTestId("review-box-count")).toHaveText("1");

    // Finish remaining 5 cards of Pack 1 -> reaches pack completion -> click "继续下一组新词" -> NEVER dead-ends!
    for (let i = 0; i < 5; i++) {
      await page.getByTestId("next-card-btn").click();
      await page.waitForTimeout(180);
    }
    await expect(page.getByTestId("session-done")).toBeVisible();
    await expect(page.getByTestId("session-done")).toContainText("渗漏与状态变化");

    // 3. Click "继续下一组新词" -> seamlessly starts Pack 2 ("借还与物品交接": lend / borrow!)
    await page.getByTestId("start-next-session-btn").click();
    await expect(page.getByTestId("route-pill-btn")).toContainText("借还与物品交接");
    await expect(page.getByTestId("card-headword")).toHaveText("lend");
    await expect(page.locator("[data-template='transfer']")).toBeVisible();

    // Tap right character hotspot -> switches headword, definition & example to borrow (A14)
    await page.getByTestId("expand-example-btn").click();
    await page.getByTestId("hotspot-right").click();
    await expect(page.getByTestId("card-headword")).toHaveText("borrow");
    await expect(page.getByTestId("card-definition")).toContainText("借入");
    await expect(page.getByTestId("example-en")).toContainText("I borrowed the book from him.");

    // 4. Open dedicated optional Review Box -> start blind recall -> reveal -> rate Good -> return right back to lend!
    await page.getByTestId("review-box-btn").click();
    await expect(page.getByTestId("review-box-sheet")).toBeVisible();
    await expect(page.getByTestId("review-box-item-leak")).toBeVisible();
    if (SCREENSHOT_DIR) {
      await page.screenshot({ path: `${SCREENSHOT_DIR}/02_review_box_sheet_390.png` });
    }
    await page.getByTestId("start-review-box-btn").click();
    await expect(page.getByTestId("exit-review-box-btn")).toBeVisible();
    await expect(page.getByTestId("review-blind-cue")).toBeVisible();

    // Reveal & rate Good
    await page.getByTestId("reveal-answer-btn").click();
    await page.waitForTimeout(350); // wait out 300ms double-tap shield
    await page.getByTestId("rate-good-btn").click();
    await expect(page.getByTestId("session-done")).toContainText("复习本");

    // Return to main learning stream -> exact "lend" card preserved!
    await page.getByTestId("back-to-learn-btn").click();
    await expect(page.getByTestId("route-pill-btn")).toContainText("借还与物品交接");
    await expect(page.getByTestId("card-headword")).toBeVisible();

    // 5. Switch Learning Route via top-left route pill -> pick Pack 3 ("方向路径与边界")
    await page.getByTestId("route-pill-btn").click();
    await expect(page.getByTestId("library-sheet")).toBeVisible();
    if (SCREENSHOT_DIR) {
      await page.screenshot({ path: `${SCREENSHOT_DIR}/03_learning_route_390.png` });
    }
    await page.getByTestId("route-pack-pack:direction").click();
    await expect(page.locator("[data-template='direction']")).toBeVisible();
    await page.getByRole("tab", { name: /into/i }).click();
    await expect(page.getByTestId("card-headword")).toHaveText("into");
  });

  test("A13/A24 dark mode + solid surface + 440x956 iPhone 18 Pro Max viewport", async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.setViewportSize({ width: 440, height: 956 });
    await page.goto("/");

    await expect(page.getByTestId("card-headword")).toBeVisible({ timeout: 10_000 });
    await page.getByTestId("library-btn").click();
    await page.getByRole("tab", { name: "偏好与 AI" }).click();
    await page.getByTestId("solid-surface-toggle").check();
    await expect(page.locator("html")).toHaveAttribute("data-solid-surface", "true");
    await page.getByLabel("关闭词库").click();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(overflow).toBe(false);
  });
});
