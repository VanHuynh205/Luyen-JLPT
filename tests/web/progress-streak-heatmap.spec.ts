import { expect, test } from "./fixtures";
import { N4_FIXTURE } from "./packProfile";

test("preserves clean empty state on /tien-do with no heatmap or 0%, then shows streak and 84-cell heatmap after FSRS review", async ({
  page,
}) => {
  // Case 1: new user with 0 progress
  await page.goto("/tien-do");
  await expect(
    page.locator('[data-ocid="progress.empty_state"]'),
  ).toContainText("Bạn chưa có tiến độ nào ở cấp độ này");
  await expect(page.locator('[data-ocid="progress.heatmap"]')).toHaveCount(0);
  await expect(page.locator('[data-ocid="progress.daily_goal"]')).toHaveCount(
    0,
  );
  await expect(page.locator('[data-ocid="progress.page"]')).not.toContainText(
    "0%",
  );

  // Case 2: after reviewing 1 FSRS card
  await page.goto("/tu-vung");
  await page.locator('[data-ocid="flashcard.card"]').click();
  await page.locator('[data-ocid="vocabulary.fsrs.rate_3"]').click();
  await expect(
    page.getByText(`1/${N4_FIXTURE.vocabTotal}`, { exact: true }),
  ).toBeVisible();

  await page.goto("/tien-do");
  await expect(page.locator('[data-ocid="progress.daily_goal"]')).toBeVisible();
  await expect(page.locator('[data-ocid="progress.daily_goal"]')).toContainText(
    "1 ngày liên tiếp",
  );
  await expect(page.locator('[data-ocid="progress.heatmap"]')).toBeVisible();
  await expect(
    page.locator('[data-ocid="progress.heatmap"] [data-heatmap-cell]'),
  ).toHaveCount(84);
});
