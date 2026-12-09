import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { isPersonalStudy } from "./packProfile";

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

function buildValidOggOpusPayload(): Uint8Array {
  const oggCrc32 = (page: Uint8Array): number => {
    let crc = 0;
    for (let i = 0; i < page.byteLength; i++) {
      const byte = i >= 22 && i <= 25 ? 0 : page[i];
      crc ^= (byte << 24) >>> 0;
      for (let b = 0; b < 8; b++) {
        crc =
          (crc & 0x8000_0000) !== 0
            ? ((crc << 1) ^ 0x04c1_1db7) >>> 0
            : (crc << 1) >>> 0;
      }
    }
    return crc >>> 0;
  };
  const makeOggPage = (
    headerType: number,
    granulePos: number,
    seq: number,
    packet: Uint8Array,
  ): Uint8Array => {
    const page = new Uint8Array(27 + 1 + packet.byteLength);
    page.set([0x4f, 0x67, 0x67, 0x53, 0x00, headerType], 0);
    page[6] = granulePos & 0xff;
    page[7] = (granulePos >>> 8) & 0xff;
    page[18] = seq & 0xff;
    page[26] = 1;
    page[27] = packet.byteLength;
    page.set(packet, 28);
    const crc = oggCrc32(page);
    page[22] = crc & 0xff;
    page[23] = (crc >>> 8) & 0xff;
    page[24] = (crc >>> 16) & 0xff;
    page[25] = (crc >>> 24) & 0xff;
    return page;
  };
  const opusHead = new Uint8Array(19);
  opusHead.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64, 0x01, 0x01], 0);
  // Input sample rate 48000 Hz little-endian at offset 12..15
  opusHead.set([0x80, 0xbb, 0x00, 0x00], 12);
  const opusTags = new Uint8Array(16);
  opusTags.set([0x4f, 0x70, 0x75, 0x73, 0x54, 0x61, 0x67, 0x73], 0);
  const p1 = makeOggPage(0x02, 0, 0, opusHead);
  const p2 = makeOggPage(0x00, 0, 1, opusTags);
  const p3 = makeOggPage(0x04, 960, 2, new Uint8Array([0xf8, 0xff, 0xfe]));
  const opusBytes = new Uint8Array(
    p1.byteLength + p2.byteLength + p3.byteLength,
  );
  opusBytes.set(p1, 0);
  opusBytes.set(p2, p1.byteLength);
  opusBytes.set(p3, p1.byteLength + p2.byteLength);
  return opusBytes;
}

