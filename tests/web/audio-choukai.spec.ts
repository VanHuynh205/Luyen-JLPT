import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";

function buildTarArchive(files: Record<string, Uint8Array>): Buffer {
  const encoder = new TextEncoder();
  const blocks: Uint8Array[] = [];

  for (const [name, content] of Object.entries(files)) {
    const header = new Uint8Array(512);
    header.set(encoder.encode(name), 0);
    header.set(encoder.encode("0000644\0"), 100);
    header.set(encoder.encode("0000000\0"), 108);
    header.set(encoder.encode("0000000\0"), 116);
    header.set(
      encoder.encode(`${content.byteLength.toString(8).padStart(11, "0")}\0`),
      124,
    );
    header.set(encoder.encode("00000000000\0"), 136);
    header.fill(32, 148, 156);
    header[156] = 48;
    header.set(encoder.encode("ustar\0"), 257);
    header.set(encoder.encode("00"), 263);

    let checksum = 0;
    for (let i = 0; i < 512; i++) checksum += header[i];
    header.set(
      encoder.encode(`${checksum.toString(8).padStart(6, "0")}\0 `),
      148,
    );

    blocks.push(header);
    const paddedSize = Math.ceil(content.byteLength / 512) * 512;
    const dataBlock = new Uint8Array(paddedSize);
    dataBlock.set(content, 0);
    blocks.push(dataBlock);
  }

  blocks.push(new Uint8Array(1024));
  return Buffer.concat(blocks);
}

