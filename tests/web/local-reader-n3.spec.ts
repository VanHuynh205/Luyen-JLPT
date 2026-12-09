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

test.describe("Epic 12: Offline Local Reader, Quick Lookup & N3 Isolation", () => {
  test("offline /tu-doc stays 0% AI (AD-18), neutralizes <script> XSS, shows fallback notice, and mines 1-tap Cloze", async ({
    page,
    context,
  }) => {
    const externalRequests: string[] = [];
    page.on("request", (req) => {
      if (isExternalUrl(req.url())) {
        externalRequests.push(req.url());
      }
    });

    await page.goto("/tu-doc");
    await expect(page.locator('[data-ocid="local_reader.page"]')).toBeVisible();

    // Go fully offline once app shell and N4 pack are loaded
    await context.setOffline(true);

    const textarea = page.locator('[data-ocid="local_reader.textarea"]');
    const sampleText = isPersonalStudy
      ? "<script>alert(1)</script>今日は図書館へ行きます。"
      : "<script>alert(1)</script>今日は運動と準備をします。";
    const expectedToken = isPersonalStudy ? "図" : "運動";
    await textarea.fill(sampleText);

    const readingPanel = page.locator(
      '[data-ocid="local_reader.reading_panel"]',
    );
    await expect(readingPanel).toBeVisible();
    await expect(readingPanel.locator("script")).toHaveCount(0);
    await expect(readingPanel).toContainText("<script>alert(1)</script>");

    // Review Focus #2: fallback notice appears when optional tokenizer-wasm is not installed
    const fallbackNotice = page.locator(
      '[data-ocid="local_reader.fallback_notice"]',
    );
    await expect(fallbackNotice).toBeVisible();
    await expect(fallbackNotice).toContainText("tokenizer-wasm");

    // Tap an in-pack kanji token -> WordLookupHost opens -> 1-tap Tạo thẻ Cloze succeeds offline
    const targetToken = readingPanel.locator(
      `[data-lookup-token="${expectedToken}"]`,
    );
    await expect(targetToken).toBeVisible();
    await targetToken.click();

    const lookupHost = page.locator('[data-ocid="word_lookup.host"]');
    await expect(lookupHost).toBeVisible();
    await expect(lookupHost).toContainText(expectedToken);

    const clozeBtn = lookupHost.locator(
      '[data-ocid="word_lookup.create_cloze_button"]',
    );
    await expect(clozeBtn).toBeVisible();
    await clozeBtn.click();
    await expect(clozeBtn).toBeEnabled();

    await lookupHost.locator('[data-ocid="word_lookup.close_button"]').click();
    await expect(lookupHost).toHaveCount(0);

    // Navigate client-side to /so-tay while still offline and verify Cloze card saved
    await page.locator('[data-ocid="nav.notebooks.link"]').click();
    await expect(page.locator('[data-ocid="notebooks.page"]')).toBeVisible();
    await expect(page.locator('[data-ocid="notebooks.page"]')).toContainText(
      "Câu khai thác",
    );
    await expect(page.locator('[data-ocid="notebooks.page"]')).toContainText(
      "【 ___ 】",
    );

    await context.setOffline(false);
    expect(externalRequests).toEqual([]);
  });

  test("offline /tra-nhanh renders minimal quick-lookup shell with Minna hit and 13-form conjugation", async ({
    page,
    context,
  }) => {
    const externalRequests: string[] = [];
    page.on("request", (req) => {
      if (isExternalUrl(req.url())) {
        externalRequests.push(req.url());
      }
    });

    await page.goto("/tra-nhanh?q=%E9%A3%9F%E3%81%B9%E3%82%8B");
    await expect(page.locator('[data-ocid="quick_lookup.page"]')).toBeVisible();
    await page.waitForLoadState("networkidle");

    // Isolated quick-lookup shell must NOT mount the main header or mobile bottom bar
    await expect(page.locator('[data-ocid="nav.logo.link"]')).toHaveCount(0);
    await expect(page.locator('[data-ocid="nav.bottom_bar"]')).toHaveCount(0);

    const input = page.locator('[data-ocid="quick_lookup.input"]');
    await expect(input).toHaveValue("食べる");

    // Go offline and verify N4 search + 13-form conjugation work with 0 external requests
    await context.setOffline(true);
    await input.fill(N4_FIXTURE.verbVocabWord);

    const results = page.locator('[data-ocid="quick_lookup.results"] li');
    await expect(results.first()).toBeVisible();
    await expect(results.first()).toContainText(N4_FIXTURE.verbVocabWord);
    await expect(results.first()).toContainText("Từ vựng");

    const conjugateBtn = results
      .first()
      .locator('[data-ocid^="quick_lookup.conjugate."]');
    await expect(conjugateBtn).toBeVisible();
    await conjugateBtn.click();

    await expect(page.locator('[data-ocid="quick_lookup.page"]')).toContainText(
      "Thể từ điển",
    );
    await expect(page.locator('[data-ocid="quick_lookup.page"]')).toContainText(
      "Thể て",
    );

    await context.setOffline(false);
    expect(externalRequests).toEqual([]);
  });

  test("N4 <-> N3 level switch keeps progress scoped per level when N3 is published", async ({
    page,
  }) => {
    const indexRes = await page.request.get("/packs/index.json");
    expect(indexRes.status()).toBe(200);
    const indexJson = (await indexRes.json()) as {
      levels?: Array<{ level: string }>;
    };
    const hasN3 = Boolean(
      indexJson.levels?.some((item) => item.level === "n3"),
    );
    test.skip(!hasN3, "N3 pack is not published in default build");

    await page.goto("/tu-vung");
    const n4Btn = page.getByRole("button", { name: "N4", exact: true });
    const n3Btn = page.getByRole("button", { name: "N3", exact: true });
    await expect(n4Btn).toHaveAttribute("aria-pressed", "true");

    // Verify N4 vocabulary pack is active
    const position = page.locator('[data-ocid="vocabulary.position"]');
    const card = page.locator('[data-ocid="flashcard.card"]');
    await expect(position).toContainText(`/ ${N4_FIXTURE.vocabTotal}`);
    await expect(card).toContainText(N4_FIXTURE.firstVocabWord);

    // Switch to N3 and verify pack switches cleanly
    await n3Btn.click();
    await expect(n3Btn).toHaveAttribute("aria-pressed", "true");
    if (isPersonalStudy) {
      await expect(position).not.toContainText("/ 1182");
    } else {
      await expect(card).toContainText("確認");
    }

    // Switch back to N4 and verify N4 pack and state remain intact
    await n4Btn.click();
    await expect(n4Btn).toHaveAttribute("aria-pressed", "true");
    await expect(position).toContainText(`/ ${N4_FIXTURE.vocabTotal}`);
    await expect(card).toContainText(N4_FIXTURE.firstVocabWord);
  });

  test("same-level pack version upgrade on online preserves unsaved route state without remounting", async ({
    page,
  }) => {
    const indexRes = await page.request.get("/packs/index.json");
    expect(indexRes.status()).toBe(200);
    const indexJson = (await indexRes.json()) as {
      profile?: string;
      levels: Array<{
        level: string;
        version: string;
        path: string;
        profile?: string;
      }>;
    };
    const n4Entry = indexJson.levels.find((entry) => entry.level === "n4");
    expect(n4Entry).toBeTruthy();
    const manifestRes = await page.request.get(
      `/packs/${n4Entry!.path}/manifest.json`,
    );
    expect(manifestRes.status()).toBe(200);
    const baseManifest = (await manifestRes.json()) as Record<string, unknown>;
    const upgradedVersion =
      n4Entry!.version === "1.1.1" ? "1.1.2" : "1.1.1";

    await page.goto("/tu-doc");
    const readerPage = page.locator('[data-ocid="local_reader.page"]');
    await expect(readerPage).toHaveAttribute(
      "data-pack-version",
      n4Entry!.version,
    );
    const textarea = page.locator('[data-ocid="local_reader.textarea"]');
    await expect(textarea).toBeVisible();
    const draft = "日本語の下書きを保持するテスト";
    await textarea.fill(draft);
    await expect(textarea).toHaveValue(draft);

    await page.route("**/packs/index.json", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ...indexJson,
          levels: indexJson.levels.map((entry) =>
            entry.level === "n4"
              ? {
                  ...entry,
                  version: upgradedVersion,
                  path: `n4/${upgradedVersion}`,
                }
              : entry,
          ),
        }),
      });
    });
    await page.route(`**/packs/n4/${upgradedVersion}/**`, async (route) => {
      const url = new URL(route.request().url());
      const fileName = url.pathname.split("/").pop() ?? "";
      if (fileName === "manifest.json") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ...baseManifest,
            version: upgradedVersion,
          }),
        });
        return;
      }
      const origRes = await page.request.get(`/packs/${n4Entry!.path}/${fileName}`);
      await route.fulfill({
        status: origRes.status(),
        contentType: "application/json",
        body: await origRes.body(),
      });
    });

    await page.evaluate(() => {
      window.dispatchEvent(new Event("online"));
    });

    await expect(readerPage).toHaveAttribute(
      "data-pack-version",
      upgradedVersion,
      { timeout: 10_000 },
    );
    await expect(textarea).toBeVisible();
    await expect(textarea).toHaveValue(draft);
  });
});
