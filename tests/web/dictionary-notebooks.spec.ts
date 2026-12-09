import { readFileSync } from "node:fs";
import { expect, test } from "./fixtures";
import { N4_FIXTURE, isPersonalStudy } from "./packProfile";

function isExternalUrl(urlString: string): boolean {
  try {
    const url = new URL(urlString);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    return url.hostname !== "localhost" && url.hostname !== "127.0.0.1";
  } catch {
    return false;
  }
}

test.describe("Epic 11: Dictionary, Click-to-Lookup, Cloze Mining & Notebooks", () => {
  test("offline reading lookup -> 1-tap Cloze -> /so-tay -> TSV export with UTF-8 and formula neutralization", async ({
    page,
    context,
  }) => {
    const externalRequests: string[] = [];
    page.on("request", (req) => {
      if (isExternalUrl(req.url())) {
        externalRequests.push(req.url());
      }
    });

    await page.goto(`/doc-hieu/${N4_FIXTURE.readingId}`);
    const panel = page.locator('[data-ocid="reading_detail.passage.panel"]');
    await expect(panel).toBeVisible();

    // Go fully offline once the N4 content pack is cached in IndexedDB
    await context.setOffline(true);

    const tokens = panel.locator("[data-lookup-token]");
    expect(await tokens.count()).toBeGreaterThan(0);
    await tokens.first().click();

    const lookupHost = page.locator('[data-ocid="word_lookup.host"]');
    await expect(lookupHost).toBeVisible();
    await expect(lookupHost.locator('[lang="ja"]').first()).toBeVisible();
    await expect(
      lookupHost.locator('[data-ocid="word_lookup.speak_button"]'),
    ).toBeVisible();

    // Tap "Tạo thẻ Cloze" twice to verify deterministic deduplication
    const clozeBtn = lookupHost.locator(
      '[data-ocid="word_lookup.create_cloze_button"]',
    );
    await expect(clozeBtn).toBeVisible();
    await clozeBtn.click();
    await expect(clozeBtn).toBeEnabled();
    await clozeBtn.click();
    await expect(clozeBtn).toBeEnabled();

    await lookupHost.locator('[data-ocid="word_lookup.close_button"]').click();
    await expect(lookupHost).toHaveCount(0);

    // Navigate client-side to /so-tay while still offline
    await page.locator('[data-ocid="nav.notebooks.link"]').click();
    await expect(page.locator('[data-ocid="notebooks.page"]')).toBeVisible();
    await expect(page.locator('[data-ocid="notebooks.page"]')).toContainText(
      "Câu khai thác",
    );
    await expect(page.locator('[data-ocid="notebooks.page"]')).toContainText(
      "【 ___ 】",
    );

    // Add a formula-prefixed custom item to verify SEC-E11-02 neutralization in .tsv export
    await page.locator('[data-ocid="notebooks.add_item.button"]').click();
    await page.locator("#item-front").fill('=CMD("calc")');
    await page.locator("#item-meaning").fill("Kiểm thử công thức tiếng Việt");
    await page.getByRole("button", { name: "Lưu mục" }).click();
    await expect(page.locator('[data-ocid="notebooks.page"]')).toContainText(
      "Kiểm thử công thức tiếng Việt",
    );

    // Export .tsv and verify UTF-8 Japanese/Vietnamese + formula neutralization
    await page.locator('[data-ocid="notebooks.anki.button"]').click();
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: /Xuất \.tsv/ }).click();
    const download = await downloadPromise;
    const filePath = await download.path();
    expect(filePath).toBeTruthy();

    const tsv = readFileSync(filePath as string, "utf8");
    expect(tsv).toContain("【 ___ 】");
    expect(tsv).toContain("Kiểm thử công thức tiếng Việt");
    expect(tsv).toContain(`'=CMD("calc")`);

    await context.setOffline(false);
    expect(externalRequests).toEqual([]);
  });

  test("Ctrl+K global search ranks Minna N4 hits first and navigates via curriculum link", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page.locator('[data-ocid="nav.logo.link"]')).toBeVisible();

    await page.keyboard.press("Control+k");
    const dialog = page.locator(
      '[data-ocid="dictionary.global_search.dialog"]',
    );
    await expect(dialog).toBeVisible();

    const input = dialog.locator(
      '[data-ocid="dictionary.global_search.input"]',
    );
    await input.fill(N4_FIXTURE.globalSearchQuery);

    const results = dialog.locator(
      '[data-ocid="dictionary.search.results"] li',
    );
    await expect(results.first()).toBeVisible();
    await expect(results.first()).toContainText(
      /Từ vựng|Kanji|Từ ghép|Ngữ pháp/,
    );

    const curriculumLink = results
      .first()
      .getByRole("link", { name: "Mở trong giáo trình" });
    await expect(curriculumLink).toBeVisible();
    await curriculumLink.click();

    await expect(dialog).toHaveCount(0);
    expect(page.url()).toMatch(/\/(tu-vung|kanji\/tra-cuu|ngu-phap)/);
  });

  test("timed exam locks lookup during in_progress and unlocks click-to-lookup after submit", async ({
    page,
  }) => {
    test.skip(
      !isPersonalStudy,
      "Requires personal-study JLPT N4 exam pack (n4-2023-07)",
    );
    await page.goto("/luyen-de/n4-2023-07");
    await expect(page.locator('[data-ocid="exam_runner.page"]')).toBeVisible();

    await page
      .locator('[data-ocid="exam_runner.start_section_button"]')
      .click();
    await expect(
      page.locator('[data-ocid="exam_runner.timer_bar"]'),
    ).toBeVisible();

    // Review Focus #2: zero lookup tokens, no lookup host, and global Ctrl+K locked while timed section is running
    await expect(page.locator("[data-lookup-token]")).toHaveCount(0);
    await expect(page.locator('[data-ocid="word_lookup.host"]')).toHaveCount(0);
    const searchBtn = page.locator('[data-ocid="nav.search.button"]');
    await expect(searchBtn).toBeDisabled();
    await expect(searchBtn).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Control+k");
    await expect(
      page.locator('[data-ocid="dictionary.global_search.dialog"]'),
    ).toHaveCount(0);

    // Submit section -> review mode unlocks lookup tokens and Ctrl+K global search
    await page
      .locator('[data-ocid="exam_runner.submit_section_button"]')
      .click();
    await expect(
      page.locator('[data-ocid="exam_runner.section_result"]'),
    ).toBeVisible();

    await expect(searchBtn).toBeEnabled();
    await page.keyboard.press("Control+k");
    const globalSearchDialog = page.locator(
      '[data-ocid="dictionary.global_search.dialog"]',
    );
    await expect(globalSearchDialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(globalSearchDialog).toHaveCount(0);

    const unlockedTokens = page.locator("[data-lookup-token]");
    expect(await unlockedTokens.count()).toBeGreaterThan(0);

    await unlockedTokens.first().click();
    await expect(page.locator('[data-ocid="word_lookup.host"]')).toBeVisible();
  });
});