test.describe("Epic 9: ExtensionPackStore, Choukai Shadowing & Flashcard Audio", () => {
  test("rejects corrupted SHA-256, installs valid audio pack across reload, enables Choukai Shadowing, keeps Flashcard unflipped on Speak click, and caches 0 signed URLs", async ({
    page,
    baseURL,
  }) => {
    if (!baseURL) throw new Error("Playwright baseURL is required");
    const appOrigin = new URL(baseURL).origin;

    const tarPayload = buildTarArchive({
      "manifest.json": new TextEncoder().encode(
        JSON.stringify({
          packId: "audio-n4-exams",
          version: "1.0.0",
          codec: "opus",
          bitrateKbps: 28,
          tracks: {
            "n4-2024-07": {
              path: "n4-2024-07/full.opus",
              durationSec: 12,
              sha256: "b".repeat(64),
            },
          },
        }),
      ),
      "n4-2024-07/full.opus": new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0, 2, 0]),
    });
    const validSha = createHash("sha256").update(tarPayload).digest("hex");
    const corruptedPayload = Buffer.from(tarPayload);
    corruptedPayload[corruptedPayload.length - 1] ^= 0xff;

    let serveCorrupted = true;
    const packUrl = `${appOrigin}/mock-extensions/audio-n4-exams-1.0.0.tar`;

    await page.route("**/packs/extensions-index.json", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          version: "1.0.0",
          updatedAt: "2026-11-27T00:00:00Z",
          packs: [
            {
              id: "audio-n4-exams",
              version: "1.0.0",
              level: "n4",
              access: "public",
              url: packUrl,
              sha256: validSha,
              sizeBytes: tarPayload.byteLength,
              uncompressedSizeBytes: tarPayload.byteLength,
              format: "tar-opus",
              license: "Private Study Group",
              descriptionVi: "Âm thanh nghe hiểu JLPT N4 nén Opus",
            },
          ],
        }),
      });
    });

    await page.route(packUrl, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/x-tar",
        body: serveCorrupted ? corruptedPayload : tarPayload,
      });
    });

    await page.route("**/functions/v1/sign-audio-pack", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "Cache-Control": "private, no-store" },
        body: JSON.stringify({
          signedUrl: `${packUrl}?token=mock-signed`,
          expiresIn: 300,
        }),
      });
    });

    // 1. Corrupted SHA-256 rejection on /tai-khoan
    await page.goto("/tai-khoan");
    const card = page.locator('[data-ocid="account.extensions.card"]');
    await expect(card).toBeVisible();
    await page
      .locator('[data-ocid="account.extensions.download.audio-n4-exams"]')
      .click();
    await expect(
      page.locator('[data-ocid="account.extensions.status"]'),
    ).toContainText(/SHA-256/i);
    await expect(
      page.locator('[data-ocid="account.extensions.installed.audio-n4-exams"]'),
    ).toHaveCount(0);

    // 2. Valid SHA-256 install persists across reload
    serveCorrupted = false;
    await page
      .locator('[data-ocid="account.extensions.download.audio-n4-exams"]')
      .click();
    await expect(
      page.locator('[data-ocid="account.extensions.installed.audio-n4-exams"]'),
    ).toBeVisible();

    await page.reload();
    await expect(
      page.locator('[data-ocid="account.extensions.installed.audio-n4-exams"]'),
    ).toBeVisible();

    // 3. Choukai audio mode & Shadowing A-B on /luyen-de/n4-2024-07
    await page.goto("/luyen-de/n4-2024-07");
    await expect(
      page.locator('[data-ocid="exam_runner.section_intro"]'),
    ).toBeVisible();

    // Complete Section 1 (Vocab) and Section 2 (Grammar/Reading) quickly to unlock Section 3 (Listening)
    for (let s = 0; s < 2; s++) {
      await page
        .locator('[data-ocid="exam_runner.start_section_button"]')
        .click();
      await page
        .locator('[data-ocid="exam_runner.submit_section_button"]')
        .click();
      await page
        .locator('[data-ocid="exam_runner.next_section_button"]')
        .click();
    }

    await expect(
      page.locator('[data-ocid="exam_runner.start_listening_audio_button"]'),
    ).toBeVisible();
    await page
      .locator('[data-ocid="exam_runner.start_listening_audio_button"]')
      .click();

    // Exam mode: ChoukaiPlayer visible, no shadowing controls
    await expect(page.locator('[data-ocid="choukai.player"]')).toBeVisible();
    await expect(
      page.locator('[data-ocid="shadowing.speed.group"]'),
    ).toHaveCount(0);
    await expect(
      page.locator('[data-ocid="shadowing.loop_ab.button"]'),
    ).toHaveCount(0);

    // Submit listening section -> Review mode enables Shadowing A-B & 0.75x-1.25x
    await page
      .locator('[data-ocid="exam_runner.submit_section_button"]')
      .click();
    await expect(
      page.locator('[data-ocid="shadowing.speed.group"]'),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "0.75×" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "1.25×" }),
    ).toBeVisible();

    const abBtn = page.locator('[data-ocid="shadowing.loop_ab.button"]');
    await expect(abBtn).toContainText("Đặt điểm A");
    await abBtn.click();
    await expect(abBtn).toContainText("Đặt điểm B");
    await abBtn.click();
    await expect(abBtn).toContainText("Tắt lặp A–B");

    // 4. Flashcard back face shows SpeakButton (and omits PitchBadge when pitchAccent is unknown) without flipping on Speak click
    await page.goto("/tu-vung");
    const flashcard = page.locator('[data-ocid="flashcard.card"]');
    await expect(flashcard).toBeVisible();
    await flashcard.click();
    await expect(flashcard).toHaveAttribute("aria-pressed", "true");
    await expect(
      page.locator('[data-ocid="flashcard.pitch_badge"]'),
    ).toHaveCount(0);
    const speakBtn = page.locator('[data-ocid="flashcard.speak_button"]');
    await expect(speakBtn).toBeVisible();
    await speakBtn.click();
    await expect(flashcard).toHaveAttribute("aria-pressed", "true");

    // 5. Cache Storage has 0 entries matching supabase.co or ?token=
    const leakedCacheUrls = await page.evaluate(async () => {
      if (!("caches" in window)) return [];
      const names = await caches.keys();
      const leaked: string[] = [];
      for (const name of names) {
        const cache = await caches.open(name);
        const requests = await cache.keys();
        for (const req of requests) {
          if (req.url.includes("supabase.co") || req.url.includes("?token=")) {
            leaked.push(req.url);
          }
        }
      }
      return leaked;
    });
    expect(leakedCacheUrls).toEqual([]);
  });
});
