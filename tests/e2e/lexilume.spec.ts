import { expect, test } from "@playwright/test";

const SCREENSHOT_DIR = process.env.LEXILUME_SCREENSHOT_DIR || "";

test.describe("LexiLume Mobile PWA E2E (390pt & 440pt iPhone viewports)", () => {
  test("A01/A02/A05/A14/A15/A16/A17 core learning flows on 390x844 iPhone viewport", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");

    // Wait for first card (leak) to render with its real CC BY 4.0 illustration
    await expect(page.getByTestId("card-headword")).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId("card-headword")).toHaveText("leak");
    await expect(page.locator("img.scene-img")).toBeVisible();

    // Verify zero horizontal overflow on 390pt iPhone width (A11/A24)
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(overflow).toBe(false);

    // Verify floating glass audio button is >= 44x44 CSS px (Section 03)
    const audioBox = await page.getByTestId("word-audio-btn").boundingBox();
    expect(audioBox).not.toBeNull();
    expect(audioBox!.width).toBeGreaterThanOrEqual(44);
    expect(audioBox!.height).toBeGreaterThanOrEqual(44);

    // A02: Tap expand bar / scene stage -> example appears in-place
    await page.getByTestId("expand-example-btn").click();
    await expect(page.getByTestId("example-box")).toBeVisible();
    if (SCREENSHOT_DIR) {
      await page.screenshot({ path: `${SCREENSHOT_DIR}/01_leak_expanded_390.png` });
    }

    // A05: Reload page -> exact expanded leak card restored from IndexedDB
    await page.reload();
    await expect(page.getByTestId("card-headword")).toHaveText("leak");
    await expect(page.getByTestId("example-box")).toBeVisible();

    // Advance to card 2 (lend / borrow interactive TransferTemplate)
    await page.getByTestId("next-card-btn").click();
    await expect(page.getByTestId("card-headword")).toHaveText("lend");
    await expect(page.locator("[data-template='transfer']")).toBeVisible();

    // Expand example on lend, then tap right character hotspot -> switches headword, definition & sentence to borrow! (A14)
    await page.getByTestId("expand-example-btn").click();
    await expect(page.getByTestId("example-en")).toContainText("I lent her the book.");
    await page.getByTestId("hotspot-right").click();
    await expect(page.getByTestId("card-headword")).toHaveText("borrow");
    await expect(page.getByTestId("card-definition")).toContainText("借入");
    await expect(page.getByTestId("example-en")).toContainText("I borrowed the book from him.");
    if (SCREENSHOT_DIR) {
      await page.screenshot({ path: `${SCREENSHOT_DIR}/02_lend_borrow_transfer_390.png` });
    }

    // A16 + A17: Switch scene to charger loan & test reversed + valid alternative free speech
    await page.getByTestId("switch-scene-btn").click();
    await page.getByTestId("switch-scene-input").fill("昨天我向同事借了一个充电器");
    await page.getByTestId("switch-scene-submit").click();
    await expect(page.getByTestId("example-en")).toContainText("charger");

    await page.getByTestId("free-speak-btn").click();
    await page.getByTestId("free-speak-input").fill("I lent my coworker a charger.");
    await page.getByTestId("free-speak-submit").click();
    await expect(page.getByTestId("feedback-card")).toContainText("方向");
    await page.getByLabel("关闭").click();

    // A02: Undo returns cleanly back to expanded leak!
    await page.getByTestId("undo-btn").click();
    await expect(page.getByTestId("card-headword")).toHaveText("leak");
    await expect(page.getByTestId("example-box")).toBeVisible();

    // A01: Full 7,304-word search in Library drawer + jump to DirectionTemplate ("toward")
    await page.getByTestId("library-btn").click();
    await expect(page.getByTestId("library-sheet")).toBeVisible();
    await page.getByTestId("library-search-input").fill("toward");
    await page.getByTestId("search-row-toward").click();
    await expect(page.locator("[data-template='direction']")).toBeVisible();
    await page.getByRole("tab", { name: /into/i }).click();
    await expect(page.locator("[data-template='direction']")).toHaveAttribute("data-path", "into");
    await expect(page.getByTestId("card-headword")).toHaveText("into");
    await expect(page.getByTestId("card-definition")).not.toContainText("朝；向");
    if (SCREENSHOT_DIR) {
      await page.screenshot({ path: `${SCREENSHOT_DIR}/03_direction_into_390.png` });
    }

    // A15: Jump to StateTemplate ("run out of")
    await page.getByTestId("library-btn").click();
    await page.getByTestId("library-search-input").fill("run out of");
    await page.getByTestId("search-row-curated-run-out-of").click();
    await expect(page.locator("[data-template='state']")).toBeVisible();
    if (SCREENSHOT_DIR) {
      await page.screenshot({ path: `${SCREENSHOT_DIR}/04_state_run_out_milk_390.png` });
    }
  });

  test("A13/A24 dark mode + solid surface + 440x956 iPhone 18 Pro Max viewport", async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.setViewportSize({ width: 440, height: 956 });
    await page.goto("/");

    await expect(page.getByTestId("card-headword")).toBeVisible({ timeout: 10_000 });
    await page.getByTestId("expand-example-btn").click();
    if (SCREENSHOT_DIR) {
      await page.screenshot({ path: `${SCREENSHOT_DIR}/05_dark_mode_440.png` });
    }

    // Toggle manual Solid Surface mode in Settings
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
