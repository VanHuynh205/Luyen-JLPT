import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";

function resampleLine(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  count = 16,
): number[][] {
  return Array.from({ length: count }, (_, i) => {
    const t = count === 1 ? 0 : i / (count - 1);
    return [Math.round(x0 + (x1 - x0) * t), Math.round(y0 + (y1 - y0) * t)];
  });
}

test.describe("Epic 10: KanjiVG Strokes, Personal Mnemonics, Offline Handwriting & Printable Sheet", () => {
  test("renders declarative KanjiVG SVG, persists mnemonics, recognizes offline handwriting with 0 network requests, previews A4 sheet, and shows CC BY-SA 3.0 attribution", async ({
    page,
    context,
    baseURL,
  }) => {
    if (!baseURL) throw new Error("Playwright baseURL is required");
    const appOrigin = new URL(baseURL).origin;

    // 1. Open /kanji/tra-cuu directly (per AGENTS.md) and read the first N4 kanji character
    await page.goto("/kanji/tra-cuu");
    await expect(
      page.locator('[data-ocid="kanji_library.page"]'),
    ).toBeVisible();
    const firstCard = page.locator('[data-ocid="kanji_library.kanji.item.1"]');
    await expect(firstCard).toBeVisible();
    const firstKanji = (
      await firstCard.locator('[lang="ja"]').first().innerText()
    ).trim();
    expect(firstKanji.length).toBeGreaterThan(0);

    // 2. Build a clean KanjiVG fixture pack for that kanji and install via ExtensionPackManager on /tai-khoan
    const cp = firstKanji.codePointAt(0)!.toString(16).padStart(5, "0");
    const kanjivgPack = {
      version: "1.0.0",
      license: "CC-BY-SA-3.0",
      attribution: "KanjiVG by Ulrich Apel (CC BY-SA 3.0)",
      entries: {
        [firstKanji]: {
          kanji: firstKanji,
          codepoint: cp,
          strokeCount: 2,
          strokes: [
            { order: 1, d: "M20,30 L88,30" },
            { order: 2, d: "M54,15 L54,90" },
          ],
          radicals: [
            {
              element: firstKanji,
              radical: "general",
              children: [{ element: "一", position: "top", children: [] }],
            },
          ],
        },
      },
      strokeIndex: [
        {
          kanji: firstKanji,
          strokeCount: 2,
          vectors: [resampleLine(15, 25, 85, 25), resampleLine(50, 10, 50, 90)],
        },
      ],
    };
    const packBytes = Buffer.from(JSON.stringify(kanjivgPack), "utf8");
    const packSha = createHash("sha256").update(packBytes).digest("hex");
    const packUrl = `${appOrigin}/mock-extensions/kanjivg-n4.json`;

    await page.route("**/packs/extensions-index.json", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          version: "1.0.0",
          updatedAt: "2026-11-27T00:00:00Z",
          packs: [
            {
              id: "kanjivg-n4",
              version: "1.0.0",
              level: "n4",
              access: "public",
              url: packUrl,
              sha256: packSha,
              sizeBytes: packBytes.byteLength,
              uncompressedSizeBytes: packBytes.byteLength,
              format: "json",
              license: "CC-BY-SA-3.0",
              descriptionVi: "Dữ liệu nét vẽ & bộ thủ KanjiVG N4",
            },
          ],
        }),
      });
    });

    await page.route(packUrl, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: packBytes,
      });
    });

    await page.goto("/tai-khoan");
    const installBtn = page.locator(
      '[data-ocid="account.extensions.download.kanjivg-n4"]',
    );
    await expect(installBtn).toBeVisible();
    await installBtn.click();
    await expect(
      page.locator('[data-ocid="account.extensions.remove.kanjivg-n4"]'),
    ).toBeVisible();

    // 3. Return to /kanji/tra-cuu, open KanjiDetailSheet, verify declarative KanjiVG SVG & 0 XSS elements
    await page.goto("/kanji/tra-cuu");
    await page.locator('[data-ocid="kanji_library.kanji.detail.1"]').click();
    const sheet = page.locator('[data-ocid="kanji_detail.sheet"]');
    await expect(sheet).toBeVisible();

    const strokeSvg = sheet.locator(
      '[data-ocid="kanji_detail.stroke_player"] svg[role="img"]',
    );
    await expect(strokeSvg).toHaveAttribute("viewBox", "0 0 109 109");
    await expect(strokeSvg.locator("path[data-stroke-order]")).toHaveCount(2);
    await expect(strokeSvg.locator("script, foreignObject")).toHaveCount(0);

    // 4. Enter personal mnemonic, save, reload page, re-open and verify persistence in Dexie
    await sheet.locator('[data-ocid="kanji_detail.tab.mnemonic"]').click();
    const textarea = sheet.locator(
      '[data-ocid="kanji_detail.mnemonic_textarea"]',
    );
    await textarea.fill("Mẹo thử nghiệm N4");
    await sheet
      .locator('[data-ocid="kanji_detail.mnemonic_save_button"]')
      .click();
    await expect(page.getByText("Đã lưu mẹo nhớ cá nhân.")).toBeVisible();

    await page.reload();
    await page.locator('[data-ocid="kanji_library.kanji.detail.1"]').click();
    await page
      .locator(
        '[data-ocid="kanji_detail.sheet"] [data-ocid="kanji_detail.tab.mnemonic"]',
      )
      .click();
    await expect(
      page.locator('[data-ocid="kanji_detail.mnemonic_textarea"]'),
    ).toHaveValue("Mẹo thử nghiệm N4");
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();

    // 5. Open freehand GenkoyoshiCanvas, warm local worker bundle (since test disables SW), then go offline and draw 2 strokes
    await page
      .locator('[data-ocid="kanji_library.draw_toggle_button"]')
      .click();
    const canvas = page.getByTestId("kanji.genkoyoshi.canvas");
    await expect(canvas).toBeVisible();
    await canvas.scrollIntoViewIfNeeded();

    const box = await canvas.boundingBox();
    if (!box) throw new Error("Canvas bounding box missing");

    // Warm lazy worker asset once while online, then clear canvas
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.3);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.3, {
      steps: 4,
    });
    await page.mouse.up();
    await expect(
      page.locator(`[data-ocid="kanji.genkoyoshi.candidate.${firstKanji}"]`),
    ).toBeVisible({ timeout: 5000 });
    await page.locator('[data-ocid="kanji.genkoyoshi.clear_button"]').click();

    await context.setOffline(true);
    const offlineRequests: string[] = [];
    const onRequest = (req: { url: () => string }) => {
      offlineRequests.push(req.url());
    };
    page.on("request", onRequest);

    // Re-read canvas bounds after clear/offline banner layout changes
    await canvas.scrollIntoViewIfNeeded();
    const offlineBox = await canvas.boundingBox();
    if (!offlineBox) throw new Error("Canvas bounding box missing offline");

    // Draw stroke 1 (horizontal)
    await page.mouse.move(
      offlineBox.x + offlineBox.width * 0.2,
      offlineBox.y + offlineBox.height * 0.3,
    );
    await page.mouse.down();
    await page.mouse.move(
      offlineBox.x + offlineBox.width * 0.8,
      offlineBox.y + offlineBox.height * 0.3,
      {
        steps: 6,
      },
    );
    await page.mouse.up();

    // Draw stroke 2 (vertical)
    await page.mouse.move(
      offlineBox.x + offlineBox.width * 0.5,
      offlineBox.y + offlineBox.height * 0.15,
    );
    await page.mouse.down();
    await page.mouse.move(
      offlineBox.x + offlineBox.width * 0.5,
      offlineBox.y + offlineBox.height * 0.85,
      {
        steps: 6,
      },
    );
    await page.mouse.up();

    const candidateBtn = page.locator(
      `[data-ocid="kanji.genkoyoshi.candidate.${firstKanji}"]`,
    );
    await expect(candidateBtn).toBeVisible({ timeout: 5000 });
    page.off("request", onRequest);
    expect(offlineRequests).toEqual([]);
    await context.setOffline(false);

    // 6. Open printable A4 writing sheet dialog and verify 2 ghost + 6 blank Genkoyoshi boxes
    await page
      .locator('[data-ocid="kanji_library.print_sheet_button"]')
      .click();
    const printDialog = page.locator(
      '[data-ocid="kanji_writing_sheet.dialog"]',
    );
    await expect(printDialog).toBeVisible();
    const firstSheetRow = printDialog.locator(
      '[data-ocid="kanji_writing_sheet.row.1"]',
    );
    await expect(firstSheetRow).toBeVisible();
    await expect(firstSheetRow.locator('[data-cell-kind="ghost"]')).toHaveCount(
      2,
    );
    await expect(firstSheetRow.locator('[data-cell-kind="blank"]')).toHaveCount(
      6,
    );
    await page.keyboard.press("Escape");

    // 7. Open /gioi-thieu and verify KanjiVG (Ulrich Apel) & CC BY-SA 3.0 attribution links
    await page.goto("/gioi-thieu");
    await expect(page.getByText(/Ulrich Apel/i).first()).toBeVisible();
    await expect(
      page.locator('a[href="https://kanjivg.tagaini.net/"]'),
    ).toBeVisible();
    await expect(
      page.locator('a[href="https://creativecommons.org/licenses/by-sa/3.0/"]'),
    ).toBeVisible();
  });
});
