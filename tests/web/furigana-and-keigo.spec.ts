import { expect, test } from "./fixtures";
import { N4_FIXTURE, isPersonalStudy } from "./packProfile";

test("ReadingDetailPage renders audited furigana by default and persists toggle state", async ({
  page,
}) => {
  await page.goto(`/doc-hieu/${N4_FIXTURE.readingId}`);
  const panel = page.locator('[data-ocid="reading_detail.passage.panel"]');
  const alwaysBtn = page.locator(
    '[data-ocid="reading_detail.furigana.mode.always"]',
  );
  const offBtn = page.locator('[data-ocid="reading_detail.furigana.mode.off"]');

  await expect(panel).toBeVisible();
  await expect(alwaysBtn).toHaveAttribute("aria-pressed", "true");

  const rtTags = panel.locator("ruby rt");
  expect(await rtTags.count()).toBeGreaterThan(5);
  await expect(rtTags.first()).toHaveText(N4_FIXTURE.readingFirstRt);

  await offBtn.click();
  await expect(offBtn).toHaveAttribute("aria-pressed", "true");
  await expect(rtTags).toHaveCount(0);
  await expect(panel).toContainText(N4_FIXTURE.readingPlainSnippet);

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
            .get("furigana:n4");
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
    .toBe("off");

  await page.reload();
  await expect(offBtn).toHaveAttribute("aria-pressed", "true");
  await expect(panel.locator("ruby rt")).toHaveCount(0);

  // Shared per-level preference stays off on GrammarDetailPage as well
  await page.goto(`/ngu-phap/${N4_FIXTURE.grammarId}`);
  const grammarOff = page.locator(
    '[data-ocid="grammar_detail.furigana.mode.off"]',
  );
  await expect(grammarOff).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.locator('[data-ocid="grammar_detail.examples.list"] ruby rt'),
  ).toHaveCount(0);

  await page.goto(`/doc-hieu/${N4_FIXTURE.readingId}`);
  await alwaysBtn.click();
  await expect(alwaysBtn).toHaveAttribute("aria-pressed", "true");
  expect(await panel.locator("ruby rt").count()).toBeGreaterThan(5);
});

test("GrammarDetailPage toggles furigana on examples and preserves 4 core sections without quiz", async ({
  page,
}) => {
  await page.goto(`/ngu-phap/${N4_FIXTURE.grammarId}`);
  await expect(page.locator('[data-ocid="grammar_detail.page"]')).toBeVisible();

  await expect(page.locator("#cach-chia")).toBeVisible();
  await expect(page.locator("#y-nghia")).toBeVisible();
  await expect(page.locator("#cach-dung")).toBeVisible();
  await expect(page.locator("#vi-du")).toBeVisible();
  await expect(
    page.locator('[data-ocid="grammar_detail.practice.section"]'),
  ).toHaveCount(0);

  const examplesList = page.locator(
    '[data-ocid="grammar_detail.examples.list"]',
  );
  const alwaysBtn = page.locator(
    '[data-ocid="grammar_detail.furigana.mode.always"]',
  );
  const offBtn = page.locator('[data-ocid="grammar_detail.furigana.mode.off"]');
  await expect(alwaysBtn).toHaveAttribute("aria-pressed", "true");
  if (isPersonalStudy) {
    await expect(examplesList.locator("ruby rt")).toHaveText(["さいふ"]);
  } else {
    expect(await examplesList.locator("ruby rt").count()).toBeGreaterThan(0);
    await expect(examplesList.locator("ruby rt").first()).toHaveText("で");
  }

  await offBtn.click();
  await expect(offBtn).toHaveAttribute("aria-pressed", "true");
  await expect(examplesList.locator("ruby rt")).toHaveCount(0);
  await expect(examplesList).toContainText(N4_FIXTURE.grammarExamplePlain);
});

test("GrammarKeigoPage marks all non-dash Japanese keigo cells with lang=ja", async ({
  page,
}) => {
  await page.goto("/ngu-phap/kinh-ngu");
  await expect(page.locator('[data-ocid="grammar_keigo.page"]')).toBeVisible();

  const expectedKeigoCount = isPersonalStudy ? 17 : 2;
  const items = page.locator('[data-ocid^="grammar_keigo.item."]');
  await expect(items).toHaveCount(expectedKeigoCount);

  const valueCells = page.locator(
    '[data-ocid^="grammar_keigo.item."] table tbody tr td:nth-child(2)',
  );
  const cellCount = await valueCells.count();
  expect(cellCount).toBe(expectedKeigoCount * 4);

  let checkedKenjogoI = 0;
  let checkedKenjogoII = 0;

  for (let i = 0; i < cellCount; i++) {
    const cell = valueCells.nth(i);
    const text = (await cell.innerText()).trim();
    if (text === "—") continue;
    await expect(cell.locator('[lang="ja"]').first()).toBeVisible();
    if (i % 4 === 1) checkedKenjogoI += 1;
    if (i % 4 === 2) checkedKenjogoII += 1;
  }

  expect(checkedKenjogoI).toBeGreaterThan(0);
  if (isPersonalStudy) {
    expect(checkedKenjogoII).toBeGreaterThan(0);
  }
});

test("360px mobile layout keeps furigana toggle >= 44px without horizontal overflow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });

  await page.goto(`/doc-hieu/${N4_FIXTURE.readingId}`);
  await expect(
    page.locator('[data-ocid="reading_detail.passage.panel"]'),
  ).toBeVisible();
  await expect(page.locator("main > div").first()).toHaveCSS(
    "transform",
    "none",
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    360,
  );
  expect(
    (
      await page
        .locator('[data-ocid="reading_detail.furigana.mode.always"]')
        .boundingBox()
    )?.height,
  ).toBeGreaterThanOrEqual(44);

  await page.goto(`/ngu-phap/${N4_FIXTURE.grammarId}`);
  await expect(
    page.locator('[data-ocid="grammar_detail.examples.list"]'),
  ).toBeVisible();
  await expect(page.locator("main > div").first()).toHaveCSS(
    "transform",
    "none",
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    360,
  );
  expect(
    (
      await page
        .locator('[data-ocid="grammar_detail.furigana.mode.always"]')
        .boundingBox()
    )?.height,
  ).toBeGreaterThanOrEqual(44);
});