test.describe("Epic 9: ExtensionPackStore, Choukai Shadowing & Flashcard Audio", () => {
  test("rejects corrupted SHA-256, installs valid audio pack across reload, enables Choukai Shadowing, keeps Flashcard unflipped on Speak click, and caches 0 signed URLs", async ({
    page,
    baseURL,
  }) => {
    if (!baseURL) throw new Error("Playwright baseURL is required");
    const appOrigin = new URL(baseURL).origin;

    const opusBytes = buildValidOggOpusPayload();
    const opusSha = createHash("sha256").update(opusBytes).digest("hex");
    const tarPayload = buildTarArchive({
      "manifest.json": new TextEncoder().encode(
        JSON.stringify({
          packId: "audio-n4-exams",
          version: "1.0.0",
          codec: "opus",
          bitrateKbps: 28,
          tracks: {
            "n4-2024-07/full.opus": {
              path: "n4-2024-07/full.opus",
              durationSec: 12,
              sha256: opusSha,
            },
          },
        }),
      ),
      "n4-2024-07/full.opus": opusBytes,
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

    // 3. Choukai audio mode & Shadowing A-B on /luyen-de/n4-2024-07 (personal-study exams only)
    if (isPersonalStudy) {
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
      await expect(page.getByRole("button", { name: "0.75×" })).toBeVisible();
      await expect(page.getByRole("button", { name: "1.25×" })).toBeVisible();

      const abBtn = page.locator('[data-ocid="shadowing.loop_ab.button"]');
      await expect(abBtn).toContainText("Đặt điểm A");
      await abBtn.click();
      await expect(abBtn).toContainText("Đặt điểm B");
      await abBtn.click();
      await expect(abBtn).toContainText("Tắt lặp A–B");
    }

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

  test("plays offline Flashcard Opus audio from audio-n4-vocab with 0 network requests and no Web Speech fallback", async ({
    page,
    context,
    baseURL,
  }) => {
    if (!baseURL) throw new Error("Playwright baseURL is required");
    const appOrigin = new URL(baseURL).origin;

    const indexRes = await page.request.get("/packs/index.json");
    expect(indexRes.ok()).toBe(true);
    const indexJson = (await indexRes.json()) as {
      levels: Array<{ level: string; version: string; path?: string }>;
    };
    const n4Level = indexJson.levels.find((entry) => entry.level === "n4");
    if (!n4Level) throw new Error("Missing n4 level in /packs/index.json");
    const n4Path = n4Level.path ?? `n4/${n4Level.version}`;

    const vocabRes = await page.request.get(`/packs/${n4Path}/vocabulary.json`);
    expect(vocabRes.ok()).toBe(true);
    const vocabItems = (await vocabRes.json()) as Array<{ id: string }>;
    const wordId = vocabItems[0]?.id;
    if (!wordId) throw new Error("Missing first N4 vocabulary item");
    const entryKey = `${wordId}.opus`;

    const opusBytes = buildValidOggOpusPayload();
    const opusSha = createHash("sha256").update(opusBytes).digest("hex");
    const encoder = new TextEncoder();
    const tarPayload = buildTarArchive({
      "manifest.json": encoder.encode(
        JSON.stringify({
          packId: "audio-n4-vocab",
          version: "1.0.0",
          codec: "opus",
          bitrateKbps: 28,
          tracks: {
            [entryKey]: {
              path: entryKey,
              durationSec: 1.0,
              sha256: opusSha,
            },
          },
        }),
      ),
      [entryKey]: opusBytes,
      "CREDITS-AUDIO.json": encoder.encode(
        JSON.stringify({
          schemaVersion: 1,
          packId: "audio-n4-vocab",
          version: "1.0.0",
          profile: "public-open",
          generatedAt: "2026-12-09T00:00:00Z",
          entries: [
            {
              entryKey,
              sha256: opusSha,
              source: "kanji-alive",
              license: "CC-BY-4.0",
              licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
              attribution: "Kanji alive",
              modifiedNote: "Transcoded to Opus 28 kbps mono voip",
            },
          ],
        }),
      ),
    });
    const packSha = createHash("sha256").update(tarPayload).digest("hex");
    const packUrl = `${appOrigin}/mock-extensions/audio-n4-vocab-1.0.0.tar`;

    await page.route("**/packs/extensions-index.json", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          version: "1.0.0",
          updatedAt: "2026-12-09T00:00:00Z",
          packs: [
            {
              id: "audio-n4-vocab",
              version: "1.0.0",
              level: "n4",
              access: "public",
              url: packUrl,
              sha256: packSha,
              sizeBytes: tarPayload.byteLength,
              uncompressedSizeBytes: tarPayload.byteLength,
              format: "tar-opus",
              license: "CC-BY-4.0",
              descriptionVi: "Âm thanh từ vựng JLPT N4 nén Opus",
            },
          ],
        }),
      });
    });

    await page.route(packUrl, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/x-tar",
        body: tarPayload,
      });
    });

    await page.goto("/tai-khoan");
    await expect(
      page.locator('[data-ocid="account.extensions.card"]'),
    ).toBeVisible();
    await page
      .locator('[data-ocid="account.extensions.download.audio-n4-vocab"]')
      .click();
    await expect(
      page.locator('[data-ocid="account.extensions.installed.audio-n4-vocab"]'),
    ).toBeVisible();

    await page.goto("/tu-vung");
    const flashcard = page.locator('[data-ocid="flashcard.card"]');
    await expect(flashcard).toBeVisible();
    await flashcard.click();
    await expect(flashcard).toHaveAttribute("aria-pressed", "true");

    await page.evaluate(() => {
      type AudioPlayRecord = {
        src: string;
        resolved: boolean;
        rejectedError: string | null;
        mediaErrorCode: number | null;
        endedOrPlaying: boolean;
      };
      const win = window as unknown as {
        __audioPlayRecords: AudioPlayRecord[];
        __webSpeechCalls: number;
      };
      win.__audioPlayRecords = [];
      win.__webSpeechCalls = 0;

      const origPlay = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function wrappedPlay(
        this: HTMLMediaElement,
      ): Promise<void> {
        const record: AudioPlayRecord = {
          src: this.currentSrc || this.src,
          resolved: false,
          rejectedError: null,
          mediaErrorCode: null,
          endedOrPlaying: false,
        };
        const markPlayed = () => {
          record.endedOrPlaying = true;
        };
        this.addEventListener("playing", markPlayed, { once: true });
        this.addEventListener("ended", markPlayed, { once: true });
        win.__audioPlayRecords.push(record);

        const playPromise = origPlay.call(this);
        void playPromise.then(
          () => {
            record.resolved = true;
            record.mediaErrorCode = this.error?.code ?? null;
            if (!this.paused || this.ended) {
              record.endedOrPlaying = true;
            }
          },
          (err: unknown) => {
            record.rejectedError =
              err instanceof Error
                ? `${err.name}: ${err.message}`
                : String(err);
            record.mediaErrorCode = this.error?.code ?? null;
          },
        );
        return playPromise;
      };

      if (window.speechSynthesis) {
        window.speechSynthesis.speak = () => {
          win.__webSpeechCalls += 1;
        };
      }
    });

    const offlineRequests: string[] = [];
    const onRequest = (req: { url: () => string }) => {
      const url = req.url();
      if (!url.startsWith("blob:") && !url.startsWith("data:")) {
        offlineRequests.push(url);
      }
    };
    page.on("request", onRequest);

    try {
      await context.setOffline(true);
      const speakBtn = page.locator('[data-ocid="flashcard.speak_button"]');
      await expect(speakBtn).toBeVisible();
      await speakBtn.click();

      await expect
        .poll(async () =>
          page.evaluate(() => {
            const records =
              (
                window as unknown as {
                  __audioPlayRecords?: Array<{
                    src: string;
                    resolved: boolean;
                    rejectedError: string | null;
                    mediaErrorCode: number | null;
                    endedOrPlaying: boolean;
                  }>;
                }
              ).__audioPlayRecords ?? [];
            return records.find(
              (r) =>
                r.src.startsWith("blob:") &&
                (r.resolved || r.rejectedError !== null),
            );
          }),
        )
        .toEqual({
          src: expect.stringMatching(/^blob:/),
          resolved: true,
          rejectedError: null,
          mediaErrorCode: null,
          endedOrPlaying: true,
        });

      const webSpeechCalls = await page.evaluate(
        () =>
          (window as unknown as { __webSpeechCalls?: number })
            .__webSpeechCalls ?? 0,
      );
      expect(webSpeechCalls).toBe(0);
      expect(offlineRequests).toEqual([]);
      await expect(flashcard).toHaveAttribute("aria-pressed", "true");
    } finally {
      page.off("request", onRequest);
      await context.setOffline(false);
    }
  });

  test("loads /tu-doc and /tra-nhanh with HTTP 200 and zero page errors", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => {
      pageErrors.push(error.message);
    });

    const localReaderRes = await page.goto("/tu-doc");
    expect(localReaderRes?.status()).toBe(200);
    await expect(page.locator('[data-ocid="local_reader.page"]')).toBeVisible();

    const quickLookupRes = await page.goto("/tra-nhanh");
    expect(quickLookupRes?.status()).toBe(200);
    await expect(page.locator('[data-ocid="quick_lookup.page"]')).toBeVisible();

    expect(pageErrors).toEqual([]);
  });
});
