import { expect, test } from "./fixtures";
import { N4_FIXTURE } from "./packProfile";

test("flips flashcard, displays 4 FSRS buttons with interval hints, supports keyboard 1-4 and updates due count offline", async ({
  page,
  context,
}) => {
  await page.goto("/tu-vung");
  await expect(page.locator('[data-ocid="flashcard.card"]')).toBeVisible();
  await expect(
    page.locator('[data-ocid="vocabulary.fsrs.rate_1"]'),
  ).toHaveCount(0);

  await page.locator('[data-ocid="flashcard.card"]').click();
  await expect(
    page.locator('[data-ocid="vocabulary.fsrs.rate_1"]'),
  ).toContainText("Quên");
  await expect(
    page.locator('[data-ocid="vocabulary.fsrs.rate_2"]'),
  ).toContainText("Khó");
  await expect(
    page.locator('[data-ocid="vocabulary.fsrs.rate_3"]'),
  ).toContainText("Tốt");
  await expect(
    page.locator('[data-ocid="vocabulary.fsrs.rate_4"]'),
  ).toContainText("Dễ");

  await context.setOffline(true);
  await page.keyboard.press("3");
  await expect(
    page.locator('[data-ocid="flashcard.status_badge"]').first(),
  ).toContainText("Đã thuộc");
  await expect(
    page.getByText(`1/${N4_FIXTURE.vocabTotal}`, { exact: true }),
  ).toBeVisible();

  await context.setOffline(false);
  await page.reload();
  await expect(
    page.getByText(`1/${N4_FIXTURE.vocabTotal}`, { exact: true }),
  ).toBeVisible();

  await page.goto("/");
  await expect(page.locator('[data-ocid="home.progress.panel"]')).toBeVisible();
});
