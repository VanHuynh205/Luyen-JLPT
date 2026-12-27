import { expect, test } from "./fixtures";
import { N4_FIXTURE, isPersonalStudy } from "./packProfile";

const routes = [
  ["/", "home.page"],
  ["/tu-vung", "vocabulary.page"],
  ["/kanji", "kanji_quiz.page"],
  ["/kanji/tra-cuu", "kanji_library.page"],
  ["/ngu-phap", "grammar_list.page"],
  ["/ngu-phap/so-sanh", "grammar_comparisons.page"],
  [
    `/ngu-phap/so-sanh/${N4_FIXTURE.comparisonId}`,
    "grammar_comparison_detail.page",
  ],
  ["/ngu-phap/cach-chia", "grammar_conjugations.page"],
  ["/ngu-phap/kinh-ngu", "grammar_keigo.page"],
  ["/ngu-phap/tu-dong-tha-dong", "grammar_verb_pairs.page"],
  [`/ngu-phap/${N4_FIXTURE.grammarId}`, "grammar_detail.page"],
  ["/doc-hieu", "reading_list.page"],
  [`/doc-hieu/${N4_FIXTURE.readingId}`, "reading_detail.page"],
  ["/luyen-de", "exam_list.page"],
  ["/luyen-de/n4-2023-07", "exam_runner.page"],
  ["/tai-khoan", "account.page"],
  ["/gioi-thieu", "about.page"],
  ["/tien-do", "progress.page"],
] as const;

for (const [path, pageId] of routes) {
  test(`${path} loads successfully`, async ({ page }) => {
    if (path === "/luyen-de/n4-2023-07") {
      test.skip(
        !isPersonalStudy,
        "Copyrighted JLPT N4 exams are only built in personal-study profile",
      );
    }
    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    await expect(page.locator(`[data-ocid="${pageId}"]`)).toBeVisible();
    await expect(page.locator("h1")).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Đăng nhập", exact: true }).first(),
    ).toBeVisible();
    if (path === "/tu-vung") {
      await expect(
        page.locator('[data-ocid="vocabulary.position"]'),
      ).toHaveText(`1 / ${N4_FIXTURE.vocabTotal}`);
    }
    if (path === `/ngu-phap/${N4_FIXTURE.grammarId}`) {
      await expect(page.locator("h1")).toHaveText(N4_FIXTURE.grammarPattern);
    }
    if (path === `/doc-hieu/${N4_FIXTURE.readingId}`) {
      await expect(
        page.locator('[data-ocid="reading_detail.passage.panel"]'),
      ).toBeVisible();
      await expect(page.locator("h1")).toContainText(N4_FIXTURE.readingTitle);
    }
    if (path === "/luyen-de" && !isPersonalStudy) {
      await expect(
        page.locator('[data-ocid="exam_list.empty_state"]'),
      ).toBeVisible();
      await expect(
        page.locator('[data-ocid="exam_list.error_state"]'),
      ).toHaveCount(0);
      await expect(page.locator('[data-ocid^="exam_list.item."]')).toHaveCount(
        0,
      );
    }
    if (path === "/gioi-thieu") {
      await expect(
        page.getByRole("link", { name: "Nguồn KANJIDIC2" }),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Giấy phép CC BY-SA 4.0" }),
      ).toBeVisible();
    }
  });
}

test("360px layout keeps primary study actions at least 44px high", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto("/");
  const menu = page.getByRole("button", { name: "Mở menu" });
  await expect(menu).toBeVisible();
  expect((await menu.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await page.getByRole("link", { name: "Bắt đầu học" }).click();
  await page.locator('[data-ocid="flashcard.card"]').click();
  const rateGood = page.locator('[data-ocid="vocabulary.fsrs.rate_3"]');
  await expect(rateGood).toBeVisible();
  expect((await rateGood.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    360,
  );
});

test("the footer stays below the screen while the page changes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/");
  await expect(page.locator('[data-ocid="home.page"]')).toBeVisible();
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { __footerSeen: seen });
    const look = () => {
      const top = document.querySelector("footer")?.getBoundingClientRect().top;
      if (top !== undefined && top < window.innerHeight)
        seen.push(`${location.pathname} ${Math.round(top)}`);
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  for (const id of ["vocabulary", "reading", "reader", "exam", "home"]) {
    await page.locator(`[data-ocid="nav.${id}.link"]`).click();
    await page.waitForTimeout(500);
  }
  expect(
    await page.evaluate(
      () => (window as unknown as { __footerSeen: string[] }).__footerSeen,
    ),
  ).toEqual([]);
});
