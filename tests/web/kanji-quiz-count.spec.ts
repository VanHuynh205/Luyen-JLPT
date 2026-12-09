import { expect, test } from "./fixtures";
import { N4_FIXTURE, isPersonalStudy } from "./packProfile";

test("public-open kanji quiz modes reflect sample pool counts and clamp out-of-range inputs", async ({
  page,
}) => {
  test.skip(
    isPersonalStudy,
    "Personal-study counts are verified by the full range test below",
  );
  expect((await page.goto("/kanji"))?.status()).toBe(200);
  const mode = (id: string) =>
    page.locator(`[data-ocid="kanji_quiz.mode_${id}.toggle"]`);
  const all = page.locator('[data-ocid="kanji_quiz.count_all.toggle"]');
  const input = page.locator('[data-ocid="kanji_quiz.count.input"]');

  await expect(all).toHaveText(`Tất cả (${N4_FIXTURE.kanjiTotal})`);
  await expect(input).toHaveValue(String(N4_FIXTURE.kanjiTotal));
  await mode("compound").click();
  await expect(all).toHaveText(`Tất cả (${N4_FIXTURE.compoundTotal})`);
  await expect(input).toHaveValue(String(N4_FIXTURE.compoundTotal));
  await mode("mixed").click();
  await expect(all).toHaveText(`Tất cả (${N4_FIXTURE.mixedTotal})`);
  await expect(input).toHaveValue(String(N4_FIXTURE.mixedTotal));

  await mode("single").click();
  await input.fill("9999");
  await input.press("Enter");
  await expect(input).toHaveValue(String(N4_FIXTURE.kanjiTotal));
  await expect(all).toHaveAttribute("aria-pressed", "true");

  await page.locator('[data-ocid="kanji_quiz.start.primary_button"]').click();
  await expect(page.getByText(`Câu 1/${N4_FIXTURE.kanjiTotal}`)).toBeVisible();
});

test("each kanji quiz mode keeps its own question count from 10 to all", async ({
  page,
}) => {
  test.skip(
    !isPersonalStudy,
    "Requires >= 50 kanji/compounds (personal-study profile)",
  );
  expect((await page.goto("/kanji"))?.status()).toBe(200);
  const mode = (id: string) =>
    page.locator(`[data-ocid="kanji_quiz.mode_${id}.toggle"]`);
  const all = page.locator('[data-ocid="kanji_quiz.count_all.toggle"]');
  const input = page.locator('[data-ocid="kanji_quiz.count.input"]');

  await expect(all).toHaveText("Tất cả (118)");
  await expect(input).toHaveValue("10");
  await mode("compound").click();
  await expect(all).toHaveText("Tất cả (388)");
  await mode("mixed").click();
  await expect(all).toHaveText("Tất cả (506)");

  await mode("single").click();
  await page.locator('[data-ocid="kanji_quiz.count_20.toggle"]').click();
  await expect(input).toHaveValue("20");
  await mode("compound").click();
  await expect(input).toHaveValue("10");
  await input.fill("5");
  await input.blur();
  await expect(input).toHaveValue("10");
  await mode("single").click();
  await expect(input).toHaveValue("20");

  await input.fill("9999");
  await input.press("Enter");
  await expect(input).toHaveValue("118");
  await expect(all).toHaveAttribute("aria-pressed", "true");

  await mode("compound").click();
  await page.locator('[data-ocid="kanji_quiz.count_50.toggle"]').click();
  await mode("single").click();
  // Wait for the mode's own count; typing earlier can mix into the previous mode's value.
  await expect(input).toHaveValue("118");
  await input.fill("20");
  await input.blur();
  // The count is saved to IndexedDB asynchronously; reloading first can read the previous value.
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open("luyen-jlpt");
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        return new Promise<unknown>((resolve, reject) => {
          const request = db
            .transaction("settings")
            .objectStore("settings")
            .get("kanjiQuizCounts");
          request.onsuccess = () => {
            db.close();
            resolve(request.result?.value);
          };
          request.onerror = () => {
            db.close();
            reject(request.error);
          };
        });
      }),
    )
    .toEqual({ single: 20, compound: 50, mixed: 10 });

  expect((await page.reload())?.status()).toBe(200);
  await expect(input).toHaveValue("20");
  await mode("compound").click();
  await expect(input).toHaveValue("50");
  await mode("mixed").click();
  await expect(input).toHaveValue("10");
  await mode("single").click();
  await expect(input).toHaveValue("20");

  await page.locator('[data-ocid="kanji_quiz.start.primary_button"]').click();
  await expect(page.getByText("Câu 1/20")).toBeVisible();
});
